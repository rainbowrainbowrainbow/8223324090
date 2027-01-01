const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { companyCard, companyLogoBytes, companyTexts } = require('./companyCard');
const { isSeparateCopy } = require('./separateCopy');

const VALID_GENDERS = new Set(['boy', 'girl', 'neutral', 'unspecified']);
const VALID_GENDER_SOURCES = new Set(['manual', 'suggested', 'imported', 'unknown']);
const VALID_DIPLOMA_STATUSES = new Set(['draft', 'generated', 'printed', 'exported']);
const VALID_DIPLOMA_WORDING_MODES = new Set(['standard', 'institution_graduate']);
const ROOT_DIR = path.resolve(__dirname, '..');
const PDF_FONT_PATH = path.join(ROOT_DIR, 'assets', 'fonts', 'Nunito.ttf');
const PDF_FONT_BOLD_PATH = path.join(ROOT_DIR, 'assets', 'fonts', 'Nunito-Bold.ttf');
const PDF_FONT_BLACK_PATH = path.join(ROOT_DIR, 'assets', 'fonts', 'Nunito-Black.ttf');
const PDF_SERIF_PATH = path.join(ROOT_DIR, 'assets', 'fonts', 'NotoSerif-Regular.ttf');
const PDF_SERIF_BOLD_PATH = path.join(ROOT_DIR, 'assets', 'fonts', 'NotoSerif-Bold.ttf');
const PDF_SERIF_BLACK_PATH = path.join(ROOT_DIR, 'assets', 'fonts', 'NotoSerif-Black.ttf');
const A4_PORTRAIT = { width: 595.28, height: 841.89 };

const DEFAULT_DIPLOMA_TEMPLATE = {
    code: 'classic-graduation-2026',
    name: 'Комікс-диплом випускника',
    titleText: 'ДИПЛОМ ВИПУСКНИКА',
    subtitleText: 'за успішне завершення навчання,\nстаранність, допитливість\nта яскраві досягнення',
    footerText: '',
    principalName: '',
    principalRole: '',
    palette: {
        paper: '#dfff1f',
        ink: '#1554ff',
        muted: '#2c76ff',
        gold: '#fff200',
        goldSoft: '#f2ff58',
        accent: '#ff3b14'
    },
    layout: {
        format: 'a4-portrait',
        backgroundImageUrl: '/images/graduation/diploma-comic-template.png',
        sealLogoUrl: '/images/park-logo.png',
        officialFooter: '',
        style: 'comic-template-overlay'
    },
    artworkImageUrl: null
};

const COMMON_GIRL_NAMES = new Set([
    'анна', 'аня', 'анастасія', 'настя', 'софія', 'софія', 'марія', 'маша', 'вікторія', 'віка',
    'поліна', 'олена', 'аліна', 'аріна', 'дарина', 'діана', 'катерина', 'каріна', 'єва', 'вероніка',
    'валерія', 'варвара', 'злата', 'юлія', 'яна', 'ксенія', 'мія', 'мілана', 'соломія', 'емілія',
    'аліса', 'ангеліна', 'дарʼя', 'дарія', 'евеліна', 'єлизавета', 'зоряна', 'іванна', 'інна', 'ірина', 'камілла', 'кіра',
    'леся', 'лілія', 'любов', 'людмила', 'маргарита', 'марʼяна', 'меланія', 'мирослава', 'надія', 'наталія', 'оксана',
    'олександра', 'ольга', 'світлана', 'стефанія', 'тетяна', 'уляна', 'христина', 'ярина', 'ярослава'
]);

const COMMON_BOY_NAMES = new Set([
    'артем', 'максим', 'олександр', 'саша', 'данило', 'дмитро', 'матвій', 'михайло', 'богдан',
    'іван', 'кіріл', 'кирил', 'лев', 'марко', 'тимофій', 'тимур', 'єгор', 'захар', 'роман',
    'денис', 'андрій', 'назар', 'павло', 'владислав', 'ілья', 'микита', 'олексій', 'ярослав',
    'антон', 'арсен', 'арсеній', 'артур', 'вадим', 'василь', 'віктор', 'віталій', 'володимир', 'гліб', 'григорій', 'давид',
    'євген', 'ілля', 'ігор', 'кирило', 'костянтин', 'лука', 'макар', 'микола', 'мирон', 'олег', 'остап', 'петро', 'платон',
    'руслан', 'сава', 'святослав', 'сергій', 'станіслав', 'степан', 'тарас', 'юрій', 'яків'
]);

const WISH_POOLS = {
    girl: [
        'Нехай кожен новий день відкриває для тебе цікаві ідеї, добрих друзів і сміливі мрії.',
        'Бажаємо тобі впевнено йти вперед, берегти свою усмішку і завжди вірити у власні сили.',
        'Нехай у новій школярській пригоді буде багато радості, відкриттів і красивих перемог.',
        'Бажаємо тобі сяяти знаннями, добротою і талантом у кожній справі, за яку берешся.',
        'Нехай поруч завжди будуть люди, які підтримують, надихають і радіють твоїм успіхам.',
        'Бажаємо легких стартів, великих мрій і серця, яке сміливо обирає добро.',
        'Нехай твої плани ростуть разом із тобою, а кожна перемога додає впевненості.',
        'Бажаємо тобі творчості, натхнення і щасливих моментів, які хочеться пам’ятати.'
    ],
    boy: [
        'Нехай кожен новий крок приносить тобі цікаві відкриття, друзів і чесні перемоги.',
        'Бажаємо тобі сміливо ставити цілі, вірити у себе і знаходити рішення навіть у складних задачах.',
        'Нехай попереду буде багато пригод, знань і моментів, якими можна пишатися.',
        'Бажаємо сили характеру, допитливості і радості від кожного нового досягнення.',
        'Нехай твої мрії стають планами, а плани - впевненими діями.',
        'Бажаємо тобі добрих друзів, ясних думок і сміливості пробувати нове.',
        'Нехай навчання буде цікавим, перемоги - заслуженими, а настрій - світлим.',
        'Бажаємо рости сильним, уважним і відкритим до великих можливостей.'
    ],
    neutral: [
        'Нехай попереду буде багато відкриттів, добрих людей і щасливих приводів усміхатися.',
        'Бажаємо впевненості, цікавості і радості від кожного нового кроку.',
        'Нехай цей випускний стане красивим стартом для наступних перемог і мрій.',
        'Бажаємо легкого навчання, щирих друзів і натхнення на добрі справи.',
        'Нехай кожен день додає знань, сміливості і світлих спогадів.',
        'Бажаємо бачити можливості, не боятися нового і пишатися своїми досягненнями.',
        'Нехай поруч завжди буде підтримка, а попереду - цікава дорога.',
        'Бажаємо радості, здоров’я, дружби і красивих мрій, які поступово здійснюються.'
    ]
};

function escHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function parseJsonField(value, fallback) {
    if (!value) return fallback;
    if (typeof value === 'object') return value;
    try {
        return JSON.parse(value);
    } catch (_) {
        return fallback;
    }
}

function toCamelTemplate(row) {
    if (!row) return { ...DEFAULT_DIPLOMA_TEMPLATE };
    return {
        id: row.id,
        code: row.code,
        name: row.name,
        isDefault: row.is_default,
        titleText: row.title_text,
        subtitleText: row.subtitle_text,
        footerText: row.footer_text,
        principalName: row.principal_name,
        principalRole: row.principal_role,
        palette: parseJsonField(row.palette_json, DEFAULT_DIPLOMA_TEMPLATE.palette),
        layout: parseJsonField(row.layout_json, DEFAULT_DIPLOMA_TEMPLATE.layout),
        artworkImageUrl: row.artwork_image_url,
        isActive: row.is_active,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

/** Text as the database can keep it: some copied files carry zero characters. */
const plainText = value => String(value ?? '').replace(/\u0000/g, '').trim();

function splitName(fullName) {
    const clean = plainText(fullName).replace(/\s+/g, ' ');
    const parts = clean.split(' ').filter(Boolean);
    return {
        fullName: clean,
        firstName: parts[0] || '',
        lastName: parts.length > 1 ? parts[parts.length - 1] : ''
    };
}

const GENDER_WORDS = new Map(Object.entries({
    boy: ['boy', 'male', 'm', 'м', 'х', 'хл', 'хлоп', 'хлопчик', 'хлопець', 'ч', 'чол', 'чоловік', 'чоловіча', 'мальчик'],
    girl: ['girl', 'female', 'f', 'ж', 'д', 'дів', 'дівч', 'дівчинка', 'дівчина', 'жін', 'жінка', 'жіноча', 'девочка'],
    neutral: ['neutral', 'н', 'нейтрально'],
    unspecified: ['unspecified', 'unknown', '', '-', '–', '—', 'не вказано']
}).flatMap(([gender, words]) => words.map(word => [word, gender])));

const knownGender = value => GENDER_WORDS.get(String(value || '').trim().toLowerCase().replace(/\.$/, ''));

function normalizeGender(value) {
    return knownGender(value) || 'unspecified';
}

/** Lists put the surname first as often as last, so a known first name counts in any place. */
function suggestGenderFromName(name) {
    const words = splitName(name).fullName.toLowerCase().replace(/['’`]/g, 'ʼ').split(' ');
    const [first] = words;
    if (!first) return { gender: 'neutral', source: 'unknown', confidence: 'low' };
    const girl = words.some(word => COMMON_GIRL_NAMES.has(word) || /(івна|ївна)$/.test(word));
    const boy = words.some(word => COMMON_BOY_NAMES.has(word) || /(ович|йович)$/.test(word));
    if (girl !== boy) return { gender: girl ? 'girl' : 'boy', source: 'suggested', confidence: 'high' };
    if (first.endsWith('а') || first.endsWith('я')) return { gender: 'girl', source: 'suggested', confidence: 'low' };
    if (first.endsWith('о') || first.endsWith('р') || first.endsWith('н') || first.endsWith('й')) {
        return { gender: 'boy', source: 'suggested', confidence: 'low' };
    }
    return { gender: 'neutral', source: 'unknown', confidence: 'low' };
}

function normalizeChildInput(input = {}, { importMode = false } = {}) {
    const names = splitName(input.fullName || input.full_name || input.name);
    if (!names.fullName) {
        const err = new Error('fullName is required');
        err.statusCode = 400;
        throw err;
    }

    const providedGender = normalizeGender(input.gender);
    let gender = providedGender;
    let genderSource = input.genderSource || input.gender_source;
    let genderConfidence = input.genderConfidence || input.gender_confidence || null;
    if (!genderSource || !VALID_GENDER_SOURCES.has(String(genderSource))) {
        if (providedGender && providedGender !== 'unspecified') {
            genderSource = importMode ? 'imported' : 'manual';
        } else {
            const suggestion = suggestGenderFromName(names.fullName);
            gender = suggestion.gender;
            genderSource = suggestion.source;
            genderConfidence = suggestion.confidence;
        }
    }

    const customWish = plainText(input.customWish ?? input.custom_wish);
    const autoWish = plainText(input.autoWish ?? input.auto_wish);
    const finalWish = customWish || plainText(input.finalWish ?? input.final_wish) || autoWish;

    return {
        fullName: names.fullName,
        firstName: plainText(input.firstName || input.first_name || names.firstName),
        lastName: plainText(input.lastName || input.last_name || names.lastName),
        gender,
        genderSource,
        genderConfidence,
        classLabel: plainText(input.classLabel || input.class_label),
        customWish,
        autoWish,
        finalWish,
        diplomaTitleOverride: plainText(input.diplomaTitleOverride || input.diploma_title_override),
        diplomaStatus: VALID_DIPLOMA_STATUSES.has(input.diplomaStatus || input.diploma_status)
            ? (input.diplomaStatus || input.diploma_status)
            : 'draft'
    };
}

/** What fits into its place on the A4 page and stays readable. */
const CHILD_LIMITS = Object.freeze({ fullName: 120, classLabel: 80, customWish: 300 });

/** Everything that stops a child from being saved, as pairs of field and explanation. */
function childInputIssues(input = {}) {
    const text = (...keys) => String(keys.map(key => input[key]).find(Boolean) ?? '').replace(/\s+/g, ' ').trim();
    const fullName = text('fullName', 'full_name', 'name');
    const issues = [];
    if (!fullName) issues.push(['fullName', 'Немає ПІБ дитини.']);
    else if (/\d/.test(fullName) || !/\p{L}/u.test(fullName)) issues.push(['fullName', `У ПІБ «${fullName.slice(0, 40)}» є цифри. Клас має бути в окремому полі.`]);
    else if (fullName.length > CHILD_LIMITS.fullName) issues.push(['fullName', `ПІБ довше за ${CHILD_LIMITS.fullName} символів.`]);
    if (text('classLabel', 'class_label').length > CHILD_LIMITS.classLabel) issues.push(['classLabel', `Клас довший за ${CHILD_LIMITS.classLabel} символів.`]);
    if (text('customWish', 'custom_wish').length > CHILD_LIMITS.customWish) issues.push(['customWish', `Побажання довше за ${CHILD_LIMITS.customWish} символів.`]);
    return issues;
}

const LATIN_TWINS = { a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', i: 'і', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у' };

/** The same person written in another way: letter case, spaces, apostrophe, hyphen, Latin twins, surname first. */
function childNameKey(name) {
    return String(name || '').normalize('NFKC').toLocaleLowerCase('uk-UA')
        .replace(/[a-z]/g, letter => LATIN_TWINS[letter] || letter)
        .replace(/['’‘ʼ`´′]/g, '')
        .split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(' ');
}

/** Names that stand in the list more than once: a hint to look, never a decision about who is who. */
function repeatedChildNames(children = []) {
    const groups = Map.groupBy(children, child => childNameKey(child.fullName));
    return [...groups.values()].filter(group => group.length > 1).map(group => ({ fullName: group[0].fullName, count: group.length }));
}

/** The number of a quote or a stock name is a label for the staff: it is never printed for a child. */
function printableLabel(value) {
    const text = String(value ?? '').trim();
    return /^(GRAD-\d{4}-\d+|Graduation (\d+|list))$/i.test(text) ? '' : text;
}

function mapChildRow(row) {
    return {
        id: row.id,
        graduationQuoteId: row.graduation_quote_id,
        bookingId: row.booking_id,
        fullName: row.full_name,
        firstName: row.first_name,
        lastName: row.last_name,
        gender: row.gender,
        genderSource: row.gender_source,
        genderConfidence: row.gender_confidence,
        classLabel: printableLabel(row.class_label) || null,
        customWish: row.custom_wish,
        autoWish: row.auto_wish,
        finalWish: row.final_wish,
        diplomaTitleOverride: row.diploma_title_override,
        diplomaStatus: row.diploma_status,
        childPackId: row.child_pack_id,
        sourceMode: row.source_mode || 'manual',
        sortOrder: row.sort_order,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

function hashIndex(seed, length) {
    if (!length) return 0;
    const hash = crypto.createHash('sha1').update(String(seed || '')).digest();
    return hash[0] % length;
}

const wishPool = child => WISH_POOLS[child.gender === 'girl' || child.gender === 'boy' ? child.gender : 'neutral'];

/** An automatic wish stays with the child while it suits the gender: a correction of the list does not reshuffle the class. */
function keepsAutoWish(child) {
    return Boolean(child.autoWish) && wishPool(child).includes(child.autoWish);
}

function pickWish(child, used = new Set(), index = 0) {
    const gender = child.gender === 'girl' || child.gender === 'boy' ? child.gender : 'neutral';
    const pool = wishPool(child);
    const start = hashIndex(`${child.fullName}:${child.id || index}:${gender}`, pool.length);
    for (let offset = 0; offset < pool.length; offset += 1) {
        const wish = pool[(start + offset + index) % pool.length];
        if (!used.has(wish)) {
            used.add(wish);
            return wish;
        }
    }
    return pool[start];
}

const ROSTER_MAX_ROWS = 300;
const ROSTER_COLUMNS = ['fullName', 'gender', 'classLabel', 'customWish'];
const ROSTER_HEADINGS = [
    ['fullName', /^(п\.? ?і\.? ?б\.?|учень|учениця|учні|дитина|діти|прізвище.+ім.?я.*|ім.?я.+прізвище.*)$/i],
    ['namePart', /^(прізвище|ім.?я|по батькові)$/i],
    ['gender', /^стать$/i],
    ['classLabel', /^(клас|група|клас ?\/ ?група)$/i],
    ['customWish', /^(власне )?побажання$/i]
];

/** The cells of one line: columns copied from a spreadsheet come with tabs, typed lists with semicolons. */
function rosterCells(line) {
    return line.split(line.includes('\t') ? '\t' : ';').map(cell => cell.trim().replace(/^"(.*)"$/, '$1').replace(/""/g, '"').trim());
}

/** The first line may name the columns; without a column for the name it is an ordinary line. */
function rosterHeading(cells) {
    const columns = cells.map(cell => ROSTER_HEADINGS.find(([, words]) => words.test(cell))?.[0] || null);
    return columns.some(column => column === 'fullName' || column === 'namePart') ? columns : null;
}

/** Every filled line of a pasted list with its number and everything that has to be corrected. Nothing is dropped silently. */
function parseRosterImport(text) {
    const lines = String(text ?? '').normalize('NFC').replace(/[\u0000\u200B-\u200D\uFEFF\u00AD]/g, '').split(/\r\n|\r|\n/)
        .map((content, index) => ({ line: index + 1, cells: rosterCells(content) }))
        .filter(({ cells }) => cells.some(Boolean));
    const heading = lines.length ? rosterHeading(lines[0].cells) : null;
    return lines.slice(heading ? 1 : 0).map(({ line, cells }) => {
        // «1;Марія…»: a column with the number of the line.
        if (!heading && cells.length > 1 && /^№? ?\d{1,3}[.)]?$/.test(cells[0])) cells = cells.slice(1);
        const columns = heading || ROSTER_COLUMNS;
        const joined = (key, separator = ' ') => cells.filter((_, index) => (columns[index] || (heading ? null : 'customWish')) === key)
            .filter(Boolean).join(separator);
        const input = {
            fullName: (joined('fullName') || joined('namePart')).replace(/^([-–—•*]|\d{1,3}[.)]?)\s+(?=\p{L})|^\d{1,3}[.)](?=\p{L})/u, ''),
            gender: joined('gender'),
            classLabel: joined('classLabel'),
            customWish: joined('customWish', '; ')
        };
        const issues = childInputIssues(input).map(([, problem]) => problem);
        if (!knownGender(input.gender)) issues.push(`Стать «${input.gender.slice(0, 40)}» не розпізнано: напишіть «дівчинка», «хлопчик» або залиште порожньо.`);
        // A line without a name still shows what else stands in it.
        return { ...normalizeChildInput({ ...input, fullName: input.fullName || '?' }, { importMode: true }), fullName: input.fullName.replace(/\s+/g, ' ').trim(), line, issues };
    });
}

/** Marks the lines whose name is already in the list or stands above. What to do with them is decided by a person. */
function markRosterMatches(rows, children = []) {
    const listed = new Map(children.map(child => [childNameKey(child.fullName), child]).reverse());
    const above = new Map();
    return rows.map(row => {
        const key = childNameKey(row.fullName);
        const child = listed.get(key);
        const repeatOf = above.get(key) ?? null;
        if (repeatOf === null) above.set(key, row.line);
        return { ...row, match: child ? { id: child.id, fullName: child.fullName, classLabel: child.classLabel || null } : null, repeatOf };
    });
}

function normalizeDiplomaWordingMode(value) {
    return VALID_DIPLOMA_WORDING_MODES.has(value) ? value : 'standard';
}

function resolveQuotePack(quote = {}) {
    return quote.childPack || quote.child_pack || {};
}

function resolveDiplomaContextText(quote = {}, child = {}) {
    const pack = resolveQuotePack(quote);
    const candidates = [
        child.classLabel,
        child.class_label,
        quote.diplomaContextText,
        quote.diploma_context_text,
        pack.diplomaContextText,
        pack.diploma_context_text,
        pack.institutionLabel,
        pack.institution_label,
        pack.classLabel,
        pack.class_label,
        pack.groupLabel,
        pack.group_label,
        pack.name
    ];
    return candidates.map(printableLabel).find(Boolean) || '';
}

function resolveDiplomaWordingMode(quote = {}) {
    const pack = resolveQuotePack(quote);
    return normalizeDiplomaWordingMode(
        quote.diplomaWordingMode
        || quote.diploma_wording_mode
        || quote.wordingMode
        || quote.wording_mode
        || pack.wordingMode
        || pack.wording_mode
    );
}

function resolveDiplomaDescription(template = DEFAULT_DIPLOMA_TEMPLATE, quote = {}) {
    template = template || DEFAULT_DIPLOMA_TEMPLATE;
    if (resolveDiplomaWordingMode(quote) === 'institution_graduate') {
        return 'за успішне завершення навчання\nта горде звання випускника закладу';
    }
    return template.subtitleText || DEFAULT_DIPLOMA_TEMPLATE.subtitleText;
}

// A4 coordinates are fractions of the printed page. Keep text clear of the top illustration.
const DIPLOMA_BANDS = {
    title: { y: 0.2, width: 0.49, maxHeight: 0.045 },
    name: { y: 0.308, width: 0.684, maxHeight: 0.133 },
    description: { y: 0.456, width: 0.664, maxHeight: 0.12 },
    wish: { y: 0.59, width: 0.674, maxHeight: 0.11 },
    // Between the two drawings and above the logo.
    school: { y: 0.7665, width: 0.46, maxHeight: 0.06 }
};

function diplomaYear(quote) {
    const value = quote?.eventDate ?? quote?.event_date;
    if (!value || !(typeof value === 'string' || value instanceof Date)) return '';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    return new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Europe/Kyiv' }).format(date);
}

function diplomaBandsCss() {
    return Object.entries(DIPLOMA_BANDS).map(([key, box]) =>
        '.diploma-page .diploma-' + key + ' { left:' + (50 - box.width * 50) + '%; top:' + (box.y * 100)
        + '%; width:' + (box.width * 100) + '%; max-height:' + (box.maxHeight * 100) + '% !important; height:' + (box.maxHeight * 100) + '%; margin:0; }'
    ).join('\n');
}

// A buyer's separate copy prints the sign of its own company card, or none, instead of the first company's.
function usesOwnSign(layout) {
    return isSeparateCopy() && (layout.sealLogoUrl || DEFAULT_DIPLOMA_TEMPLATE.layout.sealLogoUrl) === DEFAULT_DIPLOMA_TEMPLATE.layout.sealLogoUrl;
}

function diplomaSignHtml(layout) {
    if (!usesOwnSign(layout)) {
        const url = layout.sealLogoUrl || DEFAULT_DIPLOMA_TEMPLATE.layout.sealLogoUrl;
        const alt = isSeparateCopy() ? companyTexts().name : 'Парк Закревського періоду';
        return `<img class="diploma-park-logo" src="${escHtml(url)}" alt="${escHtml(alt)}">`;
    }
    if (!companyLogoBytes()) return '';
    return `<img class="diploma-park-logo" style="border-radius:0" src="${escHtml(companyCard().logoData)}" alt="${escHtml(companyTexts().name)}">`;
}

function buildDiplomaPage(child, template = DEFAULT_DIPLOMA_TEMPLATE, quote = {}) {
    template = template || DEFAULT_DIPLOMA_TEMPLATE;
    const palette = { ...DEFAULT_DIPLOMA_TEMPLATE.palette, ...(template.palette || {}) };
    const layout = { ...DEFAULT_DIPLOMA_TEMPLATE.layout, ...(template.layout || {}) };
    const title = child.diplomaTitleOverride || template.titleText || DEFAULT_DIPLOMA_TEMPLATE.titleText;
    const wish = child.customWish || child.finalWish || child.autoWish || pickWish(child);
    const description = resolveDiplomaDescription(template, quote);
    const diplomaContextText = resolveDiplomaContextText(quote, child);
    const classLine = diplomaContextText ? `<div class="diploma-text diploma-school">${escHtml(diplomaContextText)}</div>` : '';
    const displayName = escHtml(child.fullName);
    const nameLength = String(child.fullName || '').length;
    const nameClass = nameLength > 44 ? ' is-very-long' : (nameLength > 30 ? ' is-long' : '');
    const descriptionLength = String(description || '').replace(/\s+/g, ' ').trim().length;
    const wishLength = String(wish || '').replace(/\s+/g, ' ').trim().length;
    const descriptionClass = descriptionLength > 170 ? ' is-very-long' : (descriptionLength > 115 ? ' is-long' : '');
    const wishClass = wishLength > 155 ? ' is-very-long' : (wishLength > 105 ? ' is-long' : '');
    const densityClass = descriptionLength + wishLength > 280 ? ' is-copy-dense' : '';
    const backgroundImageUrl = layout.backgroundImageUrl || DEFAULT_DIPLOMA_TEMPLATE.layout.backgroundImageUrl;
    const issueDate = diplomaYear(quote);
    const signature = String(template.principalRole || '').trim();
    return `
<section class="diploma-page${densityClass}" style="--paper:${palette.paper};--ink:${palette.ink};--muted:${palette.muted};--gold:${palette.gold};--gold-soft:${palette.goldSoft};--accent:${palette.accent};">
    <img class="diploma-template-bg" src="${escHtml(backgroundImageUrl)}" alt="" aria-hidden="true">
    <div class="diploma-content">
        <h1 class="diploma-text diploma-title">${escHtml(title)}</h1>
        <div class="diploma-text diploma-awarded">Нагороджується</div>
        <div class="diploma-text diploma-name${nameClass}">${displayName}</div>
        <div class="diploma-text diploma-description${descriptionClass}">${escHtml(description)}</div>
        <div class="diploma-text diploma-wish${wishClass}">${escHtml(wish)}</div>
        <div class="diploma-text diploma-date">${escHtml(issueDate)}</div>
        ${signature ? `<div class="diploma-text diploma-signature">${escHtml(signature)}</div>` : ''}
        ${classLine}
        ${diplomaSignHtml(layout)}
    </div>
</section>`;
}

function buildDiplomaDocument(children, template, quote = {}, { autoPrint = false, title = 'Дипломи випускників' } = {}) {
    const childList = Array.isArray(children) ? children : [];
    const pages = childList.map((child) => buildDiplomaPage(child, template, quote)).join('\n');
    return `<!DOCTYPE html>
<html lang="uk">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escHtml(title)}</title>
<style>
@font-face { font-family: "DiplomaSerif"; src: url("/assets/fonts/NotoSerif-Regular.ttf") format("truetype"); font-weight: 400; font-style: normal; font-display: swap; }
@font-face { font-family: "DiplomaSerif"; src: url("/assets/fonts/NotoSerif-Bold.ttf") format("truetype"); font-weight: 700; font-style: normal; font-display: swap; }
@font-face { font-family: "DiplomaSerif"; src: url("/assets/fonts/NotoSerif-Black.ttf") format("truetype"); font-weight: 900; font-style: normal; font-display: swap; }
@font-face { font-family: "DiplomaSans"; src: url("/assets/fonts/Nunito.ttf") format("truetype"); font-weight: 500; font-style: normal; font-display: swap; }
@font-face { font-family: "DiplomaSans"; src: url("/assets/fonts/Nunito-Bold.ttf") format("truetype"); font-weight: 700; font-style: normal; font-display: swap; }
@font-face { font-family: "DiplomaSans"; src: url("/assets/fonts/Nunito-Black.ttf") format("truetype"); font-weight: 900; font-style: normal; font-display: swap; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #b7f000; color: #123b8f; font-family: "DiplomaSans", "Nunito", system-ui, sans-serif; }
.diploma-toolbar { position: sticky; top: 0; z-index: 20; display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 12px 18px; background: #15120d; color: #fff; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
.diploma-toolbar strong { font-size: 15px; }
.diploma-toolbar button { border: 0; border-radius: 10px; padding: 10px 14px; background: #b8860b; color: #fff; font-weight: 800; cursor: pointer; }
.diploma-page { width: 210mm; height: 297mm; margin: 14px auto; position: relative; overflow: hidden; background: var(--paper); color: var(--ink); page-break-after: always; break-after: page; box-shadow: 0 22px 70px rgba(21,84,255,0.24); -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.diploma-template-bg { position: absolute; inset: 0; z-index: 1; width: 100%; height: 100%; object-fit: fill; pointer-events: none; user-select: none; }
.diploma-content { position: relative; z-index: 2; width: 100%; height: 100%; }
.diploma-text { position: absolute; text-align: center; overflow: hidden; white-space: pre-line; overflow-wrap: break-word; text-wrap: balance; text-rendering: geometricPrecision; -webkit-font-smoothing: antialiased; font-synthesis: none; }
.diploma-title { left: 13%; top: 16.8%; width: 74%; color: #174a97; font-family: "DiplomaSerif", Georgia, serif; font-size: 43px; line-height: 1.02; font-weight: 900; letter-spacing: .018em; text-transform: uppercase; white-space: nowrap; max-height: 62px; }
.diploma-awarded { left: 18.26%; top: 25.2%; width: 63.48%; color: #b94618; font-family: "DiplomaSerif", Georgia, serif; font-size: 28px; line-height: 1.14; font-weight: 700; letter-spacing: .01em; max-height: 50px; }
.diploma-name { left: 15.82%; top: 30.4%; width: 68.36%; color: #143f84; font-family: "DiplomaSerif", Georgia, serif; font-size: 52px; line-height: 1.04; font-weight: 900; letter-spacing: .005em; max-height: 126px; }
.diploma-name.is-long { font-size: 43px; line-height: 1.03; }
.diploma-name.is-very-long { font-size: 36px; line-height: 1.02; }
.diploma-description { left: 16.8%; top: 42.2%; width: 66.4%; color: #285da9; font-family: "DiplomaSerif", Georgia, serif; font-size: 27px; line-height: 1.18; font-weight: 700; max-height: 142px; }
.diploma-description.is-long { font-size: 24px; line-height: 1.15; max-height: 148px; }
.diploma-description.is-very-long { font-size: 21px; line-height: 1.12; max-height: 154px; }
.diploma-wish { left: 16.31%; top: 58.2%; width: 67.38%; color: #c64818; font-family: "DiplomaSans", "Nunito", system-ui, sans-serif; font-size: 27px; line-height: 1.22; font-weight: 900; max-height: 118px; }
.diploma-wish.is-long { font-size: 24px; line-height: 1.17; max-height: 128px; }
.diploma-wish.is-very-long { font-size: 21px; line-height: 1.14; max-height: 140px; }
.diploma-page.is-copy-dense .diploma-description { font-size: 21px; line-height: 1.12; max-height: 154px; }
.diploma-page.is-copy-dense .diploma-wish { top: 58.6%; font-size: 20px; line-height: 1.13; max-height: 140px; }
.diploma-date { left: 15.63%; top: 71.6%; width: 27.34%; color: #214f9a; font-family: "DiplomaSerif", Georgia, serif; font-size: 24px; line-height: 1.08; font-weight: 900; max-height: 44px; }
.diploma-signature { left: 55.66%; top: 70.31%; width: 29.3%; color: #214f9a; font-family: "DiplomaSerif", Georgia, serif; font-size: 22px; line-height: 1.12; font-weight: 700; max-height: 62px; }
.diploma-school { left: 19.72%; top: 76.65%; width: 60.55%; color: #214f9a; font-family: "DiplomaSans", "Nunito", system-ui, sans-serif; font-size: 25px; line-height: 1.16; font-weight: 900; max-height: 74px; }
.diploma-park-logo { position: absolute; z-index: 3; left: 44.1%; top: 83.1%; width: 11.8%; height: auto; max-height: 10%; object-fit: contain; border-radius: 50%; }
@page { size: 210mm 297mm; margin: 0mm; }
@media print {
    * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    html, body { width: 210mm !important; min-width: 210mm !important; height: 297mm !important; min-height: 297mm !important; margin: 0 !important; padding: 0 !important; background: #fff !important; overflow: visible !important; }
    .diploma-toolbar { display: none !important; }
    .diploma-page { width: 210mm !important; height: 297mm !important; margin: 0 !important; border: 0 !important; box-shadow: none !important; page-break-after: always; break-after: page; }
    .diploma-page:last-of-type { page-break-after: auto; break-after: auto; }
}
@media screen and (max-width: 900px) {
    .diploma-toolbar { position: static; flex-direction: column; align-items: stretch; }
    .diploma-page { width: min(100vw - 20px, 210mm); height: auto; aspect-ratio: 210 / 297; }
    .diploma-title { font-size: clamp(27px, 5.4vw, 43px); }
    .diploma-awarded { font-size: clamp(18px, 3.8vw, 28px); }
    .diploma-name { font-size: clamp(27px, 6.4vw, 52px); }
    .diploma-name.is-long { font-size: clamp(22px, 5.1vw, 43px); }
    .diploma-name.is-very-long { font-size: clamp(18px, 4.3vw, 36px); }
    .diploma-description, .diploma-wish { font-size: clamp(16px, 3.6vw, 27px); }
    .diploma-description.is-long { font-size: clamp(15px, 3.2vw, 24px); }
    .diploma-description.is-very-long, .diploma-page.is-copy-dense .diploma-description { font-size: clamp(14px, 2.8vw, 21px); }
    .diploma-wish.is-long { font-size: clamp(15px, 3.2vw, 24px); }
    .diploma-wish.is-very-long, .diploma-page.is-copy-dense .diploma-wish { font-size: clamp(14px, 2.8vw, 21px); }
    .diploma-date, .diploma-school, .diploma-signature { font-size: clamp(14px, 3.1vw, 25px); }
}
${diplomaBandsCss()}
.diploma-page { container-type: inline-size; }
.diploma-page .diploma-title { font-size: 3.5cqw; }
.diploma-page .diploma-awarded { font-size: 3.4cqw; }
.diploma-page .diploma-name { font-size: 6.2cqw; }
.diploma-page .diploma-name.is-long { font-size: 4.5cqw; }
.diploma-page .diploma-name.is-very-long { font-size: 3.5cqw; }
.diploma-page .diploma-description, .diploma-page .diploma-wish { font-size: 3cqw; }
.diploma-page .diploma-date, .diploma-page .diploma-school, .diploma-page .diploma-signature { font-size: 2.8cqw; }
</style>
</head>
<body>
<div class="diploma-toolbar">
    <div><strong>${escHtml(title)}</strong><div>${countText(childList.length, ['диплом', 'дипломи', 'дипломів'])}, А4 · книжкова орієнтація</div></div>
    <button type="button" onclick="window.print()">Друк / зберегти PDF</button>
</div>
${pages || '<div class="diploma-toolbar"><strong>Немає дітей у списку дипломів</strong></div>'}
<script>
function fitDiplomaText() {
    for (const el of document.querySelectorAll('.diploma-title,.diploma-name,.diploma-description,.diploma-wish,.diploma-school')) {
        el.style.removeProperty('font-size');
        let size = parseFloat(getComputedStyle(el).fontSize);
        while (size > 5 && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)) {
            size -= 0.5;
            el.style.fontSize = size + 'px';
        }
    }
}
window.addEventListener('resize', fitDiplomaText);
window.addEventListener('beforeprint', fitDiplomaText);
window.addEventListener('afterprint', fitDiplomaText);
document.fonts.ready.then(() => { fitDiplomaText(); ${autoPrint ? 'window.print();' : ''} });
</script>
</body>
</html>`;
}

function localPublicAssetPath(assetUrl) {
    const clean = String(assetUrl || '').split('?')[0].trim();
    if (!clean || /^https?:\/\//i.test(clean) || !clean.startsWith('/')) return null;
    return path.join(ROOT_DIR, clean.replace(/^\/+/, ''));
}

function pdfText(value) {
    return String(value ?? '').replace(/\s+\n/g, '\n').replace(/\n\s+/g, '\n').trim();
}

function pdfFontSize(doc, text, width, maxHeight, startSize, minSize, lineGap = 0, characterSpacing = 0) {
    let size = startSize;
    while (size > minSize) {
        doc.fontSize(size);
        const height = doc.heightOfString(text, { width, align: 'center', lineGap, characterSpacing });
        if (height <= maxHeight) break;
        size -= 1;
    }
    return Math.max(size, minSize);
}

function pdfSingleLineFontSize(doc, text, width, startSize, minSize, characterSpacing = 0) {
    let size = startSize;
    while (size > minSize) {
        doc.fontSize(size);
        const measuredWidth = doc.widthOfString(text, { characterSpacing });
        if (measuredWidth <= width) break;
        size -= 1;
    }
    return Math.max(size, minSize);
}

function pdfTextWeightOffsets(weight) {
    void weight;
    return [[0, 0]];
}

function drawPdfText(doc, text, {
    x = 0.5,
    y,
    width = 0.65,
    size,
    minSize,
    maxHeight,
    color,
    font = 'Nunito',
    lineGap = 0,
    shadowColor = null,
    shadowOffset = 0,
    strokeColor = null,
    strokeWidth = 0,
    weight = 'regular',
    characterSpacing = 0,
    singleLine = false
}) {
    const content = pdfText(text);
    if (!content) return;

    const blockWidth = A4_PORTRAIT.width * width;
    const blockX = (A4_PORTRAIT.width * x) - (blockWidth / 2);
    const blockY = A4_PORTRAIT.height * y;
    const maxBlockHeight = A4_PORTRAIT.height * maxHeight;
    doc.font(font);
    const finalSize = singleLine
        ? pdfSingleLineFontSize(doc, content, blockWidth, size, minSize, characterSpacing)
        : pdfFontSize(doc, content, blockWidth, maxBlockHeight, size, minSize, lineGap, characterSpacing);
    doc.fontSize(finalSize);
    const textOptions = {
        width: blockWidth,
        align: 'center',
        lineGap,
        characterSpacing,
        lineBreak: !singleLine
    };

    doc.save();
    if (shadowColor && shadowOffset) {
        doc.fillColor(shadowColor).text(content, blockX, blockY + shadowOffset, textOptions);
    }

    if (strokeColor && strokeWidth) {
        doc.lineWidth(strokeWidth)
            .strokeColor(strokeColor)
            .fillColor(color)
            .text(content, blockX, blockY, {
                ...textOptions,
                fill: true,
                stroke: true
            });
    }

    for (const [offsetX, offsetY] of pdfTextWeightOffsets(weight)) {
        doc.fillColor(color).text(content, blockX + offsetX, blockY + offsetY, textOptions);
    }
    doc.restore();
}

function drawDiplomaPdfPage(doc, child, template = DEFAULT_DIPLOMA_TEMPLATE, quote = {}) {
    template = template || DEFAULT_DIPLOMA_TEMPLATE;
    const palette = { ...DEFAULT_DIPLOMA_TEMPLATE.palette, ...(template.palette || {}) };
    const layout = { ...DEFAULT_DIPLOMA_TEMPLATE.layout, ...(template.layout || {}) };
    const title = child.diplomaTitleOverride || template.titleText || DEFAULT_DIPLOMA_TEMPLATE.titleText;
    const wish = child.customWish || child.finalWish || child.autoWish || pickWish(child);
    const description = resolveDiplomaDescription(template, quote);
    const diplomaContextText = resolveDiplomaContextText(quote, child);
    const issueYear = diplomaYear(quote);
    const backgroundPath = localPublicAssetPath(layout.backgroundImageUrl || DEFAULT_DIPLOMA_TEMPLATE.layout.backgroundImageUrl);
    const logoPath = localPublicAssetPath(layout.sealLogoUrl || DEFAULT_DIPLOMA_TEMPLATE.layout.sealLogoUrl);
    const descriptionLength = pdfText(description).replace(/\s+/g, ' ').length;
    const wishLength = pdfText(wish).replace(/\s+/g, ' ').length;
    const denseCopy = descriptionLength + wishLength > 280;

    if (backgroundPath && fs.existsSync(backgroundPath)) {
        doc.image(backgroundPath, 0, 0, { width: A4_PORTRAIT.width, height: A4_PORTRAIT.height });
    } else {
        doc.rect(0, 0, A4_PORTRAIT.width, A4_PORTRAIT.height).fill(palette.paper || '#dfff1f');
    }

    drawPdfText(doc, title, {
        ...DIPLOMA_BANDS.title,
        size: 32,
        minSize: 9,
        font: 'DiplomaSerifBlack',
        color: '#174a97',
        characterSpacing: 0.25,
        singleLine: true
    });
    drawPdfText(doc, 'Нагороджується', {
        y: 0.252,
        width: 0.63,
        size: 22,
        minSize: 18,
        maxHeight: 0.06,
        font: 'DiplomaSerifBold',
        color: '#b94618',
        characterSpacing: 0.15
    });
    drawPdfText(doc, child.fullName, {
        ...DIPLOMA_BANDS.name,
        size: 39,
        minSize: 9,
        font: 'DiplomaSerifBlack',
        color: '#143f84',
        lineGap: 0,
        characterSpacing: 0.05
    });
    drawPdfText(doc, description, {
        ...DIPLOMA_BANDS.description,
        size: descriptionLength > 170 || denseCopy ? 17 : (descriptionLength > 115 ? 19 : 21),
        minSize: 9,
        font: 'DiplomaSerifBold',
        color: '#285da9',
        lineGap: 0.6
    });
    drawPdfText(doc, wish, {
        ...DIPLOMA_BANDS.wish,
        size: wishLength > 155 || denseCopy ? 16 : (wishLength > 105 ? 18 : 21),
        minSize: 9,
        font: 'NunitoBold',
        color: '#c64818',
        lineGap: 0.8
    });
    drawPdfText(doc, issueYear, {
        x: 0.293,
        y: 0.716,
        width: 0.273,
        size: 18,
        minSize: 15,
        maxHeight: 0.06,
        font: 'DiplomaSerifBlack',
        color: '#214f9a',
        characterSpacing: 0.2
    });

    if (diplomaContextText) {
        drawPdfText(doc, diplomaContextText, {
            ...DIPLOMA_BANDS.school,
            size: 19,
            minSize: 8,
            font: 'NunitoBlack',
            color: '#214f9a',
            lineGap: 0.4
        });
    }

    if (usesOwnSign(layout)) {
        const size = A4_PORTRAIT.width * 0.118;
        const sign = companyLogoBytes();
        if (sign) {
            try {
                doc.image(sign, (A4_PORTRAIT.width - size) / 2, A4_PORTRAIT.height * 0.831, { fit: [size, size], align: 'center', valign: 'center' });
            } catch { /* A broken picture must not stop the diplomas. */ }
        }
    } else if (logoPath && fs.existsSync(logoPath)) {
        const logoWidth = A4_PORTRAIT.width * 0.118;
        doc.image(logoPath, (A4_PORTRAIT.width - logoWidth) / 2, A4_PORTRAIT.height * 0.831, {
            width: logoWidth,
            height: logoWidth
        });
    }
}

function buildDiplomaPdfBuffer(children, template, quote = {}) {
    const childList = Array.isArray(children) ? children : [];
    if (!childList.length) {
        const err = new Error('No diploma children found');
        err.statusCode = 400;
        throw err;
    }

    const PDFDocument = require('pdfkit');

    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({
            autoFirstPage: false,
            size: 'A4',
            margin: 0,
            info: {
                Title: `Graduation diplomas ${quote.quote_number || quote.quoteNumber || ''}`.trim(),
                Creator: 'Event Genix CRM'
            }
        });
        const chunks = [];
        doc.on('data', chunk => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);

        const registerPdfFont = (name, candidates) => {
            const fontPath = candidates.find(candidate => candidate && fs.existsSync(candidate));
            if (fontPath) doc.registerFont(name, fontPath);
        };
        registerPdfFont('Nunito', [PDF_FONT_PATH, PDF_SERIF_PATH]);
        registerPdfFont('NunitoBold', [PDF_FONT_BOLD_PATH, PDF_FONT_PATH, PDF_SERIF_BOLD_PATH]);
        registerPdfFont('NunitoBlack', [PDF_FONT_BLACK_PATH, PDF_FONT_BOLD_PATH, PDF_FONT_PATH, PDF_SERIF_BLACK_PATH]);
        registerPdfFont('DiplomaSerif', [PDF_SERIF_PATH, PDF_FONT_PATH]);
        registerPdfFont('DiplomaSerifBold', [PDF_SERIF_BOLD_PATH, PDF_SERIF_PATH, PDF_FONT_BOLD_PATH, PDF_FONT_PATH]);
        registerPdfFont('DiplomaSerifBlack', [PDF_SERIF_BLACK_PATH, PDF_SERIF_BOLD_PATH, PDF_SERIF_PATH, PDF_FONT_BLACK_PATH, PDF_FONT_PATH]);

        for (const child of childList) {
            doc.addPage({ size: 'A4', margin: 0 });
            drawDiplomaPdfPage(doc, child, template, quote);
        }
        doc.end();
    });
}

const GENDER_LABELS = { girl: 'Дівчинка', boy: 'Хлопчик', neutral: 'Нейтрально', unspecified: 'Не вказано' };
const GENDER_SOURCE_LABELS = { manual: 'Вручну', imported: 'Зі списку', suggested: 'Підказка', unknown: 'Перевірити' };
const DIPLOMA_STATUS_LABELS = { draft: 'Чернетка', generated: 'Готовий', exported: 'Збережено в PDF', printed: 'Надруковано' };

/** The children as people read them: words instead of codes, the class that the diploma really shows. */
function rosterTable(children, quote = {}) {
    return (children || []).map(child => ({
        id: child.id,
        fullName: child.fullName,
        firstName: child.firstName || '',
        lastName: child.lastName || '',
        gender: GENDER_LABELS[child.gender] || GENDER_LABELS.unspecified,
        genderSource: GENDER_SOURCE_LABELS[child.genderSource] || GENDER_SOURCE_LABELS.unknown,
        classLabel: resolveDiplomaContextText(quote, child),
        customWish: child.customWish || '',
        autoWish: child.autoWish || '',
        finalWish: child.customWish || child.finalWish || child.autoWish || '',
        diplomaStatus: DIPLOMA_STATUS_LABELS[child.diplomaStatus] || DIPLOMA_STATUS_LABELS.draft
    }));
}

function countText(count, [one, few, many]) {
    const tail = count % 100 > 10 && count % 100 < 20 ? 0 : count % 10;
    return `${count} ${tail === 1 ? one : tail > 1 && tail < 5 ? few : many}`;
}

function buildRosterPrintSheet(children, quote = {}, { autoPrint = false } = {}) {
    const rows = rosterTable(children, quote).map((child, idx) => `
        <tr>
            <td>${idx + 1}</td>
            <td>${escHtml(child.fullName)}</td>
            <td>${escHtml(child.gender)}</td>
            <td>${escHtml(child.genderSource)}</td>
            <td>${escHtml(child.classLabel)}</td>
            <td>${escHtml(child.finalWish)}</td>
            <td>${escHtml(child.diplomaStatus)}</td>
        </tr>`).join('');
    return `<!DOCTYPE html>
<html lang="uk">
<head>
<meta charset="UTF-8">
<title>Список дітей на дипломи</title>
<style>
body { margin: 0; padding: 24px; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #111827; background: #f8fafc; }
.toolbar { display:flex; justify-content:space-between; align-items:center; gap:12px; margin-bottom:18px; }
button { border:0; border-radius:10px; padding:10px 14px; background:#0f766e; color:#fff; font-weight:800; cursor:pointer; }
h1 { margin: 0; font-size: 24px; }
.meta { color:#64748b; font-size:13px; margin-top:4px; }
table { width:100%; border-collapse:collapse; background:#fff; border:1px solid #cbd5e1; }
th, td { border:1px solid #cbd5e1; padding:8px 10px; text-align:left; vertical-align:top; font-size:12px; }
th { background:#e2e8f0; font-size:11px; text-transform:uppercase; letter-spacing:.04em; }
td:nth-child(6) { max-width: 340px; }
@media print { body { background:#fff; padding:10mm; } .toolbar button { display:none; } }
</style>
</head>
<body>
<div class="toolbar">
    <div>
        <h1>Список дітей на дипломи</h1>
        <div class="meta">${escHtml(quote.quote_number || quote.quoteNumber || '')} · ${countText((children || []).length, ['дитина', 'дитини', 'дітей'])}</div>
    </div>
    <button type="button" onclick="window.print()">Друк</button>
</div>
<table>
    <thead><tr><th>#</th><th>ПІБ</th><th>Стать</th><th>Джерело</th><th>Клас / група</th><th>Побажання</th><th>Статус</th></tr></thead>
    <tbody>${rows}</tbody>
</table>
${autoPrint ? '<script>setTimeout(function(){ window.print(); }, 350);</script>' : ''}
</body>
</html>`;
}

function csvEscape(value) {
    const raw = String(value ?? '');
    // CSV quotes only delimit a cell. Prefix risky text before escaping delimiters.
    const str = /^[\s\u0000-\u001f]*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(raw) ? "'" + raw : raw;
    return `"${str.replace(/"/g, '""')}"`;
}

const ROSTER_EXPORT_COLUMNS = Object.freeze([
    { header: 'ID', key: 'id', width: 8 },
    { header: 'ПІБ', key: 'fullName', width: 28 },
    { header: 'Ім’я', key: 'firstName', width: 16 },
    { header: 'Прізвище', key: 'lastName', width: 18 },
    { header: 'Стать', key: 'gender', width: 12 },
    { header: 'Джерело статі', key: 'genderSource', width: 16 },
    { header: 'Клас / група', key: 'classLabel', width: 14 },
    { header: 'Власне побажання', key: 'customWish', width: 34 },
    { header: 'Автопобажання', key: 'autoWish', width: 34 },
    { header: 'Фінальне побажання', key: 'finalWish', width: 42 },
    { header: 'Статус', key: 'diplomaStatus', width: 18 }
]);

function buildRosterCsv(children, quote = {}) {
    const rows = [ROSTER_EXPORT_COLUMNS.map(column => column.header),
        ...rosterTable(children, quote).map(child => ROSTER_EXPORT_COLUMNS.map(column => child[column.key]))];
    return '\uFEFF' + rows.map(cells => cells.map(csvEscape).join(';')).join('\n');
}

module.exports = {
    DEFAULT_DIPLOMA_TEMPLATE,
    WISH_POOLS,
    toCamelTemplate,
    suggestGenderFromName,
    normalizeChildInput,
    CHILD_LIMITS,
    childInputIssues,
    childNameKey,
    repeatedChildNames,
    mapChildRow,
    printableLabel,
    keepsAutoWish,
    pickWish,
    ROSTER_MAX_ROWS,
    parseRosterImport,
    markRosterMatches,
    normalizeDiplomaWordingMode,
    resolveDiplomaContextText,
    resolveDiplomaDescription,
    buildDiplomaDocument,
    buildDiplomaPdfBuffer,
    countText,
    rosterTable,
    ROSTER_EXPORT_COLUMNS,
    buildRosterPrintSheet,
    buildRosterCsv
};
