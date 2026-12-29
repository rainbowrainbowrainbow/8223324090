'use strict';

const { companyTexts } = require('./companyCard');

const PAGE_THEMES = {
    gold: { bg1: '#2d2006', bg2: '#3d2e0a', bg3: '#4d3c12', accent: '#C9A84C', price: '#6EE7B7' },
    purple: { bg1: '#1a0a2e', bg2: '#2d1654', bg3: '#3f2272', accent: '#a855f7', price: '#6EE7B7' },
    cyan: { bg1: '#0a1a2e', bg2: '#0e2a4a', bg3: '#123a66', accent: '#06b6d4', price: '#6EE7B7' },
    green: { bg1: '#0a2e1a', bg2: '#0e4a2a', bg3: '#12663a', accent: '#22c55e', price: '#6EE7B7' },
    red: { bg1: '#2e0a0a', bg2: '#4a1616', bg3: '#662222', accent: '#ef4444', price: '#FDE68A' },
    pink: { bg1: '#2e0a1a', bg2: '#4a1630', bg3: '#662246', accent: '#ec4899', price: '#6EE7B7' },
    orange: { bg1: '#2e1a0a', bg2: '#4a2e16', bg3: '#664222', accent: '#f97316', price: '#6EE7B7' }
};

function escapeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Catalog editors type these addresses by hand, so only real picture addresses
// pass: http(s), a path on this site, or an embedded raster image. The result
// has no quotes, brackets or backslashes and is safe inside CSS url('...').
function safeImageUrl(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    if (/^data:image\/(?:png|jpe?g|webp|gif|avif);base64,[a-z0-9+/=]+$/i.test(raw)) return raw;
    const isAbsolute = /^https?:\/\//i.test(raw);
    if (!isAbsolute && /^[a-z][a-z0-9+.-]*:/i.test(raw)) return '';
    try {
        const url = new URL(raw, 'https://catalog.invalid/');
        if (!['http:', 'https:'].includes(url.protocol)) return '';
        const address = url.host === 'catalog.invalid' && !isAbsolute
            ? url.pathname + url.search
            : url.href;
        return address.replace(/['"()<>\\]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    } catch {
        return '';
    }
}

function contactLine(tag, icon, value) {
    return value ? `<${tag}>${icon} ${escapeHtml(value)}</${tag}>` : '';
}

function renderCover(page) {
    const { address, phone } = companyTexts();
    const background = safeImageUrl(page.background_url || page.image_url);
    return `<div class="cat-page"><div class="cat-page-cover">${background ? `<div class="cat-page-cover-bg" style="background-image:url('${escapeHtml(background)}')"></div>` : ''}<div class="cat-page-cover-content"><div style="font-size:48px;margin-bottom:16px;opacity:0.8">🏰</div><h1>${escapeHtml(page.title)}</h1>${page.subtitle ? `<p>${escapeHtml(page.subtitle)}</p>` : ''}<div style="margin-top:24px;opacity:0.7;font-size:14px">${contactLine('p', '📞', phone)}${contactLine('p', '📍', address)}</div></div></div></div>`;
}

function renderStats(details, price) {
    const parts = [];
    if (details.duration) parts.push({ value: details.duration, label: 'тривалість' });
    if (details.kids) parts.push({ value: details.kids, label: 'дітей' });
    if (price) parts.push({ value: price, label: '', isPrice: true });
    if (!parts.length) return '';
    return '<div class="cat-stats">' + parts.map((part, index) => {
        const divider = index < parts.length - 1 ? '<div class="cat-stat-divider"></div>' : '';
        return `<div class="cat-stat${part.isPrice ? ' cat-stat-price' : ''}"><span class="${part.isPrice ? 'cat-price-val' : 'cat-stat-val'}">${escapeHtml(part.value)}</span><span class="cat-stat-lbl">${part.label}</span></div>${divider}`;
    }).join('') + '</div>';
}

function renderPage(page) {
    if (page.page_number === 0) return renderCover(page);
    const { name, city, phone } = companyTexts();
    const theme = Object.hasOwn(PAGE_THEMES, page.theme) ? PAGE_THEMES[page.theme] : PAGE_THEMES.gold;
    const items = Array.isArray(page.items) ? page.items : (typeof page.items === 'string' ? JSON.parse(page.items || '[]') : []);
    const details = (typeof page.details === 'string' ? JSON.parse(page.details || '{}') : page.details) || {};
    const price = page.price_label || (page.price ? `від ${page.price} ₴` : '');
    const image = safeImageUrl(page.image_url);
    const itemsHtml = items.map(item => `<div class="csvc-card"><span class="csvc-icon">${escapeHtml(item.icon || '🎯')}</span><span class="csvc-name">${escapeHtml(item.name)}</span>${item.detail ? `<span class="csvc-dur">${escapeHtml(item.detail)}</span>` : ''}</div>`).join('');
    return `<div class="cat-page" style="--cat-bg1:${theme.bg1};--cat-bg2:${theme.bg2};--cat-bg3:${theme.bg3};--cat-accent:${theme.accent};--cat-price:${theme.price}"><div class="cat-hero">${image ? `<img class="cat-hero-img" src="${escapeHtml(image)}" alt="${escapeHtml(page.title)}">` : ''}<div class="cat-hero-content"><h1 class="cat-title">${escapeHtml(String(page.title || '').toUpperCase())}</h1>${page.subtitle ? `<p class="cat-subtitle">${escapeHtml(page.subtitle)}</p>` : ''}</div></div>${renderStats(details, price)}<div class="cat-body">${itemsHtml ? `<div class="cat-section-title">Що входить</div><div class="cat-services">${itemsHtml}</div>` : ''}${page.description ? `<div class="cat-desc">${escapeHtml(page.description)}</div>` : ''}</div><div class="cat-footer"><div class="cat-footer-info">${contactLine('span', '📍', [name, city].filter(Boolean).join(' · '))}${contactLine('span', '📞', phone)}</div></div></div>`;
}

function renderPublicCatalogPages(pages = []) {
    return pages.map(renderPage).join('');
}

module.exports = { escapeHtml, safeImageUrl, renderPublicCatalogPages };
