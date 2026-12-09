/**
 * login-scene.js - Decorative "blueprint" scene behind #loginScreen.
 *
 * Visual only: stable gears plus an optional weekday garland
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

    // Festive extras per weekday (0 = Sunday). Gears are always there.
    const PLAN = {
        4: { garland: true },
        5: { garland: true },
        6: { confetti: true },
        0: { garland: true, confetti: true }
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

    function render(day) {
        const plan = PLAN[day] || {};

        root.innerHTML = [
            '<svg class="ls-sky" aria-hidden="true" focusable="false"></svg>',
            gearsMarkup(),
            plan.garland ? garlandMarkup() : '',
            plan.confetti ? confettiMarkup() : '',
            `<p class="ls-code">EG · МЕХАНІЗМ СВЯТА · ${DAY_CODES[day]}</p>`,
            '<div class="ls-gag-layer"></div>'
        ].join('');
        root.dataset.day = String(day);
        drawSky();
    }

    // Constellation layer: stars joined by thin lines and tied to the gear rims.
    // Geometry depends on the real gear and card positions, so it is redrawn on resize.
    // Variants: a = calm free-form, b = figures (crown + party hat), c = dipper chains.
    const SKY_VARIANTS = ['a', 'b', 'c'];
    let skyVariant = 'c';
    let skyShapes = { points: [], edges: [] };
    let skyDrawnKey = '';
    function drawSky() {
        const sky = root.querySelector('.ls-sky');
        const screen = document.getElementById('loginScreen');
        const cardEl = screen ? screen.querySelector('.login-container') : null;
        if (!sky || !cardEl) return;
        const base = root.getBoundingClientRect();
        const W = base.width;
        const H = base.height;
        if (!W || !H) return;
        const key = `${skyVariant}:${W.toFixed(0)}x${H.toFixed(0)}`;
        if (key === skyDrawnKey && sky.childNodes.length) return;
        const intro = skyDrawnKey.charAt(0) !== skyVariant; // first draw or variant switch, not a resize
        skyDrawnKey = key;

        const card = cardEl.getBoundingClientRect();
        const cardLeft = card.left - base.left;
        const cardRight = card.right - base.left;
        const rim = (n) => {
            const el = root.querySelector(`.ls-gear-${n}`);
            const r = el ? el.getBoundingClientRect() : null;
            return r && r.width
                ? { x: r.left - base.left + r.width / 2, y: r.top - base.top + r.height / 2, r: r.width * 25 / 64 + 8 }
                : null;
        };
        const lx = (f) => Math.min(f * W, cardLeft - 56);
        const rx = (f) => Math.max(f * W, cardRight + 56);
        const at = (x, fy) => ({ x, y: fy * H });
        const box = (x0, x1, y0, y1) => (u, v) => ({ x: x0 + (x1 - x0) * u, y: y0 + (y1 - y0) * v });
        const ring = (pts) => pts.map((p, n) => [p, pts[(n + 1) % pts.length]]);

        let html = '';
        for (let i = 0; i < 46; i++) {
            const x = (((i * 197 + 31) % 1000) / 1000) * W;
            const y = (((i * 331 + 90) % 1000) / 1000) * H;
            const twinkle = i % 3 === 0 ? ` ls-sky-twinkle" style="animation-delay:${(-(i % 7) * 0.9).toFixed(1)}s` : '';
            html += `<circle class="ls-sky-dust${twinkle}" cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${i % 4 === 0 ? 1.5 : 1}"/>`;
        }

        let edges = [];
        if (W >= 900) {
            const g1 = rim(1);
            const g2 = rim(2);
            const g3 = rim(3);
            const g4 = rim(4);
            if (skyVariant === 'b') {
                const L = box(70, Math.max(190, Math.min(cardLeft - 70, 0.30 * W)), 0.08 * H, 0.36 * H);
                const R = box(Math.max(cardRight + 80, 0.70 * W), W - 110, 0.30 * H, 0.62 * H);
                const crown = [L(0.1, 0.9), L(0.9, 0.9), L(1, 0.25), L(0.72, 0.55), L(0.5, 0.05), L(0.28, 0.55), L(0, 0.25)];
                const apex = R(0.5, 0.08);
                const hatLeft = R(0.1, 0.92);
                const hatRight = R(0.9, 0.92);
                const tassel = R(0.66, -0.1);
                edges = ring(crown).concat([[crown[0], g1]],
                    ring([apex, hatLeft, hatRight]), [[R(0.3, 0.5), R(0.7, 0.5)], [apex, tassel], [tassel, g4], [hatRight, g3]]);
            } else if (skyVariant === 'c') {
                const h1 = at(lx(0.09), 0.42);
                const h2 = at(lx(0.15), 0.30);
                const bowl = [at(lx(0.20), 0.22), at(lx(0.29), 0.20), at(lx(0.30), 0.08), at(lx(0.19), 0.09)];
                const arc = [at(rx(0.86), 0.27), at(rx(0.77), 0.36), at(rx(0.80), 0.50), at(rx(0.90), 0.55)];
                edges = [[g1, h1], [h1, h2], [h2, bowl[0]]].concat(ring(bowl),
                    [[g4, arc[0]], [arc[0], arc[1]], [arc[1], arc[2]], [arc[2], arc[3]], [arc[3], g3]]);
            } else {
                const a = at(lx(0.06), 0.16);
                const b = at(lx(0.17), 0.08);
                const c = at(lx(0.25), 0.25);
                const d = at(lx(0.12), 0.38);
                const e = at(lx(0.30), 0.56);
                const f = at(rx(0.95), 0.42);
                const g = at(rx(0.84), 0.33);
                const h = at(rx(0.75), 0.15);
                const i = at(rx(0.70), 0.42);
                const j = at(rx(0.86), 0.58);
                const k = at(rx(0.73), 0.76);
                edges = [[a, b], [b, c], [c, d], [d, a], [d, g1], [c, e], [e, g2],
                    [g4, h], [h, g], [h, i], [g, f], [g, j], [j, g3], [j, k]];
            }
        }

        // Lines stop at the gear rim instead of running into the gear.
        const stars = [];
        const lines = [];
        edges.forEach(([p, q]) => {
            if (!p || !q) return;
            const len = Math.hypot(q.x - p.x, q.y - p.y);
            const cut = (p.r || 0) + (q.r || 0);
            if (len <= cut + 12) return;
            const ux = (q.x - p.x) / len;
            const uy = (q.y - p.y) / len;
            lines.push([
                { x: p.x + ux * (p.r || 0), y: p.y + uy * (p.r || 0) },
                { x: q.x - ux * (q.r || 0), y: q.y - uy * (q.r || 0) }
            ]);
            [p, q].forEach((s) => { if (!s.r && !stars.includes(s)) stars.push(s); });
        });
        html += lines.map(([p, q], n) => (
            `<line class="ls-sky-line" pathLength="1" x1="${p.x.toFixed(0)}" y1="${p.y.toFixed(0)}" x2="${q.x.toFixed(0)}" y2="${q.y.toFixed(0)}" style="animation-delay:${(0.3 + n * 0.09).toFixed(2)}s"/>`
        )).join('');
        html += '<g class="ls-sky-stars">' + stars.map((p, n) => (
            `<circle class="ls-sky-star ls-sky-twinkle" cx="${p.x.toFixed(0)}" cy="${p.y.toFixed(0)}" r="${(2.4 + (n % 3) * 0.7).toFixed(1)}" style="animation-delay:${(-n * 0.7).toFixed(1)}s"/>`
        )).join('') + '</g>';

        // Sky objects in the two empty pockets beside the card, plus a few four-point sparkles.
        const bodies = [];
        if (W >= 900) {
            const moon = { x: Math.min(0.29 * W, cardLeft - 90), y: 0.46 * H };
            const planet = { x: Math.max(0.72 * W, cardRight + 100), y: 0.76 * H };
            const comet = { x: Math.min(0.085 * W, cardLeft - 120), y: 0.19 * H };
            const sparkles = [[0.38, 0.07], [0.63, 0.10], [0.965, 0.33], [0.60, 0.94]];
            const still = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            const orbit = 'M-54 0 A54 23 0 1 1 54 0 A54 23 0 1 1 -54 0';
            bodies.push(moon, planet, comet);
            html += '<g class="ls-sky-stars">'
                + `<path class="ls-sky-moon" transform="translate(${moon.x.toFixed(0)} ${moon.y.toFixed(0)}) rotate(-24)" d="M0 -26 A26 26 0 1 0 18.4 18.4 A20 20 0 1 1 0 -26 Z"/>`
                + `<g class="ls-sky-planet" transform="translate(${planet.x.toFixed(0)} ${planet.y.toFixed(0)}) rotate(-18)"><path class="ls-sky-orbit" d="${orbit}"/><circle class="ls-sky-satellite" cx="${still ? -54 : 0}" r="3">${still ? '' : `<animateMotion dur="48s" repeatCount="indefinite" path="${orbit}"/>`}</circle><ellipse class="ls-sky-ring" rx="31" ry="8"/><circle r="16"/><path class="ls-sky-ring" d="M-31 0 A31 8 0 0 0 31 0"/></g>`
                + `<g class="ls-sky-comet" transform="translate(${comet.x.toFixed(0)} ${comet.y.toFixed(0)}) rotate(-148)"><path d="M6 0 H78"/><path class="ls-sky-comet-side" d="M5 -3 L52 -13 M5 3 L52 13"/><circle r="4.5"/></g>`
                + sparkles.map(([fx, fy], n) => (
                    `<path class="ls-sky-spark ls-sky-twinkle" transform="translate(${(fx * W).toFixed(0)} ${(fy * H).toFixed(0)})" d="M0 -8 L1.8 -1.8 L8 0 L1.8 1.8 L0 8 L-1.8 1.8 L-8 0 L-1.8 -1.8 Z" style="animation-delay:${(-n * 1.1).toFixed(1)}s"/>`
                )).join('')
                + '</g>';
        }

        skyShapes = { points: stars.concat(bodies), edges: lines };
        screen.classList.toggle('ls-calm', skyVariant === 'a');
        sky.classList.toggle('ls-sky-intro', intro);
        sky.setAttribute('viewBox', `0 0 ${W.toFixed(0)} ${H.toFixed(0)}`);
        sky.innerHTML = html;
    }
    if (typeof ResizeObserver === 'function') new ResizeObserver(drawSky).observe(root);
    else window.addEventListener('resize', drawSky);

    let currentDay = new Date().getDay();

    // ---- Idle gags --------------------------------------------------------
    // Rare one-off animations that play only while nobody touches the page.
    const screenEl = document.getElementById('loginScreen');
    const reduceMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
    const GAG_FIRST_MS = 90 * 1000;        // idle time before the first gag
    const GAG_MIN_MS = 3 * 60 * 1000;      // pause between gags while still idle
    const GAG_MAX_MS = 6 * 60 * 1000;
    const GAG_COLORS = ['var(--lg-gold)', 'var(--lg-mint)', 'var(--lg-sky)', 'var(--lg-pink)'];
    const DOODLES = [
        'M40 12 L47 32 L68 32 L51 45 L57 66 L40 53 L23 66 L29 45 L12 32 L33 32 Z',
        'M16 66 H64 V44 H16 Z M16 54 H64 M40 44 V30 M40 30 q-5 -7 0 -12 q5 5 0 12',
        'M22 68 V14 L58 26 L22 38'
    ];
    let gagTimer = null;
    let gagBusy = false;
    let lastGag = '';
    let lastActivity = 0;

    const rand = (min, max) => min + Math.random() * (max - min);
    const pick = (list) => list[Math.floor(Math.random() * list.length)];

    function gagStage() {
        const layer = root.querySelector('.ls-gag-layer');
        const card = screenEl && screenEl.querySelector('.login-container');
        if (!layer || !card) return null;
        const base = root.getBoundingClientRect();
        const c = card.getBoundingClientRect();
        return {
            layer,
            width: base.width,
            height: base.height,
            card: { left: c.left - base.left, right: c.right - base.left },
            local: (el) => {
                const r = el.getBoundingClientRect();
                return { left: r.left - base.left, top: r.top - base.top, width: r.width, height: r.height };
            }
        };
    }

    function addNode(layer, html) {
        const holder = document.createElement('div');
        holder.innerHTML = html.trim();
        const node = holder.firstChild;
        layer.appendChild(node);
        return node;
    }

    // The emptiest 2x2 block of grid cells: far from gears, constellation stars and lines.
    function quietSpot(stage) {
        const gears = Array.from(root.querySelectorAll('.ls-gear')).map((el) => stage.local(el)).filter((r) => r.width)
            .map((r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2, r: r.width * 0.42 }));
        const toSegment = (p, a, b) => {
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
            return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
        };
        const spots = [];
        for (let x = 80; x <= stage.width - 160; x += 40) {
            if (x + 80 > stage.card.left - 60 && x < stage.card.right + 60) continue;
            for (let y = 120; y <= stage.height - 200; y += 40) {
                const p = { x: x + 40, y: y + 40 };
                let room = Infinity;
                gears.forEach((g) => { room = Math.min(room, Math.hypot(p.x - g.x, p.y - g.y) - g.r); });
                skyShapes.points.forEach((s) => { room = Math.min(room, Math.hypot(p.x - s.x, p.y - s.y)); });
                skyShapes.edges.forEach(([a, b]) => { room = Math.min(room, toSegment(p, a, b)); });
                spots.push({ x, y, room });
            }
        }
        spots.sort((m, n) => n.room - m.room);
        const roomy = spots.filter((s) => s.room >= 80).slice(0, 4);
        if (roomy.length) return pick(roomy);
        return spots.length && spots[0].room >= 60 ? spots[0] : null;
    }

    // A pencil sketches a small doodle inside a 2x2 block of grid cells, then an eraser wipes it.
    function gagPencil(done) {
        const stage = gagStage();
        const spot = stage ? quietSpot(stage) : null;
        if (!spot) return done();
        const { x, y } = spot;
        const svg = addNode(stage.layer, `<svg class="ls-doodle" style="left:${x}px;top:${y}px" viewBox="0 0 80 80" width="80" height="80" aria-hidden="true" focusable="false">
            <path class="ls-doodle-line" d="${pick(DOODLES)}"/>
            <g class="ls-pencil"><path class="ls-pencil-tip" d="M0 0 l3 -9 l6 6 Z"/><path d="M3 -9 L9 -3 L30 -24 L24 -30 Z"/></g>
            <rect class="ls-eraser" x="-22" y="30" width="22" height="14" rx="3" opacity="0"/>
        </svg>`);
        const line = svg.querySelector('.ls-doodle-line');
        const pencil = svg.querySelector('.ls-pencil');
        const eraser = svg.querySelector('.ls-eraser');
        const length = line.getTotalLength();
        const drawMs = 3000;
        let startedAt = 0;
        line.style.strokeDasharray = String(length);
        line.style.strokeDashoffset = String(length);

        function erase() {
            if (!svg.isConnected) return done();
            eraser.animate([
                { transform: 'translate(0, 0)', opacity: 1 },
                { transform: 'translate(96px, -10px)', opacity: 1 },
                { transform: 'translate(10px, 12px)', opacity: 1 },
                { transform: 'translate(104px, 6px)', opacity: 1 },
                { transform: 'translate(104px, 6px)', opacity: 0 }
            ], { duration: 1500, easing: 'ease-in-out' });
            line.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 1200, delay: 200, fill: 'forwards' });
            setTimeout(() => { svg.remove(); done(); }, 1600);
        }
        function frame(now) {
            if (!svg.isConnected) return done();
            if (!startedAt) startedAt = now;
            const t = Math.min(1, (now - startedAt) / drawMs);
            const point = line.getPointAtLength(length * t);
            line.style.strokeDashoffset = String(length * (1 - t));
            pencil.setAttribute('transform', `translate(${point.x.toFixed(1)} ${point.y.toFixed(1)})`);
            if (t < 1) return requestAnimationFrame(frame);
            pencil.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: 'forwards' });
            setTimeout(erase, 4000);
        }
        requestAnimationFrame(frame);
    }

    // A balloon drifts up from the bottom edge and pops on a tooth of the top-right gear.
    function gagBalloon(done) {
        const stage = gagStage();
        const gearEl = root.querySelector('.ls-gear-4');
        if (!stage || !gearEl) return done();
        const gear = stage.local(gearEl);
        if (!gear.width || stage.width - stage.card.right < 300) return done();
        const reach = (gear.width * 25 / 64 + 16) * 0.707;
        const target = { x: gear.left + gear.width / 2 - reach, y: gear.top + gear.height / 2 + reach };
        // Take off well to the left of the bottom-right gear so the first gear it meets is the target.
        const blockerEl = root.querySelector('.ls-gear-3');
        const blocker = blockerEl ? stage.local(blockerEl) : null;
        let startX = target.x - rand(160, 260);
        if (blocker && blocker.width) startX = Math.min(startX, blocker.left - 50 - rand(0, 60));
        if (startX < stage.card.right + 40) return done();
        const start = { x: startX, y: stage.height + 30 };
        const dx = target.x - start.x;
        const dy = target.y - start.y;
        const color = pick(GAG_COLORS);
        const balloon = addNode(stage.layer, `<svg class="ls-balloon" style="left:${(start.x - 20).toFixed(0)}px;top:${(start.y - 20).toFixed(0)}px;stroke:${color}" viewBox="0 0 40 76" width="40" height="76" aria-hidden="true" focusable="false">
            <path class="ls-balloon-string" d="M20 40 q-6 12 2 34"/><ellipse cx="20" cy="20" rx="14" ry="17"/><path d="M17 37 L23 37 L20 41 Z"/>
        </svg>`);
        const flight = balloon.animate([
            { transform: 'translate(0, 0) rotate(0deg)' },
            { transform: `translate(${(dx * 0.1 - 8).toFixed(0)}px, ${(dy * 0.4).toFixed(0)}px) rotate(-5deg)` },
            { transform: `translate(${(dx * 0.45 + 8).toFixed(0)}px, ${(dy * 0.72).toFixed(0)}px) rotate(5deg)` },
            { transform: `translate(${dx.toFixed(0)}px, ${dy.toFixed(0)}px) rotate(0deg)` }
        ], { duration: 9000, easing: 'ease-in-out', fill: 'forwards' });
        flight.onfinish = () => {
            const live = balloon.isConnected;
            balloon.remove();
            if (!live) return done();
            for (let i = 0; i < 9; i++) {
                const angle = (Math.PI * 2 * i) / 9 + rand(-0.3, 0.3);
                const far = rand(28, 60);
                const px = Math.cos(angle) * far;
                const py = Math.sin(angle) * far;
                const piece = addNode(stage.layer, `<i class="ls-pop" style="left:${target.x.toFixed(0)}px;top:${target.y.toFixed(0)}px;background:${i % 3 ? pick(GAG_COLORS) : color}"></i>`);
                piece.animate([
                    { transform: 'translate(0, 0) rotate(0deg)', opacity: 1 },
                    { transform: `translate(${px.toFixed(0)}px, ${py.toFixed(0)}px) rotate(${(angle * 90).toFixed(0)}deg)`, opacity: 1, offset: 0.45 },
                    { transform: `translate(${(px * 1.1).toFixed(0)}px, ${(py + 46).toFixed(0)}px) rotate(${(angle * 150).toFixed(0)}deg)`, opacity: 0 }
                ], { duration: 1500, easing: 'ease-out', fill: 'forwards' }).onfinish = () => piece.remove();
            }
            setTimeout(done, 1600);
        };
    }

    // A shooting star crosses the screen and lights up the gears it passes.
    function gagStar(done) {
        const stage = gagStage();
        if (!stage) return done();
        // The path always runs through the hubs of two gears.
        const hubs = [1, 2, 3, 4].map((n) => {
            const el = root.querySelector(`.ls-gear-${n}`);
            const r = el ? stage.local(el) : null;
            return r && r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
        });
        const routes = [[hubs[3], hubs[1]], [hubs[3], hubs[0]], [hubs[0], hubs[2]]].filter(([p, q]) => p && q);
        if (!routes.length) return done();
        const [first, second] = pick(routes);
        const gap = Math.hypot(second.x - first.x, second.y - first.y) || 1;
        const ux = (second.x - first.x) / gap;
        const uy = (second.y - first.y) / gap;
        const offscreen = (p, sx, sy) => {
            let { x, y } = p;
            while (x > -140 && x < stage.width + 140 && y > -140 && y < stage.height + 140) { x += sx * 20; y += sy * 20; }
            return { x, y };
        };
        const from = offscreen(first, -ux, -uy);
        const to = offscreen(second, ux, uy);
        const vx = to.x - from.x;
        const vy = to.y - from.y;
        const angle = Math.atan2(vy, vx);
        const duration = Math.round(Math.hypot(vx, vy) / 1.1);
        const pose = (p) => `translate(${(p.x - 120).toFixed(0)}px, ${p.y.toFixed(0)}px) rotate(${angle.toFixed(3)}rad)`;
        const star = addNode(stage.layer, '<i class="ls-shoot"></i>');
        star.animate([{ transform: pose(from) }, { transform: pose(to) }], { duration, easing: 'linear', fill: 'forwards' })
            .onfinish = () => { star.remove(); setTimeout(done, 900); };
        root.querySelectorAll('.ls-gear').forEach((gearEl) => {
            const g = stage.local(gearEl);
            if (!g.width) return;
            const cx = g.left + g.width / 2 - from.x;
            const cy = g.top + g.height / 2 - from.y;
            const t = (cx * vx + cy * vy) / (vx * vx + vy * vy);
            const miss = Math.abs(cx * vy - cy * vx) / Math.hypot(vx, vy);
            if (t < 0 || t > 1 || miss > g.width * 0.45) return;
            gearEl.animate([
                { strokeOpacity: 0.55, stroke: '#FFC640' },
                { strokeOpacity: 1, stroke: '#FFE29A' },
                { strokeOpacity: 0.55, stroke: '#FFC640' }
            ], { duration: 1100, delay: Math.max(0, t * duration - 150), easing: 'ease-out' });
        });
    }

    // A glint runs down the comet's tail and the head flares for a moment.
    function gagComet(done) {
        const comet = root.querySelector('.ls-sky-comet');
        const head = comet && comet.querySelector('circle');
        if (!head) return done();
        comet.insertAdjacentHTML('beforeend', '<circle class="ls-sky-glint" r="2.6"/>');
        const glint = comet.lastElementChild;
        glint.animate([
            { transform: 'translateX(78px)', opacity: 0 },
            { opacity: 1, offset: 0.25 },
            { transform: 'translateX(8px)', opacity: 1 }
        ], { duration: 1100, easing: 'ease-in', fill: 'forwards' });
        head.animate([
            { transform: 'scale(1)' },
            { transform: 'scale(2.1)' },
            { transform: 'scale(1)' }
        ], { duration: 900, delay: 1050, easing: 'ease-out' });
        // Timers, not onfinish: a resize may redraw the sky and drop these nodes mid-way.
        setTimeout(() => glint.remove(), 1150);
        setTimeout(done, 2600);
    }

    // A small star lights up inside the crescent moon and fades away.
    function gagMoon(done) {
        const moon = root.querySelector('.ls-sky-moon');
        if (!moon) return done();
        moon.insertAdjacentHTML('afterend', `<g transform="${moon.getAttribute('transform')}"><g transform="translate(11 -5)">`
            + '<path class="ls-sky-spark" d="M0 -8 L1.8 -1.8 L8 0 L1.8 1.8 L0 8 L-1.8 1.8 L-8 0 L-1.8 -1.8 Z"/></g></g>');
        const holder = moon.nextElementSibling;
        holder.querySelector('path').animate([
            { transform: 'scale(0) rotate(-40deg)', opacity: 0 },
            { transform: 'scale(1.15) rotate(0deg)', opacity: 1, offset: 0.22 },
            { transform: 'scale(.8) rotate(0deg)', opacity: 0.7, offset: 0.45 },
            { transform: 'scale(1.1) rotate(0deg)', opacity: 1, offset: 0.7 },
            { transform: 'scale(0) rotate(40deg)', opacity: 0 }
        ], { duration: 3200, easing: 'ease-in-out', fill: 'both' });
        setTimeout(() => { holder.remove(); done(); }, 3300);
    }

    const GAGS = { pencil: gagPencil, balloon: gagBalloon, star: gagStar, comet: gagComet, moon: gagMoon };

    function canPlayGag() {
        return Boolean(screenEl) && !screenEl.classList.contains('hidden') && !document.hidden
            && !reduceMotion.matches && window.innerWidth >= 1024 && typeof root.animate === 'function';
    }
    function scheduleGag(ms) {
        clearTimeout(gagTimer);
        gagTimer = setTimeout(() => {
            if (gagBusy || !canPlayGag()) return scheduleGag(GAG_FIRST_MS);
            playGag();
            scheduleGag(rand(GAG_MIN_MS, GAG_MAX_MS));
        }, ms);
    }
    function playGag(name) {
        if (gagBusy || !canPlayGag()) return;
        const names = Object.keys(GAGS);
        const next = GAGS[name] ? name : pick(names.filter((n) => n !== lastGag));
        lastGag = next;
        gagBusy = true;
        GAGS[next](() => { gagBusy = false; });
    }
    function onActivity() {
        const now = Date.now();
        if (now - lastActivity < 1000) return;
        lastActivity = now;
        scheduleGag(GAG_FIRST_MS);
    }
    ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'].forEach((type) => {
        window.addEventListener(type, onActivity, { passive: true });
    });
    scheduleGag(GAG_FIRST_MS);
    // ---- /Idle gags -------------------------------------------------------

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
    // `/?loginSky=a|b|c` shows a constellation variant switcher for the owner.
    let skyRaw = null;
    try { skyRaw = new URLSearchParams(window.location.search).get('loginSky'); } catch (_) { /* ignore */ }
    if (skyRaw !== null) {
        if (SKY_VARIANTS.includes(skyRaw)) skyVariant = skyRaw;
        const screen = document.getElementById('loginScreen');
        const skyBar = document.createElement('div');
        const labels = { a: 'А · Тихе', b: 'Б · Фігури', c: 'В · Ківш' };
        skyBar.className = 'ls-preview ls-preview-sky';
        skyBar.setAttribute('role', 'group');
        skyBar.setAttribute('aria-label', 'Тимчасовий вибір сузір’я');
        skyBar.innerHTML = '<span class="ls-preview-label">СУЗІР’Я</span>' + SKY_VARIANTS.map((v) => (
            `<button type="button" class="ls-preview-day" data-sky="${v}" aria-pressed="${v === skyVariant}">${labels[v]}</button>`
        )).join('');
        skyBar.addEventListener('click', (event) => {
            const btn = event.target.closest('button[data-sky]');
            if (!btn) return;
            skyVariant = btn.dataset.sky;
            drawSky();
            skyBar.querySelectorAll('[data-sky]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sky === skyVariant)));
        });
        if (screen) screen.appendChild(skyBar);
    }

    // `/?loginGag=pencil|balloon|star|comet|moon` plays one idle gag right away for review.
    let previewGag = null;
    try { previewGag = new URLSearchParams(window.location.search).get('loginGag'); } catch (_) { /* ignore */ }
    if (previewGag) setTimeout(() => playGag(previewGag), 1200);
    // ---- /TEMP PREVIEW ----------------------------------------------------

    render(currentDay);
})();
