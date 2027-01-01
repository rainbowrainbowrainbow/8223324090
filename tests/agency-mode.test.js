'use strict';

const { afterEach, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const profile = require('../services/operatingProfile');
const { normalizeTimelineDisplaySettings } = require('../services/timelineResources');
const { checkServerDuplicate, validateBookingWithinWorkingHours } = require('../services/booking');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const settingsDb = values => ({
    values,
    async query(sql, params) {
        if (/^INSERT INTO settings/.test(sql)) { values[params[0]] = params[1]; return { rows: [] }; }
        return { rows: params[0].filter(key => key in values).map(key => ({ key, value: values[key] })) };
    }
});
const load = values => profile.loadOperatingProfile(settingsDb(values));
const agencyRows = (sections = []) => ({ installation_profile: 'clean', operating_profile: JSON.stringify({ kind: 'agency', sections }) });

afterEach(() => load({}));

test('a printed banquet sheet of an agency says nothing about a room', async () => {
    const { buildBanquetSummary } = require('../services/banquetSummary');
    const mainBooking = { id: 'BK-2027-0001', date: '2027-02-06', time: '12:00', room: 'У клієнта', programName: 'Пірати', programId: 'p1', price: 3000 };
    const sheet = () => buildBanquetSummary({ mainBooking, mode: 'staff', businessContext: 'event_genix' });
    const venue = sheet();
    assert.equal(venue.event.room, 'У клієнта');
    assert.equal('offsite' in venue.event, false);
    assert.ok(venue.responsible.rows.some(row => row.role === 'room'));
    await load(agencyRows());
    const agency = sheet();
    assert.doesNotMatch(JSON.stringify([agency.arrival, agency.event, agency.schedule, agency.responsible]), /У клієнта|Кімната/);
    assert.equal(agency.event.offsite, true);
});

test('the mode is on only in a prepared clean copy and only for its own company', async () => {
    for (const values of [{}, { installation_profile: 'clean' }, { ...agencyRows(), installation_profile: 'legacy' },
        { operating_profile: agencyRows().operating_profile }, { installation_profile: 'clean', operating_profile: 'not json' }]) {
        await load(values);
        assert.equal(profile.isAgency(), false, JSON.stringify(values));
        assert.equal(profile.operatingProfileForPage(), null);
        assert.equal(profile.agencyHours(), null);
    }
    await load(agencyRows());
    assert.equal(profile.isAgency('event_genix'), true);
    assert.equal(profile.isAgency('maysternya_doli'), false);
    assert.equal(profile.isAgency('another_company'), false);
});

test('sections come back one by one and unknown ones are dropped', async () => {
    const db = settingsDb(agencyRows());
    await profile.loadOperatingProfile(db);
    assert.deepEqual([...await profile.saveAgencySections(db, ['kitchen', 'payroll'])], ['kitchen']);
    assert.deepEqual(JSON.parse(db.values.operating_profile), { kind: 'agency', sections: ['kitchen'] });
    assert.throws(() => profile.profileValue('hotel'), /Unknown profile/);
});

test('an agency books by its own hours and a venue keeps the fixed ones', async () => {
    const fits = (time, businessContext = 'event_genix') => validateBookingWithinWorkingHours(
        { date: '2031-06-11', time, duration: 60 }, { businessContext }).valid;
    assert.equal(fits('10:00'), false);
    await load(agencyRows());
    assert.equal(fits('10:00'), true);
    assert.equal(fits('20:00'), true);
    assert.equal(fits('20:30'), false);
    assert.equal(fits('08:00'), false);
    await load({ ...agencyRows(), company_working_hours: JSON.stringify({ weekday: { start: '08:00', end: '18:30' }, weekend: { start: '10:00', end: '22:00' } }) });
    assert.equal(fits('08:00'), true);
    assert.equal(fits('18:00'), false);
});

test('the same show may run in two places at once only for an agency', async () => {
    let asked = 0;
    const client = { query: async () => { asked += 1; return { rows: [{ id: 'B1', time: '12:00', duration: 60, program_id: 'show' }] }; } };
    await checkServerDuplicate(client, '2031-06-14', 'show', '12:00', 60);
    assert.equal(asked > 0, true);
    asked = 0;
    await load(agencyRows());
    assert.equal(await checkServerDuplicate(client, '2031-06-14', 'show', '12:00', 60), null);
    assert.equal(asked, 0);
});

test('an agency has no rooms view, and a hidden section stays off in the timeline', async () => {
    const stored = { mode: 'park', roomTimelineEnabled: true, defaultTimelineView: 'rooms', enabledModules: { afisha: true } };
    const venue = normalizeTimelineDisplaySettings(stored, 'event_genix');
    assert.equal(venue.roomTimelineEnabled, true);
    await load(agencyRows());
    const agency = normalizeTimelineDisplaySettings(stored, 'event_genix');
    assert.equal(agency.roomTimelineEnabled, false);
    assert.equal(agency.defaultTimelineView, 'animators');
    assert.equal(agency.enabledModules.afisha, false);
    assert.equal(agency.enabledModules.kitchen, false);
    await load(agencyRows(['afisha', 'kitchen']));
    const restored = normalizeTimelineDisplaySettings(stored, 'event_genix');
    assert.equal(restored.enabledModules.afisha, true);
    assert.equal(restored.enabledModules.kitchen, true);
});

test('the menu hides the sections of a venue until they are brought back', () => {
    const source = read('js/components/sidebar.js');
    const table = source.match(/const AGENCY_SECTION_HREFS = [\s\S]*?\}\);/)[0];
    const rule = source.match(/function _agencyHidesItem[\s\S]*?\n    \}/)[0];
    const hides = (href, operatingProfile, context = 'event_genix') => vm.runInNewContext(
        `${table}\n${rule}\n_agencyHidesItem({ href }, context)`, { window: { CrmOperatingProfile: operatingProfile }, href, context });
    for (const [, href] of table.matchAll(/'(\/[^']+)'/g)) {
        assert.ok(source.includes(`href: '${href}'`), `${href} is not in the menu any more`);
        assert.equal(hides(href, undefined), false);
        assert.equal(hides(href, { kind: 'agency', sections: [] }), true);
        assert.equal(hides(href, { kind: 'agency', sections: [] }, 'another_company'), false);
    }
    assert.equal(hides('/afisha', { kind: 'agency', sections: ['afisha'] }), false);
    assert.equal(hides('/customers', { kind: 'agency', sections: [] }), false);
});

