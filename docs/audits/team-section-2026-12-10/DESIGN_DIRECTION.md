# Team section — design direction (stream E)

- Date: 2026-12-11. Branch: `claude/team-design-foundation` (from `claude/team-card-save-model`).
- Status: **E1 — waiting for the owner's choice.** Nothing below is final until the owner picks A, B or a mix; then this file gets a "Chosen" section and E2 starts.
- Comparison page (both directions, light + dark, 1440 + 390 px, synthetic data): `design-directions.html` in this folder, also published as a private Claude artifact: https://claude.ai/artifact/AxkxVZFhXEt8RjMJU59mSJ
- Closes in E2: TEAM-026, 028, 029, 031, 033; base for 025 and 034.

## 0. What both directions share (fixed, not up for choice)

These come straight from the audit and apply whichever direction wins:

- Brand is `--primary` `#10B981`. No hardcoded teal (`#14B8A6`, `#0f766e`, `#0d9488`) anywhere in `css/hr-team/*`.
- No gradients on data surfaces, no glowing buttons, no hover lifts, no shadows on rows.
- Two font weights per direction, at most five sizes, three radii (plus `999px` for avatars only).
- One visible focus ring for every control: `2px solid var(--ht-focus)` with `2px` offset. No `outline:none` without it (TEAM-033).
- Touch targets ≥ 44 px; inputs ≥ 16 px text; no horizontal scroll at 390 px.
- No emoji in UI. Icons are 20 px stroke SVG (1.75 px stroke, `currentColor`) from `HrTeamUi.icon(name)`.
- Status is shown **once per person** (one word, one colour). Everything that is "missing" (CRM, photo, Face ID, training, documents) collapses into one «Увага» indicator with a list in its tooltip/popover. No chips for the absence of things.
- Ukrainian formatting by our code, not by the browser: `дд.мм.рррр`, «грудень 2026», «Оберіть файл». No native `<input type=file>` text, no browser-locale date placeholder.
- Tokens live in `css/hr-team/base.css`, scoped to `#team` and `#staffEditModal` (note: `.hr-team-select` is also used by Зарплата/KPI/ЗРС filters, so E2 must not restyle that class globally).

## 1. Direction A — «Реєстр» (register)

A quiet office ledger: white sheet on the warm app ground, hairline rules, a real table. Density first; colour only where something needs attention.

| | Light | Dark |
|---|---|---|
| Ground `--ht-bg` | `#F4EFE6` (shell `--eg-light-bg-app`) | `#16162A` |
| Surface `--ht-surface` | `#FFFFFF` | `#1E1E38` |
| Subtle `--ht-surface-2` (row hover, table head) | `#F7F4EE` | `#242442` |
| Line `--ht-line` | `#E6E0D4` | `#31314F` |
| Text `--ht-ink` | `#1F2933` | `#F1F5F9` |
| Muted `--ht-muted` | `#5B6573` | `#A3ACBE` |
| Brand text/link `--ht-accent` | `#047857` (`--primary-700`) | `#34D399` |
| Primary button | `#047857` / white text | `#10B981` / `#052E1F` text |
| Attention `--ht-warn` | `#B45309` | `#FBBF24` |
| Danger `--ht-danger` | `#B91C1C` | `#F87171` |
| Focus `--ht-focus` | `#047857` | `#34D399` |

- **Type:** Inter (already loaded on `hr.html`), weights 400 / 600. Sizes 13 · 14 · 16 · 20 · 24.
- **Radii:** 4 (checkbox, tags) · 8 (fields, buttons) · 12 (drawer, popover).
- **Spacing:** 4-px grid: 4 · 8 · 12 · 16 · 24 · 32. Table row 52 px.
- **Status:** coloured 8 px dot + word in ink colour («● Активна»). «Увага»: amber outlined circle with the count («2») and a popover listing the issues.
- **List row:** table with a header row; columns ПІБ (name 16/600 + nothing else), Професія, Статус, Найближча зміна, Увага, ⋯. Whole row is the button. Hairline between rows.
- **Card header:** avatar 48, name 24/600, one muted meta line (професія · розділ · телефон), status as dot. Readiness strip = one line of text links on a subtle band. Tabs = underline tabs; on 390 px they become a full-width select «Розділ: Профіль ▾».
- **Save bar:** flush bottom strip across the drawer, top hairline, white. Left: «Незбережені зміни: 2» (or «Збережено о 14:32»), right: «Скасувати» (text button) + «Зберегти зміни» (solid).
- **Fields:** outlined, 44 px, 1 px line, label above (14/600), hint below (13 muted). Select = same box + chevron icon. Date = text box `дд.мм.рррр` + calendar icon button opening our month grid. File = dashed outlined drop zone with icon, «Перетягніть файл або оберіть», limits in muted line. Checkbox = 20 px square, 4 px radius, brand fill + white tick.

