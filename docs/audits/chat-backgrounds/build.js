'use strict';
/**
 * Generates the Genix Chat background proposal.
 *   node docs/audits/chat-backgrounds/build.js
 * Outputs (next to this file):
 *   chat-backgrounds.css  - drop-in replacement for the "CHAT WALLPAPERS" block of css/chat.css
 *   preview.html          - standalone preview (CSS inlined, no external dependencies)
 * Nothing here is wired into production code.
 */
const fs = require('fs');
const path = require('path');

// ---------- helpers ----------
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
    return `<path d='M${pts.join('L')}Z'/><circle cx='${cx}' cy='${cy}' r='${r1(r * 0.45)}'/><circle cx='${cx}' cy='${cy}' r='${r1(r * 0.12)}'/>`;
}

// ---------- tiles ----------
const leaves = (c, o) => uri(160, 160,
    `<g fill='none' stroke='${c}' stroke-opacity='${o}' stroke-width='1.3' stroke-linecap='round' stroke-linejoin='round'>` +
    [[14, 34, -30, 1], [96, 20, 40, 0.8], [58, 84, 100, 1.1], [130, 100, -60, 0.9], [22, 132, 20, 0.8], [100, 146, 150, 1]]
        .map(([x, y, rot, s]) => `<g transform='translate(${x} ${y}) rotate(${rot}) scale(${s})'><path d='M0 0C6-12 22-12 30 0C22 12 6 12 0 0Z'/><path d='M0 0H30'/></g>`).join('') +
    `<circle cx='56' cy='30' r='2'/><circle cx='142' cy='56' r='2'/><circle cx='84' cy='124' r='2'/><circle cx='8' cy='84' r='2'/></g>`);

const tracks = (c, o) => uri(200, 200,
    `<g fill='${c}' fill-opacity='${o}'>` +
    [[36, 176, -12], [80, 138, 12], [52, 96, -12], [96, 58, 12], [72, 18, -12]]
        .map(([x, y, rot]) => `<g transform='translate(${x} ${y}) rotate(${rot})'><ellipse cx='0' cy='6' rx='8' ry='10'/><path d='M-4-4Q-11-22-14-12Q-12-4-4-4Z'/><path d='M-3-6Q0-30 3-6Z'/><path d='M4-4Q11-22 14-12Q12-4 4-4Z'/></g>`).join('') +
    `<circle cx='150' cy='150' r='3'/><circle cx='168' cy='120' r='2'/><circle cx='140' cy='60' r='2.5'/><circle cx='176' cy='40' r='2'/></g>`);

const confetti = (o) => {
    const col = ['#f472b6', '#fbbf24', '#34d399', '#60a5fa', '#a78bfa'];
    return uri(180, 180,
        `<g fill-opacity='${o}'>` +
        `<rect x='18' y='26' width='12' height='4' rx='2' fill='${col[0]}' transform='rotate(30 24 28)'/>` +
        `<circle cx='84' cy='20' r='3.5' fill='${col[1]}'/>` +
        `<path d='M140 30l6 10h-12z' fill='${col[2]}' transform='rotate(20 140 36)'/>` +
        `<rect x='54' y='70' width='12' height='4' rx='2' fill='${col[3]}' transform='rotate(-40 60 72)'/>` +
        `<path d='M110 80q5-8 10 0t10 0' fill='none' stroke='${col[4]}' stroke-width='2.4' stroke-linecap='round' stroke-opacity='${o}'/>` +
        `<circle cx='20' cy='110' r='3' fill='${col[2]}'/>` +
        `<path d='M44 140l6 10h-12z' fill='${col[0]}' transform='rotate(-25 44 146)'/>` +
        `<rect x='122' y='134' width='12' height='4' rx='2' fill='${col[1]}' transform='rotate(60 128 136)'/>` +
        `<circle cx='160' cy='96' r='3.5' fill='${col[3]}'/>` +
        `<circle cx='90' cy='160' r='3' fill='${col[4]}'/>` +
        `</g>`);
};

