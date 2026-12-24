const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
    API_CACHE_ALLOWLIST,
    APP_SHELL_POLICY,
    MUTATION_QUEUE_ALLOWLIST,
    PRIVATE_RUNTIME_PATH_PREFIXES,
    SENSITIVE_API_PATH_PREFIXES,
    SERVICE_WORKER_POLICY,
    STATIC_RUNTIME_CACHE_ALLOWLIST,
    runtimeApiAllowlist,
    runtimeStaticAllowlist
} = require('../config/serviceWorkerPolicy');

const ROOT = path.join(__dirname, '..');
const swSource = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');

function loadPolicy(options = {}) {
    const listeners = {};
    const deletedCaches = [];
    const deletedDatabases = [];
    const appShellAdds = [];
    const shellCacheModes = [];
    const cachePuts = [];
    const cacheDeletes = [];
    const cacheAdds = [];
    const openedCaches = [];
    let skipWaitingCalls = 0;
    let claimCalls = 0;
    const context = {
        console,
        URL,
        Request,
        Response,
        setTimeout,
        clearTimeout,
        fetch: options.fetch || (async () => new Response('{}', { status: 200 })),
        caches: {
            async keys() { return options.cacheKeys || []; },
            async open(name) {
                openedCaches.push(name);
                if (options.cacheOpenError) throw options.cacheOpenError;
                return {
                    async addAll(urls) {
                        appShellAdds.push([...urls].map((item) => (typeof item === 'string' ? item : new URL(item.url).pathname)));
                        shellCacheModes.push(...urls.map((item) => item.cache));
                        if (options.addAllError) throw options.addAllError;
                    },
                    async add(url) {
                        if (options.addError) throw options.addError;
                        cacheAdds.push(url);
                    },
                    async put(request) {
                        if (options.cachePutError) throw options.cachePutError;
                        cachePuts.push(request);
                    },
                    async delete(request) {
                        await new Promise((resolve) => setImmediate(resolve));
                        if (options.cacheDeleteError) throw options.cacheDeleteError;
                        cacheDeletes.push([name, new URL(request.url).pathname]);
                    },
                    async match(key) { return options.namedMatch?.(name, key) ?? null; }
                };
            },
            async match(request) {
                return options.cacheMatch ? options.cacheMatch(request) : null;
            },
            async delete(name) {
                deletedCaches.push(name);
                return true;
            }
        },
        indexedDB: {
            deleteDatabase(name) {
                deletedDatabases.push(name);
                const request = {};
                process.nextTick(() => request.onsuccess && request.onsuccess());
                return request;
            }
        },
        self: {
            location: { origin: 'https://event-genix.test' },
            addEventListener(type, handler) { listeners[type] = handler; },
            skipWaiting() { skipWaitingCalls += 1; },
            registration: { showNotification: options.showNotification || (async () => {}) },
            clients: {
                claim: async () => { claimCalls += 1; },
                matchAll: async () => (options.windows || []).map((url) => ({ url: `https://event-genix.test${url}` })),
                openWindow: async () => {}
            }
        }
    };

    vm.createContext(context);
    vm.runInContext(`${swSource}
        self.__policy = {
            API_CACHE_ALLOWLIST,
            STATIC_RUNTIME_CACHE_ALLOWLIST,
            PRIVATE_RUNTIME_PATH_PREFIXES,
            SENSITIVE_API_PATH_PREFIXES,
            MUTATION_QUEUE_ALLOWLIST,
            isApiCacheAllowed,
            isMutationQueueAllowed,
            isPrivateRuntimePath,
            isStaticRuntimeCacheAllowed,
            clearPrivateCaches,
            cacheFirstWithNetwork,
            networkFirstPage,
            networkFirstWithCache,
            APP_SHELL,
            OFFLINE_FALLBACK_URL,
            OFFLINE_DB_NAME,
            __deletedCaches: ${JSON.stringify(null)},
            __deletedDatabases: ${JSON.stringify(null)}
        };
    `, context, { filename: 'sw.js' });

    context.self.__policy.__deletedCaches = deletedCaches;
    context.self.__policy.__deletedDatabases = deletedDatabases;
    context.self.__policy.__listeners = listeners;
    context.self.__policy.__appShellAdds = appShellAdds;
    context.self.__policy.__shellCacheModes = shellCacheModes;
    context.self.__policy.__cachePuts = cachePuts;
    context.self.__policy.__cacheDeletes = cacheDeletes;
    context.self.__policy.__cacheAdds = cacheAdds;
    context.self.__policy.__openedCaches = openedCaches;
    context.self.__policy.__skipWaitingCalls = () => skipWaitingCalls;
    context.self.__policy.__claimCalls = () => claimCalls;
    return context.self.__policy;
}

