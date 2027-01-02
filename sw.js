/**
 * sw.js — Service Worker for Event Genix
 * Feature #9: Offline support with App Shell caching.
 *
 * Security note: authenticated CRM API data is network-only by default. Do not
 * add API cache or mutation replay paths without checking data sensitivity.
 *
 * Registration is owned by the authenticated runtime in js/auth.js.
 */

const CACHE_NAME = 'event-genix-v0.86.77';
const API_CACHE_NAME = 'event-genix-api-v0.86.77';

// Minimal offline shell. Large CRM modules and images use runtime cache only
// after a client actually requests them.
const OFFLINE_FALLBACK_URL = '/index.html';
const APP_SHELL = [
    OFFLINE_FALLBACK_URL,
    '/manifest.json',
    '/chat-manifest.json',
    // Login, layout, dark mode, and mobile shell only.
    '/css/base.css',
    '/css/auth.css',
    '/css/layout.css',
    '/css/dark-mode.css',
    '/css/responsive.css'
];

// The chat page is the second page that opens without a network. chat.html is the same public
// file for everyone (messages come from the API), so one copy serves every /chat?... address.
const OFFLINE_CHAT_URL = '/chat';
const OFFLINE_CHAT_PATHS = [OFFLINE_CHAT_URL, '/chat.html'];
const OFFLINE_CHAT_REFRESH_TIMEOUT_MS = 20000;

// Styles are sent with a week-long browser cache and the shell asks for them without ?v=, so a
// plain request could put the previous release's styles into this release's cache.
function freshShellRequest(url) {
    return new Request(new URL(url, self.location.origin).toString(), { cache: 'reload' });
}

const API_CACHE_PREFIX = 'event-genix-api-';
// Which open windows are the "Genix Чат" app. Holds window ids and a date, no user data, so it
// survives releases and sign-out; its name must not start with either cache prefix.
const CHAT_APP_CACHE_NAME = 'genix-chat-app-windows';
const RUNTIME_CACHE_PREFIX = 'event-genix-v';
const OFFLINE_DB_NAME = 'park-offline';

// Public, non-user-specific API GET responses that are safe to cache.
// Everything else under /api is network-only by default.
const API_CACHE_ALLOWLIST = [
    { type: 'exact', path: '/api/version' },
    { type: 'exact', path: '/api/status/public' }
];

// Explicit sensitive modules. This list is documentation and a guardrail;
// the real cache policy is still default-deny for API GET requests.
const SENSITIVE_API_PATH_PREFIXES = [
    '/api/auth',
    '/api/backup',
    '/api/telegram',
    '/api/report-bot',
    '/api/finance',
    '/api/chat',
    '/api/hr',
    '/api/customers',
    '/api/reports',
    '/api/report-agent',
    '/api/dashboard',
    '/api/analytics',
    '/api/leads',
    '/api/staff',
    '/api/tasks',
    '/api/bookings',
    '/api/warehouse',
    '/api/designs',
    '/api/sound',
    '/api/profile',
    '/api/users',
    '/api/settings',
    '/api/search',
    '/api/notifications',
    '/api/push',
    '/api/copilot',
    '/api/omni'
];

// Offline mutation replay is disabled until a specific endpoint is reviewed and
// added here with user-visible conflict handling. Never queue auth/chat/finance/
// HR/customer/report/uploads data by default.
const MUTATION_QUEUE_ALLOWLIST = [];

// Only reviewed public frontend assets may enter runtime Cache Storage.
// Authenticated uploads and every unknown runtime path stay network-only.
const STATIC_RUNTIME_CACHE_ALLOWLIST = [
    { type: 'exact', path: '/manifest.json' },
    { type: 'exact', path: '/chat-manifest.json' },
    { type: 'prefix', path: '/css' },
    { type: 'prefix', path: '/js' },
    { type: 'prefix', path: '/images' },
    { type: 'prefix', path: '/assets' },
    { type: 'prefix', path: '/landing' }
];

const PRIVATE_RUNTIME_PATH_PREFIXES = ['/uploads'];
const LEGACY_GAME_NAVIGATION_PATH = /^\/(?:game|quiz|room|shop)(?:\.html)?\/?$/i;
const RETIRED_COPILOT_PATH = /^\/(?:copilot(?:\.html)?\/?|js\/copilot-page\.js|css\/copilot\.css)$/i;

function matchesPathPolicy(pathname, policies) {
    return policies.some((policy) => {
        if (policy.type === 'exact') return pathname === policy.path;
        if (policy.type === 'prefix') return pathname === policy.path || pathname.startsWith(`${policy.path}/`);
        return false;
    });
}

function requestHasAuthorization(request) {
    return request.headers.has('authorization') || request.headers.has('Authorization');
}

