/**
 * Link Preview Service
 * Fetches Open Graph metadata from URLs found in chat messages.
 */
const https = require('https');
const http = require('http');
const { pool } = require('../db');
const { createPublicLookup, parsePublicUrl } = require('./publicUrlGuard');
const { createLogger } = require('../utils/logger');
const log = createLogger('LinkPreview');

// Simple in-memory cache for OG data (TTL: 1 hour, max 500 entries)
const _ogCache = new Map();
const OG_CACHE_TTL = 60 * 60 * 1000;
const OG_CACHE_MAX = 500;

const FETCH_TIMEOUT_MS = 8000; // the whole chain, redirects included
const MAX_REDIRECTS = 3;
const MAX_HTML_LENGTH = 50000;
const publicLookup = createPublicLookup();

// Prune stale entries every 10 minutes
const _ogPruneInterval = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of _ogCache) {
        if (now - v.ts > OG_CACHE_TTL) _ogCache.delete(k);
    }
}, 10 * 60 * 1000);
if (_ogPruneInterval.unref) _ogPruneInterval.unref();

/**
 * Extract first URL from text.
 */
function extractUrl(text) {
    const match = text.match(/https?:\/\/[^\s<]+/);
    return match ? match[0] : null;
}

function sendRequest(url, options, onResponse) {
    return (url.protocol === 'https:' ? https : http).get(url, options, onResponse);
}

/** One hop: { location } for a redirect, otherwise { html }. */
function requestPage(url, signal, request) {
    return new Promise((resolve, reject) => {
        const req = request(url, {
            agent: false, // a fresh connection, so the address check always runs
            lookup: publicLookup,
            signal,
            headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ParkBot/1.0)', 'Accept': 'text/html' }
        }, (res) => {
            const location = res.statusCode >= 300 && res.statusCode < 400 && res.headers.location;
            const type = String(res.headers['content-type'] || 'text/html');
            if (location || !/html/i.test(type)) {
                res.destroy();
                resolve(location ? { location } : { html: '' });
                return;
            }
            let html = '';
            res.setEncoding('utf8');
            res.on('data', chunk => {
                html += chunk;
                if (html.length >= MAX_HTML_LENGTH) {
                    resolve({ html: html.slice(0, MAX_HTML_LENGTH) });
                    res.destroy();
                }
            });
            res.on('end', () => resolve({ html }));
            res.on('error', reject);
        });
        req.on('error', reject);
    });
}

/** Every hop is checked again: a public page may redirect to a private address. */
async function fetchPublicHtml(startUrl, request) {
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    let url = startUrl;
    for (let hop = 0; url && hop <= MAX_REDIRECTS; hop += 1) {
        const page = await requestPage(url, signal, request);
        if (!page.location) return { html: page.html, url };
        url = parsePublicUrl(page.location, url);
    }
    throw new Error(url ? 'too many redirects' : 'address is not public');
}

/** Page names and descriptions. The length limits keep a hostile page from stalling the server. */
function readPageMeta(html) {
    const meta = {};
    for (const [tag] of html.matchAll(/<meta\s[^>]{1,3000}>/gi)) {
        const attributes = {};
        for (const [, name, double, single] of tag.matchAll(/([\w:-]{1,40})=(?:"([^"]*)"|'([^']*)')/g)) {
            attributes[name.toLowerCase()] = double ?? single;
        }
        const key = String(attributes.property || attributes.name || '').toLowerCase();
        if (key && attributes.content && !(key in meta)) meta[key] = attributes.content;
    }
    const title = html.match(/<title[^>]{0,200}>([^<]{1,1000})<\/title>/i);
    return {
        title: _decodeHtml(meta['og:title'] || (title ? title[1].trim() : '')).slice(0, 300),
        description: _decodeHtml(meta['og:description'] || meta.description || '').slice(0, 200),
        image: _decodeHtml(meta['og:image'] || ''),
        siteName: _decodeHtml(meta['og:site_name'] || '').slice(0, 100)
    };
}

/**
 * Fetch OG tags from a URL. Returns { title, description, image, siteName, url }.
 */
async function fetchOgData(urlStr, { request = sendRequest } = {}) {
    const cached = _ogCache.get(urlStr);
    if (cached && Date.now() - cached.ts < OG_CACHE_TTL) {
        return cached.data;
    }

    const parsed = parsePublicUrl(urlStr);
    if (!parsed) return null;

    try {
        const page = await fetchPublicHtml(parsed, request);
        const meta = readPageMeta(page.html);
        if (!meta.title && !meta.description) return null; // No useful data

        const result = {
            title: meta.title,
            description: meta.description,
            image: (meta.image && parsePublicUrl(meta.image, page.url)?.href) || null,
            siteName: meta.siteName || parsed.hostname,
            url: urlStr
        };

        // Cache (evict oldest if at capacity)
        if (_ogCache.size >= OG_CACHE_MAX) {
            const oldest = _ogCache.keys().next().value;
            _ogCache.delete(oldest);
        }
        _ogCache.set(urlStr, { data: result, ts: Date.now() });

        return result;
    } catch (err) {
        // The address itself may carry a private token, so only the host is logged.
        log.debug('OG fetch failed for ' + parsed.hostname + ': ' + (err.code || err.message));
        return null;
    }
}

/**
 * Process a message: find URLs, fetch OG, update metadata.
 * Runs fire-and-forget after message send.
 */
async function processMessageLinks(messageId, content) {
    const url = extractUrl(content);
    if (!url) return null;

    const ogData = await fetchOgData(url);
    if (!ogData) return null;

    // Added to what the message already has, such as its booking card.
    await pool.query(
        `UPDATE chat_messages SET metadata = COALESCE(metadata, '{}'::jsonb) || $1::jsonb WHERE id = $2`,
        [JSON.stringify({ linkPreview: ogData }), messageId]
    );

    return ogData;
}

function _decodeHtml(html) {
    return html
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#039;/g, "'")
        .replace(/&#x27;/g, "'")
        .replace(/&#x2F;/g, '/');
}

module.exports = {
    fetchOgData,
    processMessageLinks
};
