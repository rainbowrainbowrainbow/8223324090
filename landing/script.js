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
            dialog.querySelectorAll("a[href], button:not([disabled]), input:not([type=hidden]):not([tabindex='-1']), select, textarea"),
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
        var menuOpen = false;
        var setMenu = function (open, restoreFocus) {
            menuOpen = open;
            links.classList.toggle('is-open', open);
            document.body.classList.toggle('menu-open', open);
            burger.setAttribute('aria-expanded', open ? 'true' : 'false');
            burger.setAttribute('aria-label', open ? 'Закрити меню' : 'Відкрити меню');
            if (!open && restoreFocus) burger.focus();
        };
        burger.addEventListener('click', function () {
            setMenu(!menuOpen);
        });
        links.querySelectorAll('a, button').forEach(function (el) {
            el.addEventListener('click', function () { setMenu(false); });
        });
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && menuOpen) setMenu(false, true);
        });
        document.addEventListener('click', function (e) {
            if (menuOpen && !links.contains(e.target) && !burger.contains(e.target)) setMenu(false);
        });
        if (window.matchMedia) {
            var desktopNav = window.matchMedia('(min-width: 901px)');
            var onNavChange = function () { if (desktopNav.matches && menuOpen) setMenu(false); };
            if (desktopNav.addEventListener) desktopNav.addEventListener('change', onNavChange);
            else if (desktopNav.addListener) desktopNav.addListener(onNavChange);
        }
    }

    // --- Screenshot zoom ---
    // The picture first fits the screen; "Повний розмір" shows it 1:1 with scrolling.
    var lightbox = document.getElementById("lightbox");
    var lightboxImg = document.getElementById("lightboxImg");
    var lightboxClose = document.getElementById("lightboxClose");
    var lightboxSize = document.getElementById("lightboxSize");
    var lightboxScroll = document.getElementById("lightboxScroll");
    var zoomTrigger = null;
    function setActualSize(actual) {
        lightbox.classList.toggle("is-actual", actual);
        lightboxSize.setAttribute("aria-pressed", actual ? "true" : "false");
        lightboxSize.textContent = actual ? "Вписати в екран" : "Повний розмір";
    }
    function updateSizeToggle() {
        // Offer 1:1 only when the fitted picture is noticeably smaller than the original.
        var fitted = lightboxImg.clientWidth || 0;
        lightboxSize.hidden = !(lightboxImg.naturalWidth > fitted * 1.15) && !lightbox.classList.contains("is-actual");
    }
    function closeLightbox() {
        lightbox.hidden = true;
        setActualSize(false);
        lightboxImg.removeAttribute("src");
        document.body.classList.remove("modal-open");
        if (zoomTrigger) zoomTrigger.focus();
    }
    if (lightbox && lightboxImg && lightboxClose && lightboxSize && lightboxScroll) {
        document.querySelectorAll(".zoom").forEach(function (btn) {
            btn.addEventListener("click", function () {
                var img = btn.querySelector("img");
                zoomTrigger = btn;
                setActualSize(false);
                lightboxSize.hidden = true;
                lightboxImg.alt = img.alt;
                lightbox.hidden = false;
                document.body.classList.add("modal-open");
                lightboxImg.onload = updateSizeToggle;
                lightboxImg.src = img.currentSrc || img.src;
                if (lightboxImg.complete) updateSizeToggle();
                lightboxClose.focus();
            });
        });
        lightboxSize.addEventListener("click", function () {
            setActualSize(!lightbox.classList.contains("is-actual"));
        });
        lightboxClose.addEventListener("click", closeLightbox);
        lightboxImg.addEventListener("click", function () {
            if (!lightboxSize.hidden) setActualSize(!lightbox.classList.contains("is-actual"));
            else closeLightbox();
        });
        lightbox.addEventListener("click", function (e) {
            if (e.target === lightbox || e.target === lightboxScroll) closeLightbox();
        });
        window.addEventListener("resize", function () { if (!lightbox.hidden) updateSizeToggle(); });
        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape" && !lightbox.hidden) closeLightbox();
        });
    }

    // --- Demo request modal ---
    var overlay = document.getElementById('modalOverlay');
    var closeBtn = document.getElementById('modalClose');
    var form = document.getElementById('demoForm');
    var formPackageDisplay = document.getElementById('formPackageDisplay');
    var priceHint = document.getElementById('modalPriceHint');
    var successEl = document.getElementById('modalSuccess');
    var doneBtn = document.getElementById('modalDone');
    var errorEl = document.getElementById('modalError');
    var errorText = document.getElementById('modalErrorText');
    var submitBtn = document.getElementById('demoSubmit');
    var nameInput = document.getElementById('formName');
    var phoneInput = document.getElementById('formPhone');
    var consentInput = document.getElementById('formConsent');
    var websiteInput = document.getElementById('formWebsite');
    var modalLead = overlay ? overlay.querySelector('.modal__lead') : null;
    var lastTrigger = null;
    var formSession = 0;

    if (!overlay || !form) return;

    // Readable package names for the lead note (the select values are internal codes).
    var PACKAGE_LABELS = {
        basic: 'Базовий',
        hr: 'HR-модуль',
        accounting: 'Бухгалтерія',
        kleshnya: 'Автоматизація парку'
    };
    var NBSP = '\u00a0';
    var GENERIC_ERROR = 'Не вдалося надіслати заявку. Спробуйте ще раз.';

    // Same rules as the server (routes/leads.js): name up to 80 characters;
    // phone of 5–20 characters from digits, spaces, "+", "(", ")", "-" with at least 5 digits.
    var PHONE_PATTERN = /^[+\d ()-]{5,20}$/;
    function normalizePhone(value) {
        var phone = String(value || '').replace(/\s+/g, ' ').trim();
        // "+38 (067) 123 - 45 - 67" is a fine number; drop spaces so it fits the 20-character limit.
        if (phone.length > 20) phone = phone.replace(/ /g, '');
        return phone;
    }
    function phoneProblem(phone) {
        if (!phone) return 'Вкажіть номер телефону.';
        var digits = (phone.match(/\d/g) || []).length;
        if (!PHONE_PATTERN.test(phone) || digits < 5) {
            return 'Перевірте номер: потрібні цифри (щонайменше 5), можна +, пробіли, дужки й дефіс. Наприклад: +380 67 123 45 67.';
        }
        return '';
    }

    var fieldChecks = [
        { input: nameInput, error: document.getElementById('formNameError'), problem: function () {
            return nameInput.value.trim() ? '' : 'Вкажіть, як до вас звертатися.';
        } },
        { input: phoneInput, error: document.getElementById('formPhoneError'), problem: function () {
            return phoneProblem(normalizePhone(phoneInput.value));
        } },
        { input: consentInput, error: document.getElementById('formConsentError'), problem: function () {
            return consentInput.checked ? '' : 'Щоб надіслати заявку, позначте згоду на обробку даних.';
        } }
    ];

    function setFieldError(check, message) {
        check.error.textContent = message;
        check.error.hidden = !message;
        if (message) check.input.setAttribute('aria-invalid', 'true');
        else check.input.removeAttribute('aria-invalid');
    }
    function clearFieldErrors() {
        fieldChecks.forEach(function (check) { setFieldError(check, ''); });
    }
    fieldChecks.forEach(function (check) {
        var clear = function () { if (!check.error.hidden && !check.problem()) setFieldError(check, ''); };
        check.input.addEventListener('input', clear);
        check.input.addEventListener('change', clear);
    });

    function showError(message) {
        errorText.textContent = message || GENERIC_ERROR;
        errorEl.hidden = false;
        errorEl.focus();
        if (errorEl.scrollIntoView) errorEl.scrollIntoView({ block: 'center' });
    }

    function updateSelectedPackage() {
        priceHint.textContent = formPackageDisplay.value === 'hr'
            // Non-breaking spaces keep "4 000 ₴" on one line on narrow phones.
            ? 'Базовий 2' + NBSP + '000' + NBSP + '₴ + HR-модуль 2' + NBSP + '000' + NBSP + '₴ = 4' + NBSP + '000' + NBSP + '₴/міс. HR поки недоступний для нових парків. Можна обговорити потреби на демо.'
            : '';
        priceHint.hidden = !priceHint.textContent;
    }

    function openModal(pkg, trigger) {
        lastTrigger = trigger || null;
        formPackageDisplay.value = PACKAGE_LABELS[pkg] ? pkg : 'basic';
        updateSelectedPackage();
        overlay.hidden = false;
        document.body.classList.add('modal-open');
        track('demo_form_open', { package: formPackageDisplay.value });
        if (nameInput) nameInput.focus();
    }

    function closeModal() {
        formSession++;
        overlay.hidden = true;
        document.body.classList.remove('modal-open');
        form.hidden = false;
        successEl.hidden = true;
        if (modalLead) modalLead.hidden = false;
        errorEl.hidden = true;
        clearFieldErrors();
        form.reset();
        if (lastTrigger) lastTrigger.focus();
    }

    formPackageDisplay.addEventListener('change', updateSelectedPackage);

    document.querySelectorAll('[data-package]').forEach(function (btn) {
        btn.addEventListener('click', function () { openModal(btn.dataset.package, btn); });
    });

    closeBtn.addEventListener('click', closeModal);
    if (doneBtn) doneBtn.addEventListener('click', closeModal);
    overlay.addEventListener('click', function (e) {
        if (e.target === overlay) closeModal();
    });
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && !overlay.hidden) closeModal();
    });

    async function readError(resp) {
        if (resp.status === 429) {
            return 'Забагато заявок за короткий час. Зачекайте кілька хвилин і спробуйте ще раз.';
        }
        if (resp.status === 400) {
            try {
                var body = await resp.json();
                if (body && typeof body.error === 'string' && body.error.trim()) {
                    var text = body.error.trim().slice(0, 200);
                    return /[.!?]$/.test(text) ? text : text + '.';
                }
            } catch (err) { /* fall back to the generic text */ }
        }
        return GENERIC_ERROR;
    }

    form.addEventListener('submit', async function (e) {
        e.preventDefault();
        if (submitBtn.disabled) return;
        errorEl.hidden = true;

        var firstInvalid = null;
        fieldChecks.forEach(function (check) {
            var message = check.problem();
            setFieldError(check, message);
            if (message && !firstInvalid) firstInvalid = check.input;
        });
        if (firstInvalid) {
            firstInvalid.focus();
            return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = 'Надсилаємо…';

        var session = formSession;
        var submittedPackage = formPackageDisplay.value;
        var saved = false;
        var created = false;
        var failure = '';
        try {
            var resp = await fetch('/api/leads/landing', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: nameInput.value.trim().slice(0, 80),
                    phone: normalizePhone(phoneInput.value),
                    package: PACKAGE_LABELS[submittedPackage] || PACKAGE_LABELS.basic,
                    park: document.getElementById('formPark').value.trim(),
                    contactMethod: document.getElementById('formContact').value,
                    source: visitSource,
                    website: websiteInput ? websiteInput.value : '',
                    consent: true
                })
            });
            if (resp.ok) {
                var result = await resp.json();
                saved = !!result.success;
                created = saved && result.created === true;
            } else {
                failure = await readError(resp);
            }
        } catch (err) {
            failure = navigator.onLine === false
                ? 'Немає з\'єднання з інтернетом. Перевірте мережу й спробуйте ще раз.'
                : GENERIC_ERROR;
        }

        submitBtn.disabled = false;
        submitBtn.textContent = 'Надіслати заявку';
        if (created) track('generate_lead', { package: submittedPackage });
        if (session !== formSession) return;
        if (saved) {
            form.hidden = true;
            if (modalLead) modalLead.hidden = true;
            successEl.hidden = false;
            successEl.focus();
        } else {
            showError(failure);
        }
    });
})();