## 2. Direction B — «Картотека» (index cards)

Soft paper panels, a little more air and roundness, warmer and friendlier — closer to the current brand mood, without the gradients and 900 weights.

| | Light | Dark |
|---|---|---|
| Ground `--ht-bg` | `#F4EFE6` | `#1A1A2E` |
| Panel `--ht-surface` | `#FFFDF8` (`--eg-light-bg-elev-1`) | `#242442` |
| Field fill `--ht-field` | `#F3EEE5` | `#2C2C4E` |
| Line `--ht-line` | `#E4DBCB` | `#3A3A5C` |
| Text `--ht-ink` | `#1F2933` | `#F8FAFC` |
| Muted `--ht-muted` | `#5F6673` | `#A9B2C5` |
| Brand text/link `--ht-accent` | `#047857` | `#34D399` |
| Primary button | `#10B981` / `#052E1F` text | `#10B981` / `#052E1F` text |
| Attention `--ht-warn` | `#B45309` | `#FBBF24` |
| Danger `--ht-danger` | `#B91C1C` | `#F87171` |
| Focus `--ht-focus` | `#047857` | `#34D399` |

- **Type:** Nunito (brand font), weights 600 / 800. Sizes 13 · 15 · 16 · 20 · 26.
- **Radii:** 6 (checkbox, tag) · 10 (fields, buttons, rows) · 16 (panels, drawer).
- **Spacing:** 8 · 12 · 16 · 24 · 32 · 40. List row 64 px.
- **Status:** one soft tag per person (tinted background, text in the status colour). «Увага»: amber warning icon + short text «2 питання», popover with the list.
- **List row:** each person is a soft panel row (no table header, columns still aligned), 6 px gap between rows. Avatar initials 36 on the left.
- **Card header:** avatar 56, name 26/800, meta line, status tag. Readiness = a tinted panel with up to two items, each with its button. Tabs = segmented control in a tinted track; on 390 px it wraps to two rows (3 + 2), nothing hidden.
- **Save bar:** floating rounded bar (radius 16) inside the drawer bottom, panel colour + `--shadow-sm`. Same texts and buttons as A.
- **Fields:** filled (field-fill background, 1 px line), 48 px, label above (15/800 is too loud → label 15/600). Select/date/file/checkbox as in A but filled and rounder; file drop = tinted panel with icon.

## 3. Glossary (proposal — owner confirms together with the direction)

Apostrophe everywhere: `ʼ` (U+02BC). Today the team UI mixes `'`, `’` and `ʼ`.

