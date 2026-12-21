'use strict';
/**
 * Genix Chat backgrounds, round 2 ("Telegram-style"): soft 4-colour mesh gradient + dense doodle pattern.
 *   node docs/audits/chat-backgrounds/build2.js
 * Outputs: chat-backgrounds-v2.css, preview-v2.html, icons-v2.html (icon sheet for review).
 * Not wired into production code.
 */
const fs = require('fs');
const path = require('path');

const enc = (s) => s.replace(/"/g, "'").replace(/\s+/g, ' ').replace(/</g, '%3C').replace(/>/g, '%3E').replace(/#/g, '%23');
const uri = (w, h, inner) =>
    `url("data:image/svg+xml,${enc(`<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}' viewBox='0 0 ${w} ${h}'>${inner}</svg>`)}")`;
const r1 = (n) => Math.round(n * 10) / 10;

function gear(cx, cy, r, teeth, depth) {
    const step = (Math.PI * 2) / teeth;
    const pts = [];
    for (let i = 0; i < teeth; i++) {
        const a = i * step;
        [[-0.27, r], [-0.15, r + depth], [0.15, r + depth], [0.27, r]].forEach(([k, rad]) => {
            pts.push(`${r1(cx + Math.cos(a + k * step) * rad)} ${r1(cy + Math.sin(a + k * step) * rad)}`);
        });
    }
    return `<path d='M${pts.join('L')}Z'/><circle cx='${cx}' cy='${cy}' r='${r1(r * 0.4)}'/>`;
}
const dot = (x, y) => `<path d='M${x} ${y}h.01'/>`;
const circ = (x, y, r) => `<circle cx='${x}' cy='${y}' r='${r}'/>`;