const clouds = (c, o) => uri(260, 180,
    `<g fill='${c}' fill-opacity='${o}'>` +
    [[40, 50, 1], [170, 130, 0.8]].map(([x, y, s]) =>
        `<g transform='translate(${x} ${y}) scale(${s})'><circle cx='0' cy='0' r='14'/><circle cx='18' cy='-9' r='19'/><circle cx='40' cy='0' r='14'/><rect x='-14' y='0' width='68' height='14' rx='7'/></g>`).join('') +
    `<circle cx='215' cy='40' r='3'/><circle cx='100' cy='120' r='2.5'/></g>`);

const blueprint = (c, o) => {
    let d = '';
    for (let i = 1; i < 5; i++) d += `M0 ${i * 24}H120M${i * 24} 0V120`;
    return uri(120, 120,
        `<g fill='none' stroke='${c}'><path d='${d}' stroke-opacity='${o * 0.55}' stroke-width='0.6'/>` +
        `<path d='M0.5 0V120M0 0.5H120' stroke-opacity='${o}' stroke-width='1'/>` +
        `<path d='M-6 0.5H6M0.5 -6V6M114 0.5H126M119.5 -6V6M-6 120.5H6M0.5 114V126' stroke-opacity='${o * 1.5}' stroke-width='1'/>` +
        `<circle cx='60' cy='60' r='3' stroke-opacity='${o * 1.4}'/></g>`);
};

const gears = (c, o) => uri(200, 200,
    `<g fill='none' stroke='${c}' stroke-opacity='${o}' stroke-width='1.3' stroke-linejoin='round'>` +
    gear(56, 56, 24, 10, 6) + gear(132, 92, 15, 7, 4) + gear(158, 164, 26, 12, 6) + gear(30, 160, 12, 6, 3) + `</g>`);

const scales = (bg, c) => uri(40, 20,
    [[20, -10], [0, 0], [40, 0], [20, 10], [0, 20], [40, 20], [20, 30]].map(([x, y]) =>
        `<g fill='${bg}' stroke='${c}' stroke-width='1'><circle cx='${x}' cy='${y}' r='20'/><circle cx='${x}' cy='${y}' r='14' fill='none'/><circle cx='${x}' cy='${y}' r='8' fill='none'/></g>`).join(''));

const night = (c, o) => uri(220, 220,
    `<g fill='${c}' fill-opacity='${o}'>` +
    [[30, 40, 7], [150, 30, 5], [90, 100, 9], [190, 120, 6], [40, 170, 6], [140, 190, 8]]
        .map(([x, y, s]) => `<path transform='translate(${x} ${y})' d='M0-${s}Q0 0 ${s} 0Q0 0 0 ${s}Q0 0-${s} 0Q0 0 0-${s}Z'/>`).join('') +
    `<circle cx='70' cy='20' r='1.8'/><circle cx='120' cy='70' r='1.8'/><circle cx='20' cy='110' r='1.8'/><circle cx='170' cy='80' r='1.8'/><circle cx='100' cy='160' r='1.8'/><circle cx='200' cy='180' r='1.8'/>` +
    `<path transform='translate(176 22) rotate(-20)' d='M0-12A12 12 0 1 0 12 0A9 9 0 1 1 0-12Z'/></g>`);

