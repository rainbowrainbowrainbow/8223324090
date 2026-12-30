'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

// R06/R08: saving keeps one quote per intention, one ID per quote, and never overwrites somebody else's change.
test('graduation quotes are saved once and changed only from their current version', { skip: !enabled }, async t => {
    const app = await createParkWorkFixture(['manager', 'manager', 'marketer', 'accountant']);
    const { db } = app;
    t.after(() => db.end());
    await db.query("UPDATE businesses SET modules = modules || '[\"graduation\",\"customers\"]'::jsonb WHERE id = $1", [app.park.id]);
    const [manager, colleague, marketer, accountant] = app.actors;
    const context = 'event_genix';
    const api = (method, path, body, actor = manager) => app.api(actor, method, '/api/graduation' + path, body, context);
    const { rows: [animation] } = await db.query("SELECT id FROM graduation_services WHERE name = 'Анімація'");
    const { rows: [disco] } = await db.query("SELECT id FROM graduation_services WHERE name = 'Паперова дискотека'");
    const { rows: [pack] } = await db.query('SELECT id FROM graduation_packages ORDER BY id LIMIT 1');
    const content = (fields = {}) => ({
        kidsCount: 27, discountPercent: 12.5, totalPerChild: 981, totalAll: 25125, totalCost: 9000, totalProfit: 16125, profitMargin: 64.2,
        selectedServices: [{ serviceId: animation.id, name: 'Анімація', price: 290 }, { serviceId: disco.id, name: 'Паперова дискотека', price: 560 }],
        packageId: pack.id, notes: 'Початкова примітка', eventDate: '2099-05-30', eventStartTime: '12:07', eventEndTime: '12:44',
        eventTimeMode: 'manual', serviceTiming: [{ serviceId: animation.id, name: 'Анімація', startTime: '12:07', endTime: '12:24', durationMin: 17 }],
        ...fields
    });
    const create = (fields, actor) => api('POST', '/quotes', content(fields), actor);
    const read = async id => (await db.query('SELECT * FROM graduation_quotes WHERE id = $1', [id])).rows[0];
    const count = async () => (await db.query('SELECT COUNT(*)::int AS count FROM graduation_quotes')).rows[0].count;

    await t.test('the same save sent again gives the first quote', async () => {
        const requestId = randomUUID();
        const before = await count();
        const answers = await Promise.all(Array.from({ length: 5 }, () => create({ requestId })));
        assert.deepEqual(answers.map(item => item.status).sort(), [200, 200, 200, 200, 201], JSON.stringify(answers.map(item => item.data)));
        assert.equal(new Set(answers.map(item => item.data.id)).size, 1);
        const later = await create({ requestId });
        assert.deepEqual([later.status, later.data.id, later.data.replayed], [200, answers[0].data.id, true], 'a retry after a lost answer');
        assert.equal(await count(), before + 1);
        const packs = await db.query('SELECT COUNT(*)::int AS count FROM graduation_child_packs WHERE graduation_quote_id = $1', [later.data.id]);
        assert.equal(packs.rows[0].count, 1);
    });

    await t.test('the same key with other conditions is refused, another person has other keys', async () => {
        const requestId = randomUUID();
        const first = await create({ requestId });
        const before = await count();
        const other = await create({ requestId, kidsCount: 15 });
        assert.equal(other.status, 409);
        assert.equal(other.data.code, 'graduation_request_conflict');
        assert.equal(await count(), before);
        assert.equal((await read(first.data.id)).kids_count, 27);
        const theirs = await create({ requestId }, colleague);
        assert.equal(theirs.status, 201);
        assert.notEqual(theirs.data.id, first.data.id);
        for (const bad of ['', 'x', 'a b c d e f g h', 17]) assert.equal((await create({ requestId: bad })).status, 400, String(bad));
    });

    await t.test('numbers are unique under load and after a removal, old numbers stay', async () => {
        const answers = await Promise.all(Array.from({ length: 12 }, (_, index) => create({}, index % 2 ? colleague : manager)));
        assert.deepEqual([...new Set(answers.map(item => item.status))], [201], JSON.stringify(answers.filter(item => item.status !== 201).map(item => item.data)));
        const numbers = answers.map(item => item.data.quoteNumber).sort();
        assert.equal(new Set(numbers).size, 12);
        assert.ok(numbers.every(number => /^GRAD-\d{4}-\d{3,}$/.test(number)), numbers.join());
        await db.query('DELETE FROM graduation_quotes WHERE id = $1', [answers.find(item => item.data.quoteNumber === numbers[3]).data.id]);
        const next = await create();
        assert.equal(next.status, 201, 'a gap in the middle does not repeat a used number: ' + JSON.stringify(next.data));
        assert.equal(Number(next.data.quoteNumber.split('-')[2]), Number(numbers[11].split('-')[2]) + 1);
    });

    await t.test('a saved change keeps the quote, its number and everything that was not touched', async () => {
        const { data: made } = await create();
        const before = await read(made.id);
        const total = await count();
        const saved = await api('PUT', `/quotes/${made.id}`, { notes: 'Лише примітка', updatedAt: made.updatedAt });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        assert.deepEqual([saved.data.id, saved.data.quoteNumber], [made.id, made.quoteNumber]);
        const after = await read(made.id);
        assert.deepEqual({ ...after, notes: before.notes, updated_at: before.updated_at }, before);
        assert.equal(after.notes, 'Лише примітка');
        assert.equal(await count(), total);
        assert.equal(saved.data.eventDate, '2099-05-30');
    });

    await t.test('the second tab gets a conflict and changes nothing', async () => {
        const { data: made } = await create();
        const first = await api('PUT', `/quotes/${made.id}`, { ...content({ kidsCount: 30, totalAll: 30000 }), updatedAt: made.updatedAt });
        assert.equal(first.status, 200);
        const stale = await api('PUT', `/quotes/${made.id}`, { ...content({ kidsCount: 20, totalAll: 20000 }), updatedAt: made.updatedAt }, colleague);
        assert.equal(stale.status, 409);
        assert.equal(stale.data.code, 'graduation_quote_changed');
        assert.equal(new Date(stale.data.details.updatedAt).getTime(), new Date(first.data.updatedAt).getTime());
        assert.deepEqual([(await read(made.id)).kids_count, (await read(made.id)).total_all], [30, 30000]);
        const race = await Promise.all([31, 32, 33].map(kidsCount => api('PUT', `/quotes/${made.id}`, { ...content({ kidsCount }), updatedAt: first.data.updatedAt })));
        assert.deepEqual(race.map(item => item.status).sort(), [200, 409, 409], 'only one of simultaneous saves wins');
        const blind = await api('PUT', `/quotes/${made.id}`, content({ kidsCount: 5 }));
        assert.equal(blind.status, 409, 'the composition is not changed without a version');
        assert.equal(blind.data.code, 'graduation_quote_version_required');
    });

    await t.test('looking at the children list does not outdate an open quote', async () => {
        const { data: made } = await create();
        assert.equal((await api('GET', `/quotes/${made.id}/children`)).status, 200);
        assert.equal((await api('PATCH', `/quotes/${made.id}/status`, { status: 'draft' })).status, 200, 'the same status is not a change');
        const saved = await api('PUT', `/quotes/${made.id}`, { notes: 'Після списку дітей', updatedAt: made.updatedAt });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        const status = await api('PATCH', `/quotes/${made.id}/status`, { status: 'sent', updatedAt: made.updatedAt });
        assert.equal(status.status, 409, 'a status is changed from the current version only');
        assert.equal((await api('PATCH', `/quotes/${made.id}/status`, { status: 'sent', updatedAt: saved.data.updatedAt })).status, 200);
    });

    await t.test('the opened quote returns what was agreed, also for a switched-off service', async () => {
        const { rows: [customer] } = await db.query(
            "INSERT INTO customers (business_context, name) VALUES ($1, 'Олена Тестова') RETURNING id", [context]);
        const { data: made } = await create({ customerId: customer.id });
        const opened = (await api('GET', `/quotes/${made.id}`)).data;
        assert.deepEqual(
            [opened.kidsCount, opened.discountPercent, opened.totalAll, opened.packageId, opened.notes, opened.eventDate, opened.eventStartTime, opened.eventEndTime],
            [27, 12.5, 25125, pack.id, 'Початкова примітка', '2099-05-30', '12:07', '12:44']);
        assert.deepEqual(opened.selectedServices.map(item => [item.name, item.price]), [['Анімація', 290], ['Паперова дискотека', 560]]);
        assert.deepEqual(opened.customer, { id: customer.id, name: 'Олена Тестова', archived: false });
        await db.query('UPDATE customers SET archived_at = NOW() WHERE id = $1', [customer.id]);
        const kept = await api('PUT', `/quotes/${made.id}`, { ...content({ customerId: customer.id, notes: 'Клієнта архівовано' }), updatedAt: opened.updatedAt });
        assert.equal(kept.status, 200, 'an already linked customer does not block other changes: ' + JSON.stringify(kept.data));
        assert.equal((await api('GET', `/quotes/${made.id}`)).data.customer.archived, true);
        assert.equal((await create({ customerId: customer.id })).status, 400, 'an archived customer is not chosen again');
    });

    await t.test('impossible values are refused with the field', async () => {
        const { data: made } = await create();
        for (const [fields, field] of [
            [{ kidsCount: 2.5 }, 'kidsCount'], [{ kidsCount: 0 }, 'kidsCount'], [{ kidsCount: 100 }, 'kidsCount'], [{ kidsCount: '27' }, 'kidsCount'],
            [{ discountPercent: 101 }, 'discountPercent'], [{ discountPercent: -1 }, 'discountPercent'], [{ discountPercent: null }, 'discountPercent'],
            [{ totalAll: -1 }, 'totalAll'], [{ totalAll: 'x' }, 'totalAll'],
            [{ selectedServices: [{ serviceId: animation.id, price: -5 }] }, 'selectedServices'], [{ selectedServices: 'x' }, 'selectedServices']
        ]) {
            for (const answer of [await create(fields), await api('PUT', `/quotes/${made.id}`, { ...content(fields), updatedAt: made.updatedAt })]) {
                assert.equal(answer.status, 400, JSON.stringify(fields));
                assert.equal(answer.data.field, field, JSON.stringify([fields, answer.data]));
            }
        }
        const free = await create({ discountPercent: 100, totalAll: 0, totalProfit: -9000, profitMargin: 0 });
        assert.equal(free.status, 201, 'a full discount is allowed and a negative profit is not a negative sale: ' + JSON.stringify(free.data));
        assert.equal((await api('GET', '/quotes/abc')).status, 404);
        assert.equal((await api('GET', '/quotes/99999999999')).status, 404);
    });

    await t.test('the client sees what was agreed, whatever happened to the catalogue later', async () => {
        const proposal = async (id, actor = manager) => {
            const answer = await fetch(`${app.origin}/api/graduation/quotes/${id}/proposal`, { headers: app.headers(actor) });
            return { status: answer.status, text: (await answer.text()).replace(/<style>[\s\S]*<\/style>/, '').replace(/[\u00a0\u202f]/g, ' ') };
        };
        const service = async (name, minutes) => (await db.query(
            `INSERT INTO graduation_services (name, description, duration_min, price_per_child, category, business_context)
             VALUES ($1, 'Опис послуги', $2, 100, 'main', $3) RETURNING id`, [name, minutes, context])).rows[0].id;
        const first = await service('Перше шоу', 60);
        const second = await service('Друге шоу', 60);
        const { data: made } = await create({
            totalAll: 25125.5, packageId: null,
            selectedServices: [{ serviceId: second, name: 'Друге <b>шоу</b>', price: 400 }, { serviceId: first, name: 'Перше шоу', price: 500 }],
            serviceTiming: [
                { serviceId: first, name: 'Перше шоу', startTime: '12:07', endTime: '12:24', durationMin: 17 },
                { serviceId: second, name: 'Друге <b>шоу</b>', startTime: '12:24', endTime: '12:44', durationMin: 20 }]
        });
        await db.query("UPDATE graduation_services SET name = 'Нова назва', duration_min = 90, price_per_child = 999 WHERE id = $1", [first]);
        await db.query('DELETE FROM graduation_services WHERE id = $1', [second]);
        const page = await proposal(made.id);
        assert.equal(page.status, 200);
        for (const part of ['27 дітей', '30 травня 2099 р., 12:07–12:44', '12:07–12:24 · 17 хв', '12:24–12:44 · 20 хв', 'Друге &lt;b&gt;шоу&lt;/b&gt;',
            '25 125,50 ₴', '930,57 ₴ у середньому за дитину', 'Знижку 12,5% враховано', 'Тривалість: 37 хв', made.quoteNumber]) {
            assert.ok(page.text.includes(part), `the page has «${part}»`);
        }
        assert.ok(page.text.indexOf('Перше шоу') < page.text.indexOf('Друге &lt;b&gt;'), 'the programme goes by the clock');
        assert.doesNotMatch(page.text, /Нова назва|<b>|undefined|null|NaN/);

        const { data: open } = await create({ eventDate: null, eventStartTime: '10:00', eventEndTime: null, eventTimeMode: 'floating', kidsCount: 21, discountPercent: 0 });
        const undated = await proposal(open.id);
        assert.ok(undated.text.includes('21 дитина'));
        assert.doesNotMatch(undated.text, /10:00|12:07|Знижку/, 'a default start is not promised to the client');
        assert.equal((await proposal(made.id, marketer)).status, 403);
        assert.equal((await proposal('abc')).status, 404);
    });

    // R05: one client card, found in every usual way and linked by its number.
    await t.test('a client is found by surname and by any way of writing the phone', async () => {
        const add = async (name, phone, fields = {}) => (await db.query(
            'INSERT INTO customers (business_context, name, phone, archived_at) VALUES ($1, $2, $3, $4) RETURNING id',
            [fields.context || context, name, phone, fields.archived ? new Date() : null])).rows[0].id;
        const solomiia = await add('О’Генрі-Дзюба Соломія', '+380671112233');
        const ivan = await add('Дзюба Іван', '0671112244');
        const lidiia = await add('Сорока Лідія', '38 (067) 111-22-55');
        await add('Чужа Дзюба', '+380671112233', { context: 'dar' });
        await add('Архівна Дзюба', '+380671112266', { archived: true });
        const search = (query, actor) => api('GET', `/customers/search?q=${encodeURIComponent(query)}`, undefined, actor);
        const find = async query => {
            const { status, data } = await search(query);
            assert.equal(status, 200, JSON.stringify(data));
            return data.map(row => row.id).sort((a, b) => a - b);
        };
        for (const query of ['+380671112233', '380671112233', '0671112233', '067 111 22 33', '(067) 111-22-33', '+38 067 111-22-33', '1112233', '12233',
            'Генрі', 'О\'Генрі', 'оʼгенрі', 'Соломія Дзюба', 'дзюба соломія', '  Дзюба   Соломія ']) {
            assert.deepEqual(await find(query), [solomiia], query);
        }
        for (const query of ['+38 (067) 111 22 44', '0671112244', 'Дзюба Іван']) assert.deepEqual(await find(query), [ivan], query);
        for (const query of ['+380671112255', '067-111-22-55', 'сорока']) assert.deepEqual(await find(query), [lidiia], query);
        assert.deepEqual(await find('дзюба'), [solomiia, ivan], 'neither an archived card nor another company');
        for (const query of ['%%', '__', 'Немає Такої']) assert.deepEqual(await find(query), [], query);
        assert.deepEqual(Object.keys((await search('дзюба іван')).data[0]).sort(), ['id', 'name', 'phone'], 'nothing else about the client');

        const { data: made } = await create({ customerId: solomiia });
        await db.query("UPDATE customers SET name = 'Нове Прізвище', phone = '+380990000001' WHERE id = $1", [solomiia]);
        await add('О’Генрі-Дзюба Соломія', '+380671112233');
        const opened = (await api('GET', `/quotes/${made.id}`)).data;
        assert.deepEqual([opened.customerId, opened.customer.name], [solomiia, 'Нове Прізвище'], 'the link holds the number of the card, not a name or a phone');
        const noted = await api('PUT', `/quotes/${made.id}`, { notes: 'Лише примітка', updatedAt: opened.updatedAt });
        assert.deepEqual([noted.status, noted.data.customerId], [200, solomiia]);
        const cards = async () => (await db.query('SELECT COUNT(*)::int AS count FROM customers')).rows[0].count;
        const before = await cards();
        const other = await add('Клієнтка Іншої Компанії', '+380671119999', { context: 'dar' });
        assert.equal((await create({ customerId: other })).status, 400, 'a client of another company is not linked');
        assert.equal((await api('PUT', `/quotes/${made.id}`, { customerId: other, updatedAt: noted.data.updatedAt })).status, 400);
        assert.equal((await read(made.id)).customer_id, solomiia);
        assert.equal(await cards(), before + 1, 'saving a quote makes no second card');

        for (const actor of [manager, marketer, accountant]) {
            const page = await app.api(actor, 'GET', '/api/customers/search?q=дзюба', undefined, context);
            const here = await search('дзюба', actor);
            assert.equal(here.status, page.status === 200 ? 200 : 403, `${actor.user.role}: the same people as on the clients page`);
            if (here.status === 403) assert.match(here.data.error, /недоступний/, 'a refusal is not an empty result');
        }
    });

    await t.test('rights', async () => {
        const { data: made } = await create();
        assert.equal((await create({}, accountant)).status, 403, 'an accountant only reads');
        assert.equal((await create({}, marketer)).status, 403, 'prices are set by people who see them');
        const seen = (await api('GET', `/quotes/${made.id}`, undefined, marketer)).data;
        assert.deepEqual([seen.kidsCount, 'totalAll' in seen, 'price' in seen.selectedServices[0]], [27, false, false]);
        assert.equal((await api('PUT', `/quotes/${made.id}`, { kidsCount: 5, updatedAt: made.updatedAt }, marketer)).status, 403);
        await db.query("UPDATE graduation_quotes SET business_context = 'dar' WHERE id = $1", [made.id]);
        assert.equal((await api('GET', `/quotes/${made.id}`)).status, 404);
        assert.equal((await api('PUT', `/quotes/${made.id}`, { notes: 'x', updatedAt: made.updatedAt })).status, 404);
        assert.equal((await api('PATCH', `/quotes/${made.id}/status`, { status: 'sent' })).status, 404);
    });
});
