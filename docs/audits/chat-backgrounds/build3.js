'use strict';
/**
 * Genix Chat backgrounds, round 2 ("Telegram-style"): soft 4-colour mesh gradient + dense doodle pattern.
 *   node docs/audits/chat-backgrounds/build2.js
 * Outputs: chat-backgrounds-v2.css, preview.html, icons.html (icon sheet for review).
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
    mic: `<rect x='9' y='3' width='6' height='11' rx='3'/><path d='M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6'/>`,
    note: `<path d='M9 18V5l11-2v13'/>${circ(6.5, 18, 2.5)}${circ(17.5, 16, 2.5)}`,
    bell: `<path d='M6 16v-5a6 6 0 0 1 12 0v5l2 2H4ZM10 21h4'/>`,
    phone: `<rect x='7' y='2.5' width='10' height='19' rx='2.5'/><path d='M11 18.5h2'/>`,
    coin: `${circ(12, 12, 9)}<path d='M14.5 9c-.5-1-1.5-1.5-2.5-1.5-1.5 0-2.5.8-2.5 2s1 1.8 2.5 2 2.5.8 2.5 2-1 2-2.5 2c-1 0-2-.5-2.5-1.5M12 5.5V7M12 17v1.5'/>`,
    wallet: `<path d='M4 7h14a2 2 0 0 1 2 2v10H6a2 2 0 0 1-2-2ZM4 7l11-3v3'/>${dot(16, 13)}`,
    box: `<path d='M3 8l9-5 9 5v8l-9 5-9-5ZM3 8l9 5 9-5M12 13v8'/>`,
    truck: `<path d='M2 6h12v10H2ZM14 9h4l4 4v3h-8'/>${circ(7, 18, 2)}${circ(17, 18, 2)}`,
    cart: `<path d='M2 4h3l2.5 11h11l2-8H6'/>${circ(9, 19, 1.5)}${circ(17, 19, 1.5)}`,
    door: `<path d='M6 21V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17M4 21h16'/>${dot(15, 12)}`,
    key: `${circ(8, 15, 4)}<path d='M11 12l9-9M16 7l3 3M14 9l2 2'/>`,
    lamp: `<path d='M7 3h10l3 9H4ZM12 12v8M8 21h8'/>`,
    speaker: `<rect x='6' y='2.5' width='12' height='19' rx='2'/>${circ(12, 15, 3.5)}${circ(12, 7, 1.2)}`,
    cup: `<path d='M5 8h11v7a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5ZM16 10h2a2.5 2.5 0 0 1 0 5h-2M8 3v2M12 3v2'/>`,
    pizza: `<path d='M3 7c5-4 13-4 18 0L12 21Z'/>${circ(10, 9.5, 1)}${circ(14, 10.5, 1)}${circ(12, 14.5, 1)}`,
    ribbon: `${circ(12, 7, 4)}<path d='M9.5 10.5L7 21l5-3 5 3-2.5-10.5'/>`,
    brush: `<path d='M20 3L10 13M8 11l5 5c0 4-4 5-8 5 1-3 0-6 3-10Z'/>`,
    scissors: `${circ(6, 6, 2.5)}${circ(6, 18, 2.5)}<path d='M8 8l12 10M8 16L20 6'/>`,
    mask: `<path d='M3 5c6 2 12 2 18 0v6c0 5-4 9-9 9s-9-4-9-9ZM7 10h3M14 10h3M9 15c2 1.5 4 1.5 6 0'/>`,
    wand: `<path d='M4 20L16 8M14 6l4 4M18 3v3M16.5 4.5h3M20 11v2M19 12h2'/>`,
    clipboard: `<path d='M6 5h12v16H6ZM9 3h6v4H9ZM9 12h6M9 16h4'/>`,
    sparkle: `<path d='M12 3c.5 5 2 6.5 7 7-5 .5-6.500 2-7 7-.5-5-2-6.5-7-7 5-.5 6.500-2 7-7Z'/>`,
    camera: `<path d='M3 8h4l2-3h6l2 3h4v12H3Z'/>${circ(12, 13.5, 4)}`,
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
const mix = (hex, base, k) => { // k = share of base
    const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const A = p(hex), B = p(base);
    return '#' + A.map((v, i) => Math.round(v * (1 - k) + B[i] * k).toString(16).padStart(2, '0')).join('');
};
const T = (id, n, label, mood, note, icons, light, dark) => ({ id, n, label, mood, note, icons,
    light: { base: light[0], g: light.slice(1, 5).map((c) => mix(c, light[0], 0.45)), ink: light[5], op: 0.17 },
    dark: { base: dark[0], g: dark.slice(1, 5).map((c) => mix(c, dark[0], 0.4)), ink: dark[5], op: 0.1 } });
const V = [
    T('calm', 1, 'Спокійний', 'Нейтральний, фірмовий', 'Шестерні, чат, галочки. Для особистих і службових розмов.', ['gear', 'chat', 'check', 'sparkle', 'clock', 'bolt', 'chat', 'calendar'],
        ['#eef5f3', '#cfe8e0', '#d6dcf5', '#dcefee', '#e3def5', '#4a6a74'], ['#0e1416', '#16423a', '#232a55', '#123840', '#2f2a55', '#9ec7c0']),
    T('park', 2, 'Парк', 'Загальний, про парк', 'Дерева, листя, метелики, квіти. Для загальних чатів.', ['tree', 'leaf', 'butterfly', 'sun', 'flower', 'mushroom', 'leaf', 'paw'],
        ['#ecf6ee', '#c5e8cf', '#d9f0bd', '#c3e8e4', '#f4f1cf', '#2f7d4f'], ['#0d1511', '#14402c', '#1b3a22', '#0f3a3a', '#2a3a16', '#7fe0a4']),
    T('party', 3, 'Свято', 'Дитячі свята, події', 'Кульки, торт, подарунки, ковпачки. Для чатів свят і бронювань.', ['balloon', 'cake', 'gift', 'hat', 'star', 'heart', 'balloon', 'sparkle'],
        ['#fdf2f7', '#fbcfe2', '#ffe5c2', '#e0d0fb', '#ffd6ca', '#c2417c'], ['#170f19', '#4a1d48', '#4a3216', '#2d2257', '#4a1f2c', '#f9a8d4']),
    T('animators', 4, 'Аніматори', 'Шоу й ведучі', 'Маски, чарівна паличка, мікрофон, зірки. Для команди аніматорів.', ['mask', 'wand', 'hat', 'star', 'mic', 'note', 'sparkle', 'mask'],
        ['#f6f0fd', '#e0cdfa', '#fbd0e6', '#cddcfb', '#f9e1c8', '#7a3fb8'], ['#130f1c', '#3a1a63', '#4a1f45', '#14305e', '#4a3516', '#d1b4fc']),
    T('play', 5, 'Програми й квести', 'Ігри та програми', 'Пазл, кубики, джойстик, кристали, кубок. Для чатів програм і квестів.', ['puzzle', 'dice', 'gamepad', 'gem', 'trophy', 'star', 'gem', 'puzzle'],
        ['#f1f0fc', '#d4cbfa', '#c4def9', '#f3cdec', '#cdf0e4', '#5b45c0'], ['#0f0e1d', '#2f1a63', '#14305e', '#5a1d5a', '#0e4a4a', '#c4b5fd']),
    T('kitchen', 6, 'Кухня й кафе', 'Їжа, смаколики', 'Чашка, піца, капкейки, морозиво. Для кухні, кафе й меню.', ['cup', 'pizza', 'cupcake', 'icecream', 'cake', 'cherry', 'donut', 'cup'],
        ['#fff4ec', '#ffd6c8', '#ffeab8', '#f8cfe8', '#d8f1dc', '#c2552d'], ['#1a1210', '#4b2417', '#4a3a14', '#4a1f3c', '#1d3b2a', '#fdba74']),
    T('schedule', 7, 'Графік і зміни', 'Розклад, чергування', 'Календар, годинник, чекліст, дзвінок. Для графіків і змін.', ['calendar', 'clock', 'check', 'clipboard', 'bell', 'calendar', 'clock', 'check'],
        ['#edf3fb', '#c7dcf6', '#d0e8f8', '#d9dcf7', '#d4f0ee', '#2f63ad'], ['#0c121b', '#133a66', '#0e3b5c', '#222b66', '#0e4444', '#93c5fd']),
    T('rooms', 8, 'Зали й кімнати', 'Простір парку', 'Двері, ключі, лампи. Для чатів залів і кімнат.', ['door', 'key', 'lamp', 'sparkle', 'door', 'star', 'lamp', 'key'],
        ['#fbf5e9', '#f2dfb0', '#e7e4c4', '#f7d9c4', '#ddeccd', '#9a6b17'], ['#18140c', '#4a3a14', '#3a3d18', '#4a2d16', '#243a1c', '#fcd34d']),
    T('admin', 9, 'Адміністратори', 'Ресепшен, прийом гостей', 'Телефон, чат, дзвінок, ключі, галочки. Для адміністраторів.', ['phone', 'chat', 'bell', 'key', 'clipboard', 'check', 'chat', 'phone'],
        ['#eaf6f6', '#bfe6e8', '#c9e4f7', '#d2eadf', '#dcdff6', '#0e7a86'], ['#0b1517', '#0c474d', '#0e3b5c', '#164030', '#262b62', '#67e8f9']),
    T('money', 10, 'Каса й фінанси', 'Гроші, оплати', 'Монети, гаманець, чек, кристали. Для фінансів і каси.', ['coin', 'wallet', 'gem', 'check', 'clipboard', 'coin', 'gem', 'wallet'],
        ['#eff6e8', '#d3eab8', '#e8efb4', '#c5e8d2', '#f4ebc2', '#4e7d1f'], ['#10150b', '#2e4314', '#3d4012', '#14402a', '#403812', '#bef264']),
    T('decor', 11, 'Декор і реквізит', 'Оформлення, арт', 'Пензлик, ножиці, стрічка, кульки, фотоапарат. Для декору й арту.', ['brush', 'scissors', 'ribbon', 'balloon', 'camera', 'wand', 'sparkle', 'brush'],
        ['#fdf0f1', '#fbcdd2', '#fde0c2', '#e8d0f6', '#ffd9d0', '#be3a55'], ['#1a0f11', '#4b1d27', '#4a3216', '#35205a', '#4a2418', '#fda4af']),
    T('supply', 12, 'Склад і закупівлі', 'Склад, доставка', 'Коробки, вантажівка, візок, чекліст. Для складу й закупівель.', ['box', 'truck', 'cart', 'clipboard', 'check', 'box', 'truck', 'cart'],
        ['#f3f0ea', '#e1d6c2', '#d5dfc9', '#e8d4c4', '#d4dfe4', '#7a5a2c'], ['#15120d', '#3d3117', '#2b3a1a', '#43291a', '#1c3340', '#d6b98c']),
    T('tech', 13, 'Звук і світло', 'Техніка, сцена', 'Колонка, мікрофон, нота, лампа, блискавка. Для технічної команди.', ['speaker', 'mic', 'note', 'lamp', 'bolt', 'gear', 'note', 'speaker'],
        ['#eceef9', '#c9cff5', '#dccaf4', '#c4def5', '#ebd0ee', '#4150b0'], ['#0b0c1b', '#1d2468', '#3b1a60', '#0e3560', '#40185a', '#a5b4fc'])
];

function rule(v, theme) {
    const t = v[theme];
    const pre = theme === 'dark' ? 'body.dark-mode ' : '';
    const sel = `.chat-wallpaper[data-wallpaper="${v.id}"]`;
    const th = `.chat-wallpaper-swatch[data-wallpaper="${v.id}"]`;
    const img = `${doodleTile(v.icons, t.ink, t.op)}, ${mesh(t.base, ...t.g)}`;
    return `${pre}${sel},\n${pre}${th} {\n    background-color: ${t.base};\n    background-image: ${img};\n    background-size: 280px 280px, auto, auto, auto, auto;\n}\n` +
        `${pre}${th} { background-size: 140px 140px, auto, auto, auto, auto; }\n`;
}

let css = `/* Chat wallpapers: ${V.length} subdued themes for a kids' events venue. Pure CSS with inline SVG, no network requests.
   Generated by docs/audits/chat-backgrounds/build3.js. "default" (no wallpaper) needs no rule. */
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
    <div class="pane" data-theme="light"><div class="tag">Світла</div><div class="chat-messages chat-wallpaper" data-wallpaper="${v.id}">${msgs}</div></div>
    <div class="pane" data-theme="dark"><div class="tag">Темна</div><div class="chat-messages chat-wallpaper" data-wallpaper="${v.id}">${msgs}</div></div>
  </div>
  <div class="pick"><button class="btn pickbtn" type="button">Обрати цей</button></div>
