
'use strict';

// Run with: node scripts/preview-chuwow.cjs
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const port = Number(process.env.CHUWOW_PREVIEW_PORT || 4191);
const types = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const previewScripts = new Set(['/js/chuwow-preview.js', '/js/chuwow-preview-shell.js']);

const previewNav = [
    ['Робочий простір', [['⌂', 'Дашборд'], ['◷', 'Таймлайн'], ['✓', 'Центр задач']]],
    ['HR', [['♙', 'Пульс компанії']]],
    ['Продукт', [['▦', 'Продукти'], ['◉', 'Контент'], ['◇', 'Арт'], ['▤', 'Дизайн-борд'], ['□', 'Афіша']]],
];
const sidebarMarkup = previewNav.map(([label, entries]) =>
    '<div class="sidebar-group has-active"><div class="sidebar-group-header open"><span class="nav-text sidebar-group-label">' + label +
    '</span></div><div class="sidebar-group-items open"><div class="sidebar-group-inner">' + entries.map(([icon, name]) => {
        const isContent = name === 'Контент';
        const body = '<span class="nav-icon" aria-hidden="true">' + icon + '</span><span class="nav-text">' + name + '</span>';
        return isContent ? '<a class="nav-link active" href="/content" aria-current="page">' + body + '</a>' :
            '<span class="nav-link" aria-disabled="true">' + body + '</span>';
    }).join('') + '</div></div></div>').join('');

function previewPage(source) {
    return source
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<link\b[^>]*https:\/\/[^>]*>\s*/gi, '')
        .replace('initial-scale=1.0, maximum-scale=1.0, user-scalable=no', 'initial-scale=1.0')
        .replace('</head>', '<link rel="stylesheet" href="/css/chuwow-preview.css"></head>')
        .replace('<body data-page-group="product">', '<body data-page-group="product" data-chuwow-preview class="shell-ready dark-mode">')
        .replace('<html lang="uk">', '<html lang="uk" data-theme="dark" style="color-scheme:dark">')
        .replace('id="mainApp" class="main-app hidden"', 'id="mainApp" class="main-app"')
        .replace(/<div class="sidebar-user-card"[\s\S]*?<div class="sidebar-day-context"[^>]*><\/div>/, '')
        .replace('<nav class="sidebar-links" id="sidebarLinks"></nav>', '<nav class="sidebar-links rendered" id="sidebarLinks" aria-label="Меню Event Genix">' + sidebarMarkup + '</nav>')
        .replace(/<button type="button" id="sidebarCollapseBtn"[\s\S]*?<\/button>/, '')
        .replace(/<div class="user-panel">[\s\S]*?<\/div>/, '<div class="chuwow-shell-actions"><span>Локальне прев’ю</span><button type="button" class="chuwow-shell-action" id="preview-theme" aria-pressed="true">Темна тема</button></div>')
        .replace(/<h1>📱 Контент-матриця[\s\S]*?<\/h1>/, '<h1>Контент-матриця</h1>')
        .replace(/\s+on(?:click|change)="[^"]*"/g, '')
        .replace('</body>', '<script src="/js/chuwow-preview.js"></script><script src="/js/chuwow-preview-shell.js"></script></body>');
}

const server = http.createServer(async (req, res) => {
    const headers = {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
    };
    const pathname = req.url?.split('?')[0];
    try {
        if (req.method !== 'GET' || !pathname) {
            res.writeHead(405, headers).end();
        } else if (pathname === '/content' || pathname === '/') {
            const html = await fs.readFile(path.join(root, 'content.html'), 'utf8');
            res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' }).end(previewPage(html));
        } else if (/^\/(?:css|images|fonts)\/[\w/-]+\.(?:css|svg|png|woff2)$/.test(pathname) || previewScripts.has(pathname)) {
            const asset = await fs.readFile(path.join(root, pathname.slice(1)));
            res.writeHead(200, { ...headers, 'Content-Type': types[path.extname(pathname)] }).end(asset);
        } else {
            res.writeHead(404, headers).end();
        }
    } catch (error) {
        res.writeHead(error.code === 'ENOENT' ? 404 : 500, headers).end();
    }
});

server.listen(port, '127.0.0.1', () => {
    console.log('Chuwow fixture preview at http://127.0.0.1:' + port + '/content');
});

