const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
    WISH_POOLS,
    normalizeChildInput,
    suggestGenderFromName,
    pickWish,
    parseRosterImport,
    markRosterMatches,
    childNameKey,
    childInputIssues,
    repeatedChildNames,
    countText,
    resolveDiplomaContextText,
    resolveDiplomaDescription,
    buildDiplomaDocument,
    buildDiplomaPdfBuffer,
    buildRosterPrintSheet,
    buildRosterCsv
} = require('../services/graduationDiplomas');

describe('Graduation diploma helper', () => {
    it('keeps a large gender-aware wish pool', () => {
        const total = WISH_POOLS.girl.length + WISH_POOLS.boy.length + WISH_POOLS.neutral.length;
        assert.ok(total >= 24);
        assert.ok(WISH_POOLS.girl.length >= 8);
        assert.ok(WISH_POOLS.boy.length >= 8);
        assert.ok(WISH_POOLS.neutral.length >= 8);
    });

    it('suggests gender without locking manual override', () => {
        assert.equal(suggestGenderFromName('Марія').gender, 'girl');
        assert.equal(suggestGenderFromName('Артем').gender, 'boy');
        const manual = normalizeChildInput({ fullName: 'Саша Іваненко', gender: 'neutral' });
        assert.equal(manual.gender, 'neutral');
        assert.equal(manual.genderSource, 'manual');
    });

    it('parses semicolon roster import lines', () => {
        const rows = parseRosterImport('Марія Іваненко;дівчинка;4-А;Світлих перемог\nАртем Петренко;хлопчик;4-А');
        assert.equal(rows.length, 2);
        assert.equal(rows[0].gender, 'girl');
        assert.equal(rows[0].customWish, 'Світлих перемог');
        assert.equal(rows[1].gender, 'boy');
    });

    it('minimizes duplicate wishes inside one batch', () => {
        const used = new Set();
        const children = Array.from({ length: 6 }, (_, idx) => normalizeChildInput({
            fullName: `Дитина ${idx}`,
            gender: idx % 2 ? 'girl' : 'boy'
        }));
        const wishes = children.map((child, idx) => pickWish(child, used, idx));
        assert.equal(new Set(wishes).size, wishes.length);
    });

    it('renders escaped HTML/SVG diploma document and CSV roster', () => {
        const child = normalizeChildInput({ fullName: '<Марія> Іваненко', gender: 'girl', customWish: '<script>alert(1)</script>' });
        child.id = 1;
        const html = buildDiplomaDocument([child], null, { quote_number: 'GRAD-TEST', eventDate: '2027-05-28' });
        assert.match(html, /diploma-template-bg/);
        assert.match(html, /\/images\/graduation\/diploma-comic-template\.png/);
        assert.match(html, /@page \{ size: 210mm 297mm; margin: 0mm; \}/);
        assert.match(html, /width: 210mm; height: 297mm/);
        assert.match(html, /\/images\/park-logo\.png/);
        assert.match(html, /diploma-title/);
        assert.match(html, /diploma-park-logo/);
        assert.match(html, /font-family: "DiplomaSerif"/);
        assert.match(html, /\/assets\/fonts\/NotoSerif-Black\.ttf/);
        assert.match(html, /\/assets\/fonts\/Nunito-Black\.ttf/);
        assert.doesNotMatch(html, /fonts\.googleapis\.com/);
        assert.doesNotMatch(html, /\.diploma-text \{[^}]*transform:/);
        assert.doesNotMatch(html, /text-shadow:/);
        assert.doesNotMatch(html, /-webkit-text-stroke/);
        assert.doesNotMatch(html, /Класний керівник/);
        assert.doesNotMatch(html, /ПАРК ЗАКРЕВСЬКОГО ПЕРІОДУ/);
        assert.doesNotMatch(html, /організатор випускного/);
        assert.doesNotMatch(html, /GRAD-TEST/);
        assert.match(html, /diploma-date/);
        assert.match(html, />2027<\/div>/);
        assert.doesNotMatch(html, /A4 landscape/);
        assert.match(html, /&lt;Марія&gt;/);
        assert.doesNotMatch(html, /<script>alert/);
        const csv = buildRosterCsv([child]);
        assert.match(csv, /Фінальне побажання/);
        assert.match(csv, /Марія/);
    });

    it('uses compact diploma copy classes for long description and wish text', () => {
        const child = normalizeChildInput({
            fullName: 'Long Child Name',
            gender: 'neutral',
            customWish: 'Long warm wish '.repeat(14)
        });
        child.id = 2;
        const html = buildDiplomaDocument([child], {
            subtitleText: 'Long achievement description '.repeat(9)
        });
        assert.match(html, /class="diploma-page is-copy-dense"/);
        assert.match(html, /class="diploma-text diploma-description is-very-long"/);
        assert.match(html, /class="diploma-text diploma-wish is-very-long"/);
    });

    it('uses child-pack diploma context and institution wording mode', () => {
        const child = normalizeChildInput({
            fullName: 'Тестова Дитина',
            gender: 'neutral'
        });
        const quote = {
            childPack: {
                name: 'НВК 146 4-Б',
                diplomaContextText: '4-Б клас НВК 146',
                wordingMode: 'institution_graduate'
            }
        };
        assert.equal(resolveDiplomaContextText(quote, child), '4-Б клас НВК 146');
        assert.match(resolveDiplomaDescription(null, quote), /випускника закладу/);
        const html = buildDiplomaDocument([child], null, quote);
        assert.match(html, /4-Б клас НВК 146/);
        assert.match(html, /випускника закладу/);
    });

    it('builds one multi-page PDF buffer for a diploma batch', async () => {
        const children = ['Марія Іваненко', 'Артем Петренко'].map((fullName, idx) => {
            const child = normalizeChildInput({
                fullName,
                gender: idx ? 'boy' : 'girl',
                classLabel: '4-А'
            });
            child.id = idx + 10;
            child.finalWish = `Побажання ${idx + 1}`;
            return child;
        });
        const pdf = await buildDiplomaPdfBuffer(children, null, { quote_number: 'GRAD-TEST' });
        assert.ok(Buffer.isBuffer(pdf));
        assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
        const pdfSource = pdf.toString('latin1');
        assert.match(pdfSource, /\/Count 2/);
        assert.match(pdfSource, /NotoSerif-Black/);
        assert.match(pdfSource, /NotoSerif-Bold/);
        assert.match(pdfSource, /Nunito-Bold/);
    });
});