</section>`).join('\n');

const strip = `<div class="card"><h2>Мініатюри в пікері «Фон чату»</h2><div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:10px">${['none'].concat(V.map((v) => v.id)).map((id) => {
        const lab = id === 'none' ? 'Без фону' : V.find((v) => v.id === id).label;
        return `<div style="text-align:center;font-size:11px;color:#6b7280"><div class="chat-wallpaper-swatch" data-wallpaper="${id}" style="width:56px;height:56px;border-radius:10px;border:2px solid #e5e7eb;${id === 'none' ? 'background:#fff' : ''}"></div>${lab}</div>`;
    }).join('')}</div></div>`;

const script = fs.readFileSync(path.join(__dirname, 'build.js'), 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1].replace("'chatBgPick'", "'chatBgPickR2'").replace("'chatBgPick'", "'chatBgPickR2'");

const html = `<!DOCTYPE html>
<html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Genix Chat — фони раунд 2 (прев'ю)</title>
<style>${PREVIEW_CSS}\n${css.replace(/body\.dark-mode/g, '[data-theme="dark"]')}</style></head>
<body>
<header class="top">
  <div style="flex:1 1 280px"><h1>Genix Chat — фони раунд 2: 13 тихих тем</h1><div class="sub">М’який кольоровий мікс + щільний візерунок-малюнки. Прев'ю: у CRM нічого не змінено.</div></div>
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

fs.writeFileSync(path.join(__dirname, '..', '..', '..', 'css', 'chat-wallpapers.css'), css);
fs.writeFileSync(path.join(__dirname, 'preview.html'), html);
fs.writeFileSync(path.join(__dirname, 'icons.html'), sheet);
console.log('css', css.length, 'preview', html.length);
