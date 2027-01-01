'use strict';

// Sheets of a printed catalog. An item keeps its sheet and a sheet keeps its number, so one new
// price or one new dish touches one sheet and not the whole folder. Pure functions, no database.

const MAX_SLOTS = { pinata: 6, costumes: 6, cakes: 9, menu: 9 };
const SLOT_STEPS = [1, 2, 4, 6, 9];
const BLOCK_SLOT_STEPS = [1, 2, 3, 4, 6];
const BLOCK_SHEET_ROWS = 3;
const ROW_SHEETS = {
    prices: { build: 17, limit: 18, head: 0, least: 1.5 },
    dense: { build: 50, limit: 53, head: 1.4, least: 0 }
};
const LETTERS = 'абвгдежзиклмнопрст';
const COVER_NO = '1';
const COVER_PICTURES = 4;
const ABSENCE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const stepFor = (steps, count) => steps.find(step => step >= count) || steps[steps.length - 1];
const blockRows = slots => (slots <= 3 ? 1 : 2);
const sheetNumber = no => Number.parseInt(no, 10) || 0;
const compareSheetNo = (a, b) => sheetNumber(a) - sheetNumber(b) || String(a).localeCompare(String(b), 'uk');
const isGridSheet = sheet => sheet.kind === 'gallery' || sheet.kind === 'blocks';
const hasPhoto = item => Boolean(item.image);