// ---------- variants ----------
// size = tile size in px (desktop); thumb tiles are drawn at half size in the picker.
const V = [
    { id: 'leaves', n: 1, label: 'Листя', mood: 'Спокійний парк',
      note: 'Контурне листя на м’якому зеленому. Перегукується з брендом парку, найтихіший за контрастом.',
      light: { bg: '#eef5ee', img: leaves('#3f8f5a', 0.22), size: '160px' },
      dark: { bg: '#0e1612', img: leaves('#6fcf97', 0.13), size: '160px' } },
    { id: 'tracks', n: 2, label: 'Сліди діно', mood: 'Динозаври парку',
      note: 'Слід динозавра стежкою по теплому піску. Замінює старий «Діно»: тепер реально впізнається.',
      light: { bg: '#f7f1e6', img: tracks('#b08a52', 0.17), size: '200px' },
      dark: { bg: '#16130f', img: tracks('#d9b26b', 0.1), size: '200px' } },
    { id: 'confetti', n: 3, label: 'Свято', mood: 'Дитяче свято',
      note: 'Кольорове конфеті на дуже світлому тлі. Найвеселіший, але обережний із кольорами.',
      light: { bg: '#fbf7ff', img: confetti(0.5), size: '180px' },
      dark: { bg: '#14111d', img: confetti(0.3), size: '180px' } },
    { id: 'sky', n: 4, label: 'Небо', mood: 'Легкість',
      note: 'Градієнт неба й м’які хмарки. Світла тема свіжа, темна — вечірнє небо.',
      light: { bg: '#e6f3fd', img: clouds('#ffffff', 0.75), size: '260px 180px', grad: 'linear-gradient(180deg,#d8edfc 0%,#f2f9ff 100%)' },
      dark: { bg: '#0d1424', img: clouds('#9db4ff', 0.07), size: '260px 180px', grad: 'linear-gradient(180deg,#0f1a36 0%,#0b1020 100%)' } },
    { id: 'blueprint', n: 5, label: 'Креслення', mood: 'Технічний, як на вході',
      note: 'Тонка сітка з рисками-кутиками, у стилі креслення з нової сторінки входу. Діловий.',
      light: { bg: '#edf3fa', img: blueprint('#3b6ea5', 0.2), size: '120px' },
      dark: { bg: '#0b1524', img: blueprint('#5aa0ff', 0.16), size: '120px' } },
    { id: 'gears', n: 6, label: 'Механізм', mood: 'Шестерні Genix',
      note: 'Контурні шестерні — той самий мотив, що на сторінці входу. Розмір і кількість спокійні.',
      light: { bg: '#f1f1f7', img: gears('#6b6fa8', 0.32), size: '200px' },
      dark: { bg: '#101119', img: gears('#9195e0', 0.22), size: '200px' } },
    { id: 'scales', n: 7, label: 'Хвилі', mood: 'Прохолода',
      note: 'Японський візерунок хвиль у два тони бірюзи. Рівномірна фактура, без «шуму».',
      light: { bg: '#e8f5f3', img: scales('#e8f5f3', '#c3e3de'), size: '40px 20px' },
      dark: { bg: '#0e1a1f', img: scales('#0e1a1f', '#183036'), size: '40px 20px' } },
    { id: 'night', n: 8, label: 'Сутінки', mood: 'Зірки та місяць',
      note: 'Лавандові сутінки з іскорками й місяцем. Гарно виглядає саме у темній темі.',
      light: { bg: '#f0ecfb', img: night('#7c5cbf', 0.2), size: '220px', grad: 'linear-gradient(180deg,#e9e3fa 0%,#f7f3ff 100%)' },
      dark: { bg: '#0f0e22', img: night('#c4b5fd', 0.2), size: '220px', grad: 'linear-gradient(180deg,#171437 0%,#0c0b1c 100%)' } }
];

// ---------- CSS ----------
function rule(sel, thumbSel, theme, v) {
    const t = v[theme];
    const imgs = [t.img].concat(t.grad ? [t.grad] : []).join(', ');
    const sizes = [t.size].concat(t.grad ? ['auto'] : []).join(', ');
    const half = t.size.split(' ').map((s) => (s.endsWith('px') ? `${Math.round(parseFloat(s) / 2)}px` : s)).join(' ');
    const pre = theme === 'dark' ? '[data-theme="dark"] ' : '';
    return `${pre}${sel},\n${pre}${thumbSel} {\n    background-color: ${t.bg};\n    background-image: ${imgs};\n    background-size: ${sizes};\n}\n` +
        `${pre}${thumbSel} { background-size: ${[half].concat(t.grad ? ['auto'] : []).join(', ')}; }\n`;
}