function isSensitiveApiPath(pathname) {
    return SENSITIVE_API_PATH_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function isApiCacheAllowed(request, url = new URL(request.url)) {
    if (request.method !== 'GET') return false;
    if (!url.pathname.startsWith('/api/')) return false;
    if (requestHasAuthorization(request)) return false;
    if (isSensitiveApiPath(url.pathname)) return false;
    return matchesPathPolicy(url.pathname, API_CACHE_ALLOWLIST);
}

function isMutationQueueAllowed(request, url = new URL(request.url)) {
    if (!url.pathname.startsWith('/api/')) return false;
    if (request.method === 'GET') return false;
    if (isSensitiveApiPath(url.pathname)) return false;
    return matchesPathPolicy(url.pathname, MUTATION_QUEUE_ALLOWLIST);
}

function isPrivateRuntimePath(pathname) {
    return PRIVATE_RUNTIME_PATH_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function isStaticRuntimeCacheAllowed(request, url = new URL(request.url)) {
    if (request.method !== 'GET') return false;
    if (requestHasAuthorization(request)) return false;
    if (isPrivateRuntimePath(url.pathname)) return false;
    return matchesPathPolicy(url.pathname, STATIC_RUNTIME_CACHE_ALLOWLIST);
}

function escapeOfflineHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function offlineNavigationResponse(request) {
    const url = new URL(request.url);
    const route = `${url.pathname}${url.search || ''}${url.hash || ''}`;
    const safeRoute = escapeOfflineHtml(route);
    return new Response(`<!doctype html>
<html lang="uk">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Event Genix — offline</title>
    <style>
        :root { color-scheme: light dark; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
        body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f8fafc; color: #0f172a; }
        main { max-width: 520px; margin: 24px; padding: 24px; border: 1px solid rgba(148, 163, 184, 0.35); border-radius: 18px; background: #fff; box-shadow: 0 18px 45px rgba(15, 23, 42, 0.12); }
        h1 { margin: 0 0 12px; font-size: 24px; }
        p { margin: 0 0 14px; line-height: 1.5; }
        .actions { display: flex; flex-wrap: wrap; gap: 10px; }
        button, a { box-sizing: border-box; min-height: 44px; padding: 10px 16px; border: 1px solid #2563eb; border-radius: 10px; font: inherit; font-weight: 700; line-height: 22px; text-decoration: none; cursor: pointer; }
        button { color: #fff; background: #2563eb; }
        a { color: #1d4ed8; }
        [hidden] { display: none; }
        @media (prefers-color-scheme: dark) {
            body { background: #020617; color: #e2e8f0; }
            main { background: #0f172a; border-color: rgba(148, 163, 184, 0.28); }
            a { color: #93c5fd; }
        }
    </style>
</head>
<body data-offline-navigation="true" data-requested-route="${safeRoute}" data-sw-version="${CACHE_NAME}">
    <main role="alert">
        <h1>Немає зв’язку</h1>
        <p>Ця сторінка працює лише з інтернетом. Вона відкриється сама, щойно зв’язок з’явиться.</p>
        <div class="actions">
            <button type="button" onclick="location.reload()">Спробувати ще раз</button>
            <a href="/chat" id="offlineChatLink" hidden>До чату</a>
            <a href="/" id="offlineHomeLink">На головну</a>
        </div>
    </main>
    <script>
        (function () {
            try {
                var key = 'pzp_redirect_diagnostics_v1';
                var maxEntries = 80;
                var maxBytes = 32768;
                var maxAgeMs = 24 * 60 * 60 * 1000;
                var maxRouteSegments = 3;
                var allowedModules = {
                    '': true,
                    'dashboard': true,
                    'sales-funnel': true,
                    'customers': true,
                    'certificates': true,
                    'tasks': true,
                    'profile': true,
                    'staff': true,
                    'hr': true,
                    'reports': true,
                    'analytics': true,
                    'finance': true,
                    'settings': true,
                    'chat': true,
                    'warehouse': true,
                    'designs': true,
                    'programs': true,
                    'bookings': true,
                    'afisha': true,
                    'training': true,
                    'invite': true,
                    'install': true,
                    'sound': true,
                    'omni': true,
                    'timeline': true,
                    'maysternya-doli': true,
                    'kleshnya': true,
                    'guardian-ops': true,
                    'hermes-studio': true,
                    'status': true
                };
                var staticChildren = {
                    certificates: { new: true, batch: true },
                    omni: { accounts: true }
                };
                function safeShort(value, limit) {
                    return String(value || '')
                        .replace(/[^a-zA-Z0-9_.:-]/g, '-')
                        .replace(/-+/g, '-')
                        .replace(/^-|-$/g, '')
                        .slice(0, limit || 80);
                }
                function routeSegment(segment) {
                    try { segment = decodeURIComponent(segment); } catch (_) {}
                    return safeShort(String(segment || '').toLowerCase(), 48);
                }
                function normalizeRoute(value) {
                    var pathname = String(value || location.pathname || '/').split(/[?#]/)[0] || '/';
                    var segments = pathname.split('/').filter(Boolean).map(routeSegment).filter(Boolean);
                    if (!segments.length) return '/';
                    var moduleName = segments[0];
                    if (!allowedModules[moduleName]) return '/:unknown';
                    var output = [moduleName];
                    var allowedChildren = staticChildren[moduleName] || {};
                    for (var index = 1; index < segments.length && output.length < maxRouteSegments; index += 1) {
                        output.push(allowedChildren[segments[index]] ? segments[index] : ':id');
                    }
                    return ('/' + output.join('/')).slice(0, 120);
                }
                function sanitizeSwVersion(value) {
                    var normalized = safeShort(value, 80);
                    return (/^event-genix(?:-api)?-v[a-zA-Z0-9_.:-]+$/).test(normalized) ? normalized : 'unknown';
                }
                function sanitizeEntry(entry, timestamp) {
                    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
                    var event = String(entry.event || '');
                    if (!({
                        'auth-bootstrap': true,
                        'auth-session-failure': true,
                        'auth-refresh': true,
                        'auth-redirect': true,
                        'auth-storage-clear': true,
                        'navigation-click': true,
                        'navigation-transition': true,
                        'shell-lifecycle': true,
                        'sw-offline-navigation': true
                    })[event]) return null;
                    var at = Number(entry.at || 0);
                    if (!Number.isFinite(at) || at <= 0 || at < timestamp - maxAgeMs || at > timestamp + 60000) return null;
                    var result = {
                        event: event,
                        at: at,
                        tabId: (/^tab-[a-z0-9-]{4,44}$/i).test(String(entry.tabId || '')) || entry.tabId === 'sw-offline-page' ? String(entry.tabId) : 'tab-unavailable',
                        buildVersion: safeShort(entry.buildVersion || '', 32),
                        swVersion: sanitizeSwVersion(entry.swVersion || 'unknown'),
                        route: normalizeRoute(entry.route),
                        visibility: ({ visible: true, hidden: true, prerender: true, unloaded: true })[entry.visibility] ? entry.visibility : 'unknown'
                    };
                    if (entry.status >= 100 && entry.status <= 599) result.status = Number(entry.status);
                    if (({ network: true, http: true, 'offline-navigation': true })[entry.reason]) result.reason = entry.reason;
                    if (({ 'offline-navigation': true })[entry.lifecycle]) result.lifecycle = entry.lifecycle;
                    return result;
                }
                var now = Date.now();
                var parsed = JSON.parse(localStorage.getItem(key) || '{}');
                var entries = Array.isArray(parsed.entries)
                    ? parsed.entries.map(function (entry) { return sanitizeEntry(entry, now); }).filter(Boolean)
                    : [];
                entries.push({
                    event: 'sw-offline-navigation',
                    at: now,
                    tabId: sessionStorage.getItem('pzp_redirect_diagnostics_tab_id') || 'sw-offline-page',
                    buildVersion: '',
                    swVersion: '${CACHE_NAME}',
                    route: normalizeRoute(location.pathname),
                    visibility: document.visibilityState || 'unknown',
                    lifecycle: 'offline-navigation',
                    status: 503,
                    reason: 'offline-navigation'
                });
                entries = entries.map(function (entry) { return sanitizeEntry(entry, now); }).filter(Boolean).slice(-maxEntries);
                var payload = JSON.stringify({ schema: 'eventgenix.redirect-diagnostics.v1', entries: entries });
                while (payload.length > maxBytes && entries.length > 0) {
                    entries = entries.slice(1);
                    payload = JSON.stringify({ schema: 'eventgenix.redirect-diagnostics.v1', entries: entries });
                }
                localStorage.setItem(key, payload);
            } catch (_) {}
        })();
        // The Genix Чат app has no CRM home page: its way back is the chat.
        try {
            if (sessionStorage.getItem('crm:chat-app') === '1') {
                document.getElementById('offlineChatLink').hidden = false;
                document.getElementById('offlineHomeLink').hidden = true;
            }
        } catch (_) {}
        window.addEventListener('online', function () {
            setTimeout(function () { location.reload(); }, 100);
        }, { once: true });
    </script>
</body>
</html>`, {
        status: 503,
        statusText: 'Service Unavailable',
        headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store'
        }
    });
}

// ==========================================
// OFFLINE CHAT PAGE
// ==========================================

function isOfflineChatPath(pathname) {
    return OFFLINE_CHAT_PATHS.includes(pathname);
}

/** Has this device used the chat: a copy from an earlier release, or a chat window open now. */
async function usesChatPage() {
    if (await readCache(OFFLINE_CHAT_URL)) return true;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    return windows.some((client) => isOfflineChatPath(new URL(client.url).pathname));
}

/** Same-origin public scripts and styles the page names in its markup. */
function publicPageAssets(html) {
    const urls = new Set();
    for (const [, reference] of html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"/g)) {
        const url = new URL(reference.replace(/&amp;/g, '&'), self.location.origin);
        if (url.origin === self.location.origin && /\.(?:js|css)$/.test(url.pathname)
            && isStaticRuntimeCacheAllowed(new Request(url.toString()), url)) urls.add(url.toString());
    }
    return [...urls];
}

/** Puts this release's chat page and its files into this release's cache. The page goes last. */
async function storeOfflineChat() {
    const response = await fetch(freshShellRequest(OFFLINE_CHAT_URL));
    if (!response.ok || response.redirected) return;
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(publicPageAssets(await response.clone().text()).map((url) => cache.add(url)));
    await cache.put(OFFLINE_CHAT_URL, response);
}

/** A new release drops the old cache, so the chat is stored again. Never holds back the update. */
async function refreshOfflineChat() {
    let timer;
    try {
        if (!await usesChatPage()) return;
        const timeout = new Promise((resolve) => { timer = setTimeout(resolve, OFFLINE_CHAT_REFRESH_TIMEOUT_MS); });
        await Promise.race([storeOfflineChat(), timeout]);
    } catch (err) {
        console.warn('[SW] Offline chat page was not stored:', err);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

// ==========================================
// INSTALL — Pre-cache App Shell
// ==========================================

self.addEventListener('install', (event) => {
    console.log('[SW] Installing, cache:', CACHE_NAME);
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => {
                console.log('[SW] Caching App Shell assets');
                // Use addAll but don't fail install if some optional assets are missing
                return cache.addAll(APP_SHELL.map(freshShellRequest)).catch((err) => {
                    console.warn('[SW] Some App Shell assets failed to cache, trying individually:', err);
                    // Fallback: try each asset individually, skip failures
                    return Promise.allSettled(
                        APP_SHELL.map((url) => cache.add(freshShellRequest(url)).catch(() => {
                            console.warn('[SW] Failed to cache:', url);
                        }))
                    );
                });
            })
            .then(refreshOfflineChat)
            .then(() => self.skipWaiting())
    );
});

// ==========================================
// ACTIVATE — Clean old caches
// ==========================================

self.addEventListener('activate', (event) => {
    console.log('[SW] Activating, cleaning old caches');
    event.waitUntil(
        caches.keys()
            .then((cacheNames) => {
                return Promise.all(
                    cacheNames
                        .filter((name) => name !== CACHE_NAME && name !== API_CACHE_NAME && name !== CHAT_APP_CACHE_NAME && name !== CHAT_SHARE_CACHE_NAME)
                        .map((name) => {
                            console.log('[SW] Deleting old cache:', name);
                            return caches.delete(name);
                        })
                );
            })
            .then(() => clearOfflineMutationQueue())
            .then(() => self.clients.claim())
    );
});

self.addEventListener('message', (event) => {
    if (event?.data?.type !== 'redirect-diagnostics:get-version') return;
    try {
        event.ports?.[0]?.postMessage?.({
            type: 'redirect-diagnostics:version',
            swVersion: CACHE_NAME
        });
    } catch (err) {}
});

// ==========================================
// FETCH — Route to appropriate strategy
// ==========================================

self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);

    // Only handle same-origin requests
    if (url.origin !== self.location.origin) {
        return;
    }

    if (url.pathname === CHAT_SHARE_PATH && event.request.method === 'POST') {
        event.respondWith(receiveChatShare(event.request));
        return;
    }

    const isApiRequest = url.pathname.startsWith('/api/');
    const method = event.request.method;

    let pathname = url.pathname;
    try { pathname = decodeURIComponent(pathname); } catch {}
    if (RETIRED_COPILOT_PATH.test(pathname)) {
        event.respondWith(networkOnlyAsset(event.request));
        return;
    }

    // --- Mutations (POST/PUT/DELETE/PATCH to /api/*) ---
    if (isApiRequest && method !== 'GET') {
        // Files go straight to the network: on iPhone a multipart body forwarded from
        // here reached the server empty ("Unexpected end of form").
        if (/^multipart\/form-data/i.test(event.request.headers.get('content-type') || '')) return;
        event.respondWith(handleMutation(event.request));
        return;
    }

    // --- API GET requests ---
    if (isApiRequest && method === 'GET') {
        if (isApiCacheAllowed(event.request, url)) {
            event.respondWith(networkFirstWithCache(event.request));
        } else {
            event.respondWith(networkOnly(event.request));
        }
        return;
    }

    // --- Page navigations — network-first (never serve stale redirects from cache) ---
    if (event.request.mode === 'navigate') {
        event.respondWith(networkFirstPage(event.request));
        return;
    }

    // --- Static assets (App Shell) — cache-first ---
    if (isStaticRuntimeCacheAllowed(event.request, url)) {
        event.respondWith(cacheFirstWithNetwork(event.request));
    } else {
        event.respondWith(networkOnlyAsset(event.request));
    }
});

