/* Public /install page: shows the steps that fit this device. Opens before login,
 * so it must not load js/auth.js, call the API or show internal data. */
(function (root, factory) {
    'use strict';
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
}(typeof window === 'undefined' ? globalThis : window, function (global) {
    'use strict';

    const INSTALL_URL = 'https://eventgenix.app/install';
    const OTHER_IOS_BROWSER = /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|GSA\/|YaBrowser|DuckDuckGo|FBAN|FBAV|Instagram|Telegram|Viber|Line\//i;

    /** 'ios-safari', 'ios-other', 'android' or 'desktop'. */
    function detectDevice({ userAgent, platform, maxTouchPoints }) {
        const ua = String(userAgent || '');
        const isIos = /iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && Number(maxTouchPoints) > 1);
        if (isIos) {
            const isSafari = /Version\//.test(ua) && /Safari\//.test(ua) && !OTHER_IOS_BROWSER.test(ua);
            return isSafari ? 'ios-safari' : 'ios-other';
        }
        if (/Android/i.test(ua)) return 'android';
        return 'desktop';
    }

    /** A buyer's separate copy is installed from its own address, whatever that is. */
    function installUrl(body, location) {
        return body.hasAttribute('data-separate-copy') ? `${location.origin}/install` : INSTALL_URL;
    }

    const pure = { detectDevice, installUrl, INSTALL_URL };
    if (typeof document === 'undefined' || typeof navigator === 'undefined') return pure;

    const byId = (id) => document.getElementById(id);
    const pageUrl = installUrl(document.body, global.location);
    const device = detectDevice(navigator);
    let deferredPrompt = null;

    function isStandalone() {
        try {
            if (global.matchMedia('(display-mode: standalone)').matches) return true;
        } catch (e) { /* old browser */ }
        return Boolean(navigator.standalone);
    }

    function selectPanel(name) {
        document.querySelectorAll('[data-install-panel]').forEach((panel) => {
            panel.hidden = panel.dataset.installPanel !== name;
        });
        document.querySelectorAll('[data-install-device]').forEach((button) => {
            button.setAttribute('aria-pressed', String(button.dataset.installDevice === name));
        });
        // Only Safari on an iPhone keeps its toolbar at the bottom; the iPad has it on top.
        byId('installArrow').hidden = !(name === 'ios' && device === 'ios-safari'
            && /iPhone|iPod/i.test(navigator.userAgent) && !isStandalone());
        document.body.classList.toggle('has-install-arrow', !byId('installArrow').hidden);
    }

    function renderInstallButton() {
        byId('installAndroidButton').hidden = !deferredPrompt;
    }

    async function runInstallPrompt() {
        const prompt = deferredPrompt;
        if (!prompt) return;
        // The browser lets a page use each prompt once.
        deferredPrompt = null;
        renderInstallButton();
        const status = byId('installAndroidStatus');
        try {
            await prompt.prompt();
            const choice = await prompt.userChoice;
            status.textContent = choice && choice.outcome === 'accepted'
                ? 'Готово. Шукайте іконку Genix Чат на екрані телефона.'
                : 'Не встановлено. Можна додати вручну за кроками нижче.';
        } catch (e) {
            status.textContent = 'Автоматично не вийшло. Додайте вручну за кроками нижче.';
        }
    }

    async function copyLink() {
        const status = byId('installCopyStatus');
        try {
            await navigator.clipboard.writeText(pageUrl);
            status.textContent = 'Посилання скопійовано.';
        } catch (e) {
            const range = document.createRange();
            range.selectNodeContents(byId('installUrl'));
            const selection = global.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            status.textContent = 'Не вдалося скопіювати. Адресу виділено, скопіюйте її вручну.';
        }
    }

    global.addEventListener('beforeinstallprompt', (event) => {
        event.preventDefault();
        deferredPrompt = event;
        renderInstallButton();
    });
    global.addEventListener('appinstalled', () => {
        deferredPrompt = null;
        renderInstallButton();
    });

    byId('installUrl').textContent = pageUrl;
    byId('installDevices').hidden = false;
    byId('installDevices').addEventListener('click', (event) => {
        const button = event.target.closest('[data-install-device]');
        if (button) selectPanel(button.dataset.installDevice);
    });
    byId('installAndroidButton').addEventListener('click', runInstallPrompt);
    byId('installCopyButton').addEventListener('click', copyLink);
    byId('installIosBrowser').hidden = device !== 'ios-other';
    byId('installInstalled').hidden = !isStandalone();
    selectPanel(device.startsWith('ios') ? 'ios' : device);

    return pure;
}));
