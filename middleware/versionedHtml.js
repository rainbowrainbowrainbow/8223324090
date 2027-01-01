'use strict';

/**
 * Puts the release number and the company data into HTML pages while they are served.
 *
 * Pages name their assets as `css/base.css?v=__APP_VERSION__`; the number itself lives only in
 * package.json. Browsers keep JS and CSS for a week by that number, so a page must never leave
 * the server with the token still in it. Company places are described in services/companyPage.js. Both ways a page is served are therefore covered:
 * res.sendFile (extendSendFile) and express.static (serveVersionedHtml, mounted before it).
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { version: APP_VERSION } = require('../package.json');
const { companyRevision, refreshCompanyCard } = require('../services/companyCard');
const { operatingProfileRevision, refreshOperatingProfile } = require('../services/operatingProfile');
const { renderCompanyPlaces } = require('../services/companyPage');

const VERSION_TOKEN = '__APP_VERSION__';
const HTML_FILE = /\.html$/i;
const MISSING_FILE_CODES = new Set(['ENOENT', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG']);
// User files and packages are not our pages: they are served byte for byte.
const UNTOUCHED_DIRECTORIES = new Set(['uploads', 'node_modules']);

function renderVersionedHtml(html, version = APP_VERSION) {
    return renderCompanyPlaces(html).replaceAll(VERSION_TOKEN, version);
}

function createVersionedHtml({ version = APP_VERSION } = {}) {
    // file -> { mtimeMs, size, revision, page }; page is null for a file with nothing to fill in.
    const pages = new Map();

    async function load(file) {
        const { mtimeMs, size } = await fs.promises.stat(file);
        refreshCompanyCard();
        refreshOperatingProfile();
        const revision = `${companyRevision()}:${operatingProfileRevision()}`;
        const known = pages.get(file);
        if (known && known.mtimeMs === mtimeMs && known.size === size && known.revision === revision) return known.page;

        const source = await fs.promises.readFile(file, 'utf8');
        let page = null;
        const rendered = renderVersionedHtml(source, version);
        if (rendered !== source) {
            const body = Buffer.from(rendered);
            // The tag follows the content. File time and size can be equal in two releases.
            const etag = `W/"${crypto.createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`;
            page = { body, etag };
        }
        pages.set(file, { mtimeMs, size, revision, page });
        return page;
    }

    function send(res, page, { cacheControl = true, headers } = {}) {
        if (headers) res.set(headers);
        // Same default as express.static and res.sendFile.
        if (cacheControl !== false && !res.get('Cache-Control')) res.set('Cache-Control', 'public, max-age=0');
        res.set('ETag', page.etag);
        if (!res.get('Content-Type')) res.type('html');
        res.send(page.body);
    }

    /** Every res.sendFile of the app, present and future, goes through the version step. */
    function extendSendFile(app) {
        const sendFile = app.response.sendFile;
        app.response.sendFile = function sendVersionedFile(file, options, callback) {
            const settings = options && typeof options === 'object' ? options : {};
            const done = typeof options === 'function' ? options : callback;
            const passThrough = () => sendFile.call(this, file, options, callback);
            if (typeof file !== 'string' || !HTML_FILE.test(file)) return passThrough();

            const fullPath = settings.root ? path.join(settings.root, file) : file;
            load(fullPath).then(page => {
                if (!page) return passThrough();
                send(this, page, settings);
                if (done) done();
            }).catch(error => {
                // A missing file keeps the usual answer. Any other failure must not fall back to
                // the raw page: it would teach browsers one asset address for all releases.
                if (MISSING_FILE_CODES.has(error.code)) return passThrough();
                return done ? done(error) : this.req.next(error);
            }).catch(error => this.req.next(error));
        };
    }

    /** Mount right before express.static of the same root. */
    function serveVersionedHtml(root) {
        return (req, res, next) => {
            if (req.method !== 'GET' && req.method !== 'HEAD') return next();
            let pathname;
            try { pathname = decodeURIComponent(req.path); } catch { return next(); }
            if (pathname.endsWith('/')) pathname += 'index.html';
            if (!HTML_FILE.test(pathname) || pathname.includes('\0')) return next();

            // Normalizing an absolute path cannot leave the root.
            const relative = path.normalize(path.join(path.sep, pathname));
            const segments = relative.split(path.sep).filter(Boolean);
            // express.static hides dot files too.
            if (segments.at(-1).startsWith('.')
                || UNTOUCHED_DIRECTORIES.has(segments[0].toLowerCase())) return next();

            return load(path.join(root, relative)).then(page => {
                if (!page) return next();
                return send(res, page);
            }).catch(error => next(MISSING_FILE_CODES.has(error.code) ? undefined : error));
        };
    }

    return { extendSendFile, serveVersionedHtml };
}

module.exports = { APP_VERSION, VERSION_TOKEN, createVersionedHtml, renderVersionedHtml };