it('uses the Kyiv event year or leaves the year empty', () => {
    const child = normalizeChildInput({ fullName: 'Приклад' });
    const render = quote => buildDiplomaDocument([child], null, quote);
    assert.match(render({ eventDate: '2026-12-31T22:30:00Z' }), /diploma-date">2027</);
    for (const value of [null, '', 'invalid']) {
        assert.match(render({ event_date: value }), /diploma-date"><\/div>/);
    }
});

it('escapes formula-like text only on CSV output', () => {
    for (const raw of ['=1+1', '+2', '-3', '@a', '  =5', '\t123', '\r=4', '＝5']) {
        const entry = { fullName: raw };
        assert.ok(buildRosterCsv([entry]).includes('"\'' + raw + '"'));
        assert.equal(entry.fullName, raw);
    }
    assert.ok(buildRosterCsv([{ fullName: 'А "Б"' }]).includes('"А ""Б"""'));
});

const brief = text => parseRosterImport(text).map(row => [row.line, row.fullName, row.gender, row.classLabel, row.customWish]);

it('reads a list the way people paste it', () => {
    assert.deepEqual(brief('1. Марія Прикладна\r\n\r\n2) Іван Зразковий;хл.;4-А;Радості; сміху\r\n— Олег Додатковий;-;;\r\n'), [
        [1, 'Марія Прикладна', 'girl', '', ''],
        [3, 'Іван Зразковий', 'boy', '4-А', 'Радості; сміху'],
        [4, 'Олег Додатковий', 'boy', '', '']
    ], 'numbers of lines are the numbers in the pasted text');
    assert.deepEqual(brief('1\tПрикладна Марія\tж\t4-А\n2\tЗразковий Іван\tч\t4-А'), [
        [1, 'Прикладна Марія', 'girl', '4-А', ''], [2, 'Зразковий Іван', 'boy', '4-А', '']
    ], 'columns of a spreadsheet with a number');
    assert.deepEqual(brief('№\tПрізвище\tІм’я\tТелефон\tКлас\n1\tПрикладна\tМарія\t+380000000001\t4-А'), [[2, 'Прикладна Марія', 'girl', '4-А', '']], 'columns are found by their names');
    assert.deepEqual(brief('ПІБ;Клас;Стать\n"Марія ""Маша"" Прикладна";4-А;дівчинка'), [[2, 'Марія "Маша" Прикладна', 'girl', '4-А', '']]);
    assert.deepEqual(brief('\uFEFFМарі\u200Bя Приклад\u00A0на'), [[1, 'Марія Приклад на', 'girl', '', '']], 'invisible characters');
    assert.equal(parseRosterImport('Андріи\u0306')[0].fullName, 'Андрій', 'letters from two parts are printed as one');
    for (const empty of ['', ' \n\t\n ; ; ', null, undefined, 'ПІБ;Стать']) assert.deepEqual(parseRosterImport(empty), []);
});

it('explains every line that cannot be saved', () => {
    const issues = text => parseRosterImport(text).map(row => row.issues.length ? row.issues.join(' ') : null);
    assert.deepEqual(issues('Марія Прикладна\nІван Зразковий;хлопчик;4-А;Радості'), [null, null]);
    const [noName, wrongGender, digits, long, two] = issues(
        `;дівчинка\nМарія Прикладна;4-А\nМарія Прикладна 4-А\n${'Я'.repeat(121)}\nІван Зразковий;хто;${'к'.repeat(81)};${'б'.repeat(301)}`);
    assert.match(noName, /Немає ПІБ/);
    assert.match(wrongGender, /Стать «4-А» не розпізнано/);
    assert.match(digits, /є цифри/);
    assert.match(long, /120/);
    assert.match(two, /80.*300.*«хто»/);
    assert.deepEqual(childInputIssues({ fullName: '***' }).map(([field]) => field), ['fullName']);
});

it('recognises one person in different spellings and keeps different people apart', () => {
    for (const other of ['марія  прикладна', 'Прикладна Марія', 'Mapiя Приклaдна', 'Марія-Прикладна', ' Марія, Прикладна.']) {
        assert.equal(childNameKey(other), childNameKey('Марія Прикладна'), other);
    }
    assert.equal(childNameKey("Дар'я Тест"), childNameKey('Дарʼя Тест'));
    for (const other of ['Марія Прикладна-Нова', 'Марина Прикладна', 'Маріа Прикладна']) assert.notEqual(childNameKey(other), childNameKey('Марія Прикладна'), other);
    const rows = markRosterMatches(parseRosterImport('Марія Прикладна\nНова Дитина\nнова дитина'), [{ id: 7, fullName: 'Прикладна Марія', classLabel: '4-А' }]);
    assert.deepEqual(rows.map(row => [row.match, row.repeatOf]), [[{ id: 7, fullName: 'Прикладна Марія', classLabel: '4-А' }, null], [null, null], [null, 2]]);
    assert.deepEqual(repeatedChildNames([{ fullName: 'Марія Прикладна' }, { fullName: 'Іван Зразковий' }, { fullName: 'прикладна марія' }]), [{ fullName: 'Марія Прикладна', count: 2 }]);
});

it('suggests the gender in lists where the surname stands first', () => {
    for (const [name, gender] of [['Іваненко Марія', 'girl'], ['Кравець Микола Петрович', 'boy'], ['Шевченко Ілля', 'boy'], ['Бондар Невідоме Іванівна', 'girl'], ["Коваль Дар'я", 'girl']]) {
        assert.deepEqual([suggestGenderFromName(name).gender, suggestGenderFromName(name).confidence], [gender, 'high'], name);
    }
    assert.equal(suggestGenderFromName('Роман Анна').confidence, 'low', 'two known names leave the choice to a person');
    // The list, the diploma and the wish take the gender from here, not from the helper above.
    for (const [fullName, gender] of [['Шевченко Марія', 'girl'], ['Коваль Єва', 'girl'], ['Марія Шевченко', 'girl'], ['Сорока Назар', 'boy']]) {
        const child = normalizeChildInput({ fullName });
        assert.deepEqual([child.gender, child.genderSource, child.genderConfidence], [gender, 'suggested', 'high'], fullName);
        assert.equal(parseRosterImport(fullName)[0].gender, gender, fullName);
    }
});

it('reads a list with characters that a database cannot keep', () => {
    const [row] = parseRosterImport('Мар\u0000ія Прикладна;дівчинка;4-\u0000А;Світлих\u0000 перемог');
    assert.deepEqual([row.fullName, row.classLabel, row.customWish, row.issues], ['Марія Прикладна', '4-А', 'Світлих перемог', []]);
});

it('never prints the number of a quote and counts in Ukrainian', () => {
    const child = normalizeChildInput({ fullName: 'Марія Прикладна', gender: 'girl' });
    for (const label of ['GRAD-2026-001', 'Graduation 17', 'Graduation list']) {
        const quote = { childPack: { name: label, institutionLabel: label, diplomaContextText: label } };
        assert.equal(resolveDiplomaContextText(quote, { classLabel: label }), '');
        assert.doesNotMatch(buildDiplomaDocument([child], null, quote), /diploma-school">/);
    }
    assert.deepEqual([1, 2, 5, 11, 21, 104, 112].map(count => countText(count, ['диплом', 'дипломи', 'дипломів'])),
        ['1 диплом', '2 дипломи', '5 дипломів', '11 дипломів', '21 диплом', '104 дипломи', '112 дипломів']);
    assert.match(buildDiplomaDocument([child], null, {}), /1 диплом,/);
    const page = buildDiplomaDocument([child], null, {});
    const [, top, height] = page.match(/\.diploma-page \.diploma-school \{[^}]*top:([\d.]+)%[^}]*max-height:([\d.]+)%/);
    const logo = page.match(/\.diploma-park-logo \{[^}]*top: ([\d.]+)%/)[1];
    assert.ok(Number(top) + Number(height) < Number(logo), 'a long class line stays above the logo');
    for (const table of [buildRosterCsv([child]), buildRosterPrintSheet([child], { quoteNumber: 'GRAD-2026-001' })]) {
        assert.match(table, /Дівчинка/);
        assert.match(table, /Чернетка/);
        assert.doesNotMatch(table, /girl|manual|draft/);
    }
});

// A buyer's separate copy (services/separateCopy.js): nothing of the first company on diplomas and offers.
it('a separate copy prints its own sign and contacts, the first company keeps its own', async t => {
    const card = require('../services/companyCard');
    const { setSeparateCopy } = require('../services/separateCopy');
    const { graduationBusinessPresentation } = require('../routes/graduation').__test;
    const PNG = `data:image/png;base64,${require('fs').readFileSync(require('path').join(__dirname, '../images/brand/genix-chat-192.png')).toString('base64')}`;
    const rows = new Map();
    const db = { query: async (sql, params) => {
        if (/^SELECT key, value/.test(sql)) return { rows: params[0].filter(key => rows.has(key)).map(key => ({ key, value: rows.get(key) })) };
        for (let i = 0; i < params.length; i += 2) rows.set(params[i], params[i + 1]);
        return { rows: [] };
    } };
    t.after(async () => { setSeparateCopy(false); rows.clear(); await card.loadCompanyCard(db); });
    const child = normalizeChildInput({ fullName: 'Вигадана Дитина', gender: 'neutral' });
    const html = () => buildDiplomaDocument([child], null, {});
    const images = async () => (await buildDiplomaPdfBuffer([child], null, {})).toString('latin1').match(/\/Subtype \/Image/g).length;

    await card.loadCompanyCard(db);
    assert.match(html(), /<img class="diploma-park-logo" src="\/images\/park-logo\.png" alt="Парк Закревського періоду">/);
    assert.equal(graduationBusinessPresentation('event_genix').catalogFooterContact, 'Київ, вул. Закревського 61/2 · 0800 75 35 53');
    const withParkSign = await images();

    setSeparateCopy(true);
    await card.saveCompanyCard(db, { name: 'Парк <Джунглі>', address: '', phone: '', website: '', email: '', clarityId: '' });
    assert.doesNotMatch(html(), /<img class="diploma-park-logo"|Закревськ/);
    assert.ok(await images() < withParkSign, 'no sign at all without an own one');
    assert.deepEqual(graduationBusinessPresentation('event_genix').coverContactLines, ['Парк <Джунглі>']);

    await card.saveCompanyCard(db, { name: 'Парк <Джунглі>', address: 'вул. Прикладна 1', phone: '000 111', website: '', email: '', clarityId: '', logo: PNG });
    assert.ok(html().includes(`src="${PNG}" alt="Парк &lt;Джунглі&gt;"`));
    assert.ok(await images() >= withParkSign - 1);
    const offer = graduationBusinessPresentation('event_genix');
    assert.equal(offer.catalogFooterContact, 'вул. Прикладна 1 · 000 111');
    assert.deepEqual(offer.coverContactLines, ['📞 000 111', '📍 вул. Прикладна 1']);
    assert.doesNotMatch(JSON.stringify(offer), /Закревськ|zakrevsk|344-37/);
});
