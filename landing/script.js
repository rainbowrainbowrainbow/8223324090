/**
 * Event Genix Landing — script.js
 * Mobile navigation, screenshot zoom, the demo request form, dialog focus
 * handling and consent-gated analytics.
 * The in-CRM assistant is called "Помічник" in all user-facing copy.
 */
(function () {
    'use strict';

    // --- Where the visitor came from (kept for the lead note) ---
    var visitSource = (function () {
        var parts = [];
        try {
            var q = new URLSearchParams(window.location.search);
            ["utm_source", "utm_medium", "utm_campaign"].forEach(function (key) {
                var value = (q.get(key) || "").trim();
                if (value) parts.push(key.replace("utm_", "") + "=" + value.slice(0, 60));
            });
            if (document.referrer) {
                var host = new URL(document.referrer).hostname;
                if (host && host !== window.location.hostname) parts.push("ref=" + host);
            }
        } catch (err) { /* source is optional */ }
        return parts.join(", ");
    })();

    // --- Google Analytics 4 (off until the measurement ID is set in the page head) ---
    var gaMeta = document.querySelector("meta[name=\"ga-measurement-id\"]");
    var gaId = gaMeta ? gaMeta.content.trim() : "";
    function track(eventName, params) {
        if (typeof window.gtag === "function") window.gtag("event", eventName, params || {});
    }
    var CONSENT_KEY = "eg_landing_analytics_consent";
    function loadAnalytics() {
        if (window.gtag) return;
        var gaScript = document.createElement("script");
        gaScript.async = true;
        gaScript.src = "https://www.googletagmanager.com/gtag/js?id=" + gaId;
        document.head.appendChild(gaScript);
        window.dataLayer = window.dataLayer || [];
        window.gtag = function () { window.dataLayer.push(arguments); };
        window.gtag("js", new Date());
        window.gtag("config", gaId, { anonymize_ip: true });
    }
    function readConsent() {
        try { return window.localStorage.getItem(CONSENT_KEY) || ""; } catch (err) { return ""; }
    }
    function saveConsent(value) {
        try { window.localStorage.setItem(CONSENT_KEY, value); } catch (err) { /* private mode */ }
    }
    // Analytics loads only after the visitor allows it in the banner.
    if (/^G-[A-Z0-9]+$/.test(gaId)) {
        var consent = readConsent();
        var banner = document.getElementById("consentBanner");
        if (consent === "granted") {
            loadAnalytics();
        } else if (consent !== "denied" && banner) {
            banner.hidden = false;
            document.getElementById("consentAccept").addEventListener("click", function () {
                saveConsent("granted");
                banner.hidden = true;
                loadAnalytics();
            });
            document.getElementById("consentDecline").addEventListener("click", function () {
                saveConsent("denied");
                banner.hidden = true;
            });
        }
    }

    // --- Keep keyboard focus inside an open dialog ---
    function openDialog() {
        var lb = document.getElementById("lightbox");
        if (lb && !lb.hidden) return lb;
        var ov = document.getElementById("modalOverlay");
        if (ov && !ov.hidden) return ov;
        return null;
    }
    document.addEventListener("keydown", function (e) {
        if (e.key !== "Tab") return;
        var dialog = openDialog();
        if (!dialog) return;
        var items = Array.prototype.filter.call(
            dialog.querySelectorAll("a[href], button:not([disabled]), input:not([type=hidden]), select, textarea"),
            function (el) { return el.offsetParent !== null; }
        );
        if (!items.length) return;
        var first = items[0];
        var last = items[items.length - 1];
        if (!dialog.contains(document.activeElement)) {
            e.preventDefault();
            first.focus();
        } else if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
        }
    });

    // --- Mobile navigation ---
    var burger = document.getElementById('navBurger');
    var links = document.getElementById('navLinks');
    if (burger && links) {
        function setMenu(open) {
            links.classList.toggle('is-open', open);
            burger.setAttribute('aria-expanded', open ? 'true' : 'false');
            burger.setAttribute('aria-label', open ? 'Закрити меню' : 'Відкрити меню');
        }
        burger.addEventListener('click', function () {
            setMenu(!links.classList.contains('is-open'));
        });
        links.querySelectorAll('a').forEach(function (a) {
            a.addEventListener('click', function () { setMenu(false); });
        });
    }

    // --- Screenshot zoom ---
    var lightbox = document.getElementById("lightbox");
    var lightboxImg = document.getElementById("lightboxImg");
    var lightboxClose = document.getElementById("lightboxClose");
    var zoomTrigger = null;
    function closeLightbox() {
        lightbox.hidden = true;
        document.body.classList.remove("modal-open");
        if (zoomTrigger) zoomTrigger.focus();
    }
    if (lightbox && lightboxImg && lightboxClose) {
        document.querySelectorAll(".zoom").forEach(function (btn) {
            btn.addEventListener("click", function () {
                var img = btn.querySelector("img");
                zoomTrigger = btn;
                lightboxImg.src = img.currentSrc || img.src;
                lightboxImg.alt = img.alt;
                lightbox.hidden = false;
                document.body.classList.add("modal-open");
                lightboxClose.focus();
            });
        });
        lightbox.addEventListener("click", closeLightbox);
        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape" && !lightbox.hidden) closeLightbox();
        });
    }

    // --- Demo request modal ---
    var overlay = document.getElementById('modalOverlay');
    var closeBtn = document.getElementById('modalClose');
    var form = document.getElementById('demoForm');
    var formPackage = document.getElementById('formPackage');
    var formPackageDisplay = document.getElementById('formPackageDisplay');
    var priceHint = document.getElementById('modalPriceHint');
    var successEl = document.getElementById('modalSuccess');
    var errorEl = document.getElementById('modalError');
    var submitBtn = document.getElementById('demoSubmit');
    var lastTrigger = null;

    if (!overlay || !form) return;

    function updateSelectedPackage() {
        formPackage.value = formPackageDisplay.value;
        priceHint.textContent = formPackageDisplay.value === 'hr'
            ? 'Базовий 2 000 ₴ + HR-модуль 2 000 ₴ = 4 000 ₴/міс'
            : '';
        priceHint.hidden = !priceHint.textContent;
    }

    function openModal(pkg, trigger) {
        lastTrigger = trigger || null;
        formPackageDisplay.value = pkg || 'basic';
        updateSelectedPackage();
        overlay.hidden = false;
        document.body.classList.add('modal-open');
        track('demo_form_open', { package: formPackageDisplay.value });
        var nameInput = document.getElementById('formName');
        if (nameInput) nameInput.focus();
    }

    function closeModal() {
        overlay.hidden = true;
        document.body.classList.remove('modal-open');
        form.hidden = false;
        successEl.hidden = true;
        errorEl.hidden = true;
        form.reset();
        if (lastTrigger) lastTrigger.focus();
    }

    formPackageDisplay.addEventListener('change', updateSelectedPackage);

    document.querySelectorAll('[data-package]').forEach(function (btn) {
        btn.addEventListener('click', function () { openModal(btn.dataset.package, btn); });
    });

    closeBtn.addEventListener('click', closeModal);
    overlay.addEventListener('click', function (e) {
        if (e.target === overlay) closeModal();
    });
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && !overlay.hidden) closeModal();
    });

    form.addEventListener('submit', async function (e) {
        e.preventDefault();
        errorEl.hidden = true;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Надсилаємо…';

        var saved = false;
        try {
            var resp = await fetch('/api/leads/landing', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: document.getElementById('formName').value.trim(),
                    phone: document.getElementById('formPhone').value.trim(),
                    package: formPackageDisplay.value,
                    park: document.getElementById('formPark').value.trim(),
                    contactMethod: document.getElementById('formContact').value,
                    source: visitSource
                })
            });
            if (resp.ok) {
                var result = await resp.json();
                saved = !!result.success;
            }
        } catch (err) {
            saved = false;
        }

        submitBtn.disabled = false;
        submitBtn.textContent = 'Надіслати заявку';
        if (saved) {
            track('generate_lead', { package: formPackageDisplay.value });
            form.hidden = true;
            successEl.hidden = false;
        } else {
            errorEl.hidden = false;
        }
    });
})();