// ==========================================
// SHARED TO THE CHAT (chat-manifest.json share_target)
// ==========================================
// Android posts what the person shared to CHAT_SHARE_PATH. It waits on this device under its own
// cache name (not cleared by a release or by the sign-in screen) until js/chat-share-target.js has the
// chosen chat; that script removes it after sending or cancelling, js/auth.js on sign-out.
// Nothing is sent from here.

const CHAT_SHARE_CACHE_NAME = 'genix-chat-share';
const CHAT_SHARE_PATH = '/chat-share';
const CHAT_SHARE_ENTRY_PATH = '/__chat-share/';
const CHAT_SHARE_MAX_FILE_BYTES = 10 * 1024 * 1024;

async function receiveChatShare(request) {
    // The id starts with its time, so leftovers can be told by age.
    const prefix = `${CHAT_SHARE_ENTRY_PATH}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}/`;
    let cache;
    try {
        const form = await request.formData();
        const files = form.getAll('files').filter((file) => typeof file !== 'string' && (file.name || file.size));
        const text = (name) => String(form.get(name) || '').trim();
        const shared = {
            title: text('title'), text: text('text'), url: text('url'),
            files: files.map((file) => ({ name: file.name, type: file.type, size: file.size }))
        };
        if (files.length || shared.title || shared.text || shared.url) {
            cache = await caches.open(CHAT_SHARE_CACHE_NAME);
            // The account signed in now (js/auth.js bindSharedChatFiles); nobody else will be shown this.
            const account = await cache.match(`${CHAT_SHARE_ENTRY_PATH}account`);
            if (account) shared.owner = (await account.json()).id;
            // A file the chat cannot take is only named, never copied.
            await Promise.all(files.map((file, index) => (file.size > 0 && file.size <= CHAT_SHARE_MAX_FILE_BYTES
                ? cache.put(prefix + index, new Response(file)) : null)));
            // Last: a share without this entry is incomplete and is never shown.
            await cache.put(`${prefix}meta`, new Response(JSON.stringify(shared)));
        }
        return Response.redirect('/chat?source=chat-app', 303);
    } catch (err) {
        console.warn('[SW] Shared files were not accepted:', err);
        try {
            const partial = (await cache.keys()).filter((entry) => new URL(entry.url).pathname.startsWith(prefix));
            await Promise.all(partial.map((entry) => cache.delete(entry)));
        } catch (_) { /* js/chat-share-target.js removes leftovers by age */ }
        return Response.redirect('/chat?source=chat-app&share=failed', 303);
    }
}

