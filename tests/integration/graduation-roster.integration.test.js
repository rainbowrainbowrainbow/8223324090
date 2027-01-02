'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const ExcelJS = require('exceljs');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

// R11/R12/R14: a children list is checked as a whole, saved once, and printed as the manager has agreed it.
test('children lists and diplomas of a graduation', { skip: !enabled }, async t => {
    const app = await createParkWorkFixture(['manager', 'manager', 'marketer', 'accountant']);
    const { db } = app;
    t.after(() => db.end());
    await db.query("UPDATE businesses SET modules = modules || '[\"graduation\"]'::jsonb WHERE id = $1", [app.park.id]);
    const [manager, colleague, marketer, accountant] = app.actors;
    const context = 'event_genix';
    const api = (method, path, body, actor = manager) => app.api(actor, method, '/api/graduation' + path, body, context);
    /** Pages, tables and PDF files come as they are, not as JSON. */
    const file = async (path, actor = manager) => {
        const response = await fetch(app.origin + '/api/graduation' + path, { headers: app.headers(actor, context) });
        const bytes = Buffer.from(await response.arrayBuffer());
        return { status: response.status, bytes, text: bytes.toString('utf8') };
    };
    const { rows: [animation] } = await db.query("SELECT id FROM graduation_services WHERE name = 'Анімація'");

    async function quote(fields = {}) {
        const made = await api('POST', '/quotes', {
            kidsCount: 27, discountPercent: 0, totalPerChild: 290, totalAll: 7830, totalCost: 0, totalProfit: 0, profitMargin: 0,
            selectedServices: [{ serviceId: animation.id, name: 'Анімація', price: 290 }], eventDate: '2099-05-30', ...fields
        });
        assert.equal(made.status, 201, JSON.stringify(made.data));
        return made.data;
    }
    const saved = async id => (await db.query(
        `SELECT c.* FROM graduation_children c JOIN graduation_quotes q ON q.id = $1
         WHERE c.graduation_quote_id = q.id OR c.child_pack_id = q.child_pack_id ORDER BY c.sort_order, c.id`, [id])).rows;
    const names = async id => (await saved(id)).map(row => row.full_name);
    const send = (id, body, actor) => api('POST', `/quotes/${id}/children/import`, body, actor);
    /** Every row that a look at the page could touch, with its time of change. */
    const snapshot = async () => JSON.stringify([
        (await db.query('SELECT * FROM graduation_quotes ORDER BY id')).rows,
        (await db.query('SELECT * FROM graduation_child_packs ORDER BY id')).rows,
        (await db.query('SELECT * FROM graduation_children ORDER BY id')).rows
    ]);
    const THREE = 'Марія Прикладна;дівчинка;4-А;Світлих перемог\nІван Зразковий;хлопчик;4-А\nСаша Тестова';

    await t.test('the same list sent again leaves 3 children, not 6', async () => {
        const { id } = await quote();
        const first = await send(id, { text: THREE });
        assert.deepEqual([first.status, first.data.imported], [201, 3], JSON.stringify(first.data));
        const again = await send(id, { text: THREE });
        assert.equal((await saved(id)).length, 3, 'also from a page that was opened before the update');
        assert.deepEqual([again.status, again.data.imported, again.data.skipped.map(row => row.line)], [200, 0, [1, 2, 3]]);
        const longer = await send(id, { text: THREE + '\nОлег Додатковий', requestId: randomUUID() });
        assert.deepEqual([longer.data.imported, longer.data.skipped.length], [1, 3]);
        assert.deepEqual(await names(id), ['Марія Прикладна', 'Іван Зразковий', 'Саша Тестова', 'Олег Додатковий']);
    });

    await t.test('the check shows every line and writes nothing', async () => {
        const { id } = await quote();
        await send(id, { text: 'Марія Прикладна;дівчинка;4-А' });
        const before = await snapshot();
        const { status, data } = await send(id, {
            preview: true,
            text: 'Марія Прикладна;дівчинка;4-Б\n\nІван Зразковий;хл\nіван  зразковий;хл\nОля Тестова;4-А\n;дівчинка;4-А'
        });
        assert.equal(status, 200, JSON.stringify(data));
        assert.deepEqual(data.rows.map(row => [row.line, row.fullName, row.gender, row.match?.classLabel ?? null, row.repeatOf, row.issues.length]), [
            [1, 'Марія Прикладна', 'girl', '4-А', null, 0],
            [3, 'Іван Зразковий', 'boy', null, null, 0],
            [4, 'іван зразковий', 'boy', null, 3, 0],
            [5, 'Оля Тестова', data.rows[3].gender, null, null, 1],
            [6, '', data.rows[4].gender, null, null, 1]
        ]);
        assert.match(data.rows[3].issues[0], /4-А/, 'a class in the place of the gender is not lost silently');
        assert.equal(await snapshot(), before);
    });

    await t.test('one wrong line stops the whole list', async () => {
        const { id } = await quote();
        const before = await snapshot();
        const answer = await send(id, { text: `${THREE}\n;хлопчик;4-А\n${'Довге '.repeat(40)}`, requestId: randomUUID() });
        assert.equal(answer.status, 400);
        assert.equal(answer.data.code, 'graduation_roster_invalid');
        assert.match(answer.data.error, /4, 5/);
        assert.deepEqual(answer.data.details.rows.map(row => row.line), [4, 5]);
        assert.equal(await snapshot(), before, 'nothing is written');
        for (const text of ['', '  \n ', undefined]) {
            const empty = await send(id, { text });
            assert.deepEqual([empty.status, empty.data.code], [400, 'graduation_roster_empty']);
        }
    });

    await t.test('a namesake is added only when it was chosen', async () => {
        const { id } = await quote();
        await send(id, { text: THREE });
        const text = 'Прикладна Марія;дівчинка;4-Б\nНова Дитина\nНова Дитина;;4-В';
        const skipped = await send(id, { text, allow: [], requestId: randomUUID() });
        assert.deepEqual([skipped.data.imported, skipped.data.skipped.map(row => row.line)], [1, [1, 3]]);
        const chosen = await send(id, { text, allow: [1], requestId: randomUUID() });
        assert.deepEqual([chosen.data.imported, chosen.data.skipped.map(row => row.line)], [1, [2, 3]]);
        assert.deepEqual((await saved(id)).map(row => [row.full_name, row.class_label]), [
            ['Марія Прикладна', '4-А'], ['Іван Зразковий', '4-А'], ['Саша Тестова', null], ['Нова Дитина', null], ['Прикладна Марія', '4-Б']
        ]);
    });

    await t.test('a repeat after a lost answer gives the first result, another choice under the same key is refused', async () => {
        const { id } = await quote();
        const requestId = randomUUID();
        const first = await send(id, { text: THREE, allow: [], requestId });
        const again = await send(id, { text: THREE, allow: [], requestId });
        assert.deepEqual([first.status, again.status, again.data.imported, again.data.replayed], [201, 200, 3, true]);
        const other = await send(id, { text: THREE, allow: [2], requestId });
        assert.deepEqual([other.status, other.data.code], [409, 'graduation_request_conflict']);
        const elsewhere = await quote();
        assert.equal((await send(elsewhere.id, { text: THREE, allow: [], requestId })).status, 409, 'the key belongs to one quote');
        assert.equal((await saved(id)).length, 3);
        assert.equal((await saved(elsewhere.id)).length, 0);
        assert.equal((await send(id, { text: THREE, requestId: 'x' })).status, 400);
    });

    await t.test('the kept result of an import names no child, so a removed child leaves no trace', async () => {
        const { id } = await quote();
        await send(id, { text: 'Марія Прикладна;дівчинка;4-А' });
        const [listed] = await saved(id);
        const requestId = randomUUID();
        const body = { text: 'Марія Прикладна;;4-Б\nНова Дитина;;4-В\nНова Дитина;;4-Г', allow: [], requestId };
        const first = await send(id, body);
        const again = await send(id, body);
        assert.deepEqual([first.status, again.status, again.data.replayed], [201, 200, true]);
        for (const { data } of [first, again]) {
            assert.deepEqual([data.imported, data.skipped], [1, [{ line: 1, childId: listed.id, repeatOf: null }, { line: 3, childId: null, repeatOf: 2 }]]);
        }
        for (const child of await saved(id)) assert.equal((await api('DELETE', `/quotes/${id}/children/${child.id}`)).status, 200);
        const { rows } = await db.query("SELECT * FROM integration_idempotency_keys WHERE integration_id LIKE 'graduation-%'");
        assert.ok(rows.some(row => row.idempotency_key === requestId), 'the result is kept for a repeated request');
        assert.doesNotMatch(JSON.stringify(rows), /Марія|Прикладна|Нова|Дитина|4-[АБВГ]/);
    });

    await t.test('characters that a database cannot keep do not break the list', async () => {
        const { id } = await quote();
        const list = await send(id, { text: 'Мар\u0000ія Прикладна;дівчинка;4-\u0000А', requestId: randomUUID() });
        assert.deepEqual([list.status, list.data.imported], [201, 1], JSON.stringify(list.data));
        const one = await api('POST', `/quotes/${id}/children`, { fullName: 'Іван\u0000 Зразковий', gender: 'boy', classLabel: '4\u0000-А', customWish: 'Сили\u0000' });
        assert.equal(one.status, 201, JSON.stringify(one.data));
        assert.deepEqual((await saved(id)).map(row => [row.full_name, row.class_label, row.custom_wish]), [['Марія Прикладна', '4-А', null], ['Іван Зразковий', '4-А', 'Сили']]);
    });

    await t.test('two windows and a double click at the same moment', async () => {
        const { id } = await quote();
        const requestId = randomUUID();
        const answers = await Promise.all([
            send(id, { text: THREE, requestId }), send(id, { text: THREE, requestId }), send(id, { text: THREE, requestId }),
            send(id, { text: THREE, requestId: randomUUID() }, colleague), send(id, { text: THREE })
        ]);
        assert.ok(answers.every(answer => answer.status < 300), JSON.stringify(answers.map(answer => answer.data)));
        const rows = await saved(id);
        assert.equal(rows.length, 3);
        assert.deepEqual(rows.map(row => row.sort_order), [1, 2, 3]);
    });

    await t.test('looking at the list, a preview and simultaneous visits write nothing', async () => {
        const { id } = await quote();
        await send(id, { text: THREE });
        // A quote from the time before the lists: its list appears with the first child, not with the first look.
        const { rows: [old] } = await db.query(
            "INSERT INTO graduation_quotes (quote_number, kids_count, business_context) VALUES ('GRAD-2020-001', 15, $1) RETURNING id", [context]);
        const before = await snapshot();
        for (const target of [id, old.id]) {
            const answers = await Promise.all([1, 2, 3].map(() => api('GET', `/quotes/${target}/children`)));
            assert.deepEqual(answers.map(answer => answer.status), [200, 200, 200]);
            assert.equal((await api('GET', `/quotes/${target}/children`, undefined, accountant)).status, 200);
            assert.equal((await file(`/quotes/${target}/diplomas/preview`)).status, 200);
        }
        assert.equal(await snapshot(), before);
        const added = await api('POST', `/quotes/${old.id}/children`, { fullName: 'Перша Дитина' });
        assert.equal(added.status, 201, JSON.stringify(added.data));
        const { rows } = await db.query('SELECT id FROM graduation_child_packs WHERE graduation_quote_id = $1', [old.id]);
        assert.equal(rows.length, 1);
        assert.equal((await saved(old.id)).length, 1);
    });

    await t.test('a diploma shows the class and never the number of the quote', async () => {
        const { id, quoteNumber } = await quote();
        await send(id, { text: 'Марія Прикладна;дівчинка;4-А\nІван Зразковий' });
        const page = async () => (await file(`/quotes/${id}/diplomas/export/pdf?html=1`)).text;
        const lines = html => html.split('<section').slice(1).map(part => part.match(/diploma-school">([^<]*)/)?.[1] ?? null);
        assert.deepEqual(lines(await page()), ['4-А', null]);

        const { data: { pack } } = await api('GET', `/quotes/${id}/children`);
        const named = await api('PUT', `/child-packs/${pack.id}`, { name: 'Ліцей 1', diplomaContextText: '4 клас, ліцей 1', updatedAt: pack.updatedAt });
        assert.equal(named.status, 200, JSON.stringify(named.data));
        assert.deepEqual(lines(await page()), ['4-А', '4 клас, ліцей 1']);
        assert.equal((await api('POST', `/quotes/${id}/children`, { fullName: 'Олег Додатковий' })).status, 201);
        await db.query("UPDATE graduation_children SET class_label = '4 клас, ліцей 1' WHERE full_name = 'Олег Додатковий' AND graduation_quote_id = $1", [id]);
        const renamed = await api('PUT', `/child-packs/${pack.id}`, { diplomaContextText: '4 клас, гімназія 2', updatedAt: named.data.updatedAt });
        assert.equal(renamed.data.name, 'Ліцей 1', 'a change of one field keeps the others');
        assert.deepEqual(lines(await page()), ['4-А', '4 клас, гімназія 2', '4 клас, гімназія 2'], 'a copy of the previous line follows the list');
        const stale = await api('PUT', `/child-packs/${pack.id}`, { wordingMode: 'institution_graduate', updatedAt: named.data.updatedAt }, colleague);
        assert.deepEqual([stale.status, stale.data.code], [409, 'graduation_list_changed']);

        // Rows saved before the correction hold the number both in the list and in the child.
        await db.query('UPDATE graduation_child_packs SET name = $2, institution_label = $2, diploma_context_text = $2 WHERE id = $1', [pack.id, quoteNumber]);
        await db.query("UPDATE graduation_children SET class_label = $2 WHERE graduation_quote_id = $1 AND full_name <> 'Марія Прикладна'", [id, quoteNumber]);
        assert.deepEqual(lines(await page()), ['4-А', null, null]);
        assert.deepEqual((await api('GET', `/quotes/${id}/children`)).data.children.map(child => child.classLabel), ['4-А', null, null]);
    });

    await t.test('a named list takes the children that are already there', async () => {
        const { id } = await quote();
        await send(id, { text: THREE });
        const named = await api('POST', '/child-packs', { name: 'Ліцей 5, 4-А', diplomaContextText: '4-А, ліцей 5', quoteId: id });
        assert.equal(named.status, 201, JSON.stringify(named.data));
        assert.deepEqual([named.data.name, named.data.childrenCount], ['Ліцей 5, 4-А', 3]);
        const next = await quote();
        const linked = await api('POST', `/child-packs/${named.data.id}/link-quote`, { quoteId: next.id });
        assert.equal(linked.status, 200, JSON.stringify(linked.data));
        assert.equal((await api('GET', `/quotes/${next.id}/children`)).data.summary.total, 3, 'the next graduation can use it');
        const second = await api('POST', '/child-packs', { name: 'Ліцей 5, 4-Б', diplomaContextText: '4-Б, ліцей 5', quoteId: id });
        assert.notEqual(second.data.id, named.data.id, 'a list with a name of its own is not renamed');
        await send(next.id, { text: 'Марія Прикладна', allow: [1] });
        assert.deepEqual((await api('GET', `/quotes/${next.id}/children`)).data.summary.repeatedNames, [{ fullName: 'Марія Прикладна', count: 2 }]);
        for (const answer of [
            await api('POST', '/child-packs/999999/link-quote', { quoteId: id }), await api('PUT', '/child-packs/abc', { name: 'x' }), await api('GET', '/child-packs/abc')
        ]) assert.deepEqual([answer.status, answer.data.code], [404, 'graduation_list_not_found']);
        assert.equal((await api('PUT', `/child-packs/${named.data.id}`, { diplomaContextText: 'к'.repeat(81) })).status, 400);
    });

    await t.test('the year is the year of the event, also after the booking was moved', async () => {
        const year = async id => (await file(`/quotes/${id}/diplomas/preview`)).text.match(/diploma-date">([^<]*)/)[1];
        const { id } = await quote();
        await send(id, { text: 'Марія Прикладна' });
        assert.equal(await year(id), '2099');
        const undated = await quote({ eventDate: null });
        await send(undated.id, { text: 'Марія Прикладна' });
        assert.equal(await year(undated.id), '', 'no invented year');
        await db.query("INSERT INTO timeline_resources (business_context, resource_id, type, name, is_active) VALUES ($1, 'qa-diploma-room', 'room', 'Зала дипломів', true)", [context]);
        const { rows: [booking] } = await db.query(
            `INSERT INTO bookings (id, business_context, date, time, line_id, room, room_resource_id, status, duration, program_name)
             VALUES ('BK-QA-DIPLOMA', $1, '2101-01-05', '12:00', 'qa', 'Зала дипломів', 'qa-diploma-room', 'confirmed', 60, 'Випускний') RETURNING id`, [context]);
        await db.query("UPDATE graduation_quotes SET booking_id = $2, status = 'booked' WHERE id = $1", [id, booking.id]);
        assert.equal(await year(id), '2101');
        await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [booking.id]);
        assert.equal(await year(id), '2099');
    });

    await t.test('wishes stay with the children that have them and fit the gender', async () => {
        const { id } = await quote();
        await send(id, { text: 'Марія Прикладна;дівчинка;;Власне побажання\nІван Зразковий;хлопчик\nОлег Додатковий;хлопчик\nСаша Тестова;хлопчик' });
        assert.equal((await api('POST', `/quotes/${id}/children/wishes`, {})).status, 200);
        const list = async () => (await api('GET', `/quotes/${id}/children`)).data.children;
        const before = await list();
        assert.equal(before[0].finalWish, 'Власне побажання');
        assert.equal(new Set(before.map(child => child.finalWish)).size, 4);
        await api('DELETE', `/quotes/${id}/children/${before[1].id}`);
        await send(id, { text: 'Нова Дитина;дівчинка' });
        assert.equal((await api('POST', `/quotes/${id}/children/wishes`, {})).status, 200);
        const after = await list();
        assert.deepEqual(after.slice(0, 3).map(child => child.finalWish), [before[0], before[2], before[3]].map(child => child.finalWish));

        const girl = after[2];
        const changed = await api('PUT', `/quotes/${id}/children/${girl.id}`, { ...girl, gender: 'girl', genderSource: 'manual' });
        assert.equal(changed.status, 200, JSON.stringify(changed.data));
        assert.ok(changed.data.finalWish && changed.data.finalWish !== girl.finalWish, 'a wish written for a boy does not stay');
        const cleared = await api('PUT', `/quotes/${id}/children/${after[0].id}`, { ...after[0], customWish: '' });
        assert.notEqual(cleared.data.finalWish, 'Власне побажання', 'a removed wish is not printed');
    });

    await t.test('a child added or changed by hand', async () => {
        const { id } = await quote();
        const add = (body, actor) => api('POST', `/quotes/${id}/children`, body, actor);
        const first = await add({ fullName: 'Марія Прикладна', classLabel: '4-А' });
        assert.equal(first.status, 201, JSON.stringify(first.data));
        const same = await add({ fullName: 'марія  прикладна' });
        assert.deepEqual([same.status, same.data.code, same.data.details.classLabel], [409, 'graduation_child_exists', '4-А']);
        assert.equal((await add({ fullName: 'Марія Прикладна', classLabel: '4-Б', allowNamesake: true })).status, 201);
        for (const [body, field] of [
            [{ fullName: ' ' }, 'fullName'], [{ fullName: '4-А' }, 'fullName'], [{ fullName: 'Я'.repeat(121) }, 'fullName'],
            [{ fullName: 'Іван Зразковий', classLabel: 'к'.repeat(81) }, 'classLabel'], [{ fullName: 'Іван Зразковий', customWish: 'б'.repeat(301) }, 'customWish']
        ]) {
            const answer = await add(body);
            assert.deepEqual([answer.status, answer.data.details?.field], [400, field], JSON.stringify(answer.data));
            assert.match(answer.data.error, /[а-яіїєґ]/i);
        }
        const edit = (body, actor) => api('PUT', `/quotes/${id}/children/${first.data.id}`, body, actor);
        const renamed = await edit({ ...first.data, fullName: 'Марія Уточнена' });
        assert.equal(renamed.status, 200, JSON.stringify(renamed.data));
        const stale = await edit({ ...first.data, classLabel: '4-В' }, colleague);
        assert.deepEqual([stale.status, stale.data.code], [409, 'graduation_child_changed']);
        assert.deepEqual((await saved(id)).map(row => [row.full_name, row.class_label]), [['Марія Уточнена', '4-А'], ['Марія Прикладна', '4-Б']]);
        for (const childId of ['abc', '999999']) {
            assert.equal((await api('DELETE', `/quotes/${id}/children/${childId}`)).status, 404);
            assert.equal((await api('PUT', `/quotes/${id}/children/${childId}`, { fullName: 'Хтось' })).status, 404);
        }
        const { summary } = (await api('GET', `/quotes/${id}/children`)).data;
        assert.deepEqual(summary.repeatedNames, []);
    });

    await t.test('exports are readable tables without formulas and one A4 page for every child', async () => {
        const { id } = await quote();
        assert.equal((await file(`/quotes/${id}/diplomas/export/pdf`)).status, 400, 'an empty list gives no empty file');
        await send(id, { text: Array.from({ length: 27 }, (_, index) => `Дитина ${'АБВГДЕЖЗИКЛМНОПРСТУФХЦЧШЩЮЯ'[index]};хлопчик;4-А`).join('\n') });
        await db.query("UPDATE graduation_children SET full_name = '=1+1', class_label = '@4', custom_wish = '+380', gender_source = 'suggested' WHERE graduation_quote_id = $1 AND sort_order = 1", [id]);
        const csv = (await file(`/quotes/${id}/diplomas/export/csv`)).text;
        assert.match(csv, /Хлопчик/);
        assert.doesNotMatch(csv, /\b(boy|imported|suggested|unknown|draft)\b/);
        assert.match(csv, /"'=1\+1"/);
        assert.match(csv, /"'@4"/);
        const sheet = (await file(`/quotes/${id}/diplomas/print-sheet`)).text.split('<tbody>')[1];
        assert.match(sheet, /Хлопчик/);
        assert.doesNotMatch(sheet, /\b(boy|imported|suggested|unknown|draft)\b/);
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load((await file(`/quotes/${id}/diplomas/export/xlsx`)).bytes);
        const table = workbook.worksheets[0];
        assert.equal(table.rowCount, 28);
        const values = table.getRow(2).values.slice(1);
        assert.ok(values.includes('=1+1') && values.includes('Хлопчик') && values.includes('Чернетка'), JSON.stringify(values));
        table.eachRow(row => row.eachCell(cell => assert.notEqual(cell.type, ExcelJS.ValueType.Formula)));
        const pdf = await file(`/quotes/${id}/diplomas/export/pdf`);
        const source = pdf.bytes.toString('latin1');
        assert.match(source, /\/Count 27\b/);
        assert.equal(source.match(/\/MediaBox \[0 0 595\.28 841\.89\]/g).length, 27);
        assert.deepEqual([...new Set((await saved(id)).map(row => row.diploma_status))], ['exported']);
    });

    await t.test('rights and companies', async () => {
        const { id } = await quote();
        await send(id, { text: THREE });
        const [child] = await saved(id);
        const before = await snapshot();
        for (const [method, path, body] of [
            ['POST', '/children/import', { text: 'Нова Дитина' }], ['POST', '/children/import', { text: 'Нова Дитина', preview: true }],
            ['POST', '/children', { fullName: 'Нова Дитина' }], ['PUT', `/children/${child.id}`, { fullName: 'Інше Імʼя' }],
            ['DELETE', `/children/${child.id}`], ['POST', '/children/wishes', {}]
        ]) assert.equal((await api(method, `/quotes/${id}${path}`, body, accountant)).status, 403, `${method} ${path}`);
        assert.equal(await snapshot(), before, 'an accountant only reads');
        assert.equal((await send(id, { text: 'Від Маркетолога' }, marketer)).status, 201);
        for (const kind of ['pdf', 'csv', 'xlsx']) assert.equal((await file(`/quotes/${id}/diplomas/export/${kind}`, marketer)).status, 403);
        await db.query("UPDATE graduation_quotes SET business_context = 'dar' WHERE id = $1", [id]);
        assert.equal((await api('GET', `/quotes/${id}/children`)).status, 404);
        assert.equal((await send(id, { text: 'Чужа Дитина' })).status, 404);
        assert.equal((await send(id, { text: 'Чужа Дитина', preview: true })).status, 404);
        assert.equal((await api('PUT', `/quotes/${id}/children/${child.id}`, { fullName: 'Чужа Дитина' })).status, 404);
    });
});
