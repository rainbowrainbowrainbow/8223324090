'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openPage, agreedQuote, closing, refusal, LOST } = require('./helpers/graduation-page');

const child = fields => ({ id: 71, fullName: 'Марія Прикладна', classLabel: '4-А', gender: 'girl', genderSource: 'suggested', customWish: '', autoWish: 'Світлих перемог',
    finalWish: 'Світлих перемог', diplomaStatus: 'generated', updatedAt: '2026-12-29T10:00:00.007Z', ...fields });
const PACK = { id: 9, name: 'НВК 146 · 4-А', diplomaContextText: '4-А клас НВК 146', wordingMode: 'standard', note: 'Друк у п’ятницю', updatedAt: '2026-12-29T10:00:00.009Z' };
const listOf = (children, pack = PACK, summary = {}) => ({ pack, children, summary: { total: children.length, needsGenderReview: 0, customWishes: 0, generated: 0, repeatedNames: [], ...summary } });
const row = (line, fullName, fields) => ({ line, fullName, gender: 'unspecified', classLabel: '', customWish: '', issues: [], match: null, repeatOf: null, ...fields });
const CHECKED = { preview: true, rows: [
    row(1, 'Марія Прикладна', { gender: 'girl', match: { id: 71, fullName: 'Марія Прикладна', classLabel: '4-А' } }),
    row(2, 'Олег <b>Зимовий</b>', { gender: 'boy', classLabel: '4-А', customWish: 'Нових вершин' }),
    row(3, 'Соломія Весняна'), row(4, 'Соломія Весняна', { repeatOf: 3 })
] };
const TEXT = 'Марія Прикладна\nОлег Зимовий;хлопчик;4-А;Нових вершин\nСоломія Весняна\nСоломія Весняна';
const IMPORT = /children\/import$/;

async function openDiplomas(options = {}) {
    const page = await openPage({ quotes: [agreedQuote(), agreedQuote({ id: 6, quoteNumber: 'GRAD-2026-006', customer: null, customerId: null, kidsCount: 21 })], ...options });
    page.lists.set(5, options.list || listOf([child()]));
    page.w.GradPage.switchTab('diplomas');
    await page.settle();
    page.text = selector => page.$(selector)?.textContent.replace(/\s+/g, ' ').trim();
    page.openImport = async (text = TEXT) => {
        page.w.GradPage.importDiplomaChildren();
        page.dialog = page.$('#gradRosterDialog');
        if (text) page.type('#gradRosterText', text, ['input']);
    };
    page.submit = async () => {
        page.dialog.querySelector('form').dispatchEvent(new page.w.Event('submit', { cancelable: true }));
        await page.settle();
    };
    page.issue = () => page.dialog.querySelector('[data-issue]').textContent;
    page.main = () => page.dialog.querySelector('[type=submit]');
    return page;
}
const checked = async (t, options) => {
    const page = closing(t, await openDiplomas(options));
    await page.openImport();
    page.answers.push({ method: 'POST', path: IMPORT, answer: CHECKED });
    await page.submit();
    return page;
};

test('a pasted list is read row by row before anybody is added', async t => {
    const page = await checked(t);
    assert.deepEqual(page.last('POST', IMPORT).body, { text: TEXT, preview: true });
    assert.equal(page.count('POST', IMPORT), 1, 'nothing is written by the check');
    assert.equal(page.$('[data-group="wrong"]'), null);
    assert.match(page.text('[data-group="known"]'), /Уже є у списку: 2[\s\S]*Рядок 1\. Марія Прикладна · дівчинка\s?У списку: Марія Прикладна, 4-А[\s\S]*Рядок 4\. Соломія Весняна\s?Повторює рядок 3/);
    assert.match(page.text('[data-group="new"]'), /Нові діти: 2[\s\S]*Рядок 2\. Олег <b>Зимовий<\/b> · хлопчик · 4-А · «Нових вершин»[\s\S]*Рядок 3\. Соломія Весняна/);
    assert.equal(page.$('[data-group="new"] b'), null, 'a name is text, never markup');
    assert.equal(page.text('[data-total]'), 'Буде додано: 2. Пропущено: 2.', 'matches are skipped unless a manager decides otherwise');
    assert.equal(page.w.document.activeElement, page.$('[data-result]'), 'the result is read out');

    const namesake = page.$('[data-group="known"] input[value="4"]');
    namesake.checked = true;
    namesake.dispatchEvent(new page.w.Event('change', { bubbles: true }));
    assert.equal(page.main().textContent, 'Додати 3 дитини');
    page.answers.push({ method: 'POST', path: IMPORT, answer: { imported: 3, skipped: [{ line: 1 }], children: [], replayed: false } });
    await page.submit();
    const { requestId, ...body } = page.last('POST', IMPORT).body;
    assert.deepEqual(body, { text: TEXT, allow: [4] });
    assert.ok(requestId.length > 20);
    assert.equal(page.$('#gradRosterDialog'), null);
    assert.deepEqual(page.notices.at(-1), ['success', 'Додано 3 дитини. Пропущено: 1, вони вже є у списку.']);
    await page.openImport('');
    assert.equal(page.$('#gradRosterText').value, '', 'a saved list is not offered again');
});