// ==========================================
// STRATEGIES
// ==========================================

// Cache storage can be blocked or full. It is only a helper: its errors must never replace
// an answer the network can give.
async function readCache(request, cacheName) {
    try {
        const source = cacheName ? await caches.open(cacheName) : caches;
        return await source.match(request);
    } catch (err) {
        console.warn('[SW] Cache read failed:', err);
        return undefined;
    }
}

async function writeCache(cacheName, request, response) {
    try {
        const cache = await caches.open(cacheName);
        cache.put(request, response).catch((err) => console.warn('[SW] Cache write failed:', err));
    } catch (err) {
        console.warn('[SW] Cache write failed:', err);
    }
}

/**
 * Cache-first strategy for static assets.
 * Serve from cache if available, fall back to network.
 */
async function cacheFirstWithNetwork(request) {
    const url = new URL(request.url);
    // The installer stores shell styles without a query in this release's cache.
    // Never alias another version or combine URLs with additional parameters.
    if (url.origin === self.location.origin && url.pathname.endsWith('.css')
        && APP_SHELL.includes(url.pathname)
        && url.search === '?v=' + CACHE_NAME.slice(RUNTIME_CACHE_PREFIX.length)) {
        const style = await readCache(url.pathname, CACHE_NAME);
        if (style) return style;
    }
    const cachedResponse = await readCache(request);
    if (cachedResponse) {
        return cachedResponse;
    }

    try {
        const networkResponse = await fetch(request);
        if (networkResponse.ok) {
            await writeCache(CACHE_NAME, request, networkResponse.clone());
        }
        return networkResponse;
    } catch (err) {
        // If both cache and network fail, return offline fallback for navigation
        if (request.mode === 'navigate') {
            const fallback = await readCache(OFFLINE_FALLBACK_URL);
            if (fallback) return fallback;
        }
        return new Response('Offline', { status: 503, statusText: 'Service Unavailable' });
    }
}

/**
 * Network-only strategy for sensitive API requests.
 * Do not fall back to Cache Storage for private CRM data.
 */
async function networkOnly(request) {
    try {
        return await fetch(request);
    } catch (err) {
        return new Response(
            JSON.stringify({ error: 'Offline', offline: true, cached: false }),
            {
                status: 503,
                headers: {
                    'Content-Type': 'application/json',
                    'Cache-Control': 'no-store'
                }
            }
        );
    }
}

async function networkOnlyAsset(request) {
    try {
        return await fetch(request);
    } catch (err) {
        return new Response('Offline', {
            status: 503,
            statusText: 'Service Unavailable',
            headers: { 'Cache-Control': 'no-store' }
        });
    }
}

/**
 * Network-first strategy for navigations.
 * Cache shell pages separately from API data and fall back to the shell only.
 */
async function networkFirstPage(request) {
    try {
        const networkResponse = await fetch(request);
        if (networkResponse.ok) {
            const pathname = new URL(request.url).pathname;
            if (pathname === '/' || pathname === OFFLINE_FALLBACK_URL) {
                const cacheKey = new Request(new URL(OFFLINE_FALLBACK_URL, self.location.origin).toString());
                await writeCache(CACHE_NAME, cacheKey, networkResponse.clone());
            } else if (isOfflineChatPath(pathname) && !networkResponse.redirected) {
                await writeCache(CACHE_NAME, OFFLINE_CHAT_URL, networkResponse.clone());
            }
        }
        return networkResponse;
    } catch (err) {
        const pathname = new URL(request.url).pathname;
        let navigationPath = pathname;
        try { navigationPath = decodeURIComponent(pathname); } catch {}
        if (LEGACY_GAME_NAVIGATION_PATH.test(navigationPath)) return offlineNavigationResponse(request);

        const cachedResponse = await readCache(request);
        if (cachedResponse) return cachedResponse;

        if (pathname === '/' || pathname === OFFLINE_FALLBACK_URL) {
            const shell = await readCache(OFFLINE_FALLBACK_URL);
            if (shell) return shell;
        }
        if (isOfflineChatPath(pathname)) {
            const chatPage = await readCache(OFFLINE_CHAT_URL, CACHE_NAME);
            if (chatPage) return chatPage;
        }

        return offlineNavigationResponse(request);
    }
}

/**
 * Network-first strategy for allowlisted public API GET requests.
 * Try network, cache successful responses, fall back to cache on failure.
 */