// ---------- icon library (24x24 grid, stroke only) ----------
const I = {
    tree: `<path d='M12 3c-4 0-6 3-5 6-2 1-2 5 1 6h8c3-1 3-5 1-6 1-3-1-6-5-6Z'/><path d='M12 15v6M9 21h6'/>`,
    leaf: `<path d='M5 19C5 9 11 4 20 4c0 9-5 15-15 15Z'/><path d='M5 19L14 10'/>`,
    paw: `<path d='M8 17c0-3 2-5 4-5s4 2 4 5c0 2-2 2-4 2s-4 0-4-2Z'/>${circ(6, 11, 1.6)}${circ(10, 7, 1.6)}${circ(14, 7, 1.6)}${circ(18, 11, 1.6)}`,
    sun: `${circ(12, 12, 4)}<path d='M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4'/>`,
    butterfly: `<path d='M12 7v11M12 7l-2-3M12 7l2-3'/><path d='M12 11C8 4 3 5 4 10c1 4 5 4 8 1ZM12 11c4-7 9-6 8-1-1 4-5 4-8 1Z'/><path d='M12 14c-3 0-5 2-4 4s4 0 4-4ZM12 14c3 0 5 2 4 4s-4 0-4-4Z'/>`,
    mushroom: `<path d='M4 12a8 8 0 0 1 16 0Z'/><path d='M10 12v8h4v-8'/>${dot(8, 9)}${dot(14, 7.5)}${dot(16.5, 10)}`,
    flower: `${circ(12, 12, 2.2)}<path d='M12 9.8C10 6 14 6 12 9.8ZM14.2 12c3.8-2 3.8 2 0 0ZM12 14.2c2 3.8-2 3.8 0 0ZM9.8 12c-3.8 2-3.8-2 0 0Z'/><path d='M12 15v6M12 19c2-2 4-1 4-1'/>`,
    balloon: `<path d='M12 3c-4 0-6 3-6 6s3 7 6 7 6-4 6-7-2-6-6-6Z'/><path d='M11 16l-1 2h4l-1-2M12 18c0 2 2 2 2 4'/>`,
    cake: `<path d='M4 21h16v-6H4ZM5 15c0-3 3-3 3-3h8s3 0 3 3'/><path d='M12 12V9M12 9c-1.3-1-1.3-2.2 0-3.4 1.3 1.2 1.3 2.4 0 3.4Z'/>`,
    gift: `<path d='M4 10h16v4H4ZM5 14h14v7H5ZM12 10v11'/><path d='M12 10C9 10 7 8 8.5 6.5S12 7 12 10c0-3 2.5-4.5 3.5-3.5S15 10 12 10Z'/>`,
    hat: `<path d='M5 20L12 5l7 15ZM5 20h14M8.5 13.5h7'/>${circ(12, 3.6, 1.4)}`,
    star: `<path d='M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9Z'/>`,
    rocket: `<path d='M12 3c3 2 4.5 5 4.5 9l-2 3h-5l-2-3c0-4 1.5-7 4.5-9Z'/>${circ(12, 9.5, 1.5)}<path d='M9.5 15L7 18l3-.5M14.5 15l2.5 3-3-.5M12 18v3'/>`,
    planet: `${circ(12, 12, 5)}<ellipse cx='12' cy='12' rx='10' ry='3' transform='rotate(-22 12 12)'/>`,
    moon: `<path d='M19 14.5A8 8 0 1 1 9.5 5a6.5 6.5 0 0 0 9.5 9.5Z'/>`,
    ufo: `<ellipse cx='12' cy='14' rx='9' ry='3'/><path d='M7.5 12.5C8 7 16 7 16.5 12.5M8 17l-1.5 3M16 17l1.5 3M12 17v3'/>`,
    comet: `${circ(7, 17, 3.2)}<path d='M9.5 14.5L20 4M6 12.5L13 5.5M11.5 18L18.5 11'/>`,
    fish: `<path d='M3 12c3-5 9-5 12 0-3 5-9 5-12 0Z'/><path d='M15 12l5-4v8Z'/>${dot(7, 11.4)}`,
    shell: `<path d='M12 20c-5 0-8-4-8-8C4 7 8 4 12 4s8 3 8 8c0 4-3 8-8 8Z'/><path d='M12 20V4M12 20L7 6M12 20l5-14'/>`,
    anchor: `${circ(12, 6, 2)}<path d='M12 8v13M7 12h10M5 15c0 4 3 6 7 6s7-2 7-6'/>`,
    wave: `<path d='M2 10c2-3 4-3 6 0s4 3 6 0 4-3 6 0M2 16c2-3 4-3 6 0s4 3 6 0 4-3 6 0'/>`,
    sailboat: `<path d='M12 3v13M12 4l7 11h-7M11 7l-6 8h6M4 18h16l-2 3H6Z'/>`,
    bubble: `${circ(9, 15, 4.5)}${circ(17, 7, 2.5)}<path d='M6.5 13a3 3 0 0 1 2-1.6'/>`,
    icecream: `<path d='M7 11h10l-5 11Z'/><path d='M6.5 11a5.5 5.5 0 0 1 11 0Z'/>${circ(12, 3.6, 1.2)}<path d='M10 14l2 4'/>`,
    lollipop: `${circ(12, 9, 6)}<path d='M12 15v7M12 9.5a1.5 1.5 0 0 1 1.5-1.5 3 3 0 0 1 3 3 4.5 4.5 0 0 1-4.5 4.5'/>`,
    donut: `${circ(12, 12, 8)}${circ(12, 12, 2.8)}<path d='M6.5 8l1.6 1M17.5 8l-1.6 1M6.5 16l1.6-1M17 15.5l-1.6-1M12 5v1.6'/>`,
    cupcake: `<path d='M6 12l1.5 9h9l1.5-9Z'/><path d='M5 12c0-3 3-4 4-4 0-3 6-3 6 0 1 0 4 1 4 4Z'/>${circ(12, 4.2, 1.2)}`,
    candy: `<ellipse cx='12' cy='12' rx='5' ry='4'/><path d='M7 12L2.5 8.5v7ZM17 12l4.5-3.5v7ZM10 8.3l1 7.4'/>`,
    cherry: `${circ(8, 17.5, 3.5)}${circ(16, 18, 3.5)}<path d='M8 14C8 9 10 6 14 4M16 14.5C16 10 15 7 14 4M14 4c2-1 4 0 5 1.5'/>`,
    egg: `<path d='M12 3c4 0 7 7 7 11a7 7 0 0 1-14 0c0-4 3-11 7-11Z'/><path d='M7 13l2 1.6 2-2.6 2 2.6 2-1.6 2 1.6'/>`,
    footprint: `<path d='M12 21a4.5 4.5 0 0 1-4.500-4.500C7.500 14 9.500 12.500 12 12.500s4.500 1.500 4.500 4A4.500 4.500 0 0 1 12 21Z'/><path d='M7.500 12L5 6l4.500 4M11 11V3l3 7.500M16.500 12L19 6l-4.500 4'/>`,
    volcano: `<path d='M3 21l6-12h6l6 12Z'/><path d='M8.5 6c0-2 1.5-2 1.5-4M12 6c0-2 1.5-2 1.5-4M15.5 6c0-2 1-2 1-4M9 13h6'/>`,
    palm: `<path d='M12 21V10M12 10C8 10 5 12 4 15M12 10c4 0 7 2 8 5M12 10C10 6 6 5 3 6M12 10c2-4 6-5 9-4'/>`,
    dino: `<path d='M2 19c3 0 3-5 7-6 2-.5 3-2 3-4 0-3 1-5 3.5-5 2 0 3 1 3 3 0 1.200-.8 2-1.800 2H17c1 3 1.500 5 3.500 7 .5.500.5 1.500-.5 1.500h-3l-1-3c-2 1-4 1-5.500 0V20H7l-.5-3C5 18 4 19 2 19Z'/>${dot(17.8, 6.3)}`,
    gamepad: `<path d='M7 8h10a5 5 0 0 1 5 5v1a3 3 0 0 1-5.500 1.600L15 14H9l-1.500 1.600A3 3 0 0 1 2 14v-1a5 5 0 0 1 5-5Z'/><path d='M7 11v3M5.500 12.500h3'/>${dot(16, 11.500)}${dot(18, 13.500)}`,
    dice: `<rect x='4' y='4' width='16' height='16' rx='3'/>${dot(8.5, 8.5)}${dot(15.5, 8.5)}${dot(12, 12)}${dot(8.5, 15.5)}${dot(15.5, 15.5)}`,
    puzzle: `<path d='M4 9h4a2 2 0 1 1 4 0h4v4a2 2 0 1 1 0 4v3H4v-4a2 2 0 1 0 0-4Z'/>`,
    gem: `<path d='M6 4h12l4 6-10 11L2 10ZM2 10h20M9 4l-2 6 5 11 5-11-2-6'/>`,
    heart: `<path d='M12 20S4 15 4 9.500A4.500 4.500 0 0 1 12 7a4.500 4.500 0 0 1 8 2.500C20 15 12 20 12 20Z'/>`,
    trophy: `<path d='M8 4h8v6a4 4 0 0 1-8 0ZM8 6H4c0 3 1 4 4 4M16 6h4c0 3-1 4-4 4M12 14v4M8 21h8M9 18h6'/>`,
    gear: gear(12, 12, 6.5, 8, 2.500),
    chat: `<path d='M4 5h16v11h-9l-4 4v-4H4ZM8 9h8M8 12h5'/>`,
    check: `${circ(12, 12, 9)}<path d='M8 12.500l3 3 5-6'/>`,
    bolt: `<path d='M13 2L5 14h6l-1 8 8-12h-6Z'/>`,
    calendar: `<path d='M4 6h16v15H4ZM4 10h16M8 3v5M16 3v5'/>`,
    clock: `${circ(12, 12, 9)}<path d='M12 7v5l3 2'/>`,
    crab: `<ellipse cx='12' cy='14' rx='6' ry='4.200'/><path d='M7 11C4 10 3 7 5 5c1 2 3 2 4 3M17 11c3-1 4-4 2-6-1 2-3 2-4 3M7 16l-3 3M9 18l-1.500 3M17 16l3 3M15 18l1.500 3M10 10V8M14 10V8'/>`
};

