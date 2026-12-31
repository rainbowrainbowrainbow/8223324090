/**
 * middleware/security.js — Security headers + cache control
 */
function securityHeaders(req, res, next) {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'SAMEORIGIN');
    res.set('X-XSS-Protection', '1; mode=block');
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    // v19.14: Content-Security-Policy
    res.set('Content-Security-Policy', [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://www.clarity.ms https://scripts.clarity.ms",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com",
        "img-src 'self' data: blob: https://tempfile.aiquickdraw.com https://*.aiquickdraw.com https://*.kie.ai https://*.supabase.co https://*.clarity.ms https://c.bing.com https://*.giphy.com",
        "media-src 'self' blob:",
        "connect-src 'self' ws: wss: https://*.up.railway.app https://cdn.jsdelivr.net https://docs.google.com https://*.clarity.ms https://c.bing.com",
        "frame-src 'self' blob:",
        "frame-ancestors 'self'"
    ].join('; '));
    if (req.secure || req.get('x-forwarded-proto') === 'https') {
        res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
}

const STATIC_HTML_ROUTE_PATHS = new Set([
    '/',
    '/dashboard',
    '/invite',
    '/guest-chat',
    '/maysternya-doli',
    '/tasks',
    '/agents',
    '/round',
    '/round-settings',
    '/programs',
    '/staff',
    '/designs',
    '/warehouse',
    '/hr',
    '/customers',
    '/finance',
    '/reports',
    '/report-agent',
    '/analytics',
    '/sales-funnel',
    '/chat',
    '/chat-settings',
    '/timeline-settings',
    '/profile',
    '/certificates',
    '/afisha',
    '/sound',
    '/art',
    '/center',
    '/guardian-ops',
    '/status',
    '/training',
    '/job-instructions',
    '/install'
]);

function isHtmlPagePath(pathname) {
    return pathname.endsWith('.html') || STATIC_HTML_ROUTE_PATHS.has(pathname);
}

function cacheControl(req, res, next) {
    const p = req.path;
    if (p === '/sw.js') {
        // Service worker must never be immutable; stale workers can keep serving
        // an old CRM shell after a deploy even when HTML asset tags are current.
        res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');
    } else if (isHtmlPagePath(p)) {
        // HTML: always revalidate
        res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');
    } else if (p.startsWith('/landing/') && (p.endsWith('.js') || p.endsWith('.css'))) {
        // Landing scripts change often — short cache with revalidation
        res.set('Cache-Control', 'public, max-age=300, must-revalidate');
    } else if (p.endsWith('.js') || p.endsWith('.css')) {
        // v19.16: JS/CSS have ?v= cache busters — cache for 7 days
        res.set('Cache-Control', 'public, max-age=604800, immutable');
    } else if (p.startsWith('/images/') || p.endsWith('.svg') || p.endsWith('.png') || p.endsWith('.ico') || p.endsWith('.webp')) {
        // v19.16: Static images — cache for 30 days
        res.set('Cache-Control', 'public, max-age=2592000, immutable');
    } else if (p.endsWith('.woff2') || p.endsWith('.woff') || p.endsWith('.ttf')) {
        // v19.16: Fonts — cache for 1 year
        res.set('Cache-Control', 'public, max-age=31536000, immutable');
    }
    next();
}

module.exports = { cacheControl, securityHeaders };