async function networkFirstWithCache(request) {
    try {
        const networkResponse = await fetch(request);
        if (networkResponse.ok) {
            await writeCache(API_CACHE_NAME, request, networkResponse.clone());
        }
        return networkResponse;
    } catch (err) {
        // Network failed — try cache
        const cachedResponse = await readCache(request);
        if (cachedResponse) {
            console.log('[SW] Serving cached API response for:', request.url);
            return cachedResponse;
        }
        // No cache either — return error response
        return new Response(
            JSON.stringify({ error: 'Offline', offline: true }),
            {
                status: 503,
                headers: { 'Content-Type': 'application/json' }
            }
        );
    }
}

/**
 * Handle mutation requests (POST/PUT/DELETE/PATCH).
 * Try network first. If offline, queue to IndexedDB via postMessage to client.
 */
async function handleMutation(request) {
    try {
        const response = await fetch(request.clone());
        return response;
    } catch (err) {
        if (!isMutationQueueAllowed(request)) {
            return new Response(
                JSON.stringify({
                    success: false,
                    offline: true,
                    queued: false,
                    error: 'Офлайн-черга вимкнена для цього запиту. Підключіться до інтернету і повторіть дію.'
                }),
                {
                    status: 503,
                    headers: {
                        'Content-Type': 'application/json',
                        'Cache-Control': 'no-store'
                    }
                }
            );
        }

        // Network failed — queue the mutation for later sync
        console.log('[SW] Mutation failed (offline), queuing:', request.method, request.url);

        try {
            // Read the request body before it's consumed
            const body = await request.clone().text();
            const headers = {};
            for (const [key, value] of request.headers.entries()) {
                if (key === 'authorization' || key === 'content-type') {
                    headers[key] = value;
                }
            }

            // Notify all clients to queue this mutation
            const clients = await self.clients.matchAll({ type: 'window' });
            const mutationData = {
                type: 'QUEUE_MUTATION',
                mutation: {
                    method: request.method,
                    url: new URL(request.url).pathname + new URL(request.url).search,
                    body: body || null,
                    headers: headers
                }
            };

            for (const client of clients) {
                client.postMessage(mutationData);
            }
        } catch (queueErr) {
            console.error('[SW] Failed to queue mutation:', queueErr);
        }

        // Return an offline-aware response
        return new Response(
            JSON.stringify({
                success: false,
                offline: true,
                error: 'Збережено в черзі. Буде відправлено при підключенні.'
            }),
            {
                status: 503,
                headers: { 'Content-Type': 'application/json' }
            }
        );
    }
}

// ==========================================
// BACKGROUND SYNC (where supported)
// ==========================================

self.addEventListener('sync', (event) => {
    if (event.tag === 'pzp-offline-sync') {
        console.log('[SW] Background sync triggered');
        event.waitUntil(notifyClientsToSync());
    }
});

/**
 * Notify client pages to run their sync logic.
 */
async function notifyClientsToSync() {
    const clients = await self.clients.matchAll({ type: 'window' });
    for (const client of clients) {
        client.postMessage({ type: 'SYNC_PENDING' });
    }
}

async function clearOfflineMutationQueue() {
    if (typeof indexedDB === 'undefined') return;

    await new Promise((resolve) => {
        const request = indexedDB.deleteDatabase(OFFLINE_DB_NAME);
        request.onsuccess = () => resolve();
        request.onerror = () => resolve();
        request.onblocked = () => resolve();
    });
}

async function clearPrivateCaches() {
    const cacheNames = await caches.keys();
    await Promise.all(
        cacheNames
            .filter((name) => name.startsWith(API_CACHE_PREFIX) || name.startsWith(RUNTIME_CACHE_PREFIX))
            .map((name) => {
                console.log('[SW] Clearing authenticated runtime cache:', name);
                return caches.delete(name);
            })
    );
    await clearOfflineMutationQueue();

    try {
        const cache = await caches.open(CACHE_NAME);
        await cache.addAll(APP_SHELL.map(freshShellRequest));
    } catch (err) {
        console.warn('[SW] Public shell could not be restored after private cleanup:', err);
    }
}

// ==========================================
// MESSAGE HANDLING
// ==========================================

// ==========================================
// PUSH NOTIFICATIONS (chat messages and task assignments)
// ==========================================
// Payloads carry routing ids and the lines this person allows on a lock screen (services/chatPush.js).
// A tap never trusts a URL from the payload: the target is rebuilt from ids,
// and the page re-checks access (chat list) or task state before showing it.

const PUSH_ICON = '/images/favicon-192.png?v=brand-07';
// Only our own photo files: a push must not make the phone call an outside address.
const PUSH_AVATAR_PATH = /^\/uploads\/profile-avatars\/[\w-][\w.-]{0,200}$/;
const PUSH_BADGE = '/images/brand/event-genix-notification-badge.png';

function pushPositiveId(value) {
    const raw = String(value ?? '');
    return /^[1-9]\d{0,15}$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
}

function pushNotificationContent(data) {
    const payload = data && typeof data === 'object' ? data : {};
    const kind = payload.kind === 'task' ? 'task' : 'chat';
    const id = kind === 'task' ? pushPositiveId(payload.taskId) : pushPositiveId(payload.channelId);
    // Payloads without a version come from a pre-privacy server and may hold message text: show nothing of them.
    const trusted = payload.v === 1;
    const title = trusted && payload.title ? String(payload.title) : (kind === 'task' ? 'Нова задача' : 'Нове повідомлення');
    const body = trusted && payload.body ? String(payload.body) : '';
    const routing = { kind, channelId: kind === 'chat' ? id : null, taskId: kind === 'task' ? id : null };
    if (kind === 'task' && /^[a-z][a-z0-9_]{0,63}$/.test(payload.businessContext || '')) {
        routing.businessContext = payload.businessContext;
    }
    return {
        title,
        options: {
            body,
            icon: trusted && PUSH_AVATAR_PATH.test(payload.icon || '') ? payload.icon : PUSH_ICON,
            badge: PUSH_BADGE,
            // The self-check has its own tag, so a test never replaces a chat notification.
            // A mention stays beside the chat's ordinary notification instead of being replaced by it.
            tag: payload.kind === 'test' ? 'push-test'
                : (id ? `${kind === 'chat' && payload.mention === true ? 'mention' : kind}-${id}` : kind),
            renotify: true,
            vibrate: [100, 50, 100, 50, 200],
            data: routing,
            // «Без звуку»: the sender chose that this one only shows up.
            ...(trusted && payload.silent === true ? { silent: true } : {})
        }
    };
}