// ---------- pattern tile ----------
const ROT = [-18, 12, -8, 22, -24, 8, 16, -12, 6, -20, 18, -6, 24, -14, 10, -22];
const SCL = [1.35, 1.2, 1.45, 1.25, 1.3, 1.5, 1.2, 1.4, 1.3, 1.45, 1.2, 1.35, 1.5, 1.25, 1.4, 1.3];
function doodleTile(icons, color, opacity) {
    const slots = [];
    for (let row = 0; row < 4; row++) {
        const xs = row % 2 === 0 ? [35, 105, 175, 245] : [0, 70, 140, 210, 280];
        xs.forEach((x) => slots.push([x, 35 + row * 70]));
    }
    let k = 0;
    const parts = slots.map(([x, y], i) => {
        const key = icons[(i * 3 + Math.floor(i / 4)) % icons.length];
        const idx = k++ % ROT.length;
        return `<g transform='translate(${x} ${y}) rotate(${ROT[idx]}) scale(${SCL[idx]}) translate(-12 -12)'>${I[key]}</g>`;
    });
    // tiny filler dots and plus marks between icons
    const fill = [[70, 0], [140, 70], [210, 70], [35, 140], [175, 140], [105, 210], [245, 210], [105, 105], [245, 105], [35, 245], [175, 245]]
        .map(([x, y], i) => (i % 2 ? `<path d='M${x - 3} ${y + 35}h6M${x} ${y + 32}v6' stroke-width='1.2'/>` : dot(x + 35, y + 35).replace('.01', '.01')));
    return uri(280, 280, `<g fill='none' stroke='${color}' stroke-opacity='${opacity}' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round'>${parts.join('')}${fill.join('')}</g>`);
}