| Concept | Use | Do not use | Note |
|---|---|---|---|
| a person in the team | **працівник** (картка працівника, додати працівника) | співробітник | 73 vs 12 uses already |
| group of active people (bucket) | **Працівники** | Робітники | matches the word above |
| ending work with a person (action) | **Завершити співпрацю** | Звільнити | button, menu item |
| the process / dialog | **Завершення співпраці** | Звільнення, Закриття співпраці | |
| bucket of people who left | **Архів** | Звільнені | short enough for 390 px tabs |
| read-only block for people who left | **Історія завершення** | Історія звільнення | |
| bring back | **Повернути в команду** | Перемістити з архіву | |
| list of steps | **чекліст** | чек-лист, Чеклист | |
| lifecycle checklist strip in the header | **Готовність** | Навчання, Чекліст життєвого циклу | |
| role type (catalogue) | **професія** (основна / додаткові) | роль, посада (for role type) | |
| free-text `position` | **Посада в документах** | Посада (alone) | stream B decides placement; data untouched |
| structure node | **Підрозділ** | Вузол структури, Відділ | one word for both |
| permissions per profession | **допуски** | ролі та допуски | |
| CRM login | **акаунт у CRM**; section **Доступ до CRM** | CRM-акаунт / staff / setup | |
| payroll | **Оплата**, **умови оплати**, **ставка** | payroll, base, overtime, rate summary | |
| old fallback rates | **Старі ставки** (under «Додатково») | Резервні ставки, fallback | |
| save | **Зберегти зміни** / **Скасувати** / **Збережено о 14:32** / **Незбережені зміни** | Зберегти основне, Зберегти робочі дані | step 1 already has one bar |
| hard delete | **Видалити дубль** | Видалити назавжди | danger zone only |
| test records filter | **Показати тестові записи** | QA | |
| offboarding scope option with value `reserve` | label **Лише архів** | Лише звільнені | value stays `reserve` |

Open questions for the owner (data meaning, not style):

1. `pastry_chef` and `confectioner` are both «Кондитер». Which one is which (e.g. «Кондитер» and «Кондитер-декоратор»)?
2. `maintenance` shows as «Технічний директор». Is that right, or should it be «Технік»?
3. «Face ID» stays as the feature name, or «Вхід за обличчям»?

## 4. Chosen

- 2026-12-11, owner: **Direction A «Реєстр»**, as described in §1. No mix with B.
- Glossary (§3): no edits from the owner yet. Streams use §3 as written; the three open questions stay open, so streams keep today's labels for `pastry_chef` / `confectioner`, `maintenance` and «Face ID».

### What E2 ships (the only allowed building blocks for streams A–D)

- `css/hr-team/base.css` — tokens `--ht-*` for direction A, scoped to `#tab-team`, `#staffEditModal`, `#hrCreateStaffDialog` and `.ht-scope` (light + `body.dark-mode` / `[data-theme="dark"]`); the one button set; fields; checkbox and radio; the focus ring; date, month and file controls; status and «Увага» markers; calendar popover.
- `js/hr-team/ui-controls.js` — global `HrTeamUi`:
  - `icon(name, { label })` — 20 px stroke SVG. Names for the old emoji: `lock` 🔐, `link` 🔗, `calc` 🧮, `money` 💸, `repeat` 🔁, `clock` 🕘, `user` 👤, `timer` ⏱️, `briefcase` 💼, `undo` ↩️, `cap` 🎓, `target` 🎯; utility: `calendar`, `chevron`, `upload`, `file`, `close`, `more`, `warning`, `check`, `search`, `plus`, `prev`, `next`.
  - `status(tone, text)` — dot + word; tones `ok`, `info`, `muted`, `warn`, `danger`.
  - `attention(items)` — the one amber «Увага» counter with the issue list in its accessible name.
  - `enhance(root)` — applies the controls below inside `root`; it runs by itself for the three scope roots and for nodes added to them later.
  - `formatDate`, `parseDate`, `formatMonth`, `MONTHS`, `MONTHS_GENITIVE`.
- Controls keep the native element, its `id`, `name`, value and events, so dirty scopes and payloads do not change:
  - `select` — native, styled by CSS (chevron, light/dark `color-scheme`), class `ht-select`.
  - `input[type=date]` — native stays as the value holder (invisible, same box, not tabbable); a text field `дд.мм.рррр` plus a calendar button with Ukrainian month names edit it and fire `input` + `change` on the native field. Programmatic `.value = …` updates the text.
  - `input[type=month]` — same, shown as a button «грудень 2026» with a month grid.
  - `input[type=file]` — wrapped in a drop zone («Перетягніть файл або оберіть»), the native input covers the zone, so click, keyboard and drop stay native.
  - `checkbox` / `radio` — native, styled by CSS.
- Not enhanced on purpose: the hidden legacy payroll editor `[data-legacy-payroll-scheme-editor]` (TEAM-006, Red), `select[multiple]`, `[hidden]` inputs, and `#hrCreateStaffDialog` dates (its smoke tabs straight into the native field; stream A owns that dialog and can opt in with `HrTeamUi.enhance`).