const trip = (time, duration, address, values = {}) => ({
    time, duration, title: 'Свято', visit: address === null ? null : { address, roadMinutes: 40, setupMinutes: 30, packMinutes: 20, ...values }
});

test('the road between two parties of one host', () => {
    const { dayStops, roadClashes } = require('../services/visitRoad');
    const missing = (...entries) => roadClashes(entries).map(clash => clash.missing);
    assert.deepEqual(missing(trip('12:00', 60, 'А'), trip('14:30', 60, 'Б')), [], '20 to pack, 40 on the road, 30 to set up fit exactly');
    assert.deepEqual(missing(trip('14:25', 60, 'Б'), trip('12:00', 60, 'А')), [5], 'in any order');
    assert.deepEqual(missing(trip('12:00', 60, 'А'), trip('14:30', 60, 'Б', { roadMinutes: 90 })), [50], 'the longer road counts');
    assert.deepEqual(missing(trip('12:00', 60, 'вул. Тиха, 3'), trip('13:00', 60, 'Вул Тиха 3 ')), [], 'the same address needs no road');
    assert.deepEqual(missing(trip('12:00', 60, 'А'), trip('13:00', 60, null)), [], 'an unknown address is not checked');
    const unknownBetween = time => missing(trip('12:00', 60, 'А'), trip('13:00', 30, null), trip(time, 60, 'Б'));
    assert.deepEqual(unknownBetween('13:30'), [60], 'an unknown address in between does not hide the road from the last known one');
    assert.deepEqual(unknownBetween('14:30'), []);
    assert.equal(roadClashes([trip('12:00', 60, 'А'), trip('13:00', 30, null), trip('13:30', 60, 'Б')])[0].from.place, 'а');
    assert.deepEqual(missing(trip('12:00', 60, 'А'), trip('13:00', 30, null), trip('13:30', 60, 'А')), [], 'back at the same address');
    const [stop] = dayStops([trip('12:00', 60, 'А'), trip('13:30', 30, 'А', { packMinutes: 50 })]);
    assert.deepEqual([stop.leaveAt, stop.arriveAt, stop.readyAt, stop.entries.length], [650, 690, 890, 2]);
});

