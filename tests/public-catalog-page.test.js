'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { safeImageUrl, renderPublicCatalogPages } = require('../services/publicCatalogPage');

const ATTACK = '"><script>alert(1)</script><img src=x onerror=alert(1)>';

test('every catalog value an editor can type is escaped', () => {
    const html = renderPublicCatalogPages([
        { page_number: 0, title: ATTACK, subtitle: ATTACK, background_url: ATTACK },
        {
            page_number: 1, title: ATTACK, subtitle: ATTACK, description: ATTACK, image_url: ATTACK,
            price_label: ATTACK, theme: 'constructor',
            details: { duration: ATTACK, kids: ATTACK },
            items: [{ icon: ATTACK, name: ATTACK, detail: ATTACK }]
        },
        { page_number: 2, title: 'x', price: ATTACK, details: JSON.stringify({ duration: ATTACK }), items: JSON.stringify([{ icon: ATTACK }]) }
    ]);
    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /<img(?! class="cat-hero-img" src="[^"<>]*" alt="[^"<>]*">)/i);
    assert.doesNotMatch(html, /undefined/);
});

test('a picture address cannot leave the CSS url() or run code', () => {
    const background = safeImageUrl("/a.png');color:red;x:url('b");
    assert.doesNotMatch(background, /['()\\]/);
    for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,<b>', 'data:image/svg+xml;base64,PHN2Zz4=', 'file:///c:/x', '', null]) {
        assert.doesNotMatch(safeImageUrl(bad), /^(?:java|data|file)/i, String(bad));
    }
});

test('real picture addresses keep working', () => {
    assert.equal(safeImageUrl('/uploads/catalog-images/a.webp?size=2'), '/uploads/catalog-images/a.webp?size=2');
    assert.equal(safeImageUrl('uploads/a.png'), '/uploads/a.png');
    assert.equal(safeImageUrl('https://cdn.example.com/a.png?x=1&y=2'), 'https://cdn.example.com/a.png?x=1&y=2');
    assert.equal(safeImageUrl('data:image/png;base64,iVBORw0KGgo='), 'data:image/png;base64,iVBORw0KGgo=');
});

test('ordinary catalog content is still shown', () => {
    const html = renderPublicCatalogPages([
        { page_number: 0, title: 'Каталог', background_url: '/uploads/cover.png' },
        { page_number: 1, title: 'Квест & Ко', image_url: '/uploads/q.png', price: 500, theme: 'red', details: { duration: '60 хв', kids: '5-10' }, items: [{ name: 'Ведучий' }] }
    ]);
    assert.match(html, /background-image:url\('\/uploads\/cover\.png'\)/);
    assert.match(html, /КВЕСТ &amp; КО/);
    assert.match(html, /від 500 ₴/);
    assert.match(html, /60 хв/);
    assert.match(html, /🎯/);
    assert.match(html, /--cat-accent:#ef4444/);
});

test('the public route uses the escaping renderer', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const route = server.slice(server.indexOf("app.get('/catalog/:slug/:token'"), server.indexOf('// v38.4.0: API 404 handler'));
    assert.match(route, /renderPublicCatalogPages\(pages\.rows\)/);
    assert.doesNotMatch(route, /image_url|background_url/);
});
