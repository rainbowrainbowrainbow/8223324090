'use strict';

// The price of an invoice becomes the price of the supplier, and those who approve are told in their own «CRM» conversation,
// against the running app and real PostgreSQL. Every name and sum is invented (docs/specs/suppliers.md, «Who is told»).
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { ROLES, createSuppliersFixture, until } = require('../helpers/suppliers-fixture');
const { getKyivDateStr } = require('../../services/booking');
const { addDays } = require('../../services/suppliers/compare');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';

test('purchases: who is told, and the price of an invoice', { skip: !enabled }, async t => {
    const f = await createSuppliersFixture([...ROLES, 'director']);
    const { db, root, api, actor, addStock, addSupplier, card, verify, hidePrices, one, origin } = f;
    const [director, buyer, accountant, artDirector] = ['director', 'admin', 'accountant', 'art_director'].map(actor);
    const blindDirector = f.actors.at(-1);
    const personal = require('../../services/chatCards/personal');
    const sockets = [];
    t.after(async () => {
        sockets.forEach(socket => socket.terminate());
        await db.end();
        await require('../../db').pool.end();
    });
    await hidePrices(blindDirector);
    const APPROVERS = [root.id, director.id].sort((a, b) => a - b);
    const today = getKyivDateStr();
    const plain = value => JSON.stringify(value).replace(/\u00a0/g, ' ');
    const ok = (answer, status = 200) => { assert.equal(answer.status, status, JSON.stringify(answer.data)); return answer.data; };
    const run = () => personal.checkPersonalCards({ pool: db });

    const offerOf = async (name, stock, body = {}) => {
        const supplier = await addSupplier(name);
        ok(await verify(supplier.id));
        const saved = ok(await api(buyer, 'POST', `/api/contractors/${supplier.id}/offers`, {
            stockItemId: stock.id, unitPrice: '29', deliveryPrice: '100', packSize: 10, minOrderQuantity: 20, leadTimeDays: 2, availableQuantity: 120,
            sourceKind: 'price_list', sourceNote: 'Синтетичний прайс', checkedOn: today, ...body
        }), 201);
        return { ...supplier, offer: saved.supplier.offers[0] };
    };
    const order = async id => ok(await api(buyer, 'GET', '/api/procurement/orders/' + id)).order;
    const act = async (person, id, step, body = {}) => api(person, 'POST', `/api/procurement/orders/${id}/${step}`, { factsHash: (await order(id)).factsHash, ...body });
    const linesOf = async id => ok(await api(buyer, 'GET', '/api/procurement/' + id)).items;
    const receive = async (id, quantity, finalPrice, person = buyer) => api(person, 'POST', `/api/procurement/${id}/items/${(await linesOf(id))[0].id}/receive`, { receivedQty: quantity, finalPrice });
    const offersOf = async (supplier, person = buyer) => (await card(person, supplier.id)).offers;
    const draftOf = async (stock, supplier, quantity) => {
        const { need } = ok(await api(buyer, 'POST', '/api/procurement/needs', { stockItemId: stock.id, quantity, neededOn: addDays(today, 3) }), 201);
        return ok(await api(buyer, 'POST', `/api/procurement/needs/${need.id}/draft`, { offerId: supplier.offer.id }), 201).purchaseId;
    };
    /** Bought by hand: a title, a supplier and one line with a price that somebody typed. */
    const byHand = async (supplier, item) => {
        const { list } = ok(await api(buyer, 'POST', '/api/procurement', { title: 'Вручну ' + item.name, department: 'admin', contractorId: supplier.id }), 201);
        ok(await api(buyer, 'POST', `/api/procurement/${list.id}/items`, { quantity: 10, estimatedPrice: 50, contractorId: supplier.id, ...item }), 201);
        return list.id;
    };
    const buy = async id => { for (const [step, body] of [['request', {}], ['decision', { decision: 'approve' }], ['place', {}]]) ok(await act(director, id, step, body)); return id; };

    const cardsOf = async (kind, listId) => (await db.query('SELECT * FROM chat_personal_cards WHERE kind = $1 AND subject_key LIKE $2 ORDER BY id', [kind, listId + ':%'])).rows;
    const toldAbout = (kind, listId, count = 2) => until(async () => { const cards = await cardsOf(kind, listId); return cards.length === count && cards.every(row => row.delivered_at) && cards; }, `${kind} of ${listId}`);
    const people = cards => cards.map(row => row.user_id).sort((a, b) => a - b);
    const view = async (person, cards) => (await api(person, 'GET', `/api/chat-personal/cards?ids=${cards.find(row => row.user_id === person.id).id}`)).data.cards[0];
    const messageOf = row => one('SELECT content, metadata FROM chat_messages WHERE id = $1', [row.message_id]);

    const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/ws');
    sockets.push(socket);
    const events = [];
    socket.on('message', data => events.push(JSON.parse(String(data))));
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    socket.send(JSON.stringify({ type: 'auth', token: root.token }));
    await until(() => events.some(event => event.type === 'auth:success'), 'the socket');
    const refreshed = row => events.filter(event => event.type === 'chat:card-changed' && Number(event.payload.personalCardId) === Number(row.id)).length;

    const slippers = await addStock({ name: 'Капці одноразові N1', quantity: 12, min: 50 });
    const care = await offerOf('Лінія догляду N1', slippers, { checkedOn: addDays(today, -3) });
    const first = await draftOf(slippers, care, 40);

    await t.test('a purchase that waits comes at once to both who approve, and to nobody else', async () => {
        assert.deepEqual(await cardsOf('purchase_approval', first), [], 'a draft is not a question');
        ok(await act(buyer, first, 'request'));
        const cards = await toldAbout('purchase_approval', first);
        assert.deepEqual(people(cards), APPROVERS, 'neither a buyer nor a director without prices');
        const seen = await view(director, cards);
        assert.deepEqual([seen.kind, seen.state, seen.supplier, seen.linesTotal, seen.askedBy, seen.url],
            ['purchase_approval', 'open', 'Лінія догляду N1', 1, buyer.user.name, '/warehouse#procurement/' + first]);
        assert.equal(plain([seen.total, seen.lines]), plain(['1 260 ₴', [{ name: 'Капці одноразові N1', count: '40 × 29 ₴' }]]));
        // The words of the message go to the push and to the list of chats: no name and no sum there.
        const message = await messageOf(cards[0]);
        assert.equal(message.content, 'Закупівля чекає вашого погодження');
        assert.deepEqual(message.metadata, { personalCard: { id: Number(cards[0].id), kind: 'purchase_approval' } });
        const asked = (await api(buyer, 'GET', `/api/chat-personal/cards?ids=${cards.map(row => row.id).join(',')}`)).data.cards;
        assert.deepEqual(asked, [], 'somebody else gets nothing by number');
        await Promise.all([run(), run()]);
        assert.equal((await cardsOf('purchase_approval', first)).length, 2, 'the job of every minute repeats nothing');
    });

    await t.test('changed terms take the question back, a decision closes it for both', async () => {
        const old = await cardsOf('purchase_approval', first);
        const mine = old.find(row => row.user_id === root.id);
        const before = refreshed(mine);
        ok(await api(buyer, 'PUT', `/api/procurement/${first}/items/${(await linesOf(first))[0].id}`, { quantity: 50 }));
        await until(() => refreshed(mine) > before, 'the news in the open chat');
        assert.equal((await view(root, old)).state, 'withdrawn');
        ok(await act(buyer, first, 'request'));
        const cards = (await toldAbout('purchase_approval', first, 4)).slice(2);
        assert.deepEqual(people(cards), APPROVERS);
        assert.equal(plain((await view(root, cards)).total), plain('1 550 ₴'));
        ok(await act(director, first, 'decision', { decision: 'approve' }));
        for (const person of [root, director]) {
            const { state, by, total, lines } = await view(person, cards);
            assert.deepEqual([state, by, total, lines], ['approved', director.user.name, undefined, undefined], person.role);
        }
        // The right is asked at the moment of reading, not when the card was sent.
        await hidePrices(director);
        assert.deepEqual(await view(director, cards), { id: Number(cards.find(row => row.user_id === director.id).id), kind: 'purchase_approval', state: 'closed' });
        await db.query("UPDATE business_memberships SET action_denylist = '{}' WHERE user_id = $1", [director.id]);
    });

    await t.test('one press of a person who approves bothers nobody, a question left open does', async () => {
        const napkins = await addStock({ name: 'Серветки N1' });
        const supplier = await offerOf('Папір N1', napkins);
        const quick = await buy(await draftOf(napkins, supplier, 20));
        await run();
        assert.deepEqual(await cardsOf('purchase_approval', quick), []);
        const cups = await addStock({ name: 'Стаканчики N1' });
        const left = await draftOf(cups, await offerOf('Посуд N1', cups), 20);
        ok(await act(director, left, 'request'));
        await run();
        assert.deepEqual(await cardsOf('purchase_approval', left), []);
        await db.query("UPDATE action_approvals SET created_at = created_at - INTERVAL '1 minute' WHERE subject_id = $1", [String(left)]);
        await run();
        assert.deepEqual(people(await toldAbout('purchase_approval', left)), APPROVERS);
    });

    await t.test('an agent that asks at night is heard in the morning', async () => {
        const { collect, view: see } = personal.KINDS.purchase_approval;
        const orders = require('../../services/suppliers/orders');
        const { loadParkWorkParticipants } = require('../../services/parkWorkModuleAccess');
        const soap = await addStock({ name: 'Мило N1' });
        const id = await draftOf(soap, await offerOf('Чистота N1', soap), 20);
        const { factsHash } = await order(id);
        const client = await db.connect();
        try {
            // The app does not see this transaction, so its own job of every minute does not answer instead.
            await client.query('BEGIN');
            assert.equal(await orders.requestApproval(client, { listId: id, body: { factsHash }, actor: { type: 'agent', agentId: 5, onBehalfOfUserId: buyer.id } }), true);
            const participants = await loadParkWorkParticipants(client, 'chat');
            const told = async hour => {
                const found = [];
                await collect(client, { participants, now: new Date(`${today}T${hour}:00:00+02:00`), add: (subject, ids) => found.push([subject.split(':')[0], people(ids.map(user_id => ({ user_id })))]) });
                return found.filter(([listId]) => listId === String(id));
            };
            assert.deepEqual([await told('03'), await told('12')], [[], [[String(id), APPROVERS]]]);
            const { rows: [asked] } = await client.query('SELECT id FROM action_approvals WHERE subject_id = $1', [String(id)]);
            assert.equal((await see(client, participants.get(root.id), { subject_key: `${id}:${asked.id}` })).askedBy, 'агент');
        } finally {
            await client.query('ROLLBACK');
            client.release();
        }
    });

    await t.test('a dearer invoice: the goods are taken, the supplier has a new price, both are told the difference', async () => {
        ok(await act(buyer, first, 'place'));
        const same = ok(await receive(first, 20, '29'));
        assert.equal(same.supplierPrice, null, 'the approved price is not news');
        const dear = ok(await receive(first, 20, '31.50', accountant));
        assert.deepEqual(dear.supplierPrice, { name: 'Капці одноразові N1', unitPrice: '31.50', previousPrice: '29.0000' });
        const [offer, ...others] = await offersOf(care);
        assert.deepEqual([offer.unitPrice, offer.sourceLabel, offer.sourceNote, offer.checkedOn, offer.freshUntil, offer.createdBy, others.length],
            ['31.5000', 'Рахунок або накладна', `Закупівля №${first}`, today, addDays(today, 30), accountant.user.name, 0]);
        assert.deepEqual([offer.deliveryPrice, offer.packSize, offer.minOrderQuantity, offer.leadTimeDays], ['100.00', 10, 20, 2], 'the other terms stay');
        const cards = await toldAbout('purchase_dearer', first);
        assert.deepEqual(people(cards), APPROVERS);
        const seen = await view(root, cards);
        assert.equal(plain([seen.state, seen.supplier, seen.more, seen.lines]), plain(['open', 'Лінія догляду N1', '50 ₴', [{ name: 'Капці одноразові N1', count: '20 × 31,50 ₴', agreed: '29 ₴' }]]));
        assert.match(seen.receivedBy, new RegExp(accountant.user.name));
        assert.deepEqual(await messageOf(cards[0]), { content: 'Ціна в накладній вища, ніж погодили', metadata: { personalCard: { id: Number(cards[0].id), kind: 'purchase_dearer' } } });
        // The next part of the same day is counted by the same card.
        ok(await receive(first, 10, '32'));
        await run();
        assert.equal((await cardsOf('purchase_dearer', first)).length, 2);
        assert.equal(plain((await view(director, cards)).more), plain('80 ₴'));
        assert.deepEqual([(await order(first)).state, (await offersOf(care))[0].unitPrice], ['delivered', '32.0000'], 'nobody was asked again');
        // A cheaper one is a price too, but not a message.
        const cheap = await buy(await draftOf(slippers, { offer: (await offersOf(care))[0] }, 40));
        assert.equal(ok(await receive(cheap, 40, '30.05')).supplierPrice.unitPrice, '30.05');
        await run();
        assert.deepEqual(await cardsOf('purchase_dearer', cheap), []);
    });

    await t.test('an invoice with the same price only makes it fresh, and no other purchase waits for a new approval', async () => {
        const beads = await addStock({ name: 'Намистини N1' });
        const supplier = await offerOf('Намисто N1', beads, { unitPrice: '24.125', checkedOn: addDays(today, -20), minOrderQuantity: 1, packSize: 1 });
        const [one_, other] = [await buy(await draftOf(beads, supplier, 10)), await byHand(supplier, { name: 'Намистини', unit: 'пара', warehouseStockId: beads.id })];
        await db.query('UPDATE procurement_items SET offer_id = $2, unit_price = 24.125 WHERE list_id = $1', [other, supplier.offer.id]);
        ok(await act(director, other, 'request', { reason: 'Запас' }));
        ok(await act(director, other, 'decision', { decision: 'approve' }));
        assert.equal(ok(await receive(one_, 10, '24.13')).supplierPrice, null, 'an invoice has two digits');
        const [offer] = await offersOf(supplier);
        assert.deepEqual([offer.unitPrice, offer.checkedOn, offer.sourceLabel], ['24.1250', today, 'Рахунок або накладна']);
        const seen = await order(other);
        assert.deepEqual([seen.state, seen.problems.filter(item => item.hard), seen.offer.checkedOn], ['approved', [], today]);
        ok(await act(buyer, other, 'place'));
        assert.deepEqual(await cardsOf('purchase_dearer', one_), []);
        // Another price does stop a purchase that is not ordered yet: it was approved for the old one.
        const third = await draftOf(beads, { offer }, 10);
        ok(await act(director, third, 'request', { reason: 'Запас' }));
        ok(await act(director, third, 'decision', { decision: 'approve' }));
        ok(await receive(other, 10, '26'));
        assert.deepEqual((await act(buyer, third, 'place')).data.problems.map(item => item.code), ['offer_closed']);
    });

    await t.test('a line typed by hand gives the supplier a first price; a withdrawn one and another unit do not come back', async () => {
        const [tape, box] = [await addStock({ name: 'Скотч N1', unit: 'шт' }), await addStock({ name: 'Кульки N1', unit: 'шт' })];
        const market = await addSupplier('Ринок N1');
        ok(await verify(market.id));
        const typed = await buy(await byHand(market, { name: 'Скотч N1', unit: 'шт', warehouseStockId: tape.id }));
        assert.deepEqual(ok(await receive(typed, 10, '55.90')).supplierPrice, { name: 'Скотч N1', unitPrice: '55.90', previousPrice: null });
        assert.deepEqual((await offersOf(market)).map(item => [item.stockItemId, item.unitPrice, item.unit]), [[tape.id, '55.9000', 'шт']]);
        const supplier = await offerOf('Свято N1', box, { minOrderQuantity: 1, packSize: 1 });
        const coming = await buy(await draftOf(box, supplier, 10));
        ok(await api(buyer, 'POST', `/api/contractors/${supplier.id}/offers/${supplier.offer.id}/withdraw`));
        assert.equal(ok(await receive(coming, 10, '40')).supplierPrice, null);
        assert.deepEqual(await offersOf(supplier), []);
        assert.equal((await toldAbout('purchase_dearer', coming)).length, 2, 'the difference is still told');
        const packs = await buy(await byHand(market, { name: 'Скотч ящиками', unit: 'уп', warehouseStockId: tape.id }));
        assert.equal(ok(await receive(packs, 10, '500')).supplierPrice, null);
        assert.equal((await offersOf(market))[0].unitPrice, '55.9000', 'a price per box is not a price per piece');
    });

    await t.test('«take all the rest» costs what was approved, whatever the first part has cost', async () => {
        const wipes = await addStock({ name: 'Серветки N2' });
        const received = async id => (await order(id)).price.received;
        for (const [paid, sum] of [['120', '1080.00'], ['80', '920.00'], ['0', '600.00']]) {
            const supplier = await offerOf('Частини N2 ' + paid, wipes, { unitPrice: '100', deliveryPrice: '0', minOrderQuantity: 1, packSize: 1 });
            const id = await buy(await draftOf(wipes, supplier, 10));
            ok(await receive(id, 4, paid));
            ok(await api(buyer, 'POST', `/api/procurement/${id}/complete`));
            assert.equal(await received(id), sum, paid);
            assert.deepEqual((await offersOf(supplier)).map(item => Number(item.unitPrice)), [100], `the first part at ${paid} is not the last price`);
        }
        // The same with an invoice for every part: the last one is the price of the supplier.
        for (const paid of ['120', '80']) {
            const supplier = await offerOf('Накладні N2 ' + paid, wipes, { unitPrice: '100', deliveryPrice: '0', minOrderQuantity: 1, packSize: 1 });
            const id = await buy(await draftOf(wipes, supplier, 10));
            assert.equal(ok(await receive(id, 4, paid)).supplierPrice.unitPrice, paid + '.00');
            assert.equal(ok(await receive(id, 6, '100')).supplierPrice.unitPrice, '100.00');
            assert.deepEqual((await offersOf(supplier)).map(item => Number(item.unitPrice)), [100], paid);
        }
    });

    await t.test('an invoice changes only the price it speaks of', async () => {
        const pricesOf = async supplier => (await offersOf(supplier)).map(item => [item.minOrderQuantity, Number(item.unitPrice)]).sort((a, b) => a[0] - b[0]);
        const again = async (supplier, stock, unitPrice, body) => ok(await api(buyer, 'POST', `/api/contractors/${supplier.id}/offers`, {
            stockItemId: stock.id, unitPrice, deliveryPrice: '0', packSize: 1, minOrderQuantity: 1, leadTimeDays: 2, sourceKind: 'price_list', sourceNote: 'Синтетичний прайс', checkedOn: today, ...body }), 201);
        const line = (stock, quantity, estimatedPrice) => ({ name: stock.name, unit: 'пара', warehouseStockId: stock.id, quantity, estimatedPrice });
        const free = { deliveryPrice: '0', packSize: 1 };

        // The supplier named another price while the goods were on the way, and the invoice is as agreed.
        const cups = await addStock({ name: 'Чашки N2' });
        const caller = await offerOf('Подзвонив N2', cups, { ...free, unitPrice: '100', minOrderQuantity: 1 });
        const coming = await buy(await draftOf(cups, caller, 10));
        await again(caller, cups, '130', { previousOfferId: caller.offer.id });
        assert.equal(ok(await receive(coming, 10, '100')).supplierPrice, null);
        assert.deepEqual(await pricesOf(caller), [[1, 130]]);

        const tiers = async name => {
            const stock = await addStock({ name });
            const supplier = await offerOf(name, stock, { ...free, unitPrice: '10', minOrderQuantity: 20 });
            await again(supplier, stock, '8', { minOrderQuantity: 50, allowSecond: true });
            return { stock, supplier, high: (await offersOf(supplier)).find(item => item.minOrderQuantity === 50) };
        };
        const parts = await tiers('Ложки N2');
        const sixty = await buy(await byHand(parts.supplier, line(parts.stock, 60, 8)));
        for (const quantity of [40, 20]) ok(await receive(sixty, quantity, '8.50'));
        assert.deepEqual(await pricesOf(parts.supplier), [[20, 10], [50, 8.5]], '60 pieces in two parts are «від 50»');

        const gone = await tiers('Виделки N2');
        const left = await buy(await draftOf(gone.stock, { offer: gone.high }, 60));
        ok(await api(buyer, 'POST', `/api/contractors/${gone.supplier.id}/offers/${gone.high.id}/withdraw`));
        assert.equal(ok(await receive(left, 60, '8.50')).supplierPrice, null);
        assert.deepEqual(await pricesOf(gone.supplier), [[20, 10]], 'the withdrawn price takes no other one with it');

        const few = await tiers('Тарілки N2');
        const five = await buy(await byHand(few.supplier, line(few.stock, 5, 15)));
        assert.equal(ok(await receive(five, 5, '15')).supplierPrice, null);
        assert.deepEqual(await pricesOf(few.supplier), [[20, 10], [50, 8]], 'five pieces say nothing about «від 20»');
        // Less came than was ordered: it is still the price it was ordered by.
        const short = await buy(await draftOf(few.stock, { offer: few.high }, 60));
        const [item] = await linesOf(short);
        ok(await api(buyer, 'PUT', `/api/procurement/${short}/items/${item.id}`, { quantity: 30 }));
        assert.equal(ok(await receive(short, 30, '8.20')).supplierPrice.unitPrice, '8.20');
        assert.deepEqual(await pricesOf(few.supplier), [[20, 10], [50, 8.2]]);

        // Nobody has touched the field, so nothing is dearer.
        const pins = await addStock({ name: 'Скріпки N2' });
        const exact = await offerOf('Копійка N2', pins, { ...free, unitPrice: '0.155', minOrderQuantity: 1, availableQuantity: 5000 });
        const thousand = await buy(await draftOf(pins, exact, 1000));
        assert.equal(ok(await receive(thousand, 1000, require('../../js/procurement-orders').typed((await order(thousand)).lines[0].unitPrice))).supplierPrice, null);
        assert.deepEqual([await pricesOf(exact), (await order(thousand)).dearer], [[[1, 0.155]], []]);
    });

    await t.test('the list of purchases has the exact sum, without the right to prices there is no sum and no receipt', async () => {
        const ink = await addStock({ name: 'Фарба N1' });
        const id = await buy(await draftOf(ink, await offerOf('Друк N1', ink, { unitPrice: '9.09', deliveryPrice: '0', minOrderQuantity: 1, packSize: 1 }), 10));
        const row = async person => ok(await api(person, 'GET', '/api/procurement')).lists.find(item => item.id === id);
        assert.equal((await row(buyer)).totalPrice, '90.90');
        await hidePrices(artDirector);
        assert.equal((await row(artDirector)).totalPrice, undefined);
        assert.equal((await receive(id, 10, '9.09', artDirector)).status, 403);
    });
});