test('the route of a host: what is shown, and nothing from a person becomes markup', () => {
    const { routeBodyHtml } = require('../js/agency-visits');
    const stop = {
        start: 720, end: 780, arriveAt: 690, leaveAt: 650, readyAt: 800, road: 40, missing: 0,
        visit: { placeKind: 'home', address: '<img src=x onerror=1>', accessNote: 'Код "15"', contactName: 'Оля', contactPhone: '+38 (000) 1' },
        programs: [{ time: '12:00', duration: 60, title: '<b>Шоу</b>', kidsCount: 12, status: 'preliminary' }]
    };
    const html = routeBodyHtml({ stops: [stop, { ...stop, leaveAt: 900, missing: 7 }] });
    assert.ok(!html.includes('<img') && !html.includes('<b>Шоу'));
    assert.match(html, /Виїхати о <b>10:50<\/b>, дорога 40 хв/);
    assert.match(html, /Вільно до 15:00/);
    assert.match(html, /Бракує 7 хв/);
    assert.match(html, /href="tel:\+380001"/);
    assert.match(routeBodyHtml({ stops: [] }), /Виїздів немає/);
    assert.match(routeBodyHtml({ stops: [], closed: true }), /закриті/);
});

test('the client code of an agency does nothing in a venue', () => {
    const visits = require('../js/agency-visits');
    assert.equal(visits.active(), false);
    assert.equal(visits.value(), null);
    assert.equal(visits.routeHtml(), '');
    assert.equal(visits.addressHtml({ id: 'BK-2027-0001' }), '');
    assert.equal(visits.overpaidHtml({ id: 'BK-2027-0001', price: 3000 }), '');
    assert.equal(visits.missingAddress({ joined: false }), false);
});

test('an invitation of an agency names no room, no own address and does not ask to come earlier', () => {
    const load = window => { for (const file of ['js/invite-config.js', 'js/invite-share.js']) vm.runInNewContext(read(file), { window, URLSearchParams }); return window; };
    const CrmCompany = { brand: 'Свято', guestAddress: 'вул. Вигадана, 1', landmark: 'біля парку', mapUrl: 'https://maps.example/1' };
    const share = (window, room) => window.InviteShare.buildInviteSharePayload({ date: '2031-06-14', time: '12:00', program: 'Шоу', room }, window.InviteConfig, 'https://crm.example');
    const agency = load({ CrmCompany, CrmOperatingProfile: { kind: 'agency' } });
    const sent = JSON.stringify(share(agency, 'У клієнта'));
    assert.doesNotMatch(decodeURIComponent(sent), /Кімната|У клієнта|У\+клієнта|Вигадана/);
    assert.match(sent, /Запрошуємо на Шоу/);
    assert.match(share(agency, 'Зал 1').shortText, /Кімната: Зал 1/, 'a real room of another business stays');
    assert.doesNotMatch(JSON.stringify(agency.InviteConfig), /Приходьте|приїздом|Вигадана|maps\.example/);
    for (const tips of Object.values(agency.InviteConfig.visit.tips)) assert.equal(tips.length, 2);
    const venue = load({ CrmCompany });
    assert.match(share(venue, 'У клієнта').shortText, /Кімната: У клієнта\. Адреса: вул\. Вигадана, 1\./);
    assert.match(JSON.stringify(venue.InviteConfig), /Приходьте за 5-10 хвилин/);
});