function pushClickTarget(data) {
    const d = data && typeof data === 'object' ? data : {};
    if (d.kind === 'task') {
        const taskId = pushPositiveId(d.taskId);
        const query = new URLSearchParams({ tab: 'myday' });
        if (taskId) query.set('pushTask', String(taskId));
        if (/^[a-z][a-z0-9_]{0,63}$/.test(d.businessContext || '')) query.set('businessContext', d.businessContext);
        return { kind: 'task', taskId, businessContext: query.get('businessContext'), url: `/profile?${query}` };
    }
    const channelId = pushPositiveId(d.channelId);
    return { kind: 'chat', channelId, url: channelId ? `/chat.html?channelId=${channelId}` : '/chat.html' };
}

// ---------- which window is the chat app ----------
// The chat app and the full CRM share one origin and one scope, so a window url does not tell
// them apart. js/chat-app-mode.js announces its window on every page load (the id changes with
// each document) and the ids are kept in Cache Storage, because the browser stops this worker
// between a page load and a tap.

const CHAT_APP_SEEN_PATH = '/__chat-app/seen';
const CHAT_APP_WINDOW_PATH = '/__chat-app/window/';
const CHAT_APP_SEEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

async function rememberChatAppWindow(clientId) {
    if (!clientId) return;
    const cache = await caches.open(CHAT_APP_CACHE_NAME);
    // One entry per window: two windows announcing together cannot overwrite each other.
    await Promise.all([
        cache.put(CHAT_APP_WINDOW_PATH + encodeURIComponent(clientId), new Response('1')),
        cache.put(CHAT_APP_SEEN_PATH, new Response(String(Date.now())))
    ]);
    const open = new Set((await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).map((client) => client.id));
    open.add(clientId);
    const entries = await cache.keys();
    await Promise.all(entries.map((entry) => {
        const { pathname } = new URL(entry.url);
        if (!pathname.startsWith(CHAT_APP_WINDOW_PATH)) return null;
        return open.has(decodeURIComponent(pathname.slice(CHAT_APP_WINDOW_PATH.length))) ? null : cache.delete(entry);
    }));
}

/** The open chat app windows, and whether this device has used the chat app lately. */
async function readChatAppState(windows) {
    try {
        const cache = await caches.open(CHAT_APP_CACHE_NAME);
        const known = await Promise.all(windows.map((client) =>
            cache.match(CHAT_APP_WINDOW_PATH + encodeURIComponent(client.id))));
        const seen = await cache.match(CHAT_APP_SEEN_PATH);
        const seenAt = seen ? Number(await seen.text()) : 0;
        return {
            windows: windows.filter((client, index) => Boolean(known[index])),
            installed: seenAt > 0 && Date.now() - seenAt < CHAT_APP_SEEN_TTL_MS
        };
    } catch (e) {
        // Storage blocked: the tap still opens its target, only without preferring the chat app.
        return { windows: [], installed: false };
    }
}

function windowPagePath(client, origin) {
    try {
        const url = new URL(client.url);
        if (url.origin !== origin) return null;
        return url.pathname.replace(/\.html$/, '').replace(/\/$/, '');
    } catch (e) {
        return null;
    }
}

/**
 * Where a tap goes. A window is only ever told about the target (it keeps its drafts and
 * decides itself); no window is navigated from here, so the CRM never loses its page.
 * Returns { client } or { url }.
 */
function planPushClick({ target, windows, chatApp, origin }) {
    const page = target.kind === 'chat' ? '/chat' : '/profile';
    const onPage = (client) => windowPagePath(client, origin) === page;
    const appWindow = chatApp.windows.find(onPage) || chatApp.windows[0];
    if (appWindow) return { client: appWindow };
    // Only the CRM is used on this device: its own chat page shows the conversation in place.
    if (target.kind === 'chat' && !chatApp.installed) {
        const crmChat = windows.find(onPage);
        if (crmChat) return { client: crmChat };
    }
    return { url: pushOpenUrl(target, chatApp.installed) };
}

// The marker from chat-manifest.json start_url turns the new window into the chat app. It is added
// only where the app is in use: a CRM-only device would otherwise lose its CRM menu.
function pushOpenUrl(target, chatAppInstalled) {
    if (!chatAppInstalled) return target.url;
    return `${target.url}${target.url.includes('?') ? '&' : '?'}source=chat-app`;
}

// A visible login screen or disconnected window cannot provide the chat sound.
// Ask live clients before silencing the system notification. Older clients time out.
function handlesChatSound(client) {
    return new Promise((resolve) => {
        if (typeof MessageChannel !== 'function') return resolve(false);
        const { port1, port2 } = new MessageChannel();
        const finish = (ok) => {
            clearTimeout(timer);
            port1.close();
            resolve(ok);
        };
        const timer = setTimeout(() => finish(false), 350);
        port1.onmessage = (event) => finish(event.data === true);
        try { client.postMessage({ type: 'crm:chat-sound-ready' }, [port2]); }
        catch (_) { finish(false); }
    });
}

self.addEventListener('push', (event) => {
    let data = {};
    if (event.data) {
        try {
            data = event.data.json();
        } catch (e) {
            data = {};
        }
    }
    // iPhone requires every push to show a notification; relevance is checked on tap.
    const { title, options } = pushNotificationContent(data);
    event.waitUntil((async () => {
        // The CRM tab plays its own sound for a live event; keep the system push quiet on this device then.
        let visible = false;
        try {
            const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
            const foreground = windows.filter((client) => client.visibilityState === 'visible');
            visible = options.data.kind === 'chat'
                ? (await Promise.all(foreground.map(handlesChatSound))).some(Boolean)
                : foreground.length > 0;
        } catch (e) {
            visible = false;
        }
        const shown = visible ? Object.assign({}, options, { silent: true }) : options;
        // Browsers reject silent notifications that also request vibration.
        if (shown.silent) delete shown.vibrate;
        return self.registration.showNotification(title, shown);
    })());
});

// Clicks can finish out of order while a sleeping window comes to the foreground.
let latestChatTap = null;
// Identity and sequence determine precedence. Wall time only bounds delivery.
const CHAT_TAP_TTL = 15000;
let lastChatOrder = 0;
let pendingChatTap = null;
const chatReceivers = new Map();

// A browser may stop the worker while the chat windows stay open. Keep only
// their opaque receiver ids and a sequence number in the existing window cache.
// Never persist a target, notification payload, user or session credential.
const CHAT_ROUTING_PATH = '/__chat-app/routing';
let chatRoutingQueue = Promise.resolve();
let routingLoaded = false;
const restoredChatClients = new Set();

