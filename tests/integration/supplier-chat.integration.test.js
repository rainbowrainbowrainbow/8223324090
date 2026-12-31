'use strict';

// «Закінчуються капці, залишилось 100 шт»: from the words in the chat to the goods on the shelf, against the running app and real
// PostgreSQL. Every name, sum and message is invented (docs/specs/suppliers.md, stage 5).
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { createSuppliersFixture, until } = require('../helpers/suppliers-fixture');
const { pause } = require('../helpers/chat-event-cards-fixture');
const { getKyivDateStr } = require('../../services/booking');
const { addDays } = require('../../services/suppliers/compare');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';

test('a need that begins in the chat', { skip: !enabled }, async t => {
    const f = await createSuppliersFixture();
    const { db, api, actor, addStock, addSupplier, verify, one, origin, general } = f;
    const [director, manager, buyer, reception, animator] = ['director', 'manager', 'admin', 'reception', 'animator'].map(actor);
    const sockets = [];
    t.after(async () => {
        sockets.forEach(socket => socket.terminate());
        await db.end();
        await require('../../db').pool.end();
    });
    const today = getKyivDateStr();
    const ok = (answer, status = 200) => { assert.equal(answer.status, status, JSON.stringify(answer.data)); return answer.data; };
    // One person may write twice a second.
    const say = async (person, content, channelId = general.id) => { await pause(520); return Number(ok(await api(person, 'POST', `/api/chat/channels/${channelId}/messages`, { content }), 201).id); };
    const see = async (person, messageId) => (await api(person, 'GET', '/api/chat-cards/records?messages=' + messageId)).data.cards[0];
    const states = async (person, messageId) => (await see(person, messageId)).needs.map(need => [need.title, need.state, need.text]);
    const ask = (person, messageId) => api(person, 'GET', '/api/procurement/needs/message/' + messageId);
    const listen = async person => {
        const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/ws');
        sockets.push(socket);
        const events = [];
        socket.on('message', data => events.push(JSON.parse(String(data))));
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
        socket.send(JSON.stringify({ type: 'auth', token: person.token }));
        await until(() => events.some(event => event.type === 'auth:success'), 'the socket');
        socket.send(JSON.stringify({ type: 'CHAT_JOIN', channelId: general.id }));
        await until(() => events.some(event => event.type === 'chat:joined'), 'the open chat');
        return messageId => events.filter(event => event.type === 'chat:card-changed' && Number(event.payload.messageId) === messageId).length;
    };

    const slippers = await addStock({ name: 'Капці одноразові Z5', quantity: 90, min: 150 });
    await addStock({ name: 'Капелюхи святкові Z5', quantity: 5 });
    const foreign = await one(`INSERT INTO warehouse_stock (name, category, quantity, min_quantity, unit, business_context) VALUES ('Серпантин чужий Z5', 'consumable', 3, 5, 'шт', 'dar') RETURNING id`);
    const care = await addSupplier('Лінія догляду Z5');
    ok(await verify(care.id));
    const offer = ok(await api(buyer, 'POST', `/api/contractors/${care.id}/offers`, {
        stockItemId: slippers.id, unitPrice: '29', deliveryPrice: '100', packSize: 10, minOrderQuantity: 20, leadTimeDays: 2, availableQuantity: 120, sourceKind: 'price_list', sourceNote: 'Синтетичний прайс', checkedOn: today
    }), 201).supplier.offers[0];
    const words = 'Закінчуються капці Z5, залишилось 100 шт';
    const first = await say(reception, words);
    const changes = await listen(reception);
    let need;

    await t.test('the message fills the form: the count that was named and the one item it is about', async () => {
        const { message, hint, needs, rights } = ok(await ask(buyer, first));
        assert.deepEqual([message.messageId, message.text, needs, rights.canSeePrices], [first, words, [], true]);
        assert.deepEqual([hint.reportedQuantity, hint.stockItem.id, hint.stockItem.quantity, hint.search], [100, slippers.id, 90, '']);
        // Two kinds fit equally: a person chooses. The stock of another company is not named.
        await addStock({ name: 'Капці дитячі Z5', quantity: 1 });
        const vague = ok(await ask(buyer, await say(reception, 'Капців майже немає'))).hint;
        assert.deepEqual([vague.reportedQuantity, vague.stockItem, vague.search], [null, null, 'капц']);
        const other = ok(await ask(buyer, await say(reception, 'Закінчився серпантин чужий, лишилось 3'))).hint;
        assert.deepEqual([other.reportedQuantity, other.stockItem, other.search], [3, null, ''], String(foreign.id));
    });

    await t.test('only a person who buys turns words into a need, and only words they may read', async () => {
        for (const person of [manager, reception, animator]) assert.equal((await ask(person, first)).status, 403, person.role);
        const closed = await one("INSERT INTO chat_channels (name, slug, type, created_by) VALUES ('Синтетичний закритий', $2, 'group', $1) RETURNING id", [reception.id, 'closed-' + f.suffix]);
        await db.query("INSERT INTO chat_channel_members (channel_id, user_id, role) VALUES ($1, $2, 'member')", [closed.id, reception.id]);
        const secret = Number((await one("INSERT INTO chat_messages (channel_id, user_id, seq, content) VALUES ($1, $2, 1, 'Закінчились капці, секретно') RETURNING id", [closed.id, reception.id])).id);
        for (const id of [secret, 2147483000, 'abc']) {
            const refused = await ask(buyer, id);
            assert.deepEqual([refused.status, refused.data.code], [404, 'message_not_found'], String(id));
            assert.doesNotMatch(JSON.stringify(refused.data), /секретно/);
        }
        assert.equal((await api(buyer, 'POST', '/api/procurement/needs', { stockItemId: slippers.id, quantity: 60, source: { kind: 'chat', messageId: secret } })).status, 404);
    });

    await t.test('everybody in the chat sees what became of the words, without a supplier or a sum', async () => {
        const body = { stockItemId: slippers.id, quantity: 60, neededOn: addDays(today, 4), budgetAmount: '2500', reportedQuantity: '100', source: { kind: 'chat', messageId: first } };
        const [one_, two] = await Promise.all([api(buyer, 'POST', '/api/procurement/needs', body), api(buyer, 'POST', '/api/procurement/needs', body)]);
        assert.deepEqual([one_.status, two.status].sort(), [200, 201], 'a double press is one need');
        need = one_.data.need;
        assert.equal(need.id, two.data.need.id);
        await until(() => changes(first) > 0, 'the news in the open chat');
        assert.deepEqual(await states(reception, first), [['Капці одноразові Z5', 'open', 'Записано, шукаємо постачальника']]);
        for (const person of [manager, reception]) assert.equal((await see(person, first)).needs[0].url, undefined, 'no link without the right');
        assert.equal((await see(buyer, first)).needs[0].url, '/warehouse#needs/' + need.id);
        const stored = (await api(reception, 'GET', `/api/chat/channels/${general.id}/messages`)).data.find(message => message.id === first);
        assert.deepEqual([stored.content, stored.metadata.recordCard], [words, { kind: 'purchase_need' }], 'the words stay as they were written');
        assert.deepEqual(ok(await ask(buyer, first)).needs, [{ id: need.id, title: 'Капці одноразові Z5' }]);
    });

    await t.test('the second person who writes about it joins the same need and sees the same', async () => {
        const second = await say(animator, 'Капці одноразові закінчуються!');
        const joined = ok(await api(buyer, 'POST', '/api/procurement/needs', { stockItemId: slippers.id, quantity: 60, source: { kind: 'chat', messageId: second } }));
        assert.deepEqual([joined.joined, joined.need.id, joined.need.quantity, joined.need.sources.length], [true, need.id, 60, 2]);
        assert.deepEqual(await states(animator, second), await states(reception, first));
    });

    await t.test('the line follows the purchase: approval, order, a part, the rest', async () => {
        const seen = [];
        const step = async (action, expected) => {
            const before = changes(first);
            ok(await action(), expected);
            await until(() => changes(first) > before, 'the news about the purchase');
            seen.push((await states(reception, first))[0].slice(1));
        };
        let purchase;
        const hash = async () => (await api(buyer, 'GET', '/api/procurement/orders/' + purchase)).data.order.factsHash;
        await step(async () => { const answer = await api(buyer, 'POST', `/api/procurement/needs/${need.id}/draft`, { offerId: offer.id }); purchase = answer.data.purchaseId; return answer; }, 201);
        await step(async () => api(buyer, 'POST', `/api/procurement/orders/${purchase}/request`, { factsHash: await hash() }));
        await step(async () => api(director, 'POST', `/api/procurement/orders/${purchase}/decision`, { decision: 'approve', factsHash: await hash() }));
        await step(async () => api(buyer, 'POST', `/api/procurement/orders/${purchase}/place`, { factsHash: await hash() }));
        const item = ok(await api(buyer, 'GET', '/api/procurement/' + purchase)).items[0];
        const receive = quantity => api(buyer, 'POST', `/api/procurement/${purchase}/items/${item.id}/receive`, { receivedQty: quantity });
        await step(() => receive(25));
        await step(() => receive(35));
        const day = new Date(addDays(today, 2) + 'T00:00:00Z').toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', timeZone: 'UTC' });
        assert.deepEqual(seen, [
            ['open', 'Готуємо закупівлю'], ['open', 'Закупівля чекає погодження'], ['open', 'Погоджено, замовляємо'], ['open', 'Замовлено, чекаємо ' + day], ['open', 'Приїхала частина, чекаємо ' + day], ['done', 'Отримано']
        ]);
        assert.equal((await one('SELECT quantity FROM warehouse_stock WHERE id = $1', [slippers.id])).quantity, 150);
        assert.doesNotMatch(JSON.stringify([await see(reception, first), await see(buyer, first)]), /Лінія|29|2500|1840/, 'the card names no supplier and no sum');
    });

    await t.test('a message about several things, a closed need, a card that is already there', async () => {
        const both = await say(reception, 'Немає ні шампуню, ні електрика');
        const goods = ok(await api(buyer, 'POST', '/api/procurement/needs', { kind: 'goods', title: 'Шампунь Z5', category: 'consumable', unit: 'шт', quantity: 4, source: { kind: 'chat', messageId: both } }), 201).need;
        ok(await api(buyer, 'POST', '/api/procurement/needs', { kind: 'service', title: 'Електрик Z5', category: 'tech', unit: 'виклик', quantity: 1, source: { kind: 'chat', messageId: both } }), 201);
        ok(await api(buyer, 'POST', `/api/procurement/needs/${goods.id}/close`, { reason: 'Знайшли запас', expectedVersion: goods.version }));
        assert.deepEqual(await states(reception, both), [['Електрик Z5', 'open', 'Записано, шукаємо виконавця'], ['Шампунь Z5', 'dropped', 'Вирішили не купувати']]);
        assert.doesNotMatch(JSON.stringify(await see(reception, both)), /Знайшли запас/, 'the reason stays with those who buy');
        assert.deepEqual(ok(await ask(buyer, both)).needs.map(item => item.title), ['Електрик Z5'], 'a closed need does not stand in the way of a new one');
        // A message that shows its booking keeps this card: a message has one.
        const booked = await say(reception, 'Закінчились кульки');
        await db.query("INSERT INTO chat_record_cards (message_id, kind, record_id) VALUES ($1, 'booking', 'SYNTHETIC')", [booked]);
        ok(await api(buyer, 'POST', '/api/procurement/needs', { kind: 'goods', title: 'Кульки Z5', category: 'consumable', unit: 'шт', quantity: 4, source: { kind: 'chat', messageId: booked } }), 201);
        assert.deepEqual((await db.query('SELECT kind, record_id FROM chat_record_cards WHERE message_id = $1', [booked])).rows, [{ kind: 'booking', record_id: 'SYNTHETIC' }]);
    });
});