test('the line «Адреса» of a booking card: an address as text, a host only from the own day, otherwise no line', async () => {
    const draw = async answers => {
        const value = { innerHTML: '' };
        const row = { dataset: { visitAddress: 'BK-1' }, hidden: true, querySelector: () => value };
        const asked = [];
        const self = { CrmOperatingProfile: { kind: 'agency' } };
        const context = vm.createContext({
            self, setTimeout, encodeURIComponent, document: { querySelectorAll: () => [row] }, getAuthHeaders: () => ({}),
            fetch: async url => { asked.push(url); const body = answers.find(([part]) => url.includes(part))?.[1]; return { ok: Boolean(body), status: body ? 200 : 403, json: async () => body || {} }; }
        });
        vm.runInContext(read('js/agency-visits.js'), context);
        assert.match(self.AgencyVisits.addressHtml({ id: 'BK-1', date: '2031-06-14' }), /data-visit-address="BK-1" hidden/);
        await new Promise(resolve => setTimeout(resolve, 20));
        return { html: value.innerHTML, hidden: row.hidden, asked };
    };
    const manager = await draw([['/booking/BK-1', { visit: { address: 'вул. <b>Тестова</b>, 1' } }]]);
    assert.equal(manager.hidden, false);
    assert.match(manager.html, /google\.com\/maps.*вул\. &lt;b&gt;Тестова/);
    const stops = id => ({ stops: [{ visit: { address: 'вул. Своя, 2' }, programs: [{ id, rootId: id }] }] });
    assert.match((await draw([['/mine', stops('BK-1')]])).html, /Своя/);
    assert.deepEqual([(await draw([['/mine', stops('BK-2')]])).hidden, (await draw([])).hidden, (await draw([['/booking/BK-1', { visit: null }]])).hidden], [true, true, true]);
});

test('«Переплата» is shown only when the server names an amount and the person sees sums', async () => {
    const draw = async (booking, overpaid) => {
        const value = { textContent: '' };
        const row = { dataset: { partyOverpaid: 'BK-1' }, hidden: true, querySelector: () => value };
        const self = { CrmOperatingProfile: { kind: 'agency' } };
        const asked = [];
        const context = vm.createContext({
            self, setTimeout, encodeURIComponent, formatPrice: amount => `${amount} ₴`, document: { querySelectorAll: () => [row] }, getAuthHeaders: () => ({}),
            fetch: async url => { asked.push(url); return { ok: overpaid !== null, status: overpaid === null ? 403 : 200, json: async () => ({ overpaid }) }; }
        });
        vm.runInContext(read('js/agency-visits.js'), context);
        const html = self.AgencyVisits.overpaidHtml(booking);
        await new Promise(resolve => setTimeout(resolve, 20));
        return { html, shown: !row.hidden && value.textContent, asked: asked.length };
    };
    assert.equal((await draw({ id: 'BK-1', price: 3100 }, 300)).shown, '300 ₴');
    assert.equal((await draw({ id: 'BK-1', price: 3100 }, 0)).shown, false);
    assert.equal((await draw({ id: 'BK-1', price: 3100 }, null)).shown, false);
    assert.deepEqual(await draw({ id: 'BK-1' }, 300), { html: '', shown: false, asked: 0 }, 'a hidden sum asks nothing');
});

test('the card of a party with several programmes shows «Виїзд» apart from their prices, once', () => {
    const window = { BookingPackageRenderer: { renderBookingPackageDetail: () => 'МЕНЮ' } };
    const context = vm.createContext({
        window, BookingFormParts: require('../js/booking-form-parts'), escapeHtml: String, formatPrice: amount => `${amount} ₴`, bookingDetailId: item => item?.id || '',
        bookingDetailTitle: item => item.programName, bookingDetailStatusLabel: () => '', bookingDetailRoleLabel: () => '',
        bookingDetailIsKitchenCandidate: () => false, bookingDetailHasMenuOverview: item => Boolean(item.menu)
    });
    vm.runInContext(read('js/booking-banquet-detail.js'), context);
    const { renderBanquetMemberCard, renderTravelFeeRow } = window.BookingBanquetDetail;
    const pirates = { id: 'BK-1', programName: 'Пірати', price: 3650, extraData: { travelFee: { amount: 650 } } };
    const show = { id: 'BK-2', programName: 'Шоу', price: 5000, extraData: {} };
    assert.match(renderBanquetMemberCard(pirates), />3000 ₴</);
    assert.match(renderBanquetMemberCard(show), />5000 ₴</);
    assert.match(renderBanquetMemberCard(pirates, 'kitchen', { showPackage: true }), />3650 ₴</, 'the package below lists the fee');
    assert.match(renderTravelFeeRow([{ booking: pirates }, { booking: show }], null), /Виїзд:.*650 ₴/);
    assert.equal(renderTravelFeeRow([{ booking: show }], null), '');
    assert.equal(renderTravelFeeRow([{ booking: { ...pirates, menu: true } }, { booking: show }], { ...pirates, menu: true }), '');
});