let css = `/* ==========================================
   CHAT WALLPAPERS (v2 proposal, 8 variants)
   Drop-in replacement for the block between "CHAT WALLPAPERS" and "Wallpaper picker" in css/chat.css.
   Pure CSS + inline SVG data URIs, no network requests. Pattern contrast stays under ~1.2:1
   so message bubbles (opaque) keep full readability. Fixed to the scroll box: nothing repaints on scroll.
   ========================================== */

.chat-messages[data-wallpaper="none"] {
    background: var(--white);
}

[data-theme="dark"] .chat-messages[data-wallpaper="none"] {
    background: var(--dark-bg);
}
`;
V.forEach((v) => {
    css += `\n/* ${v.n}. ${v.label} — ${v.mood} */\n`;
    css += rule(`.chat-messages[data-wallpaper="${v.id}"]`, `.chat-wallpaper-option[data-wp="${v.id}"]`, 'light', v);
    css += rule(`.chat-messages[data-wallpaper="${v.id}"]`, `.chat-wallpaper-option[data-wp="${v.id}"]`, 'dark', v);
});
css += `
/* Mobile / PWA: smaller tiles so the pattern does not feel oversized on a 390px screen */
@media (max-width: 640px) {
    .chat-messages[data-wallpaper]:not([data-wallpaper="none"]) { background-size: auto; }
}
`;
// The mobile rule above is intentionally a no-op safety net; tiles already come with explicit sizes.
css = css.replace(/\/\* Mobile \/ PWA[\s\S]*$/, '');

// ---------- preview ----------
const PREVIEW_CSS = `
:root { color-scheme: light dark; --white:#fff; --dark-bg:#0f0f1a; }
* { box-sizing: border-box; }
body { margin:0; font-family: Nunito, 'Segoe UI', system-ui, sans-serif; background:#f3f4f6; color:#1f2937; }
header.top { position:sticky; top:0; z-index:10; background:#fff; border-bottom:1px solid #e5e7eb; padding:12px 20px; display:flex; flex-wrap:wrap; gap:12px; align-items:center; }
header.top h1 { font-size:18px; margin:0; flex:1 1 280px; }
header.top .sub { font-size:13px; color:#6b7280; font-weight:600; }
.btn { border:1px solid #d1d5db; background:#fff; border-radius:10px; padding:8px 14px; font:700 13px inherit; font-family:inherit; cursor:pointer; min-height:44px; }
.btn[aria-pressed="true"], .btn.on { background:#10b981; border-color:#10b981; color:#fff; }
main { max-width:1200px; margin:0 auto; padding:20px; display:grid; gap:24px; }
.card { background:#fff; border-radius:16px; box-shadow:0 2px 10px rgba(0,0,0,.06); padding:16px; border:2px solid transparent; }
.card.picked { border-color:#10b981; }
.card h2 { margin:0 0 2px; font-size:17px; display:flex; gap:8px; align-items:center; }
.card h2 .num { background:#111827; color:#fff; border-radius:8px; padding:1px 9px; font-size:14px; }
.card .mood { color:#6b7280; font-size:13px; font-weight:700; }
.card p.note { margin:6px 0 12px; font-size:14px; color:#374151; }
.panes { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
body.narrow .panes { grid-template-columns:1fr; max-width:390px; margin:0 auto; }
.pane { border-radius:14px; overflow:hidden; border:1px solid rgba(0,0,0,.1); }
.pane .tag { font-size:11px; font-weight:800; padding:4px 10px; text-transform:uppercase; letter-spacing:.06em; }
.pane[data-theme="light"] .tag { background:#f9fafb; color:#6b7280; }
.pane[data-theme="dark"] .tag { background:#1b1b2c; color:#9ca3af; }
.chat-messages { padding:14px 14px 16px; display:flex; flex-direction:column; gap:4px; min-height:300px; }
.day { align-self:center; font-size:11px; font-weight:800; padding:3px 12px; border-radius:99px; background:rgba(255,255,255,.82); color:#4b5563; margin:2px 0 6px; box-shadow:0 1px 2px rgba(0,0,0,.06); }
[data-theme="dark"] .day { background:rgba(30,30,48,.85); color:#c7c9d9; }
.msg { max-width:82%; padding:8px 12px 6px; border-radius:18px; font-size:14px; line-height:1.4; box-shadow:0 1px 2px rgba(0,0,0,.08); }
.msg.other { align-self:flex-start; background:#fff; color:#1f2937; border-bottom-left-radius:6px; }
.msg.own { align-self:flex-end; background:#dcfce7; color:#14532d; border-bottom-right-radius:6px; }
[data-theme="dark"] .msg.other { background:#2a2a3e; color:#e5e7eb; }
[data-theme="dark"] .msg.own { background:#5c3d99; color:#f5f3ff; }
.msg .who { display:block; font-size:12px; font-weight:800; color:#059669; margin-bottom:1px; }
[data-theme="dark"] .msg .who { color:#6ee7b7; }
.msg .time { display:block; text-align:right; font-size:10px; opacity:.6; margin-top:2px; }
.msg .mention { background:rgba(16,185,129,.15); color:#047857; border-radius:6px; padding:0 4px; font-weight:800; }
[data-theme="dark"] .msg .mention { background:rgba(124,92,191,.25); color:#c4b5fd; }
.pick { margin-top:12px; display:flex; gap:8px; align-items:center; }
#summary { font-size:13px; font-weight:700; color:#047857; }
@media (max-width:760px) { .panes { grid-template-columns:1fr; } }
`;