// Cache contents can lag behind the live document after a worker stop. Ask
// only that exact document, once per restored binding. An opaque id rotated
// during this worker's lifetime is never eligible to take over an older tap.
async function reconcileChatWindow(client, tap, order, expires) {
    if (!client || !restoredChatClients.has(client.id) || !chatReceivers.has(client.id) ||
        windowPagePath(client, self.location.origin) !== '/chat' ||
        typeof MessageChannel !== 'function' || typeof performance === 'undefined' ||
        !Number.isFinite(performance.timeOrigin)) return;
    const expected = tap.receivers.get(client.id);
    if (!expected || expected !== chatReceivers.get(client.id)) return;
    // Focus wakes a background window. Wait outside the storage queue and
    // spend only the remaining original lifetime, with no shorter retry timer.
    const live = await new Promise(resolve => {
        const { port1, port2 } = new MessageChannel();
        const finish = value => {
            tap.check = null;
            clearTimeout(timer);
            port1.close();
            resolve(value);
        };
        const timer = setTimeout(() => finish(null), Math.max(0, expires - Date.now()));
        tap.check = { id: client.id, expected, cancel: () => finish(null) };
        port1.onmessage = event => finish(event.data);
        port1.onmessageerror = () => finish(null);
        try {
            client.postMessage({ type: 'crm:verify-chat-window', started: performance.timeOrigin }, [port2]);
        } catch (_) { port2.close(); finish(null); }
    });
    if (!live || typeof live.receiver !== 'string' || !/^[0-9a-f-]{36}$/.test(live.receiver) ||
        !Number.isSafeInteger(live.consumed) || live.consumed < 0 || live.consumed >= order) return;
    // Compare-and-set after any intervening receipts. The reserved order and
    // original expiry never change, including when a later tap wins this race.
    await queueChatRouting(() => {
        if (tap !== latestChatTap || Date.now() >= expires || !restoredChatClients.has(client.id) ||
            chatReceivers.get(client.id) !== expected ||
            [...chatReceivers].some(([id, receiver]) => id !== client.id && receiver === live.receiver)) return;
        chatReceivers.set(client.id, live.receiver);
        tap.receivers.set(client.id, live.receiver);
        restoredChatClients.delete(client.id);
    }, true);
}

function queueChatRouting(operation, write) {
    // Reserve a place synchronously in event order, even on a cold worker.
    // Do not wait for focus, rendering or an acknowledgment inside this queue.
    const result = chatRoutingQueue.then(async () => {
        const cache = await caches.open(CHAT_APP_CACHE_NAME);
        if (!routingLoaded) {
            const entry = await cache.match(CHAT_ROUTING_PATH);
            if (entry) {
                const state = await entry.json();
                if (!Number.isSafeInteger(state.order) || state.order < 0 ||
                    !Array.isArray(state.windows) || state.windows.length > 64 ||
                    !state.windows.every(pair => Array.isArray(pair) && pair.length === 2 &&
                        typeof pair[0] === 'string' && typeof pair[1] === 'string' &&
                        /^[0-9a-f-]{36}$/.test(pair[1]))) throw new Error('Invalid chat window state');
                lastChatOrder = state.order;
                for (const [id, receiver] of state.windows) {
                    chatReceivers.set(id, receiver);
                    restoredChatClients.add(id);
                }
            }
            routingLoaded = true;
        }
        const value = operation();
        if (write) {
            const state = { order: lastChatOrder, windows: [...chatReceivers] };
            await cache.put(CHAT_ROUTING_PATH, new Response(JSON.stringify(state)));
        }
        return value;
    });
    chatRoutingQueue = result.catch(() => {
        console.warn('[SW] Chat window state unavailable');
    });
    return result;
}

// Keep one in-flight click alive across a document reload, never write conversation
// data to a cache. Only the same verified tab can take over an unacknowledged click.
function finishChatTap() {
    const pending = pendingChatTap;
    pendingChatTap = null;
    if (pending) pending.finish();
}

function deliverChatTap(client, target, order, receiver, expires) {
    if (!receiver) return client.postMessage({ type: 'crm:push-open', target });
    const delivery = { receiver, order, expires };
    const message = { type: 'crm:push-open', target, delivery };
    let finish;
    const handled = new Promise(resolve => { finish = resolve; });
    const timer = setTimeout(() => {
        if (pendingChatTap?.message === message) finishChatTap();
    }, Math.max(0, expires - Date.now()));
    pendingChatTap = { clientId: client.id, message, finish() { clearTimeout(timer); finish(); } };
    try { client.postMessage(message); }
    catch (err) { finishChatTap(); throw err; }
    return handled;
}

function receiveChatReceipt(client, data) {
    if (!client?.id || windowPagePath(client, self.location.origin) !== '/chat') return;
    const { receiver, order, type } = data;
    if (typeof receiver !== 'string' || !/^[0-9a-f-]{36}$/.test(receiver)) return;
    const pending = pendingChatTap;
    const check = latestChatTap?.check;
    if (type === 'crm:chat-push-ready') {
        if (check && (check.id === client.id || check.expected === receiver)) check.cancel();
        restoredChatClients.delete(client.id);
        // Only the first verified enrollment of this document can fill a gap
        // in the click snapshot. Freeze it before focus returns, even if a
        // subsequent manual choice or session change rotates the receiver.
        const reserved = latestChatTap?.receivers;
        // This per-click snapshot is transient. Never evict a reservation to
        // make room for a newly opened window when the durable cache is full.
        if (reserved && !reserved.has(client.id)) {
            reserved.set(client.id, data.initial === true && !chatReceivers.has(client.id) ? receiver : null);
        }
        // A manual choice rotates the tab receiver even if the click has not
        // reached the page. Never retarget an outstanding click to that new id.
        if (pending?.clientId === client.id && pending.message.delivery.receiver !== receiver) finishChatTap();
        if (Number.isSafeInteger(data.consumed) && data.consumed > lastChatOrder && data.consumed < Number.MAX_SAFE_INTEGER) {
            lastChatOrder = data.consumed;
        }
        const previous = [...chatReceivers].find(([, value]) => value === receiver);
        if (previous) chatReceivers.delete(previous[0]);
        chatReceivers.set(client.id, receiver);
        if (chatReceivers.size > 64) chatReceivers.delete(chatReceivers.keys().next().value);
        if (!pending || pending.clientId === client.id || pending.message.delivery.receiver !== receiver) return;
        if (pending.message.delivery.expires <= Date.now()) return finishChatTap();
        pending.clientId = client.id;
        client.postMessage(pending.message);
        return;
    }
    if (chatReceivers.get(client.id) !== receiver) return;
    if (type === 'crm:chat-push-leave') {
        if (check?.id === client.id) check.cancel();
        restoredChatClients.delete(client.id);
        chatReceivers.delete(client.id);
    }
    if (!pending || pending.clientId !== client.id || pending.message.delivery.receiver !== receiver) return;
    if (type === 'crm:chat-push-leave' || (order === pending.message.delivery.order &&
        (type === 'crm:chat-push-cancel' || (type === 'crm:chat-push-opened' &&
        data.channelId === pending.message.target.channelId)))) finishChatTap();
}

