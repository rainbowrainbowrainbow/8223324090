/**
 * login-scene.js - Decorative "blueprint" scene behind #loginScreen.
 *
 * Visual only: stable gears plus two weekday drawings, an optional garland
 * and confetti. It never touches the login form, auth state or the API.
 *
 * TEMPORARY owner preview: open `/?loginDay=preview` (or `/?loginDay=0..6`)
 * to get a weekday switcher. Remove the block marked "TEMP PREVIEW" after
 * the owner has reviewed every day on production.
 */
(function () {
    'use strict';

    const root = document.getElementById('loginScene');
    if (!root) return;

    const GEAR = 'M27 8 Q27.5 7 29 7 H35 Q36.5 7 37 8 L39 15 L43 17 L50 15 Q51.4 14.6 52.2 16 L55.8 22.2 Q56.6 23.6 55.5 24.7 L50 30 V34 L55.5 39.3 Q56.6 40.4 55.8 41.8 L52.2 48 Q51.4 49.4 50 49 L43 47 L39 49 L37 56 Q36.5 57 35 57 H29 Q27.5 57 27 56 L25 49 L21 47 L14 49 Q12.6 49.4 11.8 48 L8.2 41.8 Q7.4 40.4 8.5 39.3 L14 34 V30 L8.5 24.7 Q7.4 23.6 8.2 22.2 L11.8 16 Q12.6 14.6 14 15 L21 17 L25 15 Z M45.5 32 A13.5 13.5 0 1 0 18.5 32 A13.5 13.5 0 1 0 45.5 32 Z';
    const DAY_CODES = ['НЕДІЛЯ', 'ПОНЕДІЛОК', 'ВІВТОРОК', 'СЕРЕДА', 'ЧЕТВЕР', 'П’ЯТНИЦЯ', 'СУБОТА'];
    const DAY_SHORT = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

    // Which drawing sits in slot A / slot B on each weekday (0 = Sunday).
    const PLAN = {
        1: { a: 'cal', b: 'search' },
        2: { a: 'bulb', b: 'chat' },
        3: { a: 'mic', b: 'hat' },
        4: { a: 'cal', b: 'chat', garland: true },
        5: { a: 'hat', b: 'bulb', garland: true },
        6: { a: 'hat', b: 'search', confetti: true },
        0: { a: 'mic', b: 'chat', garland: true, confetti: true }
    };

    const ART = {
        cal: {
            caption: '41 · КАЛЕНДАР БРОНЮВАНЬ',
            svg: (ctx) => `
                <rect x="54" y="30" width="92" height="112" rx="8"/><path d="M54 56 H146 M76 22 V38 M124 22 V38"/>
                <text class="ls-num ls-mint" x="100" y="118" text-anchor="middle">${ctx.nextDate}</text>
                <g class="ls-flip"><rect class="ls-fill" x="54" y="56" width="92" height="86"/><text class="ls-num ls-gold" x="100" y="118" text-anchor="middle">${ctx.date}</text></g>`
        },
        search: {
            caption: '44 · ПОШУК КЛІЄНТА',
            svg: () => `
                <rect x="40" y="20" width="96" height="124" rx="8"/>
                <path class="ls-thin" d="M56 44 H120 M56 64 H112 M56 84 H120 M56 104 H104 M56 124 H116"/>
                <g class="ls-scan"><circle class="ls-stroke-mint" cx="118" cy="48" r="20" stroke-width="2.5"/><path d="M132 62 L156 86" stroke-width="5"/></g>`
        },
        bulb: {
            caption: '46 · ЛАМПОЧКА-ІДЕЯ · AI',
            svg: () => `
                <path d="M80 100 C 64 88, 62 50, 100 40 C 138 50, 136 88, 120 100 V118 H80 Z"/><path d="M84 126 H116 M88 134 H112"/>
                <path class="ls-stroke-mint" d="M92 100 L96 76 L100 86 L104 76 L108 100" stroke-width="1.5"/>
                <path class="ls-rays ls-blink" d="M100 26 V12 M60 44 L50 34 M140 44 L150 34 M48 76 H34 M152 76 H166"/>`
        },
        mic: {
            caption: '58 · ГОЛОСОВИЙ АСИСТЕНТ',
            svg: () => `
                <rect x="46" y="30" width="28" height="56" rx="14"/><path d="M36 70 Q36 104 60 104 Q84 104 84 70 M60 104 V130 M46 130 H74"/>
                <g class="ls-bars">
                    <rect x="104" y="50" width="8" height="60" rx="4"/>
                    <rect x="120" y="40" width="8" height="80" rx="4"/>
                    <rect x="136" y="56" width="8" height="48" rx="4"/>
                    <rect x="152" y="46" width="8" height="68" rx="4"/>
                </g>`
        },
        chat: {
            caption: '60 · ЧАТ З КЛІЄНТОМ',
            svg: () => `
                <g class="ls-msg ls-msg-1"><path d="M30 26 H118 Q126 26 126 34 V54 Q126 62 118 62 H44 L32 72 V34 Q30 26 38 26 Z"/><path d="M46 40 H108 M46 50 H90" stroke-width="1.2"/></g>
                <g class="ls-msg ls-msg-2 ls-stroke-mint"><path d="M170 76 H82 Q74 76 74 84 V104 Q74 112 82 112 H156 L168 122 V84 Q170 76 162 76 Z"/><path d="M90 90 H152 M90 100 H130" stroke-width="1.2"/></g>
                <g class="ls-msg ls-msg-3 ls-dots"><circle cx="42" cy="136" r="4"/><circle cx="56" cy="136" r="4"/><circle cx="70" cy="136" r="4"/></g>`
        },
        hat: {
            caption: '28 · КАПЕЛЮХ ФОКУСНИКА',
            // The ears are clipped above the brim (y < 79), so when they sink they vanish completely.
            svg: (ctx) => `
                <clipPath id="lsHatClip${ctx.slot}"><rect x="0" y="0" width="200" height="79"/></clipPath>
                <g clip-path="url(#lsHatClip${ctx.slot})"><g class="ls-ears"><path d="M88 74 Q80 40 90 34 Q98 40 96 74 M104 74 Q102 40 110 34 Q120 40 112 74"/></g></g>
                <path class="ls-fill" d="M60 80 H140 V86 H60 Z"/><path class="ls-fill" d="M72 86 L78 140 H122 L128 86 Z"/>
                <path class="ls-stroke-mint" d="M76 104 H124"/>
                <path class="ls-star" d="M150 50 l3 6 l6 1 l-5 4 l1 6 l-5 -3 l-5 3 l1 -6 l-5 -4 l6 -1 Z"/>`
        }
    };

    const GEARS = ['ls-gear-1', 'ls-gear-2', 'ls-gear-3', 'ls-gear-4'];
    const CONFETTI_COLORS = ['ls-c-gold', 'ls-c-mint', 'ls-c-sky', 'ls-c-pink', 'ls-c-white'];

    function gearsMarkup() {
        return GEARS.map((cls) => (
            `<svg class="ls-gear ${cls}" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><path fill-rule="evenodd" d="${GEAR}"/></svg>`
        )).join('');
    }

    function garlandMarkup() {
        const bulbs = [[80, 44], [200, 58], [400, 26], [540, 30], [740, 62], [880, 50], [1060, 20], [1200, 30]];
        return `<svg class="ls-garland" viewBox="0 0 1280 90" preserveAspectRatio="xMidYMin slice" aria-hidden="true" focusable="false">
            <path class="ls-garland-wire" d="M0 14 Q160 74 320 30 Q480 -6 640 40 Q800 82 960 32 Q1120 -4 1280 30"/>
            ${bulbs.map(([x, y], i) => `<ellipse class="ls-bulb ${CONFETTI_COLORS[i % 4]}" cx="${x}" cy="${y}" rx="7" ry="10" style="animation-delay:${(i * 0.2).toFixed(1)}s"/>`).join('')}
        </svg>`;
    }

    function confettiMarkup() {
        let html = '<div class="ls-confetti">';
        for (let i = 0; i < 26; i++) {
            const left = (((i * 149) % 1270) / 1270 * 100).toFixed(2);
            const w = 6 + (i % 3) * 3;
            const h = i % 4 === 0 ? 12 : 7;
            const round = i % 5 === 0 ? ' ls-round' : '';
            const dur = 7 + (i % 5);
            const delay = -((i * 1.3) % 9);
            html += `<i class="ls-piece ${CONFETTI_COLORS[i % 5]}${round}" style="left:${left}%;width:${w}px;height:${h}px;animation-duration:${dur}s;animation-delay:${delay.toFixed(1)}s"></i>`;
        }
        return html + '</div>';
    }

    function slotMarkup(id, slot, ctx) {
        const art = ART[id];
        if (!art) return '';
        return `<figure class="ls-slot ls-slot-${slot}">
            <svg viewBox="0 0 200 160" width="240" height="192" aria-hidden="true" focusable="false"><g class="ls-ink">${art.svg({ ...ctx, slot })}</g></svg>
            <figcaption>${art.caption}</figcaption>
        </figure>`;
    }

    function render(day) {
        const plan = PLAN[day] || PLAN[1];
        const now = new Date();
        const shift = (day - now.getDay() + 7) % 7;
        const shown = new Date(now.getFullYear(), now.getMonth(), now.getDate() + shift);
        const next = new Date(shown.getFullYear(), shown.getMonth(), shown.getDate() + 1);
        const ctx = { date: shown.getDate(), nextDate: next.getDate() };

        root.innerHTML = [
            gearsMarkup(),
            plan.garland ? garlandMarkup() : '',
            slotMarkup(plan.a, 'a', ctx),
            slotMarkup(plan.b, 'b', ctx),
            plan.confetti ? confettiMarkup() : '',
            `<p class="ls-code">EG · МЕХАНІЗМ СВЯТА · ${DAY_CODES[day]}</p>`
        ].join('');
        root.dataset.day = String(day);
    }

    let currentDay = new Date().getDay();

    // ---- TEMP PREVIEW (remove after owner review) -------------------------
    const PREVIEW_KEY = 'eg_login_day_preview';
    function readPreviewDay() {
        let raw = null;
        try {
            raw = new URLSearchParams(window.location.search).get('loginDay');
            if (raw !== null) sessionStorage.setItem(PREVIEW_KEY, raw);
            else raw = sessionStorage.getItem(PREVIEW_KEY);
        } catch (_) { /* storage may be blocked */ }
        return raw;
    }
    function mountPreviewSwitcher() {
        const screen = document.getElementById('loginScreen');
        if (!screen) return;
        const bar = document.createElement('div');
        bar.className = 'ls-preview';
        bar.setAttribute('role', 'group');
        bar.setAttribute('aria-label', 'Тимчасовий перегляд днів');
        const order = [1, 2, 3, 4, 5, 6, 0];
        bar.innerHTML = '<span class="ls-preview-label">ПРЕВ’Ю ДНЯ</span>' + order.map((d) => (
            `<button type="button" class="ls-preview-day" data-day="${d}" aria-pressed="${d === currentDay}">${DAY_SHORT[d]}</button>`
        )).join('') + '<button type="button" class="ls-preview-day ls-preview-close" aria-label="Закрити перегляд днів">×</button>';
        bar.addEventListener('click', (event) => {
            const btn = event.target.closest('button');
            if (!btn) return;
            if (btn.classList.contains('ls-preview-close')) {
                try { sessionStorage.removeItem(PREVIEW_KEY); } catch (_) { /* ignore */ }
                bar.remove();
                currentDay = new Date().getDay();
                render(currentDay);
                return;
            }
            currentDay = Number(btn.dataset.day);
            render(currentDay);
            bar.querySelectorAll('[data-day]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.day) === currentDay)));
        });
        screen.appendChild(bar);
    }
    const previewRaw = readPreviewDay();
    if (previewRaw !== null) {
        const forced = Number.parseInt(previewRaw, 10);
        if (forced >= 0 && forced <= 6) currentDay = forced;
        mountPreviewSwitcher();
    }
    // ---- /TEMP PREVIEW ----------------------------------------------------

    render(currentDay);
})();
