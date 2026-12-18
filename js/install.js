/* Install page (install.html): pick the steps for this device and copy the link. No login, no data. */
(function (root, factory) {
    'use strict';
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.CrmInstallPage = api;
}(typeof window === 'undefined' ? globalThis : window, function (global) {
    'use strict';

    const INSTALL_URL = 'https://eventgenix.app/install';

    /** 'ios' (Safari), 'ios-other' (Chrome/Firefox/Edge on iPhone), 'android' or 'desktop'. */
    function detectDevice({ userAgent, platform, maxTouchPoints }) {
        const ua = String(userAgent || '');
        const ios = /iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && Number(maxTouchPoints) > 1);
        if (ios) return /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//i.test(ua) ? 'ios-other' : 'ios';
        if (/Android/i.test(ua)) return 'android';
        return 'desktop';
    }

    const pure = { detectDevice, INSTALL_URL };
    if (typeof document === 'undefined' || typeof navigator === 'undefined') return pure;

    const device = detectDevice(navigator);
    const rootEl = document.getElementById('installRoot');
    if (rootEl) rootEl.dataset.device = device;
    document.querySelectorAll('[data-show]').forEach((block) => {
        block.hidden = !block.dataset.show.split(' ').includes(device);
    });
    if (device === 'desktop') {
        const open = document.getElementById('installOpen');
        if (open) open.hidden = true;
    }

    const note = document.getElementById('installNote');
    const copy = document.getElementById('installCopy');
    if (copy) {
        copy.addEventListener('click', async () => {
            let ok = false;
            try {
                await navigator.clipboard.writeText(INSTALL_URL);
                ok = true;
            } catch (e) { ok = false; }
            if (note) note.textContent = ok ? 'Посилання скопійовано.' : `Скопіюйте вручну: ${INSTALL_URL}`;
        });
    }
    return pure;
}));
