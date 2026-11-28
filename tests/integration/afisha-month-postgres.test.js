'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createFixture } = require('../helpers/timeline-marketing-fixture');

test('December promotion, Kyiv wall time and month cleanup under real routes', async t => {
    const fixture = await createFixture({ announcements: true, crmChat: true });
    t.after(() => fixture.close());
    const { request, pool } = fixture;
    const { projectBirthdaySlots } = require('../../services/afishaBirthdaySlots');
    const events = (await pool.query(`INSERT INTO afisha (date,time,original_time,title,type,duration,template_id)
        VALUES ('2026-12-09','14:00','14:00','Іменинники','greeting',15,6),
          ('2026-12-09','18:00','18:00','Іменинники','greeting',15,7),
          ('2026-12-09','12:00','12:00','Таємниця зимової пошти','event',480,NULL) RETURNING *`)).rows;
    const greetings = events.slice(0, 2);
    assert.deepEqual(projectBirthdaySlots(events).slice(0, 2).map(item => item.birthday_slots[0].conflict), [true, true]);
    assert.deepEqual(projectBirthdaySlots(greetings).map(item => item.birthday_slots[0].conflict), [false, false]);
    await pool.query('DELETE FROM afisha WHERE id=$1', [events[2].id]);
    const text = 'date;time;duration;title;description;type\n'
        + '2026-12-09;;45;Паперове шоу;;event\n2026-12-09;16:30;45;Паперове шоу;;event\n'
        + '2026-12-10;16:00;45;Тестовий сеанс для очищення;;event\n'
        + 'promotion;2026-12-03;2026-12-09;Таємниця зимової пошти;Щодня протягом роботи парку';
    const importUrl = '/api/afisha/timeline/import?businessContext=event_genix';
    const draft = { month: '2026-12', text };
    const preview = await request('POST', importUrl, { ...draft, commit: false });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.items[0].time, '');
    assert.equal((await request('POST', importUrl, { ...draft, commit: true })).status, 400);
    assert.equal((await request('POST', importUrl, { ...draft, commit: true, times: ['14:30', '16:30', '16:00'] })).body.promotionsCreated, 1);
    for (const date of ['2026-12-03', '2026-12-09', '2026-12-10']) {
        const result = await request('GET', '/api/timeline/promotions?' + new URLSearchParams({ businessContext: 'event_genix', from: date, to: date }));
        assert.equal(result.body.promotions.length, date === '2026-12-10' ? 0 : 1);
    }
    const lookup = '/api/afisha/month-cleanup?businessContext=event_genix';
    await request('POST', importUrl, { commit: true, month: '2027-01', text: '2027-01-01;16:00;45;Тестовий сеанс для очищення' });
    const month = '2026-12';
    const list = async value => (await request('GET', lookup + '&month=' + value)).body.items;
    const eligible = await list(month);
    assert.equal(eligible.length, 3);
    assert.ok(eligible.every(item => item.source === 'import'));
    const january = (await list('2027-01'))[0];
    assert.equal((await request('POST', lookup, { month, selected: [eligible[0], january] })).status, 409);
    assert.deepEqual(await list(month), eligible);
    assert.equal((await list('2027-01')).length, 1);
    const message = (await request('POST', '/api/afisha/announcements/preview?businessContext=event_genix', { from: '2026-12-01', to: '2026-12-31', recipientIds: [] })).body.parts[0];
    assert.match(message, /9 грудня, середа\n14:30 — Паперове шоу\n16:30 — Паперове шоу/);
    assert.match(message, /Акції\nТаємниця зимової пошти\n3 грудня — 9 грудня/);
    const changed = await request('PUT', '/api/afisha/' + eligible.at(-1).id, {
        date: '2026-12-10', time: '16:05', title: eligible.at(-1).title, duration: 45, type: 'event'
    });
    assert.equal(changed.status, 200);
    const persisted = (await pool.query('SELECT time, original_time FROM afisha WHERE id=$1', [eligible.at(-1).id])).rows[0];
    assert.deepEqual(persisted, { time: '16:05', original_time: '16:05' });
    if (process.env.AFISHA_PUBLICATION_BROWSER === '1') {
        const { reviewDecemberInBrowser } = require('../browser/afisha-publication-browser-flow');
        await reviewDecemberInBrowser(fixture, false);
        await reviewDecemberInBrowser(fixture, true);
    } else {
        assert.equal((await request('POST', lookup, { month, selected: [eligible.at(-1)] })).status, 409);
        const result = await request('POST', lookup, { month, selected: [(await list(month)).at(-1)] });
        assert.equal(result.status, 200);
        assert.equal(result.body.deleted.length, 1);
        assert.equal((await list(month)).length, 2);
        assert.equal((await list('2027-01')).length, 1);
    }
});