const msgs = `
<div class="day">Сьогодні</div>
<div class="msg other"><span class="who">Марина · адміністратор</span>Доброго ранку! Хто бере святкування на 14:00 у залі «Діно»?<span class="time">09:12</span></div>
<div class="msg own">Я візьму. <span class="mention">@Олена</span>, підготуєш реквізит?<span class="time">09:14</span></div>
<div class="msg other"><span class="who">Олена · аніматор</span>Так, усе готово. Торт привезуть о 13:30 🎂<span class="time">09:15</span></div>
<div class="msg own">Дякую, ви найкращі!<span class="time">09:16</span></div>`;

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

const pickerStrip = `<div class="card"><h2>Як виглядатиме вибір у чаті (мініатюри)</h2>
<div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:10px">${['none'].concat(V.map((v) => v.id)).map((id) => {
        const lab = id === 'none' ? 'Без фону' : V.find((v) => v.id === id).label;
        return `<div style="text-align:center;font-size:11px;color:#6b7280"><div class="chat-wallpaper-option" data-wp="${id}" style="width:56px;height:56px;border-radius:10px;border:2px solid #e5e7eb;${id === 'none' ? 'background:#fff' : ''}"></div>${lab}</div>`;
    }).join('')}</div></div>`;

const html = `<!DOCTYPE html>
<html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Genix Chat — нові фони (прев'ю)</title>
<style>${PREVIEW_CSS}\n${css}</style></head>
<body>
<header class="top">
  <div style="flex:1 1 280px"><h1>Genix Chat — нові фони: 8 варіантів</h1><div class="sub">Кожен показано у світлій і темній темі з прикладами повідомлень. Це лише прев'ю, у CRM нічого не змінено.</div></div>
  <button class="btn" id="narrowBtn" type="button" aria-pressed="false">📱 Показати як на телефоні</button>
  <div id="summary">Вибір: ще нічого</div>
</header>
<main>
${pickerStrip}
${cards}
</main>
<script>
(function () {
  var picked = {};
  try { picked = JSON.parse(localStorage.getItem('chatBgPick') || '{}'); } catch (e) {}
  function render() {
    var ids = Object.keys(picked).filter(function (k) { return picked[k]; });
    document.querySelectorAll('.card[data-id]').forEach(function (c) {
      var on = !!picked[c.dataset.id];
      c.classList.toggle('picked', on);
      c.querySelector('.pickbtn').textContent = on ? '✓ Обрано' : 'Обрати цей';
      c.querySelector('.pickbtn').classList.toggle('on', on);
    });
    document.getElementById('summary').textContent = ids.length ? 'Вибір: ' + ids.join(', ') : 'Вибір: ще нічого';
  }
  document.querySelectorAll('.card[data-id]').forEach(function (c) {
    c.querySelector('.pickbtn').addEventListener('click', function () {
      picked[c.dataset.id] = !picked[c.dataset.id];
      try { localStorage.setItem('chatBgPick', JSON.stringify(picked)); } catch (e) {}
      render();
    });
  });
  var nb = document.getElementById('narrowBtn');
  nb.addEventListener('click', function () {
    var on = document.body.classList.toggle('narrow');
    nb.setAttribute('aria-pressed', String(on));
  });
  render();
})();
</script>
</body></html>
`;

const outDir = __dirname;
fs.writeFileSync(path.join(outDir, 'chat-backgrounds.css'), css);
fs.writeFileSync(path.join(outDir, 'preview.html'), html);
console.log('css', css.length, 'bytes; preview', html.length, 'bytes');