test('a wrong row stops the whole list and is found in the text', async t => {
    const page = closing(t, await openDiplomas());
    await page.openImport('Олег Зимовий\nАртем 2 Літній;хлопчик\nІнна Осіння');
    page.answers.push({ method: 'POST', path: IMPORT, answer: { preview: true, rows: [row(1, 'Олег Зимовий'), row(2, 'Артем 2 Літній', { issues: ['У ПІБ є цифри.'] }), row(3, 'Інна Осіння')] } });
    await page.submit();
    assert.match(page.text('[data-group="wrong"]'), /Виправте: 1\s?Рядок 2\. Артем 2 Літній\s?У ПІБ є цифри\./);
    assert.equal(page.text('[data-total]'), 'Поки нікого не додано. Виправте 1 рядок.');
    assert.equal(page.main().hidden, true, 'a part of the list is not added');
    await page.press('Змінити список');
    const field = page.$('#gradRosterText');
    assert.equal(field.value.slice(field.selectionStart, field.selectionEnd), 'Артем 2 Літній;хлопчик');
    assert.equal(page.$('[data-group]'), null);
    page.type('#gradRosterText', '  ', ['input']);
    await page.submit();
    assert.match(page.issue(), /одна дитина в рядку/);
    page.type('#gradRosterText', 'Олег Зимовий\n'.repeat(20000), ['input']);
    await page.submit();
    assert.match(page.issue(), /до 300 дітей/, 'a list that no request can carry is explained, not sent');
    assert.equal(page.count('POST', IMPORT), 1);
});

test('a lost answer repeats the same import and cannot become a second list', async t => {
    const page = await checked(t);
    page.answers.push({ method: 'POST', path: IMPORT, answer: LOST });
    await page.submit();
    assert.match(page.issue(), /Немає підтвердження[\s\S]*дітей не буде двічі/);
    assert.equal(page.button('Змінити список'), undefined, 'the request that may have worked cannot be changed');
    assert.ok([...page.dialog.querySelectorAll('[data-result] input')].every(input => input.disabled));
    const first = page.last('POST', IMPORT).body;
    page.answers.push({ method: 'POST', path: IMPORT, answer: { imported: 2, skipped: [], replayed: true } });
    await page.submit();
    assert.deepEqual(page.last('POST', IMPORT).body, first);
    assert.deepEqual(page.notices.at(-1), ['success', 'Додано 2 дитини.']);
});

test('a window closed after a lost answer shows what the server really has', async t => {
    const page = await checked(t);
    page.answers.push({ method: 'POST', path: IMPORT, answer: refusal(503, null, 'Недоступно') });
    await page.submit();
    page.lists.set(5, listOf([child(), child({ id: 72, fullName: 'Олег Зимовий' })]));
    await page.press('Закрити');
    assert.match(page.text('.grad-diploma-table'), /Олег Зимовий/);
    await page.openImport('');
    assert.equal(page.$('#gradRosterText').value, TEXT, 'the text is still here to check it again');
});

test('a pasted list survives closing, a failed check and a refresh, for the same person and event only', async t => {
    const page = closing(t, await openDiplomas());
    await page.openImport();
    page.answers.push({ method: 'POST', path: IMPORT, answer: LOST });
    await page.submit();
    assert.match(page.issue(), /Список лишився тут/);
    assert.equal(page.$('#gradRosterText').value, TEXT);
    await page.press('Закрити');
    const storage = page.storage();
    const text = async (options, quoteId) => {
        const next = closing(t, await openDiplomas({ storage, ...options }));
        if (quoteId) next.w.GradPage.selectDiplomaQuote(quoteId);
        await next.settle();
        await next.openImport('');
        return [next.$('#gradRosterText').value, next];
    };
    assert.equal((await text())[0], TEXT);
    assert.equal((await text({}, 6))[0], '', 'another event has its own list');
    const [strange, next] = await text({ user: { id: 8, username: 'colleague' } });
    assert.equal(strange, '');
    assert.equal(JSON.stringify(next.storage()).includes('Прикладна'), false, 'names of children do not stay for the next person');
});

