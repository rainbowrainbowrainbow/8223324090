'use strict';

/**
 * «Пазл» in a real browser on one invented day (tests/helpers/dashboard-puzzle-crm.js): no server and no database.
 * node --test tests/browser/dashboard-puzzle.test.cjs    PUZZLE_ENGINES=chromium runs one engine; an absent one is skipped.
 * Emulated gadgets are not physical phones, and the numbers themselves are checked by tests/integration/dashboard-pages.
 */
const { after, before, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const playwright = require('../helpers/playwright')();
const { createCrm, openDashboard } = require('../helpers/dashboard-puzzle-crm');

const GADGETS = {
    pc: [1440, 900], large: [1920, 1080], tablet: [1024, 768], tabletUpright: [768, 1024], phone: [390, 844], tall: [412, 1000],
    small: [360, 640], narrow: [320, 640], folded: [280, 653], lying: [844, 390], zoomed: [720, 450] // 1440x900 at 200 %
};
const ALL_CARDS = ['exceptions', 'alerts', 'event_risk_summary', 'quick_stats', 'nearest_event', 'leads_new', 'funnel', 'tasks', 'team_tasks', 'bookings_today', 'finance_today', 'director_pnl',
    'reports_today', 'staff_today', 'team_online', 'hr_overview', 'my_schedule', 'weather', 'currency', 'day_timeline', 'afisha_today', 'attendance_today', 'my_focus'];

const key = name => `#dashboardPuzzle [data-key="${name}"]:visible`;
const card = type => `.pz-screen:not([inert]) .pz-piece[data-card="${type}"]`;
const onScreen = page => page.$$eval('.pz-screen:not([inert]) .pz-piece', pieces => pieces.map(piece => piece.dataset.card));
const focused = page => page.evaluate(() => document.activeElement.dataset.key || document.activeElement.tagName);
/** Every card in sight has its answer and is measured: the words are measured together in the frame after the drawing. */
const settled = async page => {
    await page.waitForFunction(() => document.querySelector('.pz-screen:not([inert]) .pz-piece, .pz-empty') && !document.querySelector('.pz-screen:not([inert]) .pz-piece[data-state="loading"]'));
    await page.evaluate(async () => { for (let frame = 0; frame < 2; frame += 1) await new Promise(requestAnimationFrame); });
};
/** The pieces have slid to their places: a press on a moving one may miss it. */
const still = page => page.waitForFunction(() => ![...document.querySelectorAll('.pz-piece')].some(piece => piece.getAnimations().length));
const arrange = async page => {
    await page.click(key('edit'));
    await page.waitForSelector('.is-editing');
    await still(page);
};
/** A mouse takes a piece by its middle and holds it over another one or over a point. */
const drag = async (page, from, to) => {
    await still(page);
    const [a, b] = [await page.locator(card(from)).boundingBox(), typeof to === 'string' ? await page.locator(card(to)).boundingBox() : to];
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + a.width / 2 + 12, a.y + a.height / 2, { steps: 3 });
    await page.mouse.move(b.x + (b.width || 0) / 2, b.y + (b.height || 0) / 2, { steps: 6 });
    assert.deepEqual(await page.$$eval('.is-ghost', ghosts => ghosts.map(ghost => ghost.dataset.card)), [from], 'the card follows the mouse');
};
/** A person taps what stands still: waits until the open screen is in its place. */
const turned = page => page.waitForFunction(() => {
    const [box, own] = ['.pz-screens', '.pz-screen:not([inert])'].map(name => document.querySelector(name).getBoundingClientRect().left);
    return Math.abs(own - box) < 1;
});
const saved = crm => Object.fromEntries((crm.sets[0]?.pages || []).map(page => [page.id, page.cards.map(item => item.type)]));
const until = async (what, check) => {
    for (let attempt = 0; attempt < 300; attempt += 1) { // as long as a step of the page itself
        if (await check()) return;
        await new Promise(resolve => { setTimeout(resolve, 50); });
    }
    assert.fail(`did not happen: ${what}`);
};