self.addEventListener('notificationclick', (event) => {
    event.notification.close();

    const target = pushClickTarget(event.notification.data);
    const chatTap = target.kind === 'chat' && target.channelId !== null;
    const expires = Date.now() + CHAT_TAP_TTL;
    const tap = chatTap ? { receivers: null } : null;
    const reservation = chatTap && queueChatRouting(() => {
        if (lastChatOrder >= Number.MAX_SAFE_INTEGER) throw new Error('Chat order exhausted');
        tap.receivers = new Map(chatReceivers);
        return ++lastChatOrder;
    }, true);
    let order;
    if (chatTap) {
        finishChatTap();
        latestChatTap?.check?.cancel();
        latestChatTap = tap;
    }
    const superseded = () => chatTap && (latestChatTap !== tap || Date.now() >= expires);
    // A WindowClient returned by an earlier enumeration can already be
    // gone when focus resolves. Never post to a retired document or treat
    // that as permission to open an unscoped copy of its target.
    async function stillOpen(client) {
        if (!chatTap) return true;
        if (self.clients.get) return Boolean(await self.clients.get(client.id));
        const live = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        return live.some(c => c.id === client.id);
    }
    // If focus outlives the document, only its registered successor can take over.
    // A manual choice or a new session has a different id, even on the same tab.
    async function handoff(receiver) {
        if (!receiver || superseded()) return;
        const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        const next = windows.find(client => chatReceivers.get(client.id) === receiver);
        if (!next || superseded()) return;
        try { await next.focus(); } catch (_) { return; }
        if (!await stillOpen(next)) return;
        await chatRoutingQueue;
        if (superseded() || chatReceivers.get(next.id) !== receiver) return;
        return deliverChatTap(next, target, order, receiver, expires);
    }
    // Capture the destination document in the click turn, before waiting for
    // routing storage. A later document may announce an initial receiver of
    // its own, but it must never become the origin of this click.
    const destination = self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async clients => {
        const windows = [...clients];
        const chatApp = await readChatAppState(windows);
        const plan = planPushClick({ target, windows, chatApp, origin: self.location.origin });
        return { ...plan, installed: chatApp.installed };
    });
    event.waitUntil((async () => {
        let plan;
        if (chatTap) {
            // Do not hold the serial queue across focus or an acknowledgment.
            try { [order, plan] = await Promise.all([reservation, destination]); } catch (_) { return; }
            if (superseded()) return;
        } else {
            plan = await destination;
        }
        if (plan.client) {
            const receiver = () => tap?.receivers.get(plan.client.id);
            const replaced = () => chatTap && receiver() !== chatReceivers.get(plan.client.id);
            if (chatTap) {
                // Include rotations and leaves queued while the reservation was
                // being written. A reload may inherit only that same receiver.
                const live = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
                await chatRoutingQueue;
                if (superseded()) return;
                if (replaced() || !live.some(c => c.id === plan.client.id)) return handoff(receiver());
            }
            try {
                // Focus first: a window that cannot come forward must not switch conversation unseen.
                await plan.client.focus();
                if (!await stillOpen(plan.client)) return handoff(receiver());
                if (chatTap) await chatRoutingQueue;
                if (superseded()) return;
                if (replaced()) return handoff(receiver());
                if (chatTap && restoredChatClients.has(plan.client.id)) {
                    try { await reconcileChatWindow(plan.client, tap, order, expires); }
                    catch (_) { return; }
                    if (superseded()) return;
                    const live = await stillOpen(plan.client);
                    await chatRoutingQueue;
                    if (superseded()) return;
                    if (!live || replaced()) return handoff(receiver());
                }
                if (chatTap) return deliverChatTap(plan.client, target, order, receiver(), expires);
                plan.client.postMessage({ type: 'crm:push-open', target });
                return undefined;
            } catch (e) {
                if (chatTap) await chatRoutingQueue;
                if (superseded()) return;
                if (replaced()) return handoff(receiver());
                if (!await stillOpen(plan.client)) return handoff(receiver());
                if (superseded()) return;
                if (replaced()) return handoff(receiver());
                return self.clients.openWindow(pushOpenUrl(target, plan.installed));
            }
        }
        return self.clients.openWindow(plan.url);
    })().finally(() => {
        if (latestChatTap === tap) latestChatTap = null;
    }));
});

// ==========================================
// MESSAGE HANDLING
// ==========================================

self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
        self.skipWaiting();
    }

    if (event.data && event.data.type === 'crm:chat-app-window' && event.source) {
        event.waitUntil(rememberChatAppWindow(event.source.id).catch(() => {}));
    }

    if (typeof event.data?.type === 'string' && event.data.type.startsWith('crm:chat-push-')) {
        const { source, data } = event;
        const changesWindow = data.type === 'crm:chat-push-ready' || data.type === 'crm:chat-push-leave';
        event.waitUntil(queueChatRouting(() => receiveChatReceipt(source, data), changesWindow));
    }

    if (event.data && event.data.type === 'CLEAR_PRIVATE_CACHES') {
        latestChatTap?.check?.cancel();
        latestChatTap = null;
        finishChatTap();
        const clearRouting = chatRoutingQueue.then(async () => {
            chatReceivers.clear();
            restoredChatClients.clear();
            routingLoaded = true;
            const cache = await caches.open(CHAT_APP_CACHE_NAME);
            await cache.delete(CHAT_ROUTING_PATH);
        });
        chatRoutingQueue = clearRouting.catch(() => console.warn('[SW] Chat window cleanup failed'));
        const clearPromise = Promise.all([clearRouting, clearPrivateCaches()]);
        if (event.waitUntil) event.waitUntil(clearPromise);
    }

    // Allow client to request cache invalidation for a specific API path
    if (event.data && event.data.type === 'INVALIDATE_CACHE') {
        const path = event.data.path;
        if (path) {
            const invalidated = caches.open(API_CACHE_NAME)
                .then((cache) => cache.delete(new Request(self.location.origin + path)))
                .then(() => console.log('[SW] Cache invalidated for:', path))
                .catch((err) => console.warn('[SW] Cache invalidation failed:', err));
            if (event.waitUntil) event.waitUntil(invalidated);
        }
    }
});