test('a business change closes the import window', async t => {
    const page = await checked(t);
    page.business = 'other';
    page.w.dispatchEvent(new page.w.Event('crmBusinessContextChanged'));
    await page.settle();
    assert.equal(page.$('#gradRosterDialog'), null);
});

test('forms stay open until the server confirms and edits carry the opened version', async t => {
    const page = closing(t, await openDiplomas());
    page.formValues = { classLabel: '4-Б' };
    page.answers.push({ method: 'PUT', path: /children\/71$/, answer: refusal(409, 'graduation_child_changed', 'Дані цієї дитини вже змінили в іншому вікні.') });
    await page.w.GradPage.editDiplomaChild(71);
    const sent = page.last('PUT', /children\/71$/).body;
    assert.equal(sent.updatedAt, '2026-12-29T10:00:00.007Z');
    assert.equal(sent.genderSource, 'suggested', 'an untouched hint does not become a checked fact');
    assert.deepEqual([page.form.result.success, page.form.result.status, page.form.result.error], [false, 409, 'Дані цієї дитини вже змінили в іншому вікні.']);
    await page.settle();

    page.formValues = { name: 'НВК 146 · 4-Б' };
    page.answers.push({ method: 'PUT', path: /child-packs\/9$/, answer: LOST });
    await page.w.GradPage.editDiplomaPack();
    assert.equal(page.last('PUT', /child-packs/).body.updatedAt, PACK.updatedAt);
    assert.deepEqual([page.form.result.success, page.form.result.status], [false, 0], 'an unknown result is not called a mistake of the form');

    page.answers.push({ method: 'PUT', path: /child-packs\/9$/, answer: PACK });
    await page.w.GradPage.toggleDiplomaWordingMode(true);
    assert.deepEqual(page.last('PUT', /child-packs/).body, { wordingMode: 'institution_graduate', updatedAt: PACK.updatedAt }, 'only the switch is sent');
    await page.settle();
});

test('a namesake is added only after a clear yes', async t => {
    const page = closing(t, await openDiplomas());
    const exists = () => page.answers.push({ method: 'POST', path: /children$/, answer: refusal(409, 'graduation_child_exists', 'У списку вже є Марія Прикладна, 4-А.', { id: 71 }) });
    page.formValues = { fullName: 'Марія Прикладна' };
    page.confirm = false;
    exists();
    await page.w.GradPage.addDiplomaChild();
    assert.match(page.question, /вже є Марія Прикладна, 4-А\.\nЦе інша дитина/);
    assert.equal(page.count('POST', /children$/), 1);
    assert.equal(page.form.result.status, 409);
    page.confirm = true;
    exists();
    page.answers.push({ method: 'POST', path: /children$/, answer: child({ id: 73 }) });
    await page.w.GradPage.addDiplomaChild();
    assert.equal(page.last('POST', /children$/).body.allowNamesake, true);
    assert.deepEqual(page.notices.at(-1), ['success', 'Дитину додано до списку']);
    await page.settle();
});

test('the screen names the event, the printed line and repeated names', async t => {
    const page = closing(t, await openDiplomas({ list: listOf([child(), child({ id: 72 })], { ...PACK, name: 'Graduation GRAD-2026-005', diplomaContextText: null },
        { repeatedNames: [{ fullName: 'Марія Прикладна', count: 2 }] }) }));
    assert.equal(page.text('.grad-diploma-context'), '12.06.2027, 12:07–12:44 Тестова Клієнтка 27 дітей Чернетка');
    assert.equal(page.text('.grad-diploma-pack-main strong'), 'Клас ще не вказано', 'the quote number is not a class');
    assert.match(page.text('.grad-diploma-summary'), /2 з 27\s?дітей у списку/);
    assert.match(page.text('.grad-diploma-notice'), /Однакові імена у списку: Марія Прикладна \(2\)/);
    page.formValues = {};
    page.answers.push({ method: 'POST', path: /child-packs$/, answer: PACK });
    await page.press('Назвати список');
    assert.equal(page.form.typed.name, '', 'and it is not offered as one');
    const shown = page.text('#gradContent');
    assert.doesNotMatch(shown, /quote|roster|preview|export|wording|system|print|draft|popup|gender|undefined|null|\}/i);
});