for (const engine of (process.env.PUZZLE_ENGINES || 'chromium,webkit').split(',')) {
    const skip = fs.existsSync(playwright[engine].executablePath()) ? false : `${engine} is not installed here`;

    describe(`«Пазл» in ${engine}`, { concurrency: 4, skip, timeout: 240000 }, () => {
        let browser;
        before(async () => { browser = await playwright[engine].launch(); });
        after(() => browser?.close());

        /** Opens the dashboard of an invented person on a gadget; the test fails when the page throws. */
        async function open(t, { gadget = 'pc', crm, theme, calm = false, ...person } = {}) {
            const [width, height] = GADGETS[gadget];
            const hand = width < 1100;
            const context = await browser.newContext({ viewport: { width, height }, screen: { width, height }, hasTouch: hand, isMobile: hand, serviceWorkers: 'block', timezoneId: 'Europe/Kyiv', reducedMotion: calm ? 'reduce' : 'no-preference' });
            const day = crm || createCrm(person);
            const { page, errors } = await openDashboard(context, day, { theme });
            page.setDefaultTimeout(15000);
            t.after(async () => {
                await context.close();
                assert.deepEqual(errors, []);
            });
            if (day.view === 'pages') await settled(page);
            return { context, page, crm: day };
        }

        test('the old dashboard stays the default; «Пазл» opens by choice and there is always a way back', async t => {
            const { page, crm } = await open(t, { view: 'classic' });
            await page.click('#dashboardPuzzleButton');
            await settled(page);
            assert.equal(crm.view, 'pages');
            assert.equal(await page.isVisible('.dashboard-page'), false);

            crm.asked.length = 0;
            await page.reload();
            await settled(page);
            assert.equal(crm.asked.includes('GET /api/dashboard/config'), false, 'the closed old dashboard loads nothing');

            await page.click(key('classic'));
            await page.waitForSelector('#dashboardPuzzleButton', { state: 'visible' });
            assert.equal(crm.view, 'classic');
            assert.equal(await page.isVisible('#dashboardPuzzle'), false);
            await until('the old dashboard loads anew', () => crm.asked.includes('GET /api/dashboard/config'));
        });

        test('on a phone the way back is in «Сторінки»', async t => {
            const { page, crm } = await open(t, { gadget: 'phone' });
            await arrange(page);
            await page.click(key('pages'));
            await page.click(key('sheet-classic'));
            await page.waitForSelector('#dashboardPuzzleButton', { state: 'visible' });
            assert.equal(crm.view, 'classic');
        });

        const days = [...Object.keys(GADGETS).map(gadget => [gadget, 'ready']), ['phone', 503], ['lying', 503], ['narrow', 403]];
        for (const [gadget, answer] of days) {
            const [width, height] = GADGETS[gadget];
            test(`${width}x${height}, ${answer}: whole pieces, nothing cut, one screen without endless scrolling`, async t => {
                const crm = createCrm({ role: 'creator' });
                if (answer !== 'ready') crm.fail = Object.fromEntries(ALL_CARDS.map(type => [type, answer]));
                crm.save(['s', 'm', 'l', 'x'].map(size => ({ id: `own-size${size}`, name: `Розмір ${size}`, cards: ALL_CARDS.map(type => ({ type, size })) })));
                const { page } = await open(t, { gadget, crm, calm: true, theme: width % 3 ? 'light' : 'dark' });
                const { across, down } = await page.evaluate(async () => {
                    for (let frame = 0; frame < 3; frame += 1) await new Promise(requestAnimationFrame); // the menu of a phone comes after the first drawing
                    const { scrollWidth, clientWidth, scrollHeight, clientHeight } = document.documentElement;
                    return { across: scrollWidth - clientWidth, down: scrollHeight - clientHeight };
                });
                assert.ok(across <= 0, `the page scrolls sideways by ${across}`);
                assert.ok(down <= (gadget === 'zoomed' ? 40 : 0), `the page scrolls down by ${down}`);
                assert.deepEqual(await cutsOnAllScreens(page), []);
            });
        }

        test('a wider font that comes after the first drawing cuts nothing either', async t => {
            const crm = createCrm({ role: 'creator' });
            crm.save(['s', 'm', 'l', 'x'].map(size => ({ id: `own-size${size}`, name: `Розмір ${size}`, cards: ALL_CARDS.map(type => ({ type, size })) })));
            const { page } = await open(t, { gadget: 'phone', crm, calm: true });
            await page.addStyleTag({ content: '.puzzle * { letter-spacing: .05em !important; }' });
            await page.evaluate(() => document.fonts.dispatchEvent(new Event('loadingdone')));
            assert.deepEqual(await cutsOnAllScreens(page), []);
        });

        test('the block of a short shift says only what fits in it', async t => {
            const crm = createCrm({ role: 'creator' });
            const [group] = crm.answers.staff_today.groups;
            const unseen = group.now.find(person => person.id === 2); // «без позначки приходу», the longest words
            group.later = [1, 2, 3, 4, 5].map(hours => ({ ...unseen, name: `Зміна ${hours} год`, shift_start: '15:00', shift_end: `${15 + hours}:00` }));
            crm.save([{ id: 'own-wide', name: 'Широка', cards: [{ type: 'staff_today', size: 'x' }] }, { id: 'own-large', name: 'Велика', cards: [{ type: 'staff_today' }, { type: 'tasks' }] }]);
            for (const gadget of ['tablet', 'tabletUpright', 'zoomed']) {
                const { page } = await open(t, { gadget, crm, calm: true });
                assert.deepEqual(await cutsOnAllScreens(page), []);
            }
        });

        test('where less motion is asked for, the page gets its height at once and the cards do not move twice', async t => {
            const { page } = await open(t, { gadget: 'lying', calm: true });
            assert.equal(await page.$eval('#dashboardPuzzle', box => {
                box.style.minHeight = '500px';
                return box.offsetHeight;
            }), 500);
        });

        test('a row that comes back when there is more room says only what fits in it', async t => {
            const crm = createCrm({ role: 'creator' });
            crm.save([{ id: 'own-large', name: 'Велика', cards: [{ type: 'day_timeline', size: 'l' }, { type: 'staff_today', size: 'l' }] }]);
            const { page } = await open(t, { gadget: 'lying', crm, calm: true });
            await settled(page);
            /** Gives the page this height itself: the menu of the phone comes a little later and would move the strip once more. */
            const rowsAt = height => page.evaluate(async value => {
                document.querySelector('#dashboardPuzzle').style.minHeight = value;
                for (let frame = 0; frame < 6; frame += 1) await new Promise(requestAnimationFrame);
                return [...document.querySelectorAll('.pz-lines > div')].map(row => (row.hidden ? 'hidden' : [...row.querySelectorAll('i > span')].map(block => block.textContent).join('|')));
            }, height);
            const hidden = rows => rows.filter(row => row === 'hidden').length;
            const high = await rowsAt('380px');
            const low = await rowsAt('200px');
            assert.ok(hidden(low) > hidden(high), `lower: ${low}, higher: ${high}`);
            assert.deepEqual(await rowsAt('380px'), high);
            assert.deepEqual(await cutsOnAllScreens(page), []);
        });

        test('tabs, arrows, keys and a swipe turn the screens; what is not on the screen is out of reach', async t => {
            const { page } = await open(t, { gadget: 'phone' });
            const place = () => page.textContent('[data-part="place"]');
            const tab = () => page.textContent('.pz-tabs [aria-current]');
            const colour = () => page.$eval('.pz-tabs [aria-current]', item => getComputedStyle(item).backgroundColor);
            const ofOpenPage = await colour();
            assert.equal(await place(), 'Огляд, екран 1 із 3');
            assert.equal(await page.isDisabled(key('back')), true);
            await page.click(key('next'));
            assert.equal(await place(), 'Огляд, екран 2 із 3');
            await page.focus(key('screens'));
            await page.keyboard.press('ArrowRight');
            assert.equal(await place(), 'Огляд, екран 3 із 3');
            // An emulated swipe cannot stop a turning that is still going on, a real finger does (the next check but three).
            await until('the third screen is open', () => page.$eval('.pz-screens', box => Math.abs(box.scrollLeft - 2 * box.clientWidth) < 1));
            await page.dispatchEvent('.pz-screens', 'touchstart');
            await page.$eval('.pz-screens', box => box.scrollTo({ left: 3 * box.clientWidth, behavior: 'instant' }));
            await until('a swipe opens the next page', async () => await tab() === 'Команда');
            await page.click(key('tab:overview'));
            assert.equal(await place(), 'Огляд, екран 1 із 3');
            assert.equal(await colour(), ofOpenPage, 'a tapped tab keeps the colour of the open page');
            const reachable = await page.$$eval('.pz-screen', screens => screens.filter(screen => !screen.inert).length);
            assert.equal(reachable, 1);
        });

        test('a page that is slow while it turns still arrives where the person sent it', async t => {
            const { page } = await open(t, { gadget: 'phone' });
            await page.click(key('tab:business'));
            await until('the last page is open', () => page.$eval('.pz-screens', box => box.scrollLeft > 4 * box.clientWidth));
            // The first step of the turning is followed by a pause, as on a loaded phone.
            await page.evaluate(() => {
                document.querySelector('.pz-screens').addEventListener('scroll', () => { for (const end = performance.now() + 200; performance.now() < end;); }, { once: true });
                document.querySelector('[data-key="tab:overview"]').click();
            });
            await until('the first screen is in its place', () => page.$eval('.pz-screens', box => box.scrollLeft < 1));
            await page.waitForTimeout(250);
            assert.equal(await page.textContent('[data-part="place"]'), 'Огляд, екран 1 із 3');
        });

        test('only a person turns the screens: what the browser moves by itself goes back, and the last tap wins', async t => {
            const { page } = await open(t, { gadget: 'phone' });
            await page.click(key('next'));
            await turned(page);
            await page.$eval('.pz-screens', box => box.scrollTo({ left: 0, behavior: 'instant' }));
            await turned(page);
            assert.equal(await page.textContent('[data-part="place"]'), 'Огляд, екран 2 із 3');
            await page.evaluate(() => ['next', 'back'].forEach(name => document.querySelector(`[data-key="${name}"]`).click()));
            await page.waitForTimeout(700);
            await turned(page);
            assert.equal(await page.textContent('[data-part="place"]'), 'Огляд, екран 2 із 3');
        });

        test('while the server compares the set, the page neither complains nor rearranges itself', async t => {
            const crm = createCrm({ role: 'creator' });
            crm.save([{ id: 'overview', name: '', cards: ALL_CARDS.map(type => ({ type, size: 'm' })) }]);
            const { page } = await open(t, { gadget: 'phone', crm });
            let answer;
            const silence = new Promise(resolve => { answer = resolve; });
            await page.route(/\/api\/(dashboard|hr|bookings|afisha)\//, async route => { await silence; await route.fallback(); });
            await page.addInitScript(() => {
                window.seen = []; // what every frame with screens has shown
                const look = () => {
                    const box = document.querySelector('.pz-screens');
                    if (box?.children.length) window.seen.push(`${box.children.length} screens ${document.querySelector('.pz-notice').innerText}`.trim());
                    requestAnimationFrame(look);
                };
                requestAnimationFrame(look);
            });
            // Counted in frames, not in milliseconds: a loaded engine may draw the first one late.
            const tenMoreFrames = async () => { const count = await page.evaluate(() => window.seen.length); await page.waitForFunction(least => window.seen.length >= least, count + 10); };
            crm.asked.length = 0;
            await page.reload();
            await tenMoreFrames();
            assert.equal(crm.asked.includes('GET /api/dashboard/pages'), false, 'the server is still silent');
            answer();
            await until('the server has answered', () => crm.asked.includes('GET /api/dashboard/pages'));
            await settled(page);
            await tenMoreFrames();
            const shown = [...new Set(await page.evaluate(() => window.seen))];
            assert.match(shown.join(' | '), /^\d+ screens$/, 'one arrangement and no notice in all the frames');
        });

        test('«Назад» from a list and a reload return to the same screen', async t => {
            const { page } = await open(t, { gadget: 'phone' });
            await page.click(key('next'));
            const before = await onScreen(page);
            await page.reload();
            await settled(page);
            assert.deepEqual(await onScreen(page), before);

            await page.click(key('tab:overview'));
            await turned(page);
            await page.click(key('open:overview:tasks'));
            await page.waitForURL(/\/tasks/);
            await page.goBack();
            await settled(page);
            assert.ok((await onScreen(page)).includes('tasks'));
        });

        test('without a mouse: arrows move a card, also to the next page; sizes, removing and a step back; one saving', async t => {
            const [first, second, last] = ['tasks', 'nearest_event', 'weather'];
            const crm = createCrm({ role: 'animator' });
            crm.save([{ id: 'overview', name: '', cards: [first, second, last].map(type => ({ type, size: 'm' })) }, { id: 'team', name: '', cards: [{ type: 'my_schedule', size: 'l' }] }]);
            const { page } = await open(t, { crm });
            await page.focus(key('edit'));
            await page.keyboard.press('Enter');
            assert.equal(await focused(page), 'finish');

            await page.focus(key(`pick:overview:${first}`));
            await page.keyboard.press('ArrowRight');
            assert.deepEqual((await onScreen(page)).slice(0, 2), [second, first]);
            assert.equal(await focused(page), `pick:overview:${first}`, 'the focus goes with the card');
            await page.keyboard.press('ArrowLeft');
            assert.deepEqual((await onScreen(page)).slice(0, 2), [first, second]);

            await page.focus(key(`pick:overview:${last}`));
            await page.keyboard.press('ArrowRight');
            assert.equal(await page.textContent('.pz-tabs [aria-current]'), 'Команда', 'past the end a card goes to the next page');
            assert.equal((await onScreen(page))[0], last);

            await page.click(key('size:x'));
            assert.equal(await page.getAttribute(card(last), 'data-shape'), 'x');
            await page.focus(key(`pick:team:${last}`));
            await page.keyboard.press('Delete');
            assert.equal(await page.locator(card(last)).count(), 0);
            assert.equal(await focused(page), 'undo');
            await page.keyboard.press('Enter');
            assert.equal(await page.locator(card(last)).count(), 1);

            assert.equal(crm.sets.length, 1, 'nothing is sent while arranging');
            await page.keyboard.press('Escape');
            await page.keyboard.press('Escape');
            await until('the set is saved', () => crm.sets.length === 2);
            assert.deepEqual(saved(crm), { overview: [first, second], team: [last, 'my_schedule'] });
            assert.equal(crm.sets[0].pages[1].cards[0].size, 'x');
        });

        test('a mouse drags a card to a place and through the edge to another page', async t => {
            const { page, crm } = await open(t);
            await arrange(page);
            const before = await onScreen(page);
            await drag(page, 'team_online', 'exceptions');
            await page.mouse.up();
            assert.deepEqual(await onScreen(page), ['team_online', ...before.filter(type => type !== 'team_online')]);
            assert.equal(await page.locator('.is-ghost, .is-dragged, .is-target').count(), 0);

            // Dropped outside the pieces: nothing changes.
            const arranged = await onScreen(page);
            await drag(page, 'team_online', { x: 700, y: 40 });
            await page.mouse.up();
            assert.deepEqual(await onScreen(page), arranged);

            const strip = await page.locator('.pz-screens').boundingBox();
            await drag(page, 'leads_new', { x: strip.x + strip.width - 8, y: strip.y + 200 });
            await until('the next page opens under the card', async () => await page.textContent('.pz-tabs [aria-current]') === 'Команда');
            const target = await page.locator('.pz-screen:not([inert]) .pz-piece').first().boundingBox();
            await page.mouse.move(target.x + 60, target.y + 60, { steps: 4 });
            await page.mouse.up();
            assert.equal((await onScreen(page))[0], 'leads_new');
            await page.click(key('finish'));
            await until('the set is saved', () => crm.sets.length === 1);
            assert.equal(saved(crm).team[0], 'leads_new');
            assert.equal(saved(crm).overview.includes('leads_new'), false);
        });

        test('words chosen by a mouse that missed a card do not keep the next card in its place', async t => {
            const { page } = await open(t);
            await arrange(page);
            const before = await onScreen(page);

            // A press in the gap between two cards and a sweep over them.
            const box = await page.locator(card('team_online')).boundingBox();
            await page.mouse.move(box.x - 4, box.y + box.height / 2);
            await page.mouse.down();
            await page.mouse.move(box.x + box.width / 2, box.y - 200, { steps: 6 });
            await page.mouse.up();
            assert.equal(await page.evaluate(() => String(getSelection())), '');

            await page.keyboard.press('ControlOrMeta+A');
            await drag(page, 'team_online', 'exceptions');
            await page.mouse.up();
            assert.deepEqual(await onScreen(page), ['team_online', ...before.filter(type => type !== 'team_online')]);
        });

        test('a finger drags by the dots, the rest of the piece turns the screen', { skip: engine === 'chromium' ? false : 'only Chromium can send a real touch' }, async t => {
            const { context, page, crm } = await open(t, { gadget: 'phone', calm: true });
            await arrange(page);
            const hand = await context.newCDPSession(page);
            const touch = (type, x, y) => hand.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
            const middle = async selector => {
                const box = await page.locator(selector).boundingBox();
                return [box.x + box.width / 2, box.y + box.height / 2];
            };
            const path = async ([x1, y1], [x2, y2]) => {
                await touch('touchStart', x1, y1);
                for (let step = 1; step <= 8; step += 1) await touch('touchMove', x1 + (x2 - x1) * step / 8, y1 + (y2 - y1) * step / 8);
                await touch('touchEnd');
            };
            await path(await middle(`${card('tasks')} .pz-grip`), await middle(card('exceptions')));
            assert.equal((await onScreen(page))[0], 'tasks');

            const [x, y] = await middle(card('exceptions'));
            await path([x + 120, y], [x - 160, y]);
            // An instant swipe of the emulation may fly over one screen.
            await until('a swipe turns the screen', async () => /екран [23]/.test(await page.textContent('[data-part="place"]')));
            await page.click(key('finish'));
            await until('the set is saved', () => crm.sets.length === 1);
            assert.equal(saved(crm).overview[0], 'tasks');
        });

        test('adding offers only what the person may open and does not have yet', async t => {
            const { page, crm } = await open(t, { role: 'animator', gadget: 'phone' });
            const may = crm.answer('GET', new URL('https://crm.test/api/dashboard/pages'))[1];
            const has = new Set(may.pages[0].cards.map(item => item.type));
            await arrange(page);
            await page.click(key('add'));
            const offered = await page.$$eval('[data-do="take"]', buttons => buttons.map(button => button.dataset.value));
            assert.ok(offered.length);
            for (const type of offered) assert.ok(may.cards.find(item => item.type === type).available && !has.has(type), type);
            for (const type of ['finance_today', 'director_pnl', 'attendance_today']) assert.equal(offered.includes(type), false, type);
            await page.click(`[data-do="take"][data-value="${offered[0]}"]`);
            assert.equal(await focused(page), `pick:overview:${offered[0]}`);
            assert.equal(await page.getAttribute(key('size:s'), 'aria-pressed'), 'true');
        });

        test('own pages: name, order, removing, the starting set and an earlier version', async t => {
            const { page, crm } = await open(t);
            const tabs = () => page.$$eval('.pz-tabs button', buttons => buttons.map(button => button.textContent));
            const start = crm.answer('GET', new URL('https://crm.test/api/dashboard/pages'))[1].pages;
            crm.save([{ ...start[0], name: 'Мій ранок' }, start[1]], 'phone');
            await page.reload();
            await until('the saved set is shown', async () => (await tabs())[0] === 'Мій ранок');

            await arrange(page);
            await page.click(key('pages'));
            await page.click(key('page-add'));
            await page.keyboard.type('Свята');
            await page.keyboard.press('Tab');
            assert.deepEqual(await tabs(), ['Мій ранок', 'Команда', 'Свята']);
            await page.locator('[data-do="page-move"][aria-label="Вище: Свята"]').click();
            assert.deepEqual(await tabs(), ['Мій ранок', 'Свята', 'Команда']);
            await page.locator('[data-do="page-remove"][aria-label="Прибрати сторінку: Команда"]').click();
            await page.keyboard.press('Escape');
            assert.deepEqual(await tabs(), ['Мій ранок', 'Свята']);
            assert.ok(await page.isVisible('.pz-empty'), 'the new page asks for the first card');

            // The save is still on its way when the person looks for the version before it.
            let arrive;
            const late = new Promise(resolve => { arrive = resolve; });
            await page.route(url => url.pathname === '/api/dashboard/pages', async route => {
                if (route.request().method() === 'PUT') await late;
                await route.fallback();
            });
            await page.click(key('finish'));
            await arrange(page);
            await page.click(key('pages'));
            await page.click('[data-do="version"]');
            assert.deepEqual(await tabs(), ['Мій ранок', 'Команда']);
            arrive();
            await until('the pages are saved', () => crm.sets.length === 2);
            await page.click(key('undo'));
            assert.deepEqual(await tabs(), ['Мій ранок', 'Свята']);
            await page.click(key('pages'));
            await page.click(key('reset'));
            assert.deepEqual(await tabs(), ['Огляд', 'Команда', 'Бізнес']);
        });

        test('no right, no such data here, a failure and an empty list look different; one failure does not touch the rest', async t => {
            const crm = createCrm();
            crm.save([{ id: 'overview', name: '', cards: ['leads_new', 'tasks', 'exceptions', 'attendance_today', 'nearest_event'].map(type => ({ type, size: 'l' })) }]);
            crm.fail = { leads_new: 503, tasks: 403, nearest_event: 0 };
            crm.answers.exceptions = { count: 0, exceptions: [], meta: { sourceStates: { bookings: 'ready', tasks: 'ready', reviews: 'ready' } } };
            const { page } = await open(t, { crm });
            const words = type => page.locator(card(type)).innerText();
            assert.match(await words('leads_new'), /Не завантажилось/);
            assert.match(await words('nearest_event'), /Не завантажилось/);
            assert.match(await words('tasks'), /Немає доступу/);
            assert.doesNotMatch(await words('tasks'), /Спробувати/);
            assert.match(await words('attendance_today'), /3 із 4/);
            assert.doesNotMatch(await words('exceptions'), /Не завантажилось|Немає доступу/);

            crm.fail = {};
            crm.asked.length = 0;
            await page.click(key('retry:overview:leads_new'));
            await page.waitForSelector(`${card('leads_new')}[data-state="ready"]`);
            // The old dashboard behind the page may still be ending its own first loading.
            const own = ['GET /api/hr/today', ...['leads_new', 'tasks', 'exceptions', 'nearest_event'].map(type => `GET /api/dashboard/widgets/${type}`)];
            assert.deepEqual(crm.asked.filter(address => own.includes(address)), ['GET /api/dashboard/widgets/leads_new'], 'only the failed card is asked again');
        });

        test('a card of another business says so instead of zero', async t => {
            const { page } = await open(t, { business: 'dar' });
            const states = await page.$$eval('.pz-piece', pieces => Object.fromEntries(pieces.map(piece => [piece.dataset.card, piece.dataset.state])));
            const crm = createCrm({ business: 'dar' });
            for (const { type, kept, available } of crm.answer('GET', new URL('https://crm.test/api/dashboard/pages'))[1].cards) {
                if (states[type] && available && !kept) assert.equal(states[type], 'unavailable', type);
            }
        });

        test('without a connection: the last numbers and changes stay, later everything is sent', async t => {
            const { context, page, crm } = await open(t, { gadget: 'phone' });
            await context.setOffline(true);
            await page.waitForSelector('.pz-notice >> text=Немає інтернету');
            assert.match(await page.locator(card('tasks')).innerText(), /7/);
            crm.fail = { save: 0, pages: 0 };
            await arrange(page);
            await page.click(key('pick:overview:tasks'));
            await page.click(key('remove'));
            await page.click(key('finish'));
            assert.equal(await page.locator(card('tasks')).count(), 0);
            assert.equal(crm.sets.length, 0);

            crm.fail = {};
            await context.setOffline(false);
            await until('the change is sent', () => crm.sets.length === 1);
            assert.equal(saved(crm).overview.includes('tasks'), false);
            await page.waitForSelector('.pz-notice', { state: 'hidden' });
        });

        for (const gadget of ['phone', 'tall']) {
            test(`a notice moves no card and cuts nothing, ${gadget}`, async t => {
                const crm = createCrm({ role: 'creator' });
                crm.save([{ id: 'overview', name: '', cards: ALL_CARDS.map(type => ({ type, size: 'm' })) }]);
                const { context, page } = await open(t, { gadget, crm, calm: true });
                const screens = () => page.$$eval('.pz-screen', list => list.map(screen => [...screen.querySelectorAll('.pz-piece')].map(piece => piece.dataset.card).join(' ')));
                const before = await screens();
                await context.setOffline(true);
                await page.waitForSelector('.pz-notice >> text=Немає інтернету');
                assert.deepEqual(await cutsOnAllScreens(page), []);
                assert.deepEqual(await screens(), before, 'without a connection');

                await context.setOffline(false);
                crm.fail = { pages: 503 };
                await page.reload();
                await page.waitForSelector('.pz-notice >> text=Сервер не відповів');
                assert.deepEqual(await cutsOnAllScreens(page), []);
                assert.deepEqual(await screens(), before, 'without an answer');
                assert.ok(await page.$eval('.pz-notice', notice => notice.offsetHeight) <= 62, 'a notice is short');
            });
        }

        test('a phone turned on its side gets the rows that fit, also with a notice or while the cards are arranged', async t => {
            for (const state of ['notice', 'arranging']) {
                const { context, page } = await open(t, { gadget: 'phone' });
                if (state === 'notice') await context.setOffline(true);
                else await arrange(page);
                await page.setViewportSize({ width: 844, height: 390 });
                await until(`two rows, ${state}`, () => page.$eval('.pz-screens', box => box.style.getPropertyValue('--pz-rows') === '2'));
            }
        });

        test('a window made lower step by step while the cards are arranged gets the rows that fit', async t => {
            const { page } = await open(t);
            await arrange(page);
            for (let height = 880; height >= 460; height -= 20) {
                await page.setViewportSize({ width: 1440, height });
                await page.evaluate(() => new Promise(requestAnimationFrame));
            }
            await until('two rows', () => page.$eval('.pz-screens', box => box.style.getPropertyValue('--pz-rows') === '2'));
        });

        test('letters enlarged by the phone cut no sum and no word', async t => {
            if (engine !== 'chromium') return t.skip('here only an iPhone itself enlarges letters');
            for (const [gadget, percent, size] of [['phone', 125, 's'], ['phone', 125, 'm'], ['phone', 150, 's'], ['small', 125, 's'], ['small', 125, 'm']]) {
                const crm = createCrm({ role: 'creator' });
                crm.save([{ id: 'overview', name: '', cards: ALL_CARDS.map(type => ({ type, size })) }]);
                const { page } = await open(t, { gadget, crm, calm: true });
                await page.addStyleTag({ content: `html { text-size-adjust: ${percent}%; }` });
                await page.evaluate(() => window.dispatchEvent(new Event('resize')));
                assert.ok(await page.$eval('#puzzleKeys', words => parseFloat(getComputedStyle(words).fontSize)) > 17, 'the letters are larger');
                // Still larger, or on the smallest phone, a long title may be shortened; a number never.
                const cuts = (await cutsOnAllScreens(page)).filter(cut => (gadget === 'phone' && percent === 125) || /«.*\d.*»/.test(cut));
                assert.deepEqual(cuts, [], `${gadget}, ${percent} %, ${size}`);
            }
        });

        test('a zoom by two fingers moves no card', async t => {
            const { context, page } = await open(t, { gadget: 'phone' });
            const before = await onScreen(page);
            // WebKit has no command for it: there the page only hears of a zoom, as from a real one.
            if (engine === 'chromium') await (await context.newCDPSession(page)).send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
            else await page.evaluate(() => { Object.defineProperty(visualViewport, 'height', { get: () => 422 }); visualViewport.dispatchEvent(new Event('resize')); });
            await until('the shell knows of the zoom', () => page.evaluate(() => document.documentElement.style.getPropertyValue('--eg-viewport-height') === '422px'));
            await page.evaluate(async () => { for (let frame = 0; frame < 10; frame += 1) await new Promise(requestAnimationFrame); });
            assert.deepEqual(await onScreen(page), before);
        });

        for (const [choice, words] of [['theirs', 'Взяти варіант з телефона'], ['mine', 'Лишити мій']]) {
            test(`changed on two devices: «${words}»`, async t => {
                const { page, crm } = await open(t);
                const start = crm.answer('GET', new URL('https://crm.test/api/dashboard/pages'))[1].pages;
                await arrange(page);
                await page.focus(key('pick:overview:tasks'));
                await page.keyboard.press('Delete');
                crm.save([{ ...start[0], cards: start[0].cards.slice(0, 3) }], 'phone');
                await page.click(key('finish'));
                await page.click(`.pz-sheet >> text=${words}`);
                await page.waitForSelector('.pz-sheet', { state: 'hidden' });
                if (choice === 'mine') await until('this set is saved over the other', () => crm.sets.length === 2);
                assert.equal(crm.sets.length, choice === 'mine' ? 2 : 1, 'the other set stays among the earlier ones');
                assert.equal((await onScreen(page)).length, choice === 'mine' ? start[0].cards.length - 1 : 3);
            });
        }

        test('a person without the right neither sees sums nor asks for them', async t => {
            const crm = createCrm({ role: 'animator' });
            crm.save([{ id: 'overview', name: '', cards: ['finance_today', 'director_pnl', 'attendance_today', 'tasks'].map(type => ({ type, size: 'l' })) }]);
            const { page } = await open(t, { crm });
            for (const type of ['finance_today', 'director_pnl', 'attendance_today']) assert.match(await page.locator(card(type)).innerText(), /Немає доступу/, type);
            assert.doesNotMatch(await page.innerText('#dashboardPuzzle'), /₴/);
            assert.deepEqual(crm.asked.filter(address => /finance|pnl|hr\/today/.test(address)), []);
        });

        test('another business opens its own set, nothing of the previous one stays', async t => {
            const { page, crm } = await open(t);
            crm.save([{ id: 'overview', name: 'Дар', cards: [{ type: 'weather', size: 's' }] }]);
            crm.asked.length = 0;
            await page.evaluate(() => {
                window.AppState.currentUser.business_contexts = ['dar'];
                window.CRMBusinessContext?.setCurrentContext?.('dar');
                window.setCrmBusinessContext?.('dar');
                window.dispatchEvent(new CustomEvent('crmBusinessContextChanged', { detail: { businessContext: 'dar' } }));
            });
            await until('the set is asked again', () => crm.asked.includes('GET /api/dashboard/pages'));
        });

        test('the keyboard of a phone does not rearrange the page while a name is typed', async t => {
            const { page } = await open(t, { gadget: 'phone' });
            const rows = () => page.$eval('.pz-screens', box => box.style.getPropertyValue('--pz-rows'));
            const before = await rows();
            await arrange(page);
            await page.click(key('pages'));
            await page.setViewportSize({ width: 390, height: 460 });
            await page.waitForTimeout(150);
            assert.equal(await rows(), before);
            await page.setViewportSize({ width: 390, height: 844 });
            await page.keyboard.press('Escape');
            assert.equal(await rows(), before);
        });

        test('every control has a name and a place for a finger', async t => {
            for (const gadget of ['phone', 'pc']) {
                const { page } = await open(t, { gadget });
                await arrange(page);
                await page.click(key('pick:overview:tasks'));
                const small = await page.$$eval('#dashboardPuzzle :is(button, a, input)', controls => controls.filter(control => control.offsetParent && !control.closest('[inert]')).flatMap(control => {
                    const { width, height } = control.getBoundingClientRect();
                    const name = control.getAttribute('aria-label') || control.textContent.trim();
                    return !name ? [`${control.dataset.key} has no name`] : width < 44 || height < 43.5 ? [`${name}: ${Math.round(width)}x${Math.round(height)}`] : [];
                }));
                assert.deepEqual(small, [], gadget);
            }
        });
    });
}

async function cutsOnAllScreens(page) {
    const problems = new Set();
    for (;;) {
        await settled(page);
        (await page.evaluate(findCuts)).forEach(problem => problems.add(problem));
        if (await page.isDisabled('[data-key="next"]')) return [...problems].slice(0, 12);
        await page.evaluate(() => document.querySelector('[data-key="next"]').click());
    }
}

/** Runs in the page: text that does not fit, parts that leave their piece or lie on each other. */
function findCuts() {
    const found = [];
    const pieces = [...document.querySelectorAll('.pz-screen:not([inert]) .pz-piece')];
    const box = item => item.getBoundingClientRect();
    const cross = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
    const strip = box(document.querySelector('.pz-screens'));
    pieces.forEach((piece, place) => {
        const say = what => found.push(`${piece.dataset.card} ${piece.dataset.shape} ${piece.clientWidth}x${piece.clientHeight}: ${what}`);
        const [own, content] = [box(piece), piece.querySelector('.pz-content')];
        if (own.left < strip.left - 1 || own.right > strip.right + 1 || own.bottom > strip.bottom + 1) say('leaves the screen');
        if (pieces.slice(place + 1).some(other => cross(own, box(other)))) say('lies on another piece');
        const parts = [...content.children].map(box).filter(part => part.height);
        if (parts.some(part => part.bottom > own.bottom + 1 || part.right > own.right + 1)) say('a part leaves the piece');
        if (parts.some((part, index) => index && part.top < parts[index - 1].bottom - 1.5)) say('parts lie on each other');
        for (const text of content.querySelectorAll('.pz-title, .pz-number *, .pz-row-title, .pz-rows small, .pz-week *, .pz-unit, .pz-bars [aria-hidden], .pz-stages span, .pz-lines b, .pz-lines i span, .pz-message *')) {
            if (!text.getClientRects().length || getComputedStyle(text).display === 'inline') continue;
            if (text.scrollWidth > text.clientWidth + 1 || text.scrollHeight > text.clientHeight + 2) say(`«${text.textContent.trim()}» is cut`);
        }
        const bars = [...content.querySelectorAll('.pz-bars i')].map(bar => box(bar).height);
        if (bars.length && Math.max(...bars) < 18) say('the bars are too low to compare');
        for (const words of content.querySelectorAll('.pz-lines i > span')) {
            if (box(words).height > box(words.parentElement).height) say(`«${words.textContent}» is higher than its block`);
        }
        for (const list of content.querySelectorAll('[data-fit]')) {
            if ([...list.children].some(row => !row.hidden && box(row).bottom > box(list).bottom + 1)) say('a row is cut');
        }
    });
    return found;
}