const mesh = (base, c1, c2, c3, c4) =>
    `radial-gradient(circle at 12% 8%, ${c1} 0, transparent 55%), radial-gradient(circle at 92% 22%, ${c2} 0, transparent 50%), ` +
    `radial-gradient(circle at 18% 96%, ${c3} 0, transparent 55%), radial-gradient(circle at 96% 92%, ${c4} 0, transparent 50%)`;

// ---------- variants ----------
const V = [
    { id: 'park', n: 1, label: 'Парк', mood: 'Зелений парк Закревського',
      note: 'Дерева, листя, метелики, грибочки, лапки. Свіжий м’ятно-зелений мікс. Найближче до бренду.',
      icons: ['tree', 'leaf', 'butterfly', 'mushroom', 'paw', 'sun', 'flower', 'leaf'],
      light: { base: '#e9f6ec', g: ['#bfe8c9', '#d6f0b8', '#bde8e4', '#f4f1c9'], ink: '#2f7d4f', op: 0.3 },
      dark: { base: '#0c1511', g: ['#14402c', '#1b3a22', '#0f3a3a', '#2a3a16'], ink: '#7fe0a4', op: 0.17 } },
    { id: 'party', n: 2, label: 'Свято', mood: 'Дитяче свято',
      note: 'Кульки, торт, подарунки, ковпачки. Рожево-персиково-лавандовий мікс. Найвеселіший.',
      icons: ['balloon', 'cake', 'gift', 'hat', 'star', 'heart', 'balloon', 'candy'],
      light: { base: '#fdf0f6', g: ['#fbc9de', '#ffe1b8', '#dccbfb', '#ffd0c2'], ink: '#c2417c', op: 0.27 },
      dark: { base: '#170e19', g: ['#4a1d48', '#4a3216', '#2d2257', '#4a1f2c'], ink: '#f9a8d4', op: 0.17 } },
    { id: 'space', n: 3, label: 'Космос', mood: 'Космічна пригода',
      note: 'Ракети, планети, комети, місяць, НЛО. Індиго-блакитно-фіолетовий мікс.',
      icons: ['rocket', 'planet', 'star', 'moon', 'ufo', 'comet', 'star', 'planet'],
      light: { base: '#eceefc', g: ['#c8cdfa', '#d9c8f7', '#bfdcf7', '#e6d3f5'], ink: '#4f46a5', op: 0.27 },
      dark: { base: '#0a0b1f', g: ['#1d2160', '#3a1a5c', '#0e3560', '#2b1855'], ink: '#a5b4fc', op: 0.19 } },
    { id: 'sea', n: 4, label: 'Море', mood: 'Підводний світ',
      note: 'Рибки, мушлі, якір, вітрильник, бульбашки. Бірюзово-блакитний мікс.',
      icons: ['fish', 'shell', 'anchor', 'wave', 'sailboat', 'bubble', 'crab', 'fish'],
      light: { base: '#e6f6fb', g: ['#b8e6f2', '#c9e9fb', '#b7ede0', '#d3f1f7'], ink: '#0e7490', op: 0.28 },
      dark: { base: '#08161c', g: ['#0b4455', '#0d3560', '#0b4a44', '#0a2f45'], ink: '#67e8f9', op: 0.16 } },
    { id: 'sweets', n: 5, label: 'Смаколики', mood: 'Цукерки й морозиво',
      note: 'Морозиво, пончики, капкейки, льодяники. Теплий персиково-рожево-м’ятний мікс.',
      icons: ['icecream', 'donut', 'cupcake', 'lollipop', 'candy', 'cherry', 'cake', 'donut'],
      light: { base: '#fff3ea', g: ['#ffd2c4', '#ffe9b0', '#f7c9e6', '#d2f0d8'], ink: '#c2552d', op: 0.27 },
      dark: { base: '#1a120f', g: ['#4b2417', '#4a3a14', '#4a1f3c', '#1d3b2a'], ink: '#fdba74', op: 0.17 } },
    { id: 'dino', n: 6, label: 'Динозаври', mood: 'Ера динозаврів',
      note: 'Динозавр, яйце, сліди, вулкан, пальма. Пісочно-зелений мікс. Замінює старий «Діно».',
      icons: ['dino', 'egg', 'footprint', 'volcano', 'palm', 'leaf', 'dino', 'footprint'],
      light: { base: '#f4f0e1', g: ['#d9edc4', '#f0dfb0', '#c9e6cf', '#efd1b3'], ink: '#5a7a2e', op: 0.3 },
      dark: { base: '#11140c', g: ['#2c3d14', '#3d3414', '#14392a', '#3d2512'], ink: '#bef264', op: 0.16 } },
    { id: 'play', n: 7, label: 'Ігри', mood: 'Геймерський',
      note: 'Джойстик, кубики, пазл, кристали, кубок (як у Match-3). Фіолетово-блакитний мікс.',
      icons: ['gamepad', 'dice', 'puzzle', 'gem', 'trophy', 'heart', 'gem', 'star'],
      light: { base: '#f1eefc', g: ['#d4c8fa', '#c3dcfa', '#f2c8ec', '#c8f0e3'], ink: '#6d3fc0', op: 0.27 },
      dark: { base: '#0f0c1d', g: ['#2f1a63', '#14305e', '#5a1d5a', '#0e4a4a'], ink: '#c4b5fd', op: 0.18 } },
    { id: 'genix', n: 8, label: 'Genix', mood: 'Фірмовий, робочий',
      note: 'Шестерні, чат, календар, годинник, блискавка, галочка, краб (Клешня). Для робочих груп.',
      icons: ['gear', 'chat', 'calendar', 'clock', 'bolt', 'check', 'crab', 'chat'],
      light: { base: '#edf6f3', g: ['#bfe9da', '#cdd5fb', '#d7f0ee', '#e0dcfa'], ink: '#4a5fc1', op: 0.27 },
      dark: { base: '#0c1214', g: ['#0f4a3b', '#262a6b', '#0e3b45', '#3a2a6b'], ink: '#8ee5c3', op: 0.16 } }
];