function get(url, headers = {}) {
    return new Request(`https://event-genix.test${url}`, { method: 'GET', headers });
}

function post(url) {
    return new Request(`https://event-genix.test${url}`, { method: 'POST' });
}

async function waitForWorkerEvent(listener) {
    let pending;
    listener({ waitUntil(promise) { pending = promise; } });
    await pending;
}

describe('Service Worker cache safety policy', () => {
    const policy = loadPolicy();

    it('uses the CRM launch mark and its monochrome badge for push notifications', async () => {
        const notifications = [];
        const runtime = loadPolicy({ showNotification: async (title, options) => notifications.push(options) });
        let completion;
        runtime.__listeners.push({
            data: { json: () => ({ icon: '/old-icon.png' }) },
            waitUntil(promise) { completion = promise; }
        });
        await completion;
        const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
        const appIcon = manifest.icons.find(({ sizes, purpose }) => sizes === '192x192' && purpose === 'any');
        assert.equal(notifications.length, 1);
        assert.equal(notifications[0].icon, '/' + appIcon.src);
        assert.equal(notifications[0].badge, '/images/brand/event-genix-notification-badge.png');
        assert.ok(fs.existsSync(path.join(ROOT, notifications[0].badge.slice(1))));
    });

    it('uses a small explicit allowlist for API GET cache', () => {
        assert.deepEqual(JSON.parse(JSON.stringify(policy.API_CACHE_ALLOWLIST)), runtimeApiAllowlist());
        assert.deepEqual(API_CACHE_ALLOWLIST.map(({ type, path }) => ({ type, path })), runtimeApiAllowlist());
    });

    it('does not cache sensitive CRM API GET responses', () => {
        const hotLeadsPath = ['/api/leads', 'hot'].join('/');
        for (const pathPrefix of [
            '/api/finance/summary',
            '/api/chat/channels',
            '/api/hr/staff',
            '/api/customers',
            '/api/reports/monthly',
            '/api/dashboard/alerts',
            hotLeadsPath,
            '/api/bookings/2099-01-01',
            '/api/tasks',
            '/api/warehouse',
            '/api/auth/verify'
        ]) {
            assert.equal(policy.isApiCacheAllowed(get(pathPrefix)), false, `${pathPrefix} must be network-only`);
        }
    });

    it('does not cache allowlisted API GET responses when Authorization is present', () => {
        assert.equal(policy.isApiCacheAllowed(get('/api/version')), true);
        assert.equal(policy.isApiCacheAllowed(get('/api/version', { Authorization: 'Bearer token' })), false);
    });

    it('keeps offline mutation replay disabled unless an endpoint is explicitly reviewed', () => {
        assert.deepEqual(Array.from(policy.MUTATION_QUEUE_ALLOWLIST), MUTATION_QUEUE_ALLOWLIST);
        assert.deepEqual(MUTATION_QUEUE_ALLOWLIST, []);
        assert.equal(policy.isMutationQueueAllowed(post('/api/bookings')), false);
        assert.equal(policy.isMutationQueueAllowed(post('/api/finance/transactions')), false);
        assert.equal(policy.isMutationQueueAllowed(post('/api/chat/messages')), false);
    });

    it('uses an explicit public allowlist for runtime static cache', () => {
        assert.deepEqual(
            JSON.parse(JSON.stringify(policy.STATIC_RUNTIME_CACHE_ALLOWLIST)),
            runtimeStaticAllowlist()
        );
        assert.deepEqual(
            STATIC_RUNTIME_CACHE_ALLOWLIST.map(({ type, path }) => ({ type, path })),
            runtimeStaticAllowlist()
        );
        assert.equal(policy.isStaticRuntimeCacheAllowed(get('/js/auth.js')), true);
        assert.equal(policy.isStaticRuntimeCacheAllowed(get('/images/logo-new.png')), true);
        assert.equal(policy.isStaticRuntimeCacheAllowed(get('/private/generated.pdf')), false);
    });

    it('keeps uploads and authorized static requests out of runtime cache', () => {
        assert.ok(PRIVATE_RUNTIME_PATH_PREFIXES.includes('/uploads'));
        assert.equal(policy.isPrivateRuntimePath('/uploads/customer-contract.pdf'), true);
        assert.equal(policy.isStaticRuntimeCacheAllowed(get('/uploads/customer-contract.pdf')), false);
        assert.equal(
            policy.isStaticRuntimeCacheAllowed(get('/js/auth.js', { Authorization: 'Bearer token' })),
            false
        );
    });

    it('reuses only the current release shell CSS for the matching version', async () => {
        const version = require('../package.json').version;
        const worker = loadPolicy({
            namedMatch: (name, key) => name === 'event-genix-v' + version && key === '/css/base.css'
                ? new Response('current') : null,
            fetch: async () => new Response('network')
        });
        const css = '/css/base.css?v=' + version;
        assert.equal(await (await worker.cacheFirstWithNetwork(get(css))).text(), 'current');
        for (const other of [css + '&theme=contrast', '/css/base.css?v=other', '/css/pages-customers.css?v=' + version]) {
            assert.equal(await (await worker.cacheFirstWithNetwork(get(other))).text(), 'network');
        }
    });

    it('cold install precaches only the reviewed minimal offline shell', async () => {
        const runtimePolicy = loadPolicy();
        await waitForWorkerEvent(runtimePolicy.__listeners.install);

        assert.deepEqual(
            JSON.parse(JSON.stringify(runtimePolicy.APP_SHELL)),
            APP_SHELL_POLICY.installAssets
        );
        assert.deepEqual(runtimePolicy.__appShellAdds, [APP_SHELL_POLICY.installAssets]);
        assert.equal(runtimePolicy.APP_SHELL.filter(url => url === '/index.html').length, 1);
        assert.equal(runtimePolicy.APP_SHELL.includes('/'), false);
        assert.equal(runtimePolicy.APP_SHELL.some(url => url.startsWith('/js/')), false);
        assert.equal(runtimePolicy.APP_SHELL.some(url => url.startsWith('/images/')), false);
        assert.equal(runtimePolicy.OFFLINE_FALLBACK_URL, APP_SHELL_POLICY.offlineFallbackUrl);
        assert.equal(runtimePolicy.__skipWaitingCalls(), 1);
    });

    it('takes the shell from the server, not from the week-long browser cache', async () => {
        const runtimePolicy = loadPolicy();
        await waitForWorkerEvent(runtimePolicy.__listeners.install);
        await runtimePolicy.clearPrivateCaches();

        assert.equal(runtimePolicy.__shellCacheModes.length, APP_SHELL_POLICY.installAssets.length * 2);
        assert.ok(runtimePolicy.__shellCacheModes.every((mode) => mode === 'reload'));
    });

    it('a broken cache storage never replaces a good network answer', async () => {
        const broken = new Error('storage is blocked');
        const unhandled = [];
        const onUnhandled = (err) => unhandled.push(err);
        process.on('unhandledRejection', onUnhandled);
        try {
            for (const options of [
                { cacheOpenError: broken, cacheMatch: async () => { throw broken; } },
                { cachePutError: broken }
            ]) {
                const runtimePolicy = loadPolicy({ ...options, fetch: async () => new Response('fresh', { status: 200 }) });
                for (const [strategy, url] of [
                    ['cacheFirstWithNetwork', '/css/base.css?v=old'],
                    ['cacheFirstWithNetwork', '/js/api.js?v=old'],
                    ['networkFirstPage', '/'],
                    ['networkFirstWithCache', '/api/version']
                ]) {
                    const response = await runtimePolicy[strategy](get(url));
                    assert.equal(response.status, 200, strategy + ' ' + url);
                    assert.equal(await response.text(), 'fresh');
                }
            }
            await new Promise((resolve) => setImmediate(resolve));
            assert.deepEqual(unhandled, []);
        } finally {
            process.off('unhandledRejection', onUnhandled);
        }
    });

    it('answers "offline" instead of failing when both the network and the cache storage are unavailable', async () => {
        const runtimePolicy = loadPolicy({
            cacheMatch: async () => { throw new Error('storage is blocked'); },
            fetch: async () => { throw new TypeError('Failed to fetch'); }
        });
        assert.equal((await runtimePolicy.cacheFirstWithNetwork(get('/js/api.js?v=old'))).status, 503);
        assert.equal((await runtimePolicy.networkFirstWithCache(get('/api/version'))).status, 503);
        assert.equal((await runtimePolicy.networkFirstPage(get('/'))).status, 503);
    });

    it('keeps the worker alive until a cached answer is dropped, and survives a cache error', async () => {
        const invalidate = (runtimePolicy) => waitForWorkerEvent((event) => runtimePolicy.__listeners.message({
            ...event, data: { type: 'INVALIDATE_CACHE', path: '/api/version' }
        }));
        const runtimePolicy = loadPolicy();
        await invalidate(runtimePolicy);
        assert.equal(runtimePolicy.__cacheDeletes.length, 1);
        assert.equal(runtimePolicy.__cacheDeletes[0][1], '/api/version');
        assert.match(runtimePolicy.__cacheDeletes[0][0], /^event-genix-api-/);

        await assert.doesNotReject(invalidate(loadPolicy({ cacheOpenError: new Error('storage is blocked') })));
        await assert.doesNotReject(invalidate(loadPolicy({ cacheDeleteError: new Error('storage is blocked') })));
    });

    it('cleans obsolete caches during an update and claims clients', async () => {
        const runtimePolicy = loadPolicy({
            cacheKeys: [
                'event-genix-v0.0.0',
                'event-genix-api-v0.0.0',
                'unrelated-cache'
            ]
        });

        await waitForWorkerEvent(runtimePolicy.__listeners.activate);

        assert.deepEqual(runtimePolicy.__deletedCaches.sort(), [
            'event-genix-api-v0.0.0',
            'event-genix-v0.0.0',
            'unrelated-cache'
        ]);
        assert.equal(runtimePolicy.__claimCalls(), 1);
    });

    it('uses one canonical cache key for root and index navigations', async () => {
        const runtimePolicy = loadPolicy();
        await runtimePolicy.networkFirstPage(get('/'));

        assert.equal(runtimePolicy.__cachePuts.length, 1);
        assert.equal(new URL(runtimePolicy.__cachePuts[0].url).pathname, '/index.html');
    });

    it('does not retain authenticated page navigations in runtime cache', async () => {
        const runtimePolicy = loadPolicy();
        await runtimePolicy.networkFirstPage(get('/customers'));

        assert.equal(runtimePolicy.__cachePuts.length, 0);
    });

    it('keeps booking, timeline, and images out of install while allowing runtime static cache', async () => {
        const runtimePolicy = loadPolicy();

        await runtimePolicy.cacheFirstWithNetwork(get('/js/booking.js'));
        await runtimePolicy.cacheFirstWithNetwork(get('/js/timeline.js'));
        await runtimePolicy.cacheFirstWithNetwork(get('/images/logo-new.png'));

        assert.deepEqual(
            runtimePolicy.__cachePuts.map(request => new URL(request.url).pathname),
            ['/js/booking.js', '/js/timeline.js', '/images/logo-new.png']
        );
    });

    it('returns the canonical shell only for root/index offline navigation fallback', async () => {
        const runtimePolicy = loadPolicy({
            fetch: async () => { throw new Error('offline'); },
            cacheMatch(request) {
                const value = typeof request === 'string' ? request : request.url;
                return new URL(value, 'https://event-genix.test').pathname === '/index.html'
                    ? new Response('<main>Offline shell</main>', { status: 200 })
                    : null;
            }
        });

        const response = await runtimePolicy.networkFirstPage(get('/'));
        assert.equal(response.status, 200);
        assert.equal(await response.text(), '<main>Offline shell</main>');
    });

    it('keeps one offline copy of the chat page and never a chat address with ids', async () => {
        const runtimePolicy = loadPolicy();
        await runtimePolicy.networkFirstPage(get('/chat?channelId=15&source=chat-app'));
        await runtimePolicy.networkFirstPage(get('/chat.html'));
        assert.deepEqual(runtimePolicy.__cachePuts, ['/chat', '/chat']);

        const failed = loadPolicy({ fetch: async () => new Response('error', { status: 502 }) });
        await failed.networkFirstPage(get('/chat'));
        assert.deepEqual(failed.__cachePuts, []);
    });

    it('opens the stored chat page offline for any chat address, and only for the chat', async () => {
        const runtimePolicy = loadPolicy({
            fetch: async () => { throw new Error('offline'); },
            namedMatch: (name, key) => (name.startsWith('event-genix-v') && key === '/chat' ? new Response('<main>Chat</main>') : null)
        });
        assert.equal(await (await runtimePolicy.networkFirstPage(get('/chat?channelId=15'))).text(), '<main>Chat</main>');
        assert.equal((await runtimePolicy.networkFirstPage(get('/chat-settings'))).status, 503);
        assert.equal((await runtimePolicy.networkFirstPage(get('/customers'))).status, 503);
    });

    describe('a new release and the offline chat', () => {
        const page = `<link rel="stylesheet" href="css/chat.css?v=old"><link rel="manifest" href="/chat-manifest.json">
            <link rel="stylesheet" href="https://fonts.example.test/font.css"><link rel="preload" href="/uploads/x.js">
            <script src="js/chat-page.js?v=old" defer></script><script>inline()</script>`;
        const chatPage = async () => new Response(page, { status: 200 });
        const chatAssets = ['https://event-genix.test/css/chat.css?v=old', 'https://event-genix.test/js/chat-page.js?v=old'];

        it('stores the page and its own public files when the chat is used on this device', async () => {
            for (const usage of [
                { windows: ['/chat?source=chat-app'] },
                { cacheMatch: (key) => (key === '/chat' ? new Response('old') : null) }
            ]) {
                const runtimePolicy = loadPolicy({ fetch: chatPage, ...usage });
                await waitForWorkerEvent(runtimePolicy.__listeners.install);
                assert.deepEqual(runtimePolicy.__cacheAdds, chatAssets);
                assert.deepEqual(runtimePolicy.__cachePuts, ['/chat']);
            }
        });

        it('downloads nothing extra where nobody opens the chat', async () => {
            const runtimePolicy = loadPolicy({ fetch: chatPage, windows: ['/customers'] });
            await waitForWorkerEvent(runtimePolicy.__listeners.install);
            assert.deepEqual([runtimePolicy.__cacheAdds, runtimePolicy.__cachePuts], [[], []]);
        });

        it('installs even when the chat page or one of its files cannot be loaded', async () => {
            for (const failure of [
                { fetch: async () => { throw new Error('offline'); } },
                { fetch: async () => new Response('', { status: 502 }) },
                { fetch: chatPage, addError: new Error('missing file') }
            ]) {
                const runtimePolicy = loadPolicy({ windows: ['/chat'], ...failure });
                await waitForWorkerEvent(runtimePolicy.__listeners.install);
                assert.deepEqual(runtimePolicy.__cachePuts, [], 'a page without its files is not stored');
                assert.equal(runtimePolicy.__skipWaitingCalls(), 1);
            }
        });
    });

    it('returns neutral offline navigation for module routes without an exact cached page', async () => {
        const runtimePolicy = loadPolicy({
            fetch: async () => { throw new Error('offline'); },
            cacheMatch(request) {
                const value = typeof request === 'string' ? request : request.url;
                return new URL(value, 'https://event-genix.test').pathname === '/index.html'
                    ? new Response('<main class="timeline-dashboard-page">Timeline shell</main>', { status: 200 })
                    : null;
            }
        });

        const response = await runtimePolicy.networkFirstPage(get('/reports.html'));
        const body = await response.text();
        assert.equal(response.status, 503);
        assert.match(body, /data-offline-navigation="true"/);
        assert.match(body, /data-requested-route="\/reports\.html"/);
        assert.doesNotMatch(body.slice(body.indexOf('<main'), body.indexOf('</main>')), /reports/, 'no technical address in the text');
        assert.match(body, /<a href="\/" id="offlineHomeLink">На головну<\/a>/);
        assert.doesNotMatch(body, /timeline-dashboard-page/);
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
    });

    it('does not replay an old cached game page or retired Copilot page or script offline', async () => {
        const runtimePolicy = loadPolicy({
            fetch: async () => { throw new Error('offline'); },
            cacheMatch: () => new Response('stale module', { status: 200 })
        });
        for (const path of ['/game', '/quiz.html', '/%72oom.html', '/shop.html']) {
            const response = await runtimePolicy.networkFirstPage(get(path));
            assert.equal(response.status, 503, path);
            assert.doesNotMatch(await response.text(), /stale module/);
        }
        for (const path of ['/copilot.html', '/js/copilot-page.js?v=old-release', '/css/' + 'copilot.css']) {
            let responsePromise;
            runtimePolicy.__listeners.fetch({
                request: get(path),
                respondWith(promise) { responsePromise = promise; }
            });
            assert.equal((await responsePromise).status, 503, path);
        }
    });

    it('leaves file uploads to the browser and still handles other changes', async () => {
        const runtimePolicy = loadPolicy();
        const handled = (request) => {
            let taken = false;
            runtimePolicy.__listeners.fetch({ request, respondWith() { taken = true; } });
            return taken;
        };
        const post = (path, body, headers) => new Request('https://event-genix.test' + path, { method: 'POST', body, headers });
        const form = new FormData();
        form.append('file', new Blob(['photo'], { type: 'image/jpeg' }), 'photo.jpg');
        assert.equal(handled(post('/api/chat/channels/36/upload', form)), false);
        assert.equal(handled(post('/api/chat/channels/36/upload', 'x', { 'Content-Type': 'multipart/form-data; boundary=b' })), false);
        assert.equal(handled(post('/api/chat/channels/36/messages', '{}', { 'Content-Type': 'application/json' })), true);
    });

    it('clears API and runtime caches, restores the public shell, and deletes the legacy offline DB', async () => {
        const runtimePolicy = loadPolicy({
            cacheKeys: [
                'event-genix-v0.77.15',
                'event-genix-api-v0.77.15',
                'event-genix-api-old',
                'unrelated-cache'
            ]
        });

        await runtimePolicy.clearPrivateCaches();

        assert.deepEqual(runtimePolicy.__deletedCaches.sort(), [
            'event-genix-api-old',
            'event-genix-api-v0.77.15',
            'event-genix-v0.77.15'
        ]);
        assert.deepEqual(runtimePolicy.__appShellAdds, [APP_SHELL_POLICY.installAssets]);
        assert.deepEqual(runtimePolicy.__deletedDatabases, [SERVICE_WORKER_POLICY.offlineDatabaseName]);
        assert.equal(runtimePolicy.OFFLINE_DB_NAME, SERVICE_WORKER_POLICY.offlineDatabaseName);
        assert.equal(typeof runtimePolicy.__listeners.message, 'function');
    });

    it('documents the sensitive endpoint classes in the policy guardrail', () => {
        for (const requiredPrefix of [
            '/api/finance',
            '/api/chat',
            '/api/hr',
            '/api/customers',
            '/api/reports',
            '/api/dashboard',
            '/api/leads',
            '/api/tasks',
            '/api/bookings',
            '/api/warehouse',
            '/api/auth'
        ]) {
            assert.ok(
                policy.SENSITIVE_API_PATH_PREFIXES.includes(requiredPrefix),
                `${requiredPrefix} should be in SENSITIVE_API_PATH_PREFIXES`
            );
            assert.ok(
                SENSITIVE_API_PATH_PREFIXES.includes(requiredPrefix),
                `${requiredPrefix} should be in config/serviceWorkerPolicy`
            );
        }
    });
});