function joinUk(list) {
    return list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} і ${list[list.length - 1]}`;
}

function sheetTitle(blocks) {
    const titles = [...new Set(blocks.map(block => block.title))];
    const joined = joinUk(titles);
    return titles.length < 4 && joined.length <= 30 ? joined : `${titles[0]} та інше`;
}

/** Keeps only what the sheet draws: a field nobody sees on paper must not ask for a reprint. */
function printedItem(kind, item) {
    const kept = { id: item.id, name: item.name, priceLabel: item.priceLabel, meta: item.meta };
    if (kind === 'gallery' || kind === 'blocks') {
        kept.image = item.image || null;
        if (!hasPhoto(item) && item.description) kept.description = item.description;
    }
    return kept;
}

function makeSheet(no, kind, blocks) {
    return {
        no: String(no), kind, title: sheetTitle(blocks),
        blocks: blocks.map(({ items, ...block }) => ({
            ...block, items: items.map(item => (item.absent ? item : printedItem(kind, item)))
        }))
    };
}

function coverSheet(catalog, previous) {
    const { name = '', address = '', phone = '' } = catalog.company || {};
    const pictures = catalog.groups.flatMap(group => group.items).filter(hasPhoto).map(item => item.image);
    return {
        no: COVER_NO, kind: 'cover', title: catalog.title, subtitle: catalog.subtitle,
        company: { name, address, phone }, blocks: [],
        // Decoration: the cover stays as printed while the folder lives.
        pictures: previous?.pictures || [...new Set(pictures)].slice(0, COVER_PICTURES)
    };
}

function chunkEvenly(items, size) {
    const perChunk = Math.ceil(items.length / Math.ceil(items.length / size));
    return Array.from({ length: Math.ceil(items.length / perChunk) },
        (_, index) => items.slice(index * perChunk, (index + 1) * perChunk));
}

function rowUnits(kind, blocks) {
    const { head, least } = ROW_SHEETS[kind];
    return blocks.reduce((sum, block) => sum + Math.max(least, block.items.length) + head, 0);
}

function rowSheets(kind, groups) {
    if (!groups.length) return [];
    const { build, head, least } = ROW_SHEETS[kind];
    const total = rowUnits(kind, groups);
    const capacity = Math.min(build, Math.ceil(total / Math.ceil(total / build)) + 2);
    const sheets = [[]];
    let left = capacity;
    for (const group of groups) {
        let rest = group.items;
        while (rest.length) {
            const room = Math.floor(left - head);
            if (room < Math.min(rest.length, 2) || left - head < least) {
                sheets.push([]);
                left = capacity;
                continue;
            }
            // One lonely row on the next sheet looks like a mistake.
            const take = rest.length - room === 1 && room > 2 ? room - 1 : Math.min(room, rest.length);
            sheets[sheets.length - 1].push({ title: group.title, categoryKey: group.categoryKey, items: rest.slice(0, take) });
            left -= Math.max(least, take) + head;
            rest = rest.slice(take);
        }
    }
    return sheets.map(blocks => ({ kind, blocks }));
}

const layoutOf = (type, group) => {
    if (type === 'programs' || group.layout === 'prices') return 'prices';
    return type === 'menu' && !group.items.some(hasPhoto) ? 'dense' : 'grid';
};

function gridSheets(type, groups) {
    const max = MAX_SLOTS[type];
    const sheets = [];
    let small = [];
    const flush = () => {
        if (small.length === 1) {
            sheets.push({ kind: 'gallery', blocks: [{ ...small[0], slots: stepFor(SLOT_STEPS, small[0].items.length) }] });
        } else if (small.length) sheets.push({ kind: 'blocks', blocks: small });
        small = [];
    };
    for (const { title, categoryKey, items } of groups) {
        if (items.length > 6) {
            flush();
            chunkEvenly(items, max).forEach(chunk => sheets.push({
                kind: 'gallery', blocks: [{ title, categoryKey, items: chunk, slots: stepFor(SLOT_STEPS, chunk.length) }]
            }));
            continue;
        }
        const slots = stepFor(BLOCK_SLOT_STEPS, items.length);
        const rows = small.reduce((sum, block) => sum + blockRows(block.slots), 0);
        if (rows + blockRows(slots) > BLOCK_SHEET_ROWS) flush();
        small.push({ title, categoryKey, items, slots });
    }
    flush();
    return sheets;
}

/** A fresh layout: used for the first print and after a full reprint. */
function buildSheets(catalog) {
    const byLayout = { grid: [], dense: [], prices: [] };
    for (const group of catalog.groups) {
        if (group.items.length) byLayout[layoutOf(catalog.id, group)].push(group);
    }
    const body = [
        ...gridSheets(catalog.id, byLayout.grid),
        ...rowSheets('dense', byLayout.dense),
        ...rowSheets('prices', byLayout.prices)
    ];
    return [coverSheet(catalog), ...body.map((sheet, index) => makeSheet(index + 2, sheet.kind, sheet.blocks))];
}

// A renamed section keeps its sheets when every dish left in it moved to one new section.
function renamedSections(base, groups, homeOf) {
    const live = new Set(groups.map(group => group.title));
    const survivors = new Map();
    for (const block of base.flatMap(sheet => sheet.blocks)) {
        if (!survivors.has(block.title)) survivors.set(block.title, new Set());
        block.items.forEach(item => homeOf.has(item.id) && survivors.get(block.title).add(homeOf.get(item.id)));
    }
    const renamed = new Map();
    for (const [title, homes] of survivors) {
        const [home] = homes;
        if (!live.has(title) && homes.size === 1 && !survivors.has(home) && ![...renamed.values()].includes(home)) renamed.set(title, home);
    }
    return renamed;
}

/** Makes one more place in the block when the sheet can still hold it. */
function makeRoom(type, sheet, block) {
    if (!isGridSheet(sheet)) {
        const { limit } = ROW_SHEETS[sheet.kind];
        return rowUnits(sheet.kind, sheet.blocks.map(entry => (entry === block
            ? { ...entry, items: [...entry.items, null] } : entry))) <= limit;
    }
    if (block.items.length < block.slots) return true;
    if (sheet.kind === 'gallery') {
        const slots = SLOT_STEPS.find(step => step > block.slots && step <= MAX_SLOTS[type]);
        if (slots) block.slots = slots;
        return Boolean(slots);
    }
    const slots = BLOCK_SLOT_STEPS.find(step => step > block.slots);
    const others = sheet.blocks.filter(entry => entry !== block).reduce((sum, entry) => sum + blockRows(entry.slots), 0);
    if (!slots || others + blockRows(slots) > BLOCK_SHEET_ROWS) return false;
    block.slots = slots;
    return true;
}

function nextLetterNo(no, used) {
    const number = sheetNumber(no);
    for (const letter of LETTERS) if (!used.has(`${number}${letter}`)) return `${number}${letter}`;
    return null;
}

/**
 * Puts live data on the sheets that already lie in the folder. `keepIds` are items that are out of
 * stock for a short time: they stay as printed. The result of a second run is the same.
 */
function adjustSheets(catalog, base, keepIds = new Set()) {
    const groups = catalog.groups.filter(group => group.items.length);
    const live = new Map(groups.flatMap(group => group.items.map(item => [item.id, item])));
    const homeOf = new Map(groups.flatMap(group => group.items.map(item => [item.id, group.title])));
    const body = base.filter(sheet => sheet.kind !== 'cover');
    const renamed = renamedSections(body, groups, homeOf);
    const placed = new Set();
    const sheets = body.map(sheet => ({
        no: sheet.no, kind: sheet.kind,
        blocks: sheet.blocks.map(block => {
            const title = renamed.get(block.title) || block.title;
            const items = block.items.flatMap(item => {
                if (placed.has(item.id)) return [];
                if (homeOf.get(item.id) === title) {
                    placed.add(item.id);
                    return [live.get(item.id)];
                }
                return !live.has(item.id) && keepIds.has(item.id) ? [{ ...item, absent: true }] : [];
            });
            return { ...block, title, items };
        })
    }));
    const used = new Set(base.map(sheet => sheet.no));
    let lastNumber = Math.max(1, ...base.map(sheet => sheetNumber(sheet.no)));

    for (const group of groups) {
        const fresh = group.items.filter(item => !placed.has(item.id));
        if (!fresh.length) continue;
        const order = new Map(group.items.map((item, index) => [item.id, index]));
        const homes = () => sheets.filter(sheet => sheet.blocks.some(block => block.title === group.title));
        if (!homes().length) {
            buildSheets({ ...catalog, groups: [group] }).slice(1).forEach(sheet => {
                lastNumber += 1;
                used.add(String(lastNumber));
                sheets.push({ ...sheet, no: String(lastNumber) });
            });
            continue;
        }
        for (const item of fresh) {
            let target = null;
            for (const sheet of homes()) {
                target = sheet.blocks.find(block => block.title === group.title && makeRoom(catalog.id, sheet, block));
                if (target) break;
            }
            if (!target) {
                const last = homes().pop();
                const no = nextLetterNo(last.no, used);
                if (!no) return null;
                used.add(no);
                const kind = last.kind === 'blocks' ? 'gallery' : last.kind;
                target = { title: group.title, categoryKey: group.categoryKey, items: [] };
                if (kind === 'gallery') target.slots = 1;
                sheets.splice(sheets.indexOf(last) + 1, 0, { no, kind, blocks: [target] });
            }
            target.items.push(item);
            target.items.sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
        }
    }
    const cover = coverSheet(catalog, base.find(sheet => sheet.kind === 'cover'));
    return [cover, ...sheets
        .map(sheet => ({ ...sheet, blocks: sheet.blocks.filter(block => block.items.length) }))
        .filter(sheet => sheet.blocks.length)
        .map(sheet => makeSheet(sheet.no, sheet.kind, sheet.blocks))];
}

/** Two sheets with one signature look the same on paper. Lists only: JSONB does not keep the order of keys. */
function sheetSignature(sheet) {
    const { name = '', address = '', phone = '' } = sheet.company || {};
    return JSON.stringify([
        sheet.kind, sheet.title, sheet.subtitle || '', [name, address, phone],
        sheet.blocks.map(block => [block.title, block.slots || 0, block.items.map(item => [
            item.name, item.priceLabel || '', item.meta || [], item.image || '', item.description || ''
        ])])
    ]);
}

function itemChanges(was, now) {
    const changes = [];
    const add = (type, before, after) => changes.push({ type, name: now.name, was: before || '', now: after || '' });
    if (was.name !== now.name) add('name', was.name, now.name);
    if ((was.priceLabel || '') !== (now.priceLabel || '')) add('price', was.priceLabel, now.priceLabel);
    if ((was.meta || []).join(' · ') !== (now.meta || []).join(' · ')) add('details', (was.meta || []).join(' · '), (now.meta || []).join(' · '));
    if ((was.image || '') !== (now.image || '')) add('photo', '', '');
    else if ((was.description || '') !== (now.description || '')) add('description', was.description, now.description);
    return changes;
}

/** What a person sees different between the printed sheet and the live one. */
function sheetChanges(printed, next) {
    if (!printed) return [{ type: 'sheet-new', name: next.title, was: '', now: '' }];
    if (!next) return [{ type: 'sheet-gone', name: printed.title, was: '', now: '' }];
    if (next.kind === 'cover') {
        const line = sheet => [sheet.title, sheet.subtitle, sheet.company?.name, sheet.company?.address, sheet.company?.phone].filter(Boolean).join(' · ');
        return line(printed) === line(next) ? [] : [{ type: 'cover', name: 'Обкладинка', was: line(printed), now: line(next) }];
    }
    const before = printed.blocks.flatMap(block => block.items);
    const after = next.blocks.flatMap(block => block.items);
    const matched = new Set();
    const changes = [];
    for (const item of after) {
        const was = before.find(entry => entry.id === item.id && !matched.has(entry))
            || before.find(entry => entry.name === item.name && !matched.has(entry) && !after.some(other => other.id === entry.id));
        if (was) {
            matched.add(was);
            changes.push(...itemChanges(was, item));
        } else changes.push({ type: 'new', name: item.name, was: '', now: item.priceLabel || '' });
    }
    before.filter(item => !matched.has(item)).forEach(item => changes.push({ type: 'gone', name: item.name, was: item.priceLabel || '', now: '' }));
    const titles = sheet => sheet.blocks.map(block => block.title).join(', ');
    if (titles(printed) !== titles(next)) changes.push({ type: 'section', name: 'Розділ', was: titles(printed), now: titles(next) });
    if (!changes.length && sheetSignature(printed) !== sheetSignature(next)) changes.push({ type: 'order', name: 'Розташування на сторінці', was: '', now: '' });
    return changes;
}

/** Many stale sheets: it is quicker and safer to print the whole catalog than to hunt for pages. */
function needsFullReprint(staleCount, bodyCount) {
    return (staleCount >= 3 && staleCount >= bodyCount / 3) || (staleCount >= 2 && staleCount >= bodyCount);
}

function folderDifference(plan, folder) {
    const printed = new Map(folder.map(entry => [entry.no, entry]));
    return {
        print: plan.filter(sheet => printed.get(sheet.no)?.signature !== sheetSignature(sheet)).map(sheet => sheet.no),
        remove: folder.filter(entry => !plan.some(sheet => sheet.no === entry.no)).map(entry => entry.no).sort(compareSheetNo)
    };
}

/**
 * Compares the live catalog with the folders. `folders` is { place: [{ no, signature, content, confirmedAt }] }.
 */
function planCatalog(catalog, folders, { absentSince = {}, now = Date.now() } = {}) {
    const places = Object.keys(folders);
    const printedPlaces = places.filter(place => folders[place].length);
    const newest = place => Math.max(...folders[place].map(entry => new Date(entry.confirmedAt).getTime() || 0));
    const basePlace = printedPlaces.slice().sort((a, b) => newest(b) - newest(a))[0] || null;
    const base = basePlace && folders[basePlace].slice().sort((a, b) => compareSheetNo(a.no, b.no)).map(entry => entry.content);
    const keepIds = new Set((catalog.absentIds || []).filter(id => {
        const since = absentSince[id] ? new Date(absentSince[id]).getTime() : now;
        return now - since < ABSENCE_DAYS * DAY_MS;
    }));
    const adjusted = base && adjustSheets(catalog, base, keepIds);
    const changes = [];
    let full = !adjusted;
    if (adjusted) {
        const { print, remove } = folderDifference(adjusted, folders[basePlace]);
        for (const no of [...print, ...remove].sort(compareSheetNo)) {
            const next = adjusted.find(sheet => sheet.no === no);
            changes.push({ no, title: (next || base.find(sheet => sheet.no === no)).title,
                changes: sheetChanges(base.find(sheet => sheet.no === no), next) });
        }
        full = needsFullReprint(print.filter(no => no !== COVER_NO).length, adjusted.length - 1);
    }
    const sheets = full ? buildSheets(catalog) : adjusted;
    const byPlace = places.map(place => {
        const difference = folderDifference(sheets, folders[place]);
        const never = !folders[place].length;
        // A full reprint replaces the folder, so an unchanged cover is printed with the rest.
        return { place, never, print: full || never ? sheets.map(sheet => sheet.no) : difference.print, remove: difference.remove };
    });
    const working = byPlace.filter(entry => !entry.never || !basePlace);
    const print = sheets.map(sheet => sheet.no).filter(no => working.some(entry => entry.print.includes(no)));
    const remove = [...new Set(working.flatMap(entry => entry.remove))].sort(compareSheetNo);
    let status = 'stale';
    if (!basePlace) status = 'never';
    else if (full) status = 'full';
    else if (!print.length && !remove.length) status = 'current';
    return { sheets, status, print, remove, changes, places: byPlace };
}

function sheetsWord(list, one, many) {
    return `${list.length === 1 ? one : many} ${joinUk(list)}`;
}

function statusText({ status, print, remove, changes }) {
    if (status === 'never') return 'Ще не друкувався';
    if (status === 'full') return 'Потрібен повний передрук';
    if (status === 'current') return 'Актуальний';
    const added = changes.filter(entry => entry.changes[0]?.type === 'sheet-new').map(entry => entry.no);
    const stale = print.filter(no => !added.includes(no));
    return [
        stale.length && sheetsWord(stale, 'Застаріла сторінка', 'Застаріли сторінки'),
        added.length && sheetsWord(added, 'Додалась сторінка', 'Додались сторінки'),
        remove.length && sheetsWord(remove, 'Вийняти сторінку', 'Вийняти сторінки')
    ].filter(Boolean).join('. ');
}

const CHANGE_TEXT = {
    price: change => `${change.name}: було ${change.was || 'без ціни'}, стало ${change.now || 'без ціни'}`,
    name: change => `нова назва: було «${change.was}», стало «${change.now}»`,
    details: change => `${change.name}: було ${change.was || '—'}, стало ${change.now || '—'}`,
    photo: change => `${change.name}: інше фото`,
    description: change => `${change.name}: інший опис`,
    new: change => `${change.name}: нова позиція${change.now ? `, ${change.now}` : ''}`,
    gone: change => `${change.name}: більше немає`,
    section: change => `інший розділ: було «${change.was}», стало «${change.now}»`,
    order: () => 'інше розташування',
    cover: () => 'інші дані на обкладинці',
    'sheet-new': () => 'нова сторінка',
    'sheet-gone': () => 'сторінку вийняти з папки'
};
const TASK_REASONS = 12;

function changeText(change) {
    return CHANGE_TEXT[change.type](change);
}

function taskTitle(catalogTitle, plan) {
    if (plan.status === 'full') return `Передрукувати весь каталог «${catalogTitle}»`;
    if (!plan.print.length) return `${sheetsWord(plan.remove, 'Вийняти сторінку', 'Вийняти сторінки')}: ${catalogTitle}`;
    const onlyNew = plan.print.every(no => plan.changes.some(entry => entry.no === no && entry.changes[0]?.type === 'sheet-new'));
    return `${onlyNew
        ? sheetsWord(plan.print, 'Надрукувати нову сторінку', 'Надрукувати нові сторінки')
        : sheetsWord(plan.print, 'Передрукувати сторінку', 'Передрукувати сторінки')}: ${catalogTitle}`;
}

function taskDescription(plan) {
    const reasons = plan.changes.flatMap(entry => entry.changes.map(change => `Стор. ${entry.no}: ${changeText(change)}`));
    const places = plan.places.filter(entry => !entry.never && (entry.print.length || entry.remove.length)).map(entry => entry.place);
    return [
        reasons.length ? 'Що змінилося:' : 'У папці лежить стара версія сторінок.',
        ...reasons.slice(0, TASK_REASONS).map(reason => `• ${reason}`),
        reasons.length > TASK_REASONS && `• і ще ${reasons.length - TASK_REASONS}`,
        '',
        `Де замінити: ${places.join(', ')}. Друк кольоровий, A4, з одного боку, по одному примірнику для кожної папки.`,
        plan.remove.length && sheetsWord(plan.remove, 'Вийняти з папки сторінку', 'Вийняти з папки сторінки'),
        'Натисніть «Відкрити каталог» у цій задачі, далі «Друк». Після заміни сторінок натисніть «Надруковано і вкладено в папку», і задача закриється сама.'
    ].filter(line => line !== false && line !== 0 && line !== undefined).join('\n');
}

module.exports = {
    ABSENCE_DAYS, adjustSheets, buildSheets, changeText, compareSheetNo, needsFullReprint, planCatalog,
    sheetChanges, sheetSignature, statusText, taskDescription, taskTitle
};
