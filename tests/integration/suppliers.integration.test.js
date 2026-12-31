'use strict';

// The card and the directory of suppliers against the running app and real PostgreSQL. Spec: docs/specs/suppliers.md
// Who may do what: docs/access-decisions/ACCESS-2026-12-30-procurement-approval.md, ACCESS-2026-12-31-procurement-roles.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSuppliersFixture } = require('../helpers/suppliers-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';

test('suppliers: card and directory', { skip: !enabled }, async t => {
    const f = await createSuppliersFixture();
    const { db, root, api, actor, addStock, addSupplier, card, hidePrices, one } = f;
    const [director, manager, buyer, accountant, artDirector, reception, animator] = ['director', 'manager', 'admin', 'accountant', 'art_director', 'reception', 'animator'].map(actor);
    t.after(async () => {
        await db.end();
        await require('../../db').pool.end();
    });
    const names = answer => answer.data.suppliers.map(item => item.name);
    const directory = (person, query = '') => api(person, 'GET', '/api/contractors/directory' + query);

    await t.test('a form that does not know a field does not erase it', async () => {
        const created = await api(root, 'POST', '/api/contractors', {
            name: 'Синтетична форма', category: 'decor', telegram_chat_id: 555000111, phone: '+380000000101', sla_response_minutes: 45, leadTimeDays: 4,
            minimumOrderNote: 'від 10 пар', firstMessageTemplate: 'Вітаємо', isPreferred: true, priceNote: 'знижка від 50', reliabilityScore: 4.5
        });
        assert.equal(created.status, 200);
        const { id } = created.data.contractor;
        const row = () => one('SELECT * FROM contractors WHERE id = $1', [id]);
        // The settings page knows only these fields…
        assert.equal((await api(root, 'PUT', '/api/contractors/' + id, { name: 'Синтетична форма', specialty: ['print'], phone: '+380000000102', is_active: true })).status, 200);
        let saved = await row();
        assert.deepEqual([saved.category, saved.first_message_template, saved.is_preferred, saved.price_note, saved.lead_time_days],
            ['decor', 'Вітаємо', true, 'знижка від 50', 4]);
        // …and the warehouse page knows only those.
        assert.equal((await api(root, 'PUT', '/api/contractors/' + id, { name: 'Синтетична форма', category: 'printing', orderingNotes: 'дзвонити зранку' })).status, 200);
        saved = await row();
        assert.deepEqual([Number(saved.telegram_chat_id), saved.sla_response_minutes, saved.lead_time_days, saved.minimum_order_note, saved.phone, saved.is_active],
            [555000111, 45, 4, 'від 10 пар', '+380000000102', true]);
        assert.deepEqual([saved.category, saved.ordering_notes], ['printing', 'дзвонити зранку']);
        assert.equal((await api(root, 'PUT', '/api/contractors/' + id, { name: '  ' })).status, 400);
        assert.equal((await api(root, 'PUT', '/api/contractors/999999999', { name: 'Немає' })).status, 404);
        // An empty value that was sent is a decision of the person.
        assert.equal((await api(root, 'PUT', '/api/contractors/' + id, { firstMessageTemplate: '' })).status, 200);
        assert.equal((await row()).first_message_template, null);
    });

    const slippers = await addStock({ name: 'Капці одноразові 25–30 см', quantity: 12 });
    const goods = await addSupplier('Лінія догляду QA', { phone: '+380000000201', telegram_username: 'synthetic_care' }, {
        supplier: {
            legalName: 'Синтетична юрособа', companyCode: '00000201', email: 'care@example.test', website: 'example.test/care', paymentTerms: 'після отримання',
            deliveryTerms: 'курʼєр до 18:00', returnTerms: '14 днів', minOrderAmount: '1200,50', responsibleUserId: buyer.id,
            contacts: [{ name: 'Синтетична Особа', role: 'менеджер', phone: '+380000000202', email: '' }, { name: '', role: '', phone: '', email: '' }],
            documents: [{ title: 'Договір', url: 'https://example.test/contract' }], reviewOn: '2031-01-15'
        }
    });
    const electrician = await addSupplier('Електрик QA', { category: 'repair', phone: '+380000000301' }, { supplier: { goods: false, services: true } });
    await db.query('INSERT INTO contractor_stock_links (contractor_id, warehouse_stock_id, contractor_sku, last_price, is_primary) VALUES ($1, $2, $3, 29.5, true)',
        [goods.id, slippers.id, 'CARE-77']);

    await t.test('the card shows what was entered, the directory finds it', async () => {
        const shown = await card(root, goods.id);
        assert.deepEqual([shown.status, shown.goods, shown.services, shown.companyCode, shown.website, shown.minOrderAmount, shown.reviewOn, shown.responsible.id],
            ['candidate', true, false, '00000201', 'https://example.test/care', '1200.50', '2031-01-15', buyer.id]);
        assert.deepEqual(shown.contacts, [{ name: 'Синтетична Особа', role: 'менеджер', phone: '+380000000202', email: null }]);
        assert.deepEqual(shown.stockItems.map(item => [item.stockItemId, item.supplierSku, Number(item.lastPrice), item.isPrimary]), [[slippers.id, 'CARE-77', 29.5, true]]);
        assert.deepEqual(shown.history.map(item => item.event), ['supplier.created']);
        assert.equal(shown.rating, null, 'no rating is «немає оцінок», not a zero');

        for (const [query, expected] of [
            ['?q=' + encodeURIComponent('одноразові 25'), ['Лінія догляду QA']], ['?q=CARE-77', ['Лінія догляду QA']], ['?q=0000201', ['Лінія догляду QA']],
            ['?q=' + encodeURIComponent('Синтетична Особа'), ['Лінія догляду QA']], ['?kind=services&category=repair', ['Електрик QA']],
            ['?responsible=' + buyer.id, ['Лінія догляду QA']], ['?q=' + encodeURIComponent('100%_немає'), []], ['?q=%25', []]
        ]) assert.deepEqual(names(await directory(root, query)), expected, query);
        const page = await directory(root, '?limit=1');
        assert.equal(page.data.suppliers.length, 1);
        assert.ok(page.data.total >= 3 && page.data.nextOffset === 1);
        const kinds = names(await directory(root, '?kind=goods'));
        assert.ok(kinds.includes('Лінія догляду QA') && !kinds.includes('Електрик QA'));
    });

    await t.test('only a person with the approval right vouches for a supplier', async () => {
        const verdict = (person, body) => api(person, 'POST', `/api/contractors/${goods.id}/verification`, body);
        for (const person of [manager, buyer, accountant, artDirector, reception, animator]) {
            assert.equal((await verdict(person, { status: 'verified', note: 'спроба' })).status, 403, person.role);
        }
        assert.equal((await card(root, goods.id)).status, 'candidate');
        assert.equal((await verdict(director, { status: 'verified', note: ' ' })).status, 400, 'the ground is needed');
        assert.equal((await verdict(director, { status: 'trusted', note: 'невідомий стан' })).status, 400);
        const verified = await verdict(director, { status: 'verified', note: 'Договір і відгуки', expectedStatus: 'candidate' });
        assert.equal(verified.status, 200);
        assert.deepEqual([verified.data.supplier.status, verified.data.supplier.verification.note, verified.data.supplier.verification.by],
            ['verified', 'Договір і відгуки', director.user.name]);
        assert.equal((await verdict(root, { status: 'suspended', note: 'зірвав строк', expectedStatus: 'candidate' })).status, 409, 'somebody has already decided');
        assert.deepEqual(names(await directory(root, '?status=verified')), ['Лінія догляду QA']);
        // Whoever buys still edits the card, and this never changes the state of verification.
        const edited = await api(buyer, 'PUT', '/api/contractors/' + goods.id, { supplier: { deliveryTerms: 'самовивіз', verification_status: 'suspended', status: 'suspended' } });
        assert.equal(edited.status, 200);
        const after = await card(root, goods.id);
        assert.deepEqual([after.status, after.deliveryTerms, after.paymentTerms], ['verified', 'самовивіз', 'після отримання']);
    });

    await t.test('two tabs: the second one is told instead of erasing the first', async () => {
        const { revision } = await card(root, electrician.id);
        const save = (person, body) => api(person, 'PUT', '/api/contractors/' + electrician.id, body);
        assert.equal((await save(buyer, { orderingNotes: 'перша вкладка', supplier: { expectedRevision: revision, legalName: 'Перша' } })).status, 200);
        const second = await save(root, { orderingNotes: 'друга вкладка', supplier: { expectedRevision: revision, legalName: 'Друга' } });
        assert.deepEqual([second.status, second.data.code], [409, 'supplier_changed']);
        const kept = await card(root, electrician.id);
        assert.deepEqual([kept.orderingNotes, kept.legalName], ['перша вкладка', 'Перша']);
        // The settings page changes the same card, so an open card notices it too.
        assert.equal((await save(root, { phone: '+380000000302' })).status, 200);
        assert.equal((await save(buyer, { supplier: { expectedRevision: kept.revision, legalName: 'Пізня' } })).status, 409);
        // A half that fails takes the other half back.
        const broken = await save(root, { orderingNotes: 'не має лишитись', supplier: { email: 'без равлика' } });
        assert.deepEqual([broken.status, broken.data.field], [400, 'email']);
        assert.equal((await card(root, electrician.id)).orderingNotes, 'перша вкладка');
    });

    await t.test('the same company does not get a second card', async () => {
        const create = body => api(root, 'POST', '/api/contractors', { name: 'Нова назва QA', supplier: { goods: true, services: false }, ...body });
        for (const body of [{ name: ' лінія  Догляду qa ' }, { phone: '38 (000) 000-02-01' }, { telegram_username: 'SYNTHETIC_CARE' },
            { supplier: { goods: true, services: false, companyCode: '00000201' } }]) {
            const twin = await create(body);
            assert.deepEqual([twin.status, twin.data.code, twin.data.existing?.id], [409, 'supplier_exists', goods.id], JSON.stringify(body));
        }
        const clicks = await Promise.all([1, 2, 3].map(() => create({ name: 'Подвійне натискання QA' })));
        assert.deepEqual(clicks.map(answer => answer.status).sort(), [200, 409, 409]);
        assert.equal((await create({ name: 'Лінія догляду QA', supplier: { goods: true, services: false, allowDuplicate: true } })).status, 200, 'the person says it is another company');
        await db.query('DELETE FROM contractors WHERE name = $1 AND id <> $2', ['Лінія догляду QA', goods.id]);
    });

    await t.test('neither the settings page nor an edit makes a twin', async () => {
        // The settings page sends no supplier part.
        for (const body of [{ name: 'Лінія догляду QA' }, { name: 'Інша назва QA', phone: '+38 000 000 02 01' }]) {
            const twin = await api(buyer, 'POST', '/api/contractors', body);
            assert.deepEqual([twin.status, twin.data.code, twin.data.existing?.id], [409, 'supplier_exists', goods.id], JSON.stringify(body));
            assert.match(twin.data.error, /вкладка «Постачальники»/, 'the settings page has no button for another company');
        }
        const other = await addSupplier('Сусід QA', { phone: '+380000000801', telegram_username: 'synthetic_neighbour' }, { supplier: { companyCode: '00000801' } });
        const edit = (body, person = buyer) => api(person, 'PUT', '/api/contractors/' + other.id, body);
        for (const body of [{ name: 'лінія догляду  QA' }, { phone: '0000000201' }, { telegram_username: 'Synthetic_Care' }, { supplier: { companyCode: '00000201' } }]) {
            const twin = await edit(body);
            assert.deepEqual([twin.status, twin.data.code, twin.data.existing?.id], [409, 'supplier_exists', goods.id], JSON.stringify(body));
        }
        const kept = await card(root, other.id);
        assert.deepEqual([kept.name, kept.phone, kept.telegramUsername, kept.companyCode], ['Сусід QA', '+380000000801', 'synthetic_neighbour', '00000801']);
        // The person says it is another company; from then on other fields are saved without a question.
        assert.equal((await edit({ phone: '+380000000201', supplier: { allowDuplicate: true } })).status, 200);
        assert.equal((await edit({ notes: 'синтетична нотатка', phone: '+380000000201' })).status, 200);
        assert.equal((await api(root, 'DELETE', '/api/contractors/' + other.id)).status, 200);
    });

    await t.test('a change of the legal details takes the verification back, a change of the phone is written down', async () => {
        const firm = await addSupplier('Реквізити QA', { phone: '+380000000901' }, { supplier: { legalName: 'Синтетична стара', companyCode: '00000901' } });
        const verified = async () => { assert.equal((await f.verify(firm.id, director)).status, 200); };
        const edit = body => api(buyer, 'PUT', '/api/contractors/' + firm.id, body);
        await verified();
        // The settings page sends everything it knows, also what has not changed: that is not an event.
        const lines = (await card(root, firm.id)).history.length;
        assert.equal((await edit({ name: 'Реквізити QA', specialty: ['consumable'], phone: '+380000000901' })).status, 200);
        assert.equal((await edit({ name: 'Реквізити QA', specialty: ['consumable'], phone: '+380000000901' })).status, 200);
        assert.ok((await card(root, firm.id)).history.length - lines <= 1, 'the same values are written down once at most');
        const phone = await edit({ phone: '+380000000902' });
        assert.deepEqual([phone.status, phone.data.verificationReset], [200, false]);
        let shown = await card(root, firm.id);
        assert.equal(shown.status, 'verified');
        assert.deepEqual([shown.history[0].event, shown.history[0].actor, shown.history[0].details.changes],
            ['supplier.edited', buyer.user.name, [{ field: 'phone', from: '+380000000901', to: '+380000000902' }]]);
        for (const supplier of [{ legalName: 'Синтетична нова' }, { companyCode: '00000902' }]) {
            const changed = await edit({ supplier });
            assert.deepEqual([changed.status, changed.data.verificationReset], [200, true], JSON.stringify(supplier));
            shown = await card(root, firm.id);
            assert.deepEqual([shown.status, shown.verification.by, shown.verification.note], ['candidate', null, null]);
            assert.deepEqual(shown.history.slice(0, 2).map(item => item.event), ['supplier.candidate', 'supplier.edited']);
            await verified();
        }
        // A suspended supplier does not become a new one after an edit.
        assert.equal((await api(director, 'POST', `/api/contractors/${firm.id}/verification`, { status: 'suspended', note: 'Синтетична причина' })).status, 200);
        assert.equal((await edit({ supplier: { legalName: 'Синтетична третя' } })).status, 200);
        assert.equal((await card(root, firm.id)).status, 'suspended');
    });

    await t.test('prices are hidden without the money right, a role without the purchases right sees nothing', async () => {
        await hidePrices(artDirector);
        const hidden = await api(artDirector, 'GET', `/api/contractors/${goods.id}/card`);
        assert.equal(hidden.status, 200);
        const text = JSON.stringify(hidden.data);
        assert.ok(!/29\.5|1200\.50/.test(text), 'no price and no minimal sum in the answer');
        assert.equal(hidden.data.rights.canSeePrices, false);
        assert.equal((await api(artDirector, 'PUT', '/api/contractors/' + goods.id, { supplier: { minOrderAmount: '1' } })).status, 403);
        assert.equal((await api(artDirector, 'PUT', '/api/contractors/' + goods.id, { supplier: { returnTerms: '30 днів' } })).status, 200);
        assert.equal((await card(root, goods.id)).minOrderAmount, '1200.50', 'saving without the money field keeps the sum');
        assert.equal(hidden.data.supplier.companyCode, '00000201', 'the code of the company is not money');

        for (const person of [buyer, accountant]) assert.equal((await card(person, goods.id)).minOrderAmount, '1200.50', person.role);
        assert.equal((await directory(accountant)).status, 200);
        for (const person of [manager, reception, animator]) {
            assert.equal((await directory(person)).status, 403, person.role);
            assert.equal((await api(person, 'GET', `/api/contractors/${goods.id}/card`)).status, 403, person.role);
        }
    });

    await t.test('another business gets nothing by number', async () => {
        const before = await one('SELECT * FROM contractors WHERE id = $1', [goods.id]);
        for (const [method, path, body] of [['GET', '/directory'], ['GET', `/${goods.id}/card`], ['GET', '/'], ['GET', `/${goods.id}`], ['PUT', `/${goods.id}`, { name: 'Чужа' }],
            ['POST', '/', { name: 'Чужа' }], ['POST', `/${goods.id}/verification`, { status: 'suspended', note: 'чужа компанія' }], ['DELETE', `/${goods.id}`]]) {
            const answer = await api(root, method, '/api/contractors' + path, body, 'dar');
            assert.equal(answer.status, 403, method + ' ' + path);
            assert.ok(!JSON.stringify(answer.data).includes('догляду'));
        }
        assert.deepEqual(await one('SELECT * FROM contractors WHERE id = $1', [goods.id]), before);
    });

    await t.test('a card with a story is not erased', async () => {
        const list = await one("INSERT INTO procurement_lists (title, contractor_id, status) VALUES ('Синтетична закупівля', $1, 'delivered') RETURNING id", [electrician.id]);
        const refused = await api(root, 'DELETE', '/api/contractors/' + electrician.id);
        assert.deepEqual([refused.status, refused.data.code], [409, 'supplier_has_history']);
        assert.equal((await one('SELECT contractor_id FROM procurement_lists WHERE id = $1', [list.id])).contractor_id, electrician.id);
        assert.equal((await api(root, 'PUT', '/api/contractors/' + electrician.id, { is_active: false })).status, 200);
        assert.ok(!names(await directory(root)).includes('Електрик QA'));
        assert.deepEqual(names(await directory(root, '?archived=true')), ['Електрик QA']);
        assert.equal((await card(root, electrician.id)).history[0].event, 'supplier.archived');
        // What else hangs on the card would disappear together with it.
        for (const [index, [sql, params]] of [['INSERT INTO contractor_ratings (contractor_id, reliability_score, quality_score) VALUES ($1, 5, 5)', []],
            ["INSERT INTO contractor_tasks (contractor_id, title) VALUES ($1, 'Синтетичне завдання')", []],
            ['INSERT INTO contractor_stock_links (contractor_id, warehouse_stock_id, last_price) VALUES ($1, $2, 12)', [slippers.id]]].entries()) {
            const kept = await addSupplier('Картка з історією QA ' + index);
            await db.query(sql, [kept.id, ...params]);
            const answer = await api(root, 'DELETE', '/api/contractors/' + kept.id);
            assert.deepEqual([answer.status, answer.data.code], [409, 'supplier_has_history'], sql);
        }
        const empty = await addSupplier('Порожня картка QA');
        assert.equal((await api(root, 'DELETE', '/api/contractors/' + empty.id)).status, 200);
        assert.equal((await api(root, 'GET', `/api/contractors/${empty.id}/card`)).status, 404);
    });

    await t.test('wrong values are named, not saved', async () => {
        for (const [supplier, field] of [[{ website: 'javascript:alert(1)' }, 'website'], [{ reviewOn: '2031-02-30' }, 'reviewOn'], [{ minOrderAmount: '-5' }, 'minOrderAmount'],
            [{ responsibleUserId: 999999999 }, 'responsibleUserId'], [{ goods: false, services: false }, 'goods'], [{ documents: [{ title: 'Без посилання' }] }, 'documents.0.url'],
            [{ contacts: 'текст' }, 'contacts'], [{ companyCode: '1'.repeat(21) }, 'companyCode']]) {
            const answer = await api(root, 'PUT', '/api/contractors/' + goods.id, { supplier });
            assert.deepEqual([answer.status, answer.data.field], [400, field], JSON.stringify(supplier));
        }
        // One sent half of «goods / services» is judged together with the saved one.
        assert.equal((await api(root, 'PUT', '/api/contractors/' + goods.id, { supplier: { goods: false } })).data.field, 'goods');
        for (const id of ['0', '-1', 'abc', '99999999999']) assert.equal((await api(root, 'GET', `/api/contractors/${id}/card`)).status, 404, id);
    });
});
