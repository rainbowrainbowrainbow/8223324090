const path = require('path');

const BLOCKED_STATIC_DOC_EXTENSIONS = new Set(['.md', '.txt']);
// Root text files that are meant to be public despite the .txt block.
const PUBLIC_ROOT_TEXT_FILES = new Set(['/robots.txt']);
// Internal sales material that used to live under /landing/. The owner removed it
// from the site; every old URL must answer 404 instead of the CRM shell.
const RETIRED_LANDING_PATHS = new Set([
    '/manager-guide',
    '/manager-guide.html',
    '/sales-deck',
    '/sales-deck.html',
    '/landing/manager-guide',
    '/landing/manager-guide.html',
    '/landing/sales-deck',
    '/landing/sales-deck.html'
]);
const BLOCKED_REPO_ROOT_FILES = new Set([
    'package.json',
    'package-lock.json',
    'server.js',
    'swagger.js'
]);
const BLOCKED_REPO_STATIC_PREFIXES = [
    '/.claude',
    '/.dev-intelligence',
    '/.github',
    '/config',
    '/data',
    '/db',
    '/docs',
    '/lib',
    '/middleware',
    '/output',
    '/prompts',
    '/routes',
    '/scripts',
    '/services',
    '/tests',
    '/tmp',
    '/utils'
];

function isRootStaticDocPath(normalizedPath) {
    const withoutLeadingSlash = normalizedPath.replace(/^\/+/, '');
    return Boolean(withoutLeadingSlash) && !withoutLeadingSlash.includes('/');
}

function isArchivedDocPath(normalizedPath) {
    return normalizedPath.startsWith('/docs/archive/');
}

function isBlockedRepoRootFile(normalizedPath) {
    const withoutLeadingSlash = normalizedPath.replace(/^\/+/, '').toLowerCase();
    return BLOCKED_REPO_ROOT_FILES.has(withoutLeadingSlash);
}

function isBlockedRepoStaticPath(normalizedPath) {
    const lowerPath = normalizedPath.toLowerCase();
    return BLOCKED_REPO_STATIC_PREFIXES.some(prefix => lowerPath === prefix || lowerPath.startsWith(`${prefix}/`));
}

function staticDocGuard(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();

    let requestPath = req.path || '';
    try {
        requestPath = decodeURIComponent(requestPath);
    } catch {
        return res.status(404).send('Not found');
    }

    const normalizedPath = requestPath.replace(/\\/g, '/');
    const ext = path.extname(normalizedPath).toLowerCase();

    const canonicalPath = path.posix.normalize(normalizedPath).replace(/\/$/, '').toLowerCase();
    if (['/copilot', '/copilot.html', '/js/copilot-page.js', '/css/copilot.css'].includes(canonicalPath)) {
        return res.set('Cache-Control', 'no-store').status(410).send('Модуль «AI менеджер» більше недоступний.');
    }

    if (isBlockedRepoRootFile(normalizedPath) || isBlockedRepoStaticPath(normalizedPath)) {
        return res.status(404).send('Not found');
    }

    if (RETIRED_LANDING_PATHS.has(canonicalPath)) {
        return sendLandingNotFound(res);
    }

    if (PUBLIC_ROOT_TEXT_FILES.has(normalizedPath)) {
        return next();
    }

    if (
        BLOCKED_STATIC_DOC_EXTENSIONS.has(ext) &&
        (isRootStaticDocPath(normalizedPath) || isArchivedDocPath(normalizedPath))
    ) {
        return res.status(404).send('Not found');
    }

    next();
}

const LANDING_NOT_FOUND_HTML = `<!DOCTYPE html>
<html lang="uk">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Сторінку не знайдено — Event Genix</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f8fafc;color:#0f172a;text-align:center;padding:24px}a{display:inline-block;margin-top:16px;padding:12px 20px;border-radius:12px;background:#4f46e5;color:#fff;text-decoration:none;font-weight:700}</style>
</head>
<body>
<main>
<h1>Сторінку не знайдено</h1>
<p>Такої сторінки на сайті Event Genix немає.</p>
<a href="/landing/">На головну</a>
</main>
</body>
</html>`;

function sendLandingNotFound(res) {
    res.set('Cache-Control', 'no-store');
    return res.status(404).type('html').send(LANDING_NOT_FOUND_HTML);
}

// Mounted after the /landing static handlers: anything they did not serve is 404,
// so unknown landing paths no longer fall through to the CRM SPA shell.
function landingNotFound(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    return sendLandingNotFound(res);
}

module.exports = {
    BLOCKED_REPO_ROOT_FILES,
    BLOCKED_REPO_STATIC_PREFIXES,
    BLOCKED_STATIC_DOC_EXTENSIONS,
    isArchivedDocPath,
    isBlockedRepoRootFile,
    isBlockedRepoStaticPath,
    isRootStaticDocPath,
    landingNotFound,
    PUBLIC_ROOT_TEXT_FILES,
    RETIRED_LANDING_PATHS,
    staticDocGuard
};
