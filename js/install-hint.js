/* "Install the app" hint for phones: Android gets the browser install prompt,
 * iPhone gets a link to the steps on /install. Never shown inside the
 * installed app. Shares the hint slot with the push banner (js/push-client.js). */
(function (root, factory) {
    'use strict';
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.CrmInstallHint = api;
}(typeof window === 'undefined' ? globalThis : window, function (global) {
    'use strict';

    const DISMISSED_KEY = 'crm:install-hint:dismissed-at';
    const SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;
    const IOS_TEXT = 'Додайте Genix Чат на екран телефона. Сповіщення на iPhone працюють лише з цієї іконки, з iOS 16.4.';
    const ANDROID_TEXT = 'Встановіть CRM як застосунок: вона відкриватиметься з екрана телефона, як звичайна програма.';
    const ANDROID_CHAT_TEXT = 'Встановіть Genix Чат: чат і задачі відкриватимуться з екрана телефона, як звичайна програма.';

    /** Which hint fits this browser: 'ios', 'android' (only after beforeinstallprompt) or null. */
    function installHintKind({ userAgent, platform, maxTouchPoints, standalone, hasInstallPrompt, dismissedAt, now }) {
        if (standalone) return null;
        const dismissed = Number(dismissedAt || 0);
        if (dismissed && now - dismissed < SNOOZE_MS) return null;
        const ua = String(userAgent || '');
        const isIos = /iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && Number(maxTouchPoints) > 1);
        if (isIos) return 'ios';
        if (hasInstallPrompt) return 'android';
        return null;
    }

    function isStandalone(win) {
        try {
            if (win.matchMedia && win.matchMedia('(display-mode: standalone)').matches) return true;
        } catch (e) { /* old browser */ }
        return Boolean(win.navigator && win.navigator.standalone);
    }

    const pure = { installHintKind, isStandalone, DISMISSED_KEY, IOS_TEXT, ANDROID_TEXT, SNOOZE_MS };
    if (typeof document === 'undefined' || typeof navigator === 'undefined') return pure;

    let deferredPrompt = null;

    function storageGet(key) {
        try { return global.localStorage.getItem(key); } catch (e) { return null; }
    }
    function storageSet(key, value) {
        try { global.localStorage.setItem(key, value); } catch (e) { /* storage blocked */ }
    }

    function show() {
        const kind = installHintKind({
            userAgent: navigator.userAgent,
            platform: navigator.platform,
            maxTouchPoints: navigator.maxTouchPoints,
            standalone: isStandalone(global),
            hasInstallPrompt: Boolean(deferredPrompt),
            dismissedAt: storageGet(DISMISSED_KEY),
            now: Date.now()
        });
        if (kind === 'android' && !document.querySelector('link[rel="manifest"][href^="/chat-manifest.json"]')
            && !global.CrmMobile?.enabled) return;
        if (!kind || !global.CrmPush || typeof global.CrmPush.showHint !== 'function') return;
        const remember = () => storageSet(DISMISSED_KEY, String(Date.now()));
        if (kind === 'ios') {
            global.CrmPush.showHint({
                id: 'install',
                text: IOS_TEXT,
                actionLabel: 'Показати кроки',
                onAction: () => global.location.assign('/install'),
                onDismiss: remember
            });
            return;
        }
        global.CrmPush.showHint({
            id: 'install',
            // The prompt installs the manifest this page links: the chat app on /chat, the CRM elsewhere.
            text: document.querySelector('link[rel="manifest"][href^="/chat-manifest.json"]') ? ANDROID_CHAT_TEXT : ANDROID_TEXT,
            actionLabel: 'Встановити',
            onAction: async () => {
                const prompt = deferredPrompt;
                deferredPrompt = null;
                if (!prompt) return;
                try {
                    prompt.prompt();
                    const choice = await prompt.userChoice;
                    if (!choice || choice.outcome !== 'accepted') remember();
                } catch (e) { remember(); }
            },
            onDismiss: remember
        });
    }

    global.addEventListener('beforeinstallprompt', (event) => {
        event.preventDefault();
        deferredPrompt = event;
        setTimeout(show, 4000);
    });
    global.addEventListener('appinstalled', () => { deferredPrompt = null; });

    // iPhone has no install event; offer the steps after the push banner had its turn.
    function onReady() { setTimeout(show, 4000); }
    if (typeof global.isAuthenticatedRuntimeReady === 'function' && global.isAuthenticatedRuntimeReady()) onReady();
    else global.addEventListener('crm:authenticated-runtime-ready', onReady, { once: true });

    return Object.freeze({ ...pure, show, promptInstall() {
        if (!deferredPrompt) return false;
        const prompt = deferredPrompt;
        deferredPrompt = null;
        prompt.prompt();
        return true;
    } });
}));