test('a late answer does not put the children of one event under another', async t => {
    const page = closing(t, await openDiplomas());
    let release;
    page.lists.set(6, listOf([child({ id: 90, fullName: 'Богдан Новий' })]));
    page.answers.push({ method: 'GET', path: /quotes\/5\/children$/, answer: () => new Promise(resolve => { release = () => resolve(listOf([child()])); }) });
    page.w.GradPage.refresh();
    await page.settle();
    page.w.GradPage.selectDiplomaQuote('6');
    await page.settle();
    release();
    await page.settle();
    assert.match(page.text('.grad-diploma-table'), /Богдан Новий/);
    assert.doesNotMatch(page.text('.grad-diploma-table'), /Марія Прикладна/);
    assert.equal(page.$('.grad-diplomas').dataset.quote, '6');
});

test('a refusal, an outage and an empty list look different', async t => {
    const page = closing(t, await openDiplomas({ list: listOf([], null) }));
    assert.match(page.text('.grad-diploma-empty'), /Список дітей порожній/);
    assert.equal(page.button('Переглянути диплом').disabled, true);
    page.answers.push({ method: 'GET', path: /quotes\/5\/children$/, answer: LOST });
    page.w.GradPage.refresh();
    await page.settle();
    assert.match(page.text('#gradContent'), /Не вдалося завантажити дипломи/);
    await page.press('Повторити');
    assert.match(page.text('.grad-diploma-empty'), /Список дітей порожній/);
    page.answers.push({ method: 'GET', path: /quotes\/5\/children$/, answer: refusal(403, 'forbidden', 'Forbidden') });
    page.w.GradPage.refresh();
    await page.settle();
    assert.match(page.text('#gradContent'), /бракує прав/);
});

test('diplomas open for the event that is on the constructor screen', async t => {
    const page = closing(t, await openDiplomas());
    await page.w.GradPage.loadQuote(6);
    await page.settle();
    page.w.GradPage.switchTab('diplomas');
    await page.settle();
    assert.equal(page.text('.grad-diploma-kicker'), 'GRAD-2026-006');
});

test('a tab pressed while the page is still signing in opens when it starts', async t => {
    const page = closing(t, await openPage({ quotes: [agreedQuote()], beforeStart: early => early.$('[data-tab="diplomas"]').click() }));
    await page.settle();
    assert.ok(page.$('.grad-diplomas'));
    assert.equal(page.$('[data-tab="diplomas"]').getAttribute('aria-current'), 'page');
    page.$('[data-tab="quotes"]').click();
    await page.settle();
    assert.ok(page.$('.grad-quotes-list'));
    assert.equal(page.$('[data-tab="diplomas"]').hasAttribute('aria-current'), false);
});

test('a refused file explains itself in Ukrainian and leaves no empty window', async t => {
    const page = closing(t, await openDiplomas());
    const windows = [];
    page.w.open = () => { const popup = { document: { open() {}, write() {}, close() {} }, close() { popup.closed = true; } }; windows.push(popup); return popup; };
    Object.assign(page.w, { API_BASE: '/api', getAuthHeaders: () => ({}), handleAuthError: () => false });
    const answer = (status, body) => { page.w.fetch = async () => ({ ok: false, status, json: async () => body, headers: { get: () => null } }); };
    answer(400, { error: 'Список порожній: додайте дітей.' });
    await page.w.GradPage.previewDiploma();
    assert.deepEqual(page.notices.at(-1), ['error', 'Список порожній: додайте дітей.']);
    answer(500, { error: 'Internal server error' });
    await page.w.GradPage.printDiplomaSheet();
    assert.deepEqual(page.notices.at(-1), ['error', 'Не вдалося надрукувати список. Перевірте зв’язок і повторіть.']);
    assert.ok(windows.length === 2 && windows.every(popup => popup.closed));
    page.w.fetch = async () => { throw new TypeError('Failed to fetch'); };
    await page.w.GradPage.exportDiplomasPdf();
    await page.w.GradPage.exportDiplomaRoster('xlsx');
    assert.deepEqual(page.notices.slice(-2).map(item => item[1]), ['Не вдалося зберегти PDF. Перевірте зв’язок і повторіть.', 'Не вдалося зберегти список. Перевірте зв’язок і повторіть.']);
});