function rule(v, theme) {
    const t = v[theme];
    const pre = theme === 'dark' ? '[data-theme="dark"] ' : '';
    const sel = `.chat-messages[data-wallpaper="${v.id}"]`;
    const th = `.chat-wallpaper-option[data-wp="${v.id}"]`;
    const img = `${doodleTile(v.icons, t.ink, t.op)}, ${mesh(t.base, ...t.g)}`;
    return `${pre}${sel},\n${pre}${th} {\n    background-color: ${t.base};\n    background-image: ${img};\n    background-size: 280px 280px, auto, auto, auto, auto;\n}\n` +
        `${pre}${th} { background-size: 140px 140px, auto, auto, auto, auto; }\n`;
}

let css = `/* ==========================================
   CHAT WALLPAPERS v2 (Telegram-style: mesh gradient + doodle pattern, 8 themes)
   Drop-in replacement for the block between "CHAT WALLPAPERS" and "Wallpaper picker" in css/chat.css.
   Pure CSS + inline SVG data URI, no network requests. Bubbles are opaque, so text readability is unaffected.
   ========================================== */

.chat-messages[data-wallpaper="none"] {
    background: var(--white);
}

[data-theme="dark"] .chat-messages[data-wallpaper="none"] {
    background: var(--dark-bg);
}
`;
V.forEach((v) => { css += `\n/* ${v.n}. ${v.label} — ${v.mood} */\n${rule(v, 'light')}${rule(v, 'dark')}`; });

