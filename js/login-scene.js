/**
 * login-scene.js - Decorative "blueprint" scene behind #loginScreen.
 *
 * Visual only: stable gears, a constellation sky, an optional weekday garland
 * and confetti, plus rare idle animations. It never touches the login form,
 * auth state or the API. Everything stops while #loginScreen is hidden.
 */
(function () {
    'use strict';

    const root = document.getElementById('loginScene');
    const screenEl = document.getElementById('loginScreen');
    if (!root || !screenEl) return;

    const GEAR = 'M27 8 Q27.5 7 29 7 H35 Q36.5 7 37 8 L39 15 L43 17 L50 15 Q51.4 14.6 52.2 16 L55.8 22.2 Q56.6 23.6 55.5 24.7 L50 30 V34 L55.5 39.3 Q56.6 40.4 55.8 41.8 L52.2 48 Q51.4 49.4 50 49 L43 47 L39 49 L37 56 Q36.5 57 35 57 H29 Q27.5 57 27 56 L25 49 L21 47 L14 49 Q12.6 49.4 11.8 48 L8.2 41.8 Q7.4 40.4 8.5 39.3 L14 34 V30 L8.5 24.7 Q7.4 23.6 8.2 22.2 L11.8 16 Q12.6 14.6 14 15 L21 17 L25 15 Z M45.5 32 A13.5 13.5 0 1 0 18.5 32 A13.5 13.5 0 1 0 45.5 32 Z';
    const SPARK = 'M0 -8 L1.8 -1.8 L8 0 L1.8 1.8 L0 8 L-1.8 1.8 L-8 0 L-1.8 -1.8 Z';
    const DAY_CODES = ['НЕДІЛЯ', 'ПОНЕДІЛОК', 'ВІВТОРОК', 'СЕРЕДА', 'ЧЕТВЕР', 'П’ЯТНИЦЯ', 'СУБОТА'];

    // Below this width the sky keeps only the small dust stars and no idle
    // animations play; the CSS compact layout (css/auth.css) uses the same edge.
    const FULL_SCENE_MIN_WIDTH = 900;

    // Festive extras per weekday (0 = Sunday). Gears are always there.
    const PLAN = {
        4: { garland: true },
        5: { garland: true },
        6: { confetti: true },
        0: { garland: true, confetti: true }
    };

    const GEARS = ['ls-gear-1', 'ls-gear-2', 'ls-gear-3', 'ls-gear-4'];
    const CONFETTI_COLORS = ['ls-c-gold', 'ls-c-mint', 'ls-c-sky', 'ls-c-pink', 'ls-c-white'];

    const reduceMotion = typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : { matches: false };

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
        skyDrawnKey = '';
        drawSky();
    }

    function distanceToSegment(p, a, b) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
    }

    // Constellation layer: the Big Dipper, its stars joined by thin lines and tied
    // to the gear rims. Geometry depends on the real gear and card positions, so
    // it is redrawn (debounced) when the scene changes size.
    let skyShapes = { points: [], edges: [] };
    let skyDrawnKey = '';
    function drawSky() {
        const sky = root.querySelector('.ls-sky');
        const cardEl = screenEl.querySelector('.login-container');
        if (!sky || !cardEl) return;
        const base = root.getBoundingClientRect();
        const W = base.width;
        const H = base.height;
        if (!W || !H) return;
        const still = Boolean(reduceMotion.matches);
        const card = cardEl.getBoundingClientRect();
        // The card's top-left is left out of the key: its entry animation moves it a few pixels.
        const key = `${W.toFixed(0)}x${H.toFixed(0)}:${card.width.toFixed(0)}x${card.height.toFixed(0)}:${still ? 'still' : 'move'}`;
        if (key === skyDrawnKey && sky.childNodes.length) return;
        const intro = !skyDrawnKey; // first draw only, not a resize
        skyDrawnKey = key;

        const cardBox = {
            left: card.left - base.left,
            right: card.right - base.left,
            top: card.top - base.top,
            bottom: card.bottom - base.top
        };
        const cardLeft = cardBox.left;
        const cardRight = cardBox.right;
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
        const ring = (pts) => pts.map((p, n) => [p, pts[(n + 1) % pts.length]]);
        const full = W >= FULL_SCENE_MIN_WIDTH;

        let html = '';
        for (let i = 0; i < 46; i++) {
            const x = (((i * 197 + 31) % 1000) / 1000) * W;
            const y = (((i * 331 + 90) % 1000) / 1000) * H;
            const twinkle = i % 3 === 0 ? ` ls-sky-twinkle" style="animation-delay:${(-(i % 7) * 0.9).toFixed(1)}s` : '';
            html += `<circle class="ls-sky-dust${twinkle}" cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${i % 4 === 0 ? 1.5 : 1}"/>`;
        }

        const gears = [1, 2, 3, 4].map(rim);
        let edges = [];
        if (full) {
            const [g1, , g3, g4] = gears;
            const h1 = at(lx(0.09), 0.42);
            const h2 = at(lx(0.15), 0.30);
            const bowl = [at(lx(0.20), 0.22), at(lx(0.29), 0.20), at(lx(0.30), 0.08), at(lx(0.19), 0.09)];
            const arc = [at(rx(0.86), 0.27), at(rx(0.77), 0.36), at(rx(0.80), 0.50), at(rx(0.90), 0.55)];
            edges = [[g1, h1], [h1, h2], [h2, bowl[0]]].concat(ring(bowl),
                [[g4, arc[0]], [arc[0], arc[1]], [arc[1], arc[2]], [arc[2], arc[3]], [arc[3], g3]]);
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

        // Sky objects in the two empty pockets beside the card, plus five four-point
        // sparkles. Each object takes the first candidate spot that keeps clear of the
        // gears, the card, the constellation and the objects placed before it; if no
        // spot is clear (narrow or low windows) the object is left out.
        const bodies = [];
        if (full) {
            const placed = [];
            const clear = (p, r) => {
                if (p.x - r < 0 || p.x + r > W || p.y - r < 0 || p.y + r > H) return false;
                if (p.x + r > cardBox.left - 16 && p.x - r < cardBox.right + 16
                    && p.y + r > cardBox.top - 16 && p.y - r < cardBox.bottom + 16) return false;
                if (gears.some((g) => g && Math.hypot(p.x - g.x, p.y - g.y) < g.r + r + 6)) return false;
                if (stars.some((s) => Math.hypot(p.x - s.x, p.y - s.y) < r + 10)) return false;
                if (lines.some(([a, b]) => distanceToSegment(p, a, b) < r + 6)) return false;
                return !placed.some((o) => Math.hypot(p.x - o.x, p.y - o.y) < o.r + r + 10);
            };
            const place = (candidates, r) => {
                const spot = candidates.find((p) => clear(p, r)) || null;
                if (spot) placed.push({ x: spot.x, y: spot.y, r });
                return spot;
            };
            const nudges = [[0, 0], [0, -0.07], [0, 0.07], [-0.03, 0], [-0.03, -0.07], [-0.03, 0.07], [0, -0.14], [0, 0.14]];
            const around = (x, y, flipX) => nudges.map(([dx, dy]) => ({ x: x + (flipX ? -dx : dx) * W, y: y + dy * H }));

            // The comet's tail points up-left; its clear circle sits on the middle of the tail.
            const cometHead = place(around(Math.min(0.085 * W, cardLeft - 120), 0.19 * H, false)
                .map((p) => ({ x: p.x - 33, y: p.y - 21 })), 44);
            const comet = cometHead ? { x: cometHead.x + 33, y: cometHead.y + 21 } : null;
            const moon = place(around(Math.min(0.29 * W, cardLeft - 90), 0.46 * H, false), 30);
            const planet = place(around(Math.max(0.72 * W, cardRight + 100), 0.76 * H, true), 58);
            const sparkles = [[0.38, 0.07], [0.63, 0.10], [0.965, 0.33], [0.60, 0.94], [0.40, 0.955]]
                .map(([fx, fy]) => place([{ x: fx * W, y: fy * H }], 10))
                .filter(Boolean);

            const orbit = 'M-54 0 A54 23 0 1 1 54 0 A54 23 0 1 1 -54 0';
            [moon, planet, comet].forEach((b) => { if (b) bodies.push(b); });
            html += '<g class="ls-sky-stars">'
                + (moon ? `<path class="ls-sky-moon" transform="translate(${moon.x.toFixed(0)} ${moon.y.toFixed(0)}) rotate(-24)" d="M0 -26 A26 26 0 1 0 18.4 18.4 A20 20 0 1 1 0 -26 Z"/>` : '')
                + (planet ? `<g class="ls-sky-planet" transform="translate(${planet.x.toFixed(0)} ${planet.y.toFixed(0)}) rotate(-18)"><path class="ls-sky-orbit" d="${orbit}"/><circle class="ls-sky-satellite" cx="${still ? -54 : 0}" r="3">${still ? '' : `<animateMotion dur="48s" repeatCount="indefinite" path="${orbit}"/>`}</circle><ellipse class="ls-sky-ring" rx="31" ry="8"/><circle r="16"/><path class="ls-sky-ring" d="M-31 0 A31 8 0 0 0 31 0"/></g>` : '')
                + (comet ? `<g class="ls-sky-comet" transform="translate(${comet.x.toFixed(0)} ${comet.y.toFixed(0)}) rotate(-148)"><path d="M6 0 H78"/><path class="ls-sky-comet-side" d="M5 -3 L52 -13 M5 3 L52 13"/><circle r="4.5"/></g>` : '')
                + sparkles.map((p, n) => (
                    `<path class="ls-sky-spark ls-sky-twinkle" transform="translate(${p.x.toFixed(0)} ${p.y.toFixed(0)})" d="${SPARK}" style="animation-delay:${(-n * 1.1).toFixed(1)}s"/>`
                )).join('')
                + '</g>';
        }

        skyShapes = { points: stars.concat(bodies), edges: lines };
        sky.classList.toggle('ls-sky-intro', intro);
        sky.setAttribute('viewBox', `0 0 ${W.toFixed(0)} ${H.toFixed(0)}`);
        sky.innerHTML = html;
    }

    // Redraw once the size settles instead of on every pixel of a window drag.
    let skyResizeTimer = null;
    function scheduleSky() {
        clearTimeout(skyResizeTimer);
        const sky = root.querySelector('.ls-sky');
        if (!sky || !sky.childNodes.length) return drawSky();
        skyResizeTimer = setTimeout(drawSky, 180);
    }
    // The card is watched too: web fonts and the login error line change its size
    // without resizing the scene, and the sky objects are placed around it.
    const cardEl = screenEl.querySelector('.login-container');
    if (typeof ResizeObserver === 'function') {
        const observer = new ResizeObserver(scheduleSky);
        observer.observe(root);
        if (cardEl) observer.observe(cardEl);
    } else {
        window.addEventListener('resize', scheduleSky);
    }
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(scheduleSky).catch(() => {});

    // ---- Idle gags --------------------------------------------------------
    // Rare one-off animations that play only while nobody touches the page.
    const GAG_FIRST_MS = 90 * 1000;        // quiet time before a gag may play
    const GAG_MIN_MS = 3 * 60 * 1000;      // pause between gags while still idle
    const GAG_MAX_MS = 6 * 60 * 1000;
    const GAG_COLORS = ['var(--lg-gold)', 'var(--lg-mint)', 'var(--lg-sky)', 'var(--lg-pink)'];
    const DOODLES = [
        'M40 12 L47 32 L68 32 L51 45 L57 66 L40 53 L23 66 L29 45 L12 32 L33 32 Z',
        'M16 66 H64 V44 H16 Z M16 54 H64 M40 44 V30 M40 30 q-5 -7 0 -12 q5 5 0 12',
        'M22 68 V14 L58 26 L22 38'
    ];
    let gagTimer = null;
    let nextGagAt = 0;
    let gagRun = null;
    let lastGag = '';
    let lastActivity = 0;
    let active = false;

    const rand = (min, max) => min + Math.random() * (max - min);
    const pick = (list) => list[Math.floor(Math.random() * list.length)];

    // One running gag: every node, animation and timer it creates is tracked so the
    // gag can be stopped at once (typing, hiding the screen, reduced motion).
    function createRun() {
        const run = {
            over: false,
            nodes: [],
            anims: [],
            timers: [],
            node(el) { run.nodes.push(el); return el; },
            anim(a) { run.anims.push(a); return a; },
            later(fn, ms) {
                run.timers.push(setTimeout(() => { if (!run.over) fn(); }, ms));
            },
            end() {
                if (run.over) return;
                run.over = true;
                if (gagRun === run) gagRun = null;
            }
        };
        return run;
    }

    function stopGag() {
        const run = gagRun;
        if (!run) return;
        run.over = true;
        gagRun = null;
        run.timers.forEach(clearTimeout);
        run.anims.forEach((a) => { try { a.cancel(); } catch (_) { /* already gone */ } });
        run.nodes.forEach((el) => el.remove());
    }

    function gagStage() {
        const layer = root.querySelector('.ls-gag-layer');
        const card = screenEl.querySelector('.login-container');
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

    function addNode(run, parent, html) {
        const holder = document.createElement('div');
        holder.innerHTML = html.trim();
        const node = holder.firstChild;
        parent.appendChild(node);
        return run.node(node);
    }

    // The emptiest 2x2 block of grid cells: far from gears, constellation stars and lines.
    function quietSpot(stage) {
        const gears = Array.from(root.querySelectorAll('.ls-gear')).map((el) => stage.local(el)).filter((r) => r.width)
            .map((r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2, r: r.width * 0.42 }));
        const spots = [];
        for (let x = 80; x <= stage.width - 160; x += 40) {
            if (x + 80 > stage.card.left - 60 && x < stage.card.right + 60) continue;
            for (let y = 120; y <= stage.height - 200; y += 40) {
                const p = { x: x + 40, y: y + 40 };
                let room = Infinity;
                gears.forEach((g) => { room = Math.min(room, Math.hypot(p.x - g.x, p.y - g.y) - g.r); });
                skyShapes.points.forEach((s) => { room = Math.min(room, Math.hypot(p.x - s.x, p.y - s.y) - (s.r || 0)); });
                skyShapes.edges.forEach(([a, b]) => { room = Math.min(room, distanceToSegment(p, a, b)); });
                spots.push({ x, y, room });
            }
        }
        spots.sort((m, n) => n.room - m.room);
        const roomy = spots.filter((s) => s.room >= 80).slice(0, 4);
        if (roomy.length) return pick(roomy);
        return spots.length && spots[0].room >= 60 ? spots[0] : null;
    }

    // Every gag returns false, before drawing anything, when it has no room to play.

    // A pencil sketches a small doodle inside a 2x2 block of grid cells, then an eraser wipes it.
    function gagPencil(run) {
        const stage = gagStage();
        const spot = stage ? quietSpot(stage) : null;
        if (!spot) return false;
        const { x, y } = spot;
        const svg = addNode(run, stage.layer, `<svg class="ls-doodle" style="left:${x}px;top:${y}px" viewBox="0 0 80 80" width="80" height="80" aria-hidden="true" focusable="false">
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
            run.anim(eraser.animate([
                { transform: 'translate(0, 0)', opacity: 1 },
                { transform: 'translate(96px, -10px)', opacity: 1 },
                { transform: 'translate(10px, 12px)', opacity: 1 },
                { transform: 'translate(104px, 6px)', opacity: 1 },
                { transform: 'translate(104px, 6px)', opacity: 0 }
            ], { duration: 1500, easing: 'ease-in-out' }));
            run.anim(line.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 1200, delay: 200, fill: 'forwards' }));
            run.later(() => { svg.remove(); run.end(); }, 1600);
        }
        function frame(now) {
            if (run.over) return;
            if (!startedAt) startedAt = now;
            const t = Math.min(1, (now - startedAt) / drawMs);
            const point = line.getPointAtLength(length * t);
            line.style.strokeDashoffset = String(length * (1 - t));
            pencil.setAttribute('transform', `translate(${point.x.toFixed(1)} ${point.y.toFixed(1)})`);
            if (t < 1) return requestAnimationFrame(frame);
            run.anim(pencil.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: 'forwards' }));
            run.later(erase, 4000);
        }
        requestAnimationFrame(frame);
        return true;
    }

    // A balloon drifts up from the bottom edge and pops on a tooth of the top-right gear.
    function gagBalloon(run) {
        const stage = gagStage();
        const gearEl = root.querySelector('.ls-gear-4');
        if (!stage || !gearEl) return false;
        const gear = stage.local(gearEl);
        if (!gear.width || stage.width - stage.card.right < 300) return false;
        const reach = (gear.width * 25 / 64 + 16) * 0.707;
        const target = { x: gear.left + gear.width / 2 - reach, y: gear.top + gear.height / 2 + reach };
        // Take off well to the left of the bottom-right gear so the first gear it meets is the target.
        const blockerEl = root.querySelector('.ls-gear-3');
        const blocker = blockerEl ? stage.local(blockerEl) : null;
        let startX = target.x - rand(160, 260);
        if (blocker && blocker.width) startX = Math.min(startX, blocker.left - 50 - rand(0, 60));
        if (startX < stage.card.right + 40) return false;
        const start = { x: startX, y: stage.height + 30 };
        const dx = target.x - start.x;
        const dy = target.y - start.y;
        const color = pick(GAG_COLORS);
        const balloon = addNode(run, stage.layer, `<svg class="ls-balloon" style="left:${(start.x - 20).toFixed(0)}px;top:${(start.y - 20).toFixed(0)}px;stroke:${color}" viewBox="0 0 40 76" width="40" height="76" aria-hidden="true" focusable="false">
            <path class="ls-balloon-string" d="M20 40 q-6 12 2 34"/><ellipse cx="20" cy="20" rx="14" ry="17"/><path d="M17 37 L23 37 L20 41 Z"/>
        </svg>`);
        const flight = run.anim(balloon.animate([
            { transform: 'translate(0, 0) rotate(0deg)' },
            { transform: `translate(${(dx * 0.1 - 8).toFixed(0)}px, ${(dy * 0.4).toFixed(0)}px) rotate(-5deg)` },
            { transform: `translate(${(dx * 0.45 + 8).toFixed(0)}px, ${(dy * 0.72).toFixed(0)}px) rotate(5deg)` },
            { transform: `translate(${dx.toFixed(0)}px, ${dy.toFixed(0)}px) rotate(0deg)` }
        ], { duration: 9000, easing: 'ease-in-out', fill: 'forwards' }));
        flight.onfinish = () => {
            if (run.over) return;
            const live = balloon.isConnected;
            balloon.remove();
            if (!live) return run.end();
            for (let i = 0; i < 9; i++) {
                const angle = (Math.PI * 2 * i) / 9 + rand(-0.3, 0.3);
                const far = rand(28, 60);
                const px = Math.cos(angle) * far;
                const py = Math.sin(angle) * far;
                const piece = addNode(run, stage.layer, `<i class="ls-pop" style="left:${target.x.toFixed(0)}px;top:${target.y.toFixed(0)}px;background:${i % 3 ? pick(GAG_COLORS) : color}"></i>`);
                run.anim(piece.animate([
                    { transform: 'translate(0, 0) rotate(0deg)', opacity: 1 },
                    { transform: `translate(${px.toFixed(0)}px, ${py.toFixed(0)}px) rotate(${(angle * 90).toFixed(0)}deg)`, opacity: 1, offset: 0.45 },
                    { transform: `translate(${(px * 1.1).toFixed(0)}px, ${(py + 46).toFixed(0)}px) rotate(${(angle * 150).toFixed(0)}deg)`, opacity: 0 }
                ], { duration: 1500, easing: 'ease-out', fill: 'forwards' })).onfinish = () => piece.remove();
            }
            run.later(() => run.end(), 1600);
        };
        return true;
    }

    // A shooting star crosses the screen and lights up the gears it passes.
    function gagStar(run) {
        const stage = gagStage();
        if (!stage) return false;
        // The path always runs through the hubs of two gears.
        const hubs = [1, 2, 3, 4].map((n) => {
            const el = root.querySelector(`.ls-gear-${n}`);
            const r = el ? stage.local(el) : null;
            return r && r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
        });
        const routes = [[hubs[3], hubs[1]], [hubs[3], hubs[0]], [hubs[0], hubs[2]]].filter(([p, q]) => p && q);
        if (!routes.length) return false;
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
        const star = addNode(run, stage.layer, '<i class="ls-shoot"></i>');
        run.anim(star.animate([{ transform: pose(from) }, { transform: pose(to) }], { duration, easing: 'linear', fill: 'forwards' }))
            .onfinish = () => { star.remove(); run.later(() => run.end(), 900); };
        root.querySelectorAll('.ls-gear').forEach((gearEl) => {
            const g = stage.local(gearEl);
            if (!g.width) return;
            const cx = g.left + g.width / 2 - from.x;
            const cy = g.top + g.height / 2 - from.y;
            const t = (cx * vx + cy * vy) / (vx * vx + vy * vy);
            const miss = Math.abs(cx * vy - cy * vx) / Math.hypot(vx, vy);
            if (t < 0 || t > 1 || miss > g.width * 0.45) return;
            run.anim(gearEl.animate([
                { strokeOpacity: 0.55, stroke: '#FFC640' },
                { strokeOpacity: 1, stroke: '#FFE29A' },
                { strokeOpacity: 0.55, stroke: '#FFC640' }
            ], { duration: 1100, delay: Math.max(0, t * duration - 150), easing: 'ease-out' }));
        });
        return true;
    }

    // A glint runs down the comet's tail and the head flares for a moment.
    function gagComet(run) {
        const comet = root.querySelector('.ls-sky-comet');
        const head = comet && comet.querySelector('circle');
        if (!head) return false;
        comet.insertAdjacentHTML('beforeend', '<circle class="ls-sky-glint" r="2.6"/>');
        const glint = run.node(comet.lastElementChild);
        run.anim(glint.animate([
            { transform: 'translateX(78px)', opacity: 0 },
            { opacity: 1, offset: 0.25 },
            { transform: 'translateX(8px)', opacity: 1 }
        ], { duration: 1100, easing: 'ease-in', fill: 'forwards' }));
        run.anim(head.animate([
            { transform: 'scale(1)' },
            { transform: 'scale(2.1)' },
            { transform: 'scale(1)' }
        ], { duration: 900, delay: 1050, easing: 'ease-out' }));
        // Timers, not onfinish: a resize may redraw the sky and drop these nodes mid-way.
        run.later(() => glint.remove(), 1150);
        run.later(() => run.end(), 2600);
        return true;
    }

    // A small star lights up inside the crescent moon and fades away.
    function gagMoon(run) {
        const moon = root.querySelector('.ls-sky-moon');
        if (!moon) return false;
        moon.insertAdjacentHTML('afterend', `<g transform="${moon.getAttribute('transform')}"><g transform="translate(11 -5)">`
            + `<path class="ls-sky-spark" d="${SPARK}"/></g></g>`);
        const holder = run.node(moon.nextElementSibling);
        run.anim(holder.querySelector('path').animate([
            { transform: 'scale(0) rotate(-40deg)', opacity: 0 },
            { transform: 'scale(1.15) rotate(0deg)', opacity: 1, offset: 0.22 },
            { transform: 'scale(.8) rotate(0deg)', opacity: 0.7, offset: 0.45 },
            { transform: 'scale(1.1) rotate(0deg)', opacity: 1, offset: 0.7 },
            { transform: 'scale(0) rotate(40deg)', opacity: 0 }
        ], { duration: 3200, easing: 'ease-in-out', fill: 'both' }));
        run.later(() => { holder.remove(); run.end(); }, 3300);
        return true;
    }

    const GAGS = { pencil: gagPencil, balloon: gagBalloon, star: gagStar, comet: gagComet, moon: gagMoon };

    function canPlayGag() {
        return active && !document.hidden && !reduceMotion.matches
            && root.getBoundingClientRect().width >= FULL_SCENE_MIN_WIDTH && typeof root.animate === 'function';
    }

    // Plays one gag that has room on this screen; a gag that cannot play does not use up the slot.
    function playGag() {
        if (gagRun || !canPlayGag()) return false;
        const names = Object.keys(GAGS).filter((n) => n !== lastGag).sort(() => Math.random() - 0.5);
        if (lastGag) names.push(lastGag);
        for (const name of names) {
            const run = createRun();
            gagRun = run;
            let started = false;
            try {
                started = GAGS[name](run) === true;
            } catch (err) {
                started = false;
            } finally {
                if (!started) {
                    stopGag();
                    gagRun = null;
                }
            }
            if (started) {
                lastGag = name;
                return true;
            }
        }
        return false;
    }

    function armGag(at) {
        nextGagAt = at;
        clearTimeout(gagTimer);
        gagTimer = active ? setTimeout(onGagTimer, Math.max(0, at - Date.now())) : null;
    }
    function onGagTimer() {
        gagTimer = null;
        if (gagRun || !canPlayGag() || !playGag()) return armGag(Date.now() + GAG_FIRST_MS);
        armGag(Date.now() + rand(GAG_MIN_MS, GAG_MAX_MS));
    }

    // Activity never brings the next gag closer: it only pushes it at least
    // 90 s away. Pressing a key or the pointer also stops a gag that is playing.
    function onActivity(event) {
        if (event.type !== 'pointermove' && event.type !== 'wheel') stopGag();
        const now = Date.now();
        if (now - lastActivity < 1000) return;
        lastActivity = now;
        if (now + GAG_FIRST_MS > nextGagAt) armGag(now + GAG_FIRST_MS);
    }
    const ACTIVITY_EVENTS = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'];

    // Listeners and timers live only while the login screen is on screen.
    function setActive(on) {
        if (on === active) return;
        active = on;
        ACTIVITY_EVENTS.forEach((type) => {
            if (on) window.addEventListener(type, onActivity, { passive: true });
            else window.removeEventListener(type, onActivity, { passive: true });
        });
        if (on) {
            armGag(Date.now() + GAG_FIRST_MS);
        } else {
            clearTimeout(gagTimer);
            gagTimer = null;
            clearTimeout(skyResizeTimer);
            stopGag();
        }
    }
    const syncActive = () => setActive(!screenEl.classList.contains('hidden'));
    if (typeof MutationObserver === 'function') {
        new MutationObserver(syncActive).observe(screenEl, { attributes: true, attributeFilter: ['class'] });
    }

    // Turning on "reduce motion" while the page is open stops the gag and the satellite.
    const onMotionChange = () => {
        stopGag();
        drawSky();
    };
    if (typeof reduceMotion.addEventListener === 'function') reduceMotion.addEventListener('change', onMotionChange);
    else if (typeof reduceMotion.addListener === 'function') reduceMotion.addListener(onMotionChange);
    // ---- /Idle gags -------------------------------------------------------

    // Clean up the session key the removed owner preview used to leave behind.
    try { sessionStorage.removeItem('eg_login_day_preview'); } catch (_) { /* storage may be blocked */ }

    render(new Date().getDay());
    syncActive();
})();