// ---------- preview ----------
const PREVIEW_CSS = fs.readFileSync(path.join(__dirname, 'build.js'), 'utf8').match(/const PREVIEW_CSS = `([\s\S]*?)`;/)[1];
const msgs = fs.readFileSync(path.join(__dirname, 'build.js'), 'utf8').match(/const msgs = `([\s\S]*?)`;/)[1];

const cards = V.map((v) => `
<section class="card" data-id="${v.id}">
  <h2><span class="num">${v.n}</span>${v.label}<span class="mood">· ${v.mood}</span></h2>
  <p class="note">${v.note}</p>
  <div class="panes">
    <div class="pane" data-theme="light"><div class="tag">Світла</div><div class="chat-messages" data-wallpaper="${v.id}">${msgs}</div></div>
    <div class="pane" data-theme="dark"><div class="tag">Темна</div><div class="chat-messages" data-wallpaper="${v.id}">${msgs}</div></div>
  </div>
  <div class="pick"><button class="btn pickbtn" type="button">Обрати цей</button></div>
</section>`).join('\n');

const strip = `<div class="card"><h2>Мініатюри в пікері «Фон чату»</h2><div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:10px">${['none'].concat(V.map((v) => v.id)).map((id) => {
        const lab = id === 'none' ? 'Без фону' : V.find((v) => v.id === id).label;
        return `<div style="text-align:center;font-size:11px;color:#6b7280"><div class="chat-wallpaper-option" data-wp="${id}" style="width:56px;height:56px;border-radius:10px;border:2px solid #e5e7eb;${id === 'none' ? 'background:#fff' : ''}"></div>${lab}</div>`;
    }).join('')}</div></div>`;

const script = fs.readFileSync(path.join(__dirname, 'build.js'), 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1].replace("'chatBgPick'", "'chatBgPickV2'").replace("'chatBgPick'", "'chatBgPickV2'");

const html = `<!DOCTYPE html>
<html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Genix Chat — нові фони v2 (прев'ю)</title>
<style>${PREVIEW_CSS}\n${css}</style></head>
<body>
<header class="top">
  <div style="flex:1 1 280px"><h1>Genix Chat — фони v2 у стилі Telegram: 8 тем</h1><div class="sub">М’який кольоровий мікс + щільний візерунок-малюнки. Прев'ю: у CRM нічого не змінено.</div></div>
  <button class="btn" id="narrowBtn" type="button" aria-pressed="false">📱 Показати як на телефоні</button>
  <div id="summary">Вибір: ще нічого</div>
</header>
<main>
${strip}
${cards}
</main>
<script>${script}</script>
</body></html>
`;

const sheet = `<!DOCTYPE html><meta charset="utf-8"><title>icons</title><body style="font:12px sans-serif;background:#fff;display:grid;grid-template-columns:repeat(8,1fr);gap:10px;padding:10px">${Object.keys(I).map((k) => `<div style="text-align:center"><svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="#222" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${I[k]}</svg><br>${k}</div>`).join('')}</body>`;

fs.writeFileSync(path.join(__dirname, 'chat-backgrounds-v2.css'), css);
fs.writeFileSync(path.join(__dirname, 'preview-v2.html'), html);
fs.writeFileSync(path.join(__dirname, 'icons-v2.html'), sheet);
console.log('css', css.length, 'preview', html.length);
