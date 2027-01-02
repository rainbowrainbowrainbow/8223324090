/**
 * customers-page.js — CRM customer management page.
 *
 * LLM HINT: Frontend for /customers page.
 * Shows the customer list (search and filters kept in the URL), repeat sales,
 * NPS reviews, children data review, duplicates and birthday greetings.
 * API: GET /api/customers, GET /api/customers/repeat-sales, GET /api/customers/stats,
 *      GET /api/customers/nps-stats, POST /api/customers/bulk-message (dry run),
 *      GET /api/customers/export, POST/PUT/DELETE /api/customers/:id.
 * State is in CrmState object.
 */

// ==========================================
// STATE
// ==========================================

const CUSTOMER_CREATE_ACTION_PARAM = 'action';
const CUSTOMER_CREATE_ORIGIN_PARAM = 'origin';
const CUSTOMER_CREATE_HANDOFF_PARAM = 'handoff';

let activeCustomerCreateHandoffRequest = null;
const CrmState = {
    customers: [],
    tags: [],
    predefinedTags: [],
    editingTags: [],
    editingChildren: [],
    childrenReview: null,
    childrenReviewEditor: null,
    repeatSales: null,
    repeatSalesSegment: 'lapsed',
    repeatPage: 1,
    repeatSort: '',
    stats: null,
    businessContext: 'event_genix',
    page: 1,
    pages: 1,
    total: 0,
    editingId: null,
    activeTab: 'list',
    filters: {
        search: '',
        source: '',
        sortBy: 'updated_at',
        dateFrom: '',
        dateTo: '',
        tag: '',
        birthdayMonth: '',
        archived: '',
        minVisits: null,
        maxVisits: null
    }
};

function defaultCustomerFilters() {
    return {
        search: '',
        source: '',
        sortBy: 'updated_at',
        dateFrom: '',
        dateTo: '',
        tag: '',
        birthdayMonth: '',
        archived: '',
        minVisits: null,
        maxVisits: null
    };
}

const SOURCE_LABELS = {
    telegram:       'Telegram',
    facebook:       'Facebook',
    instagram:      'Instagram',
    viber:          'Viber',
    tiktok:         'TikTok',
    turbo:          'Turbo',
    bnderoga:       'Бендерога',
    google:         'Google',
    recommendation: 'За рекомендацією',
    repeat:         'Повторне звернення',
    maysternya_site:'Сайт Майстерні',
    maysternya_bot: 'Бот Майстерні',
    manual:         'Ручне внесення',
    lead:           'Лід',
    import:         'Імпорт',
    other:          'Інше',
    unknown:        'Не вказано'
};

const SOURCE_ALIASES = {
    unknown: ['', 'unknown', 'null', 'undefined', 'не вказано', 'невідомо', 'невідоме джерело'],
    telegram: ['telegram', 'tg', 'телеграм'],
    facebook: ['facebook', 'fb', 'фейсбук'],
    instagram: ['instagram', 'insta', 'ig', 'інстаграм'],
    viber: ['viber', 'вайбер'],
    tiktok: ['tiktok', 'tik tok', 'тік ток', 'тікток'],
    turbo: ['turbo', 'турбо'],
    bnderoga: ['bnderoga', 'bnd', 'бендерога'],
    google: ['google', 'гугл'],
    recommendation: ['recommendation', 'recommend', 'referral', 'рекомендація', 'за рекомендацією', 'рекомендовано'],
    repeat: ['repeat', 'returning', 'повторний', 'повторне звернення', 'повторне', 'постійний'],
    maysternya_site: ['maysternya_site', 'maysternya site', 'сайт майстерні', 'майстерня сайт'],
    maysternya_bot: ['maysternya_bot', 'maysternya bot', 'бот майстерні', 'майстерня бот'],
    manual: ['manual', 'operator', 'ручний', 'ручне внесення', 'вручну'],
    lead: ['lead', 'лід', 'з ліда'],
    import: ['import', 'імпорт', 'vcard', 'vcf'],
    other: ['other', 'інше', 'інший', 'інше джерело']
};
let customersRequestController = null;
let customersRequestSeq = 0;

const CUSTOMER_CHILD_DIETARY_TAGS = Object.freeze([
    Object.freeze({ tag: 'nuts', label: 'Горіхи' }),
    Object.freeze({ tag: 'peanuts', label: 'Арахіс' }),
    Object.freeze({ tag: 'lactose', label: 'Лактоза' }),
    Object.freeze({ tag: 'dairy', label: 'Молочне' }),
    Object.freeze({ tag: 'gluten', label: 'Глютен' }),
    Object.freeze({ tag: 'eggs', label: 'Яйця' }),
    Object.freeze({ tag: 'sugar', label: 'Цукор' }),
    Object.freeze({ tag: 'other', label: 'Інше' })
]);

const CUSTOMER_CHILD_DIETARY_TAG_LABELS = Object.freeze(
    CUSTOMER_CHILD_DIETARY_TAGS.reduce((acc, item) => {
        acc[item.tag] = item.label;
        return acc;
    }, {})
);

const SOURCE_BY_ALIAS = Object.entries(SOURCE_ALIASES).reduce((map, [source, aliases]) => {
    aliases.forEach(alias => map.set(alias, source));
    return map;
}, new Map());

function normalizeCustomerSource(value) {
    const key = String(value ?? '').trim().toLowerCase();
    if (SOURCE_BY_ALIAS.has(key)) return SOURCE_BY_ALIAS.get(key);
    // Catalog keys such as site, phone, walk-in, booking, landing and universal (L-13).
    if (SOURCE_LABELS[key] || customerLeadDictionary()?.SOURCE_LABELS?.[key]) return key;
    return 'other';
}

// Labels come from the shared lead dictionary (L-13) when it is loaded.
function customerLeadDictionary() {
    return (typeof window !== 'undefined' && window.LeadDictionary) || null;
}

function getCustomerSourceLabel(value) {
    const key = normalizeCustomerSource(value);
    return customerLeadDictionary()?.SOURCE_LABELS?.[key] || SOURCE_LABELS[key] || SOURCE_LABELS.other;
}

function getCustomerSourceBadgeKey(value) {
    return normalizeCustomerSource(value) || 'unknown';
}

const REPEAT_SALES_SEGMENTS = Object.freeze({
    lapsed: Object.freeze({ label: 'Давно не були', hint: 'Останнє свято понад 6 місяців тому, нового бронювання немає' }),
    regular: Object.freeze({ label: 'Постійні', hint: 'Два й більше свят, останнє — за пів року' })
});

const BIRTHDAY_MONTH_TITLES = Object.freeze([
    'Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень',
    'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'
]);

const BIRTHDAY_TAG_COLOR = '#EC4899';
const BIRTHDAY_MONTH_NAMES = Object.freeze([
    'січня',
    'лютого',
    'березня',
    'квітня',
    'травня',
    'червня',
    'липня',
    'серпня',
    'вересня',
    'жовтня',
    'листопада',
    'грудня'
]);
const BIRTHDAY_SYSTEM_TAGS = Object.freeze([
    { tag: 'Іменинник', color: BIRTHDAY_TAG_COLOR, system: true, systemKey: 'birthday' },
    ...BIRTHDAY_MONTH_NAMES.map((monthName, index) => ({
        tag: `Іменинники ${monthName}`,
        color: BIRTHDAY_TAG_COLOR,
        system: true,
        systemKey: `birthday_month_${String(index + 1).padStart(2, '0')}`
    }))
]);

// ==========================================
// HELPERS
// ==========================================


function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function formatDate(d) {
    if (!d) return '—';
    const date = new Date(d);
    const dd = String(date.getDate()).padStart(2, '0');
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const yy = date.getFullYear();
    return `${dd}.${mm}.${yy}`;
}

function dateInputValue(value) {
    if (!value) return '';
    const text = String(value).trim();
    return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : '';
}

function customerKyivToday() {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date());
}

/** Only the original child may retain an unchanged future date. */
function rejectFutureChildBirthday(children, fieldPrefix, known = []) {
    const today = customerKyivToday();
    const index = children.findIndex((child, i) => {
        const control = document.getElementById(fieldPrefix + i);
        if (control) control.max = today;
        if (control?.validity?.badInput) return true;
        if (child.birthday <= today) return false;
        if (child.id) return children.filter(item => item.id === child.id).length !== 1
            || !known.some(saved => saved.id === child.id && saved.birthday === child.birthday);
        return !child.legacyBirthday || !known.some(saved => !saved.id && saved.name === child.name
            && saved.birthday === child.birthday);
    });
    children.forEach((_, i) => document.getElementById(fieldPrefix + i)?.toggleAttribute('aria-invalid', false));
    if (index < 0) return false;
    const field = document.getElementById(fieldPrefix + index);
    field?.setAttribute('aria-invalid', 'true');
    field?.focus();
    showNotification(field?.validity?.badInput ? 'Перевірте дату народження.' : 'Дата народження не може бути в майбутньому', 'error');
    return true;
}

function formatDateOnly(value) {
    const dateOnly = dateInputValue(value);
    if (!dateOnly) return '—';
    const [year, month, day] = dateOnly.split('-');
    return `${day}.${month}.${year}`;
}

function customerChildAgeDisplay(child = {}) {
    // The saved age is only a snapshot; with a birthday the age is always counted anew.
    const dateOnly = dateInputValue(child.birthday);
    if (!dateOnly) {
        return child.ageSnapshot !== '' && child.ageSnapshot !== null && child.ageSnapshot !== undefined
            ? `${escapeHtml(String(child.ageSnapshot))} р.`
            : '—';
    }
    const [year, month, day] = dateOnly.split('-').map(Number);
    const today = new Date();
    let age = today.getFullYear() - year;
    const birthdayPassed = (today.getMonth() + 1) > month || ((today.getMonth() + 1) === month && today.getDate() >= day);
    if (!birthdayPassed) age -= 1;
    return age >= 0 && age <= 120 ? `${age} р.` : '—';
}

// Whole hryvnias stay short, a sum with kopecks always shows both digits: 4 320 ₴, 90,90 ₴.
function formatMoney(amount) {
    const value = Number(amount) || 0;
    return value.toLocaleString('uk-UA', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 }) + ' ₴';
}

function formatDateTime(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return formatDate(value);
    return date.toLocaleString('uk-UA', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
    });
}

function customerBusinessContext() {
    return window.CrmBusinessContext?.normalize?.(CrmState.businessContext) || CrmState.businessContext || 'event_genix';
}


function currentCustomerUser() {
    return typeof AppState !== 'undefined' ? AppState.currentUser : null;
}

// AC-22/AC-26: registry rights, same as routes/customers.js.
function customerCapability(user, capability, type = 'action') {
    if (!user) return false;
    if (typeof resolveCapability === 'function') return resolveCapability(user, capability, { type }).allowed === true;
    if (type === 'page') return typeof canAccessPage === 'function' && canAccessPage(capability) === true;
    return typeof canAccess === 'function' && canAccess(capability) === true;
}

function canCreateCustomer(user = currentCustomerUser()) {
    return customerCapability(user, '/customers', 'page');
}

function canManageCustomerActions(user = currentCustomerUser()) {
    return customerCapability(user, 'customers.manage');
}

function canViewCustomerRevenue() {
    return typeof canAccess === 'function' && canAccess('view_revenue');
}

function canExportCustomerData(includeRevenue = false) {
    if (typeof canAccess !== 'function' || !canAccess('export_data')) return false;
    return !includeRevenue || canViewCustomerRevenue();
}

function guardCustomerExport(includeRevenue = false) {
    if (canExportCustomerData(includeRevenue)) return true;
    showNotification('Недостатньо прав для експорту даних клієнтів', 'error');
    return false;
}

function customerApiUrl(url) {
    return window.CrmBusinessContext?.apiUrl
        ? window.CrmBusinessContext.apiUrl(url, customerBusinessContext())
        : url;
}

function customerPayload(payload = {}) {
    return window.CrmBusinessContext?.payload
        ? window.CrmBusinessContext.payload(payload, customerBusinessContext())
        : { ...(payload || {}), businessContext: customerBusinessContext() };
}

function normalizeCustomerChildDietaryTag(value) {
    const text = String(value?.tag ?? value?.key ?? value?.id ?? value?.value ?? value ?? '')
        .trim()
        .toLowerCase()
        .replace(/^#+/, '')
        .replace(/[\s./]+/g, '_')
        .replace(/[^a-z0-9_:-]/g, '')
        .replace(/_+/g, '_')
        .replace(/^[_:-]+|[_:-]+$/g, '')
        .slice(0, 40);
    return /^[a-z0-9][a-z0-9_:-]{0,39}$/.test(text) ? text : '';
}

function normalizeCustomerChildDietaryTags(value) {
    const raw = Array.isArray(value)
        ? value
        : String(value || '').split(/[,;\n|]+/);
    const tags = [];
    raw.forEach(item => {
        const tag = normalizeCustomerChildDietaryTag(item);
        if (tag && !tags.includes(tag)) tags.push(tag);
    });
    return tags.slice(0, 20);
}

function customerChildDietaryTagLabel(tag) {
    const key = normalizeCustomerChildDietaryTag(tag);
    return CUSTOMER_CHILD_DIETARY_TAG_LABELS[key] || key;
}

function customerChildHasEditData(child = {}) {
    const ageSnapshot = child.ageSnapshot ?? child.age_snapshot ?? '';
    const dietaryTags = child.dietaryTags ?? child.dietary_tags;
    const dietaryNote = child.dietaryNote ?? child.dietary_note;
    return Boolean(
        child.name
        || child.birthday
        || ageSnapshot !== ''
        || child.note
        || (Array.isArray(dietaryTags) && dietaryTags.length)
        || dietaryNote
    );
}

function normalizeCustomerChildForEdit(child = {}) {
    const ageSnapshot = child.ageSnapshot ?? child.age_snapshot ?? child.age ?? child.childAge ?? child.child_age ?? '';
    return {
        ...(Number(child.id) > 0 ? { id: Number(child.id) } : {}),
        ...(child.legacyBirthday ? { legacyBirthday: true } : {}),
        name: String(child.name ?? child.childName ?? child.child_name ?? '').trim(),
        birthday: dateInputValue(child.birthday ?? child.birthDate ?? child.birth_date ?? child.childBirthday ?? child.child_birthday),
        ageSnapshot: ageSnapshot === null || ageSnapshot === undefined ? '' : String(ageSnapshot).trim(),
        note: String(child.note ?? child.notes ?? '').trim(),
        dietaryTags: normalizeCustomerChildDietaryTags(child.dietaryTags ?? child.dietary_tags ?? child.allergyTags ?? child.allergy_tags ?? child.allergens),
        dietaryNote: String(child.dietaryNote ?? child.dietary_note ?? child.dietaryNotes ?? child.dietary_notes ?? child.foodNote ?? child.food_note ?? child.allergyNote ?? child.allergy_note ?? '').trim()
    };
}

function customerChildrenForEdit(customer = {}) {
    const canonical = Array.isArray(customer?.children)
        ? customer.children.map(normalizeCustomerChildForEdit).filter(customerChildHasEditData)
        : [];
    if (canonical.length) return canonical;
    const legacy = normalizeCustomerChildForEdit({
        name: customer?.childName ?? customer?.child_name,
        birthday: customer?.childBirthday ?? customer?.child_birthday
    });
    return legacy.name || legacy.birthday ? [legacy] : [];
}

function serializedCustomerEditingChildren() {
    return (CrmState.editingChildren || [])
        .map(normalizeCustomerChildForEdit)
        .filter(customerChildHasEditData);
}

function customerChildrenStateSignature() {
    return JSON.stringify(serializedCustomerEditingChildren());
}

// NEW-DOB: a birthday saved in the future is a mistake somebody has to check; it is never corrected on its own.
function customerChildBirthdayNeedsReview(child = {}) {
    const birthday = dateInputValue(child.birthday);
    return Boolean(birthday) && birthday > new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date());
}

function renderCustomerChildrenValue(customer = {}) {
    const children = customerChildrenForEdit(customer);
    if (!children.length) return '<div class="customer-children-empty">Дітей не вказано</div>';
    const waiting = new Set((customer?.children || []).filter(child => child?.needsReview).map(child => Number(child.id)));
    return `<div class="customer-children-view" role="list">${children.map((child, index) => {
        const title = child.name || `#${index + 1}`;
        const dietaryTags = (child.dietaryTags || [])
            .map(tag => `<span class="customer-child-dietary-tag">${escapeHtml(customerChildDietaryTagLabel(tag))}</span>`)
            .join('');
        const dietaryNote = child.dietaryNote ? escapeHtml(child.dietaryNote) : '';
        return `<div class="customer-child-card" role="listitem">
            <div class="customer-child-card-head">
                <strong>${escapeHtml(title)}</strong>
                ${waiting.has(child.id) && !customerChildBirthdayNeedsReview(child) ? '<span class="customer-child-review">Потрібно уточнити</span>' : ''}
            </div>
            <dl class="customer-child-facts">
                <div>
                    <dt>ДН</dt>
                    <dd>${child.birthday ? formatDateOnly(child.birthday) : '—'}${customerChildBirthdayNeedsReview(child) ? '<span class="customer-child-review">Потрібно уточнити</span>' : ''}</dd>
                </div>
                <div>
                    <dt>Вік</dt>
                    <dd>${customerChildAgeDisplay(child)}</dd>
                </div>
                ${child.note ? `<div class="customer-child-note">
                    <dt>Нотатка</dt>
                    <dd>${escapeHtml(child.note)}</dd>
                </div>` : ''}
            </dl>
            ${(dietaryTags || dietaryNote) ? `
                <div class="customer-child-dietary">
                    <div class="customer-child-dietary-title">Харчування / алергії</div>
                    ${dietaryTags ? `<div class="customer-child-dietary-tags">${dietaryTags}</div>` : ''}
                    ${dietaryNote ? `<div class="customer-child-dietary-note">${dietaryNote}</div>` : ''}
                </div>
            ` : ''}
        </div>`;
    }).join('')}</div>`;
}

function renderCustomerChildrenSection(customer = {}) {
    return `<div class="detail-section customer-children-section">
        <h5>Діти</h5>
        ${renderCustomerChildrenValue(customer)}
    </div>`;
}

function setCustomerEditingChildren(children = []) {
    CrmState.editingChildren = (Array.isArray(children) ? children : [])
        .map(normalizeCustomerChildForEdit)
        .filter(customerChildHasEditData);
}

function updateCustomerEditingChild(index, field, value) {
    if (!Array.isArray(CrmState.editingChildren)) CrmState.editingChildren = [];
    if (!CrmState.editingChildren[index]) CrmState.editingChildren[index] = normalizeCustomerChildForEdit();
    CrmState.editingChildren[index] = normalizeCustomerChildForEdit({
        ...CrmState.editingChildren[index],
        [field]: value
    });
}

function toggleCustomerEditingChildDietaryTag(index, tag) {
    if (!Array.isArray(CrmState.editingChildren)) CrmState.editingChildren = [];
    if (!CrmState.editingChildren[index]) CrmState.editingChildren[index] = normalizeCustomerChildForEdit();
    const normalizedTag = normalizeCustomerChildDietaryTag(tag);
    if (!normalizedTag) return;
    const child = normalizeCustomerChildForEdit(CrmState.editingChildren[index]);
    const tags = child.dietaryTags.includes(normalizedTag)
        ? child.dietaryTags.filter(item => item !== normalizedTag)
        : [...child.dietaryTags, normalizedTag].slice(0, 20);
    CrmState.editingChildren[index] = normalizeCustomerChildForEdit({
        ...child,
        dietaryTags: tags
    });
}

function renderCustomerChildDietaryTagButtons(child = {}, index = 0) {
    const selected = new Set(normalizeCustomerChildDietaryTags(child.dietaryTags));
    return CUSTOMER_CHILD_DIETARY_TAGS.map(item => {
        const pressed = selected.has(item.tag);
        return `<button type="button"
            class="customer-child-dietary-toggle${pressed ? ' is-selected' : ''}"
            data-child-dietary-tag="${escapeHtml(item.tag)}"
            aria-pressed="${pressed ? 'true' : 'false'}">
            ${escapeHtml(item.label)}
        </button>`;
    }).join('');
}

function renderCustomerEditChildren() {
    const list = document.getElementById('editChildrenList');
    if (!list) return;
    const rows = CrmState.editingChildren || [];
    list.innerHTML = rows.length
        ? rows.map((child, index) => `
            <div class="customer-child-edit-row" data-child-index="${index}">
                <div class="customer-child-field">
                    <label class="customer-child-label" for="editChildName${index}">Ім'я</label>
                    <input type="text" id="editChildName${index}" class="customer-child-input" data-child-field="name" value="${escapeHtml(child.name)}" autocomplete="off">
                </div>
                <div class="customer-child-field">
                    <label class="customer-child-label" for="editChildBirthday${index}">ДН</label>
                    <input type="date" id="editChildBirthday${index}" class="customer-child-input" data-child-field="birthday" value="${escapeHtml(child.birthday)}" max="${customerKyivToday()}">
                </div>
                <div class="customer-child-field">
                    <label class="customer-child-label" for="editChildAge${index}">Вік</label>
                    <input type="number" id="editChildAge${index}" class="customer-child-input" data-child-field="ageSnapshot" value="${escapeHtml(child.ageSnapshot)}" min="0" max="120" inputmode="numeric">
                </div>
                <div class="customer-child-field">
                    <label class="customer-child-label" for="editChildNote${index}">Нотатка</label>
                    <input type="text" id="editChildNote${index}" class="customer-child-input" data-child-field="note" value="${escapeHtml(child.note)}" autocomplete="off">
                </div>
                <div class="customer-child-field customer-child-field--dietary-tags">
                    <span class="customer-child-label">Харчові теги</span>
                    <div class="customer-child-dietary-toggles" role="group" aria-label="Харчові теги дитини">${renderCustomerChildDietaryTagButtons(child, index)}</div>
                </div>
                <div class="customer-child-field customer-child-field--dietary-note">
                    <label class="customer-child-label" for="editChildDietaryNote${index}">Харчова примітка</label>
                    <input type="text" id="editChildDietaryNote${index}" class="customer-child-input" data-child-field="dietaryNote" value="${escapeHtml(child.dietaryNote)}" autocomplete="off">
                </div>
                <button type="button" class="customer-child-remove-btn" data-child-remove="${index}" aria-label="Прибрати дитину">×</button>
            </div>
        `).join('')
        : '<div class="customer-child-empty">Дітей ще не додано.</div>';
}

function bindCustomerEditChildrenTools() {
    if (bindCustomerEditChildrenTools.bound) return;
    bindCustomerEditChildrenTools.bound = true;
    document.getElementById('editAddChildBtn')?.addEventListener('click', () => {
        CrmState.editingChildren = [...(CrmState.editingChildren || []), normalizeCustomerChildForEdit()];
        renderCustomerEditChildren();
    });
    document.getElementById('editChildrenList')?.addEventListener('input', (event) => {
        const field = event.target?.dataset?.childField;
        const row = event.target?.closest?.('[data-child-index]');
        if (!field || !row) return;
        updateCustomerEditingChild(Number.parseInt(row.dataset.childIndex, 10), field, event.target.value);
    });
    document.getElementById('editChildrenList')?.addEventListener('click', (event) => {
        const tagButton = event.target.closest('[data-child-dietary-tag]');
        if (tagButton) {
            const row = tagButton.closest('[data-child-index]');
            if (!row) return;
            toggleCustomerEditingChildDietaryTag(Number.parseInt(row.dataset.childIndex, 10), tagButton.dataset.childDietaryTag);
            renderCustomerEditChildren();
            return;
        }
        const button = event.target.closest('[data-child-remove]');
        if (!button) return;
        const index = Number.parseInt(button.dataset.childRemove, 10);
        CrmState.editingChildren = (CrmState.editingChildren || []).filter((_, i) => i !== index);
        renderCustomerEditChildren();
    });
}

const CUSTOMER_CHILD_REVIEW_ISSUE_LABELS = Object.freeze({
    needs_review: 'Потрібно перевірити',
    suspected_age_in_name: 'Вік записаний в імені',
    birthday_rejected: 'Неправильна дата народження',
    birthday_future: 'Дата народження в майбутньому',
    birthday_missing: 'Немає дати народження',
    suspected_multi_child_text: 'Кілька дітей в одному полі',
    numeric_name: 'Імʼя з одних цифр'
});

const CUSTOMER_CHILD_REVIEW_SOURCE_LABELS = Object.freeze({
    legacy_customer_child: 'Зі старої картки',
    legacy_customer_fields: 'Зі старої картки',
    legacy_booking_extra_data: 'Зі старого бронювання',
    lead_celebrant: 'З ліда',
    manager_handoff: 'З бронювання',
    manual_review: 'Уточнено вручну',
    customer_api: 'Внесено вручну',
    manual: 'Внесено вручну'
});

function customerChildReviewIssueLabel(code) {
    return CUSTOMER_CHILD_REVIEW_ISSUE_LABELS[code] || 'Потрібно перевірити';
}

function customerChildReviewSourceText(source = {}) {
    const kind = CUSTOMER_CHILD_REVIEW_SOURCE_LABELS[source.sourceKind || source.source_kind] || 'Записано раніше';
    const text = String(source.originalText ?? source.name ?? '').trim();
    const birthday = dateInputValue(source.originalBirthday || source.birthday);
    return [
        `${kind}: ${text ? `«${text}»` : 'без імені'}`,
        birthday ? `дата народження ${formatDateOnly(birthday)}` : ''
    ].filter(Boolean).join(' · ');
}

function normalizeChildrenReviewEditorChildren(children = []) {
    return (Array.isArray(children) ? children : [])
        .map(normalizeCustomerChildForEdit)
        .filter(customerChildHasEditData);
}

function renderChildrenReviewEditorRows() {
    const rows = (Array.isArray(CrmState.childrenReviewEditor?.children) ? CrmState.childrenReviewEditor.children : [])
        .map(normalizeCustomerChildForEdit);
    CrmState.childrenReviewEditor.children = rows;
    if (!rows.length) {
        CrmState.childrenReviewEditor.children = [normalizeCustomerChildForEdit()];
    }
    return (CrmState.childrenReviewEditor.children || []).map((child, index) => {
        const id = field => `childrenReview-${field}-${index}`;
        return `
        <div class="customer-child-edit-row children-review-edit-row" data-review-child-index="${index}">
            <div class="customer-child-field">
                <label for="${id('name')}">Імʼя</label>
                <input type="text" id="${id('name')}" data-review-child-field="name" value="${escapeHtml(child.name)}" placeholder="Імʼя дитини">
            </div>
            <div class="customer-child-field">
                <label for="${id('birthday')}">Дата народження</label>
                <input type="date" id="${id('birthday')}" data-review-child-field="birthday" value="${escapeHtml(child.birthday)}" max="${customerKyivToday()}">
            </div>
            <div class="customer-child-field customer-child-field--age">
                <label for="${id('age')}">Вік</label>
                <input type="number" id="${id('age')}" min="0" max="120" data-review-child-field="ageSnapshot" value="${escapeHtml(child.ageSnapshot)}" placeholder="4">
            </div>
            <div class="customer-child-field customer-child-field--note">
                <label for="${id('note')}">Нотатка</label>
                <input type="text" id="${id('note')}" data-review-child-field="note" value="${escapeHtml(child.note)}" placeholder="за потреби">
            </div>
            <button type="button" class="customer-child-remove-btn" data-review-action="remove-child" data-review-child-remove="${index}" aria-label="Прибрати дитину ${index + 1}">×</button>
        </div>`;
    }).join('');
}

function renderChildrenReviewEditor() {
    const editor = CrmState.childrenReviewEditor;
    if (!editor) return '';
    return `<div class="children-review-editor" role="group" aria-label="Діти клієнта ${escapeHtml(editor.customerName || '')}">
        <p class="children-review-editor-hint">Кожна дитина — окремим рядком. Попередні записи лишаться в історії.</p>
        <div class="customer-children-list children-review-edit-list" aria-live="polite">
            ${renderChildrenReviewEditorRows()}
        </div>
        <div class="children-review-note-row">
            <label for="childrenReviewNote">Що виправлено</label>
            <input type="text" id="childrenReviewNote" value="${escapeHtml(editor.reviewNote || '')}" placeholder="за потреби">
        </div>
        <div class="children-review-actions">
            <button type="button" class="btn-page-secondary" data-review-action="add-child">+ Дитина</button>
            <button type="button" class="btn-page-secondary" data-review-action="cancel-editor">Скасувати</button>
            <button type="button" class="btn-page-primary" data-review-action="save-review"${editor.saving ? ' disabled' : ''}>Зберегти</button>
        </div>
    </div>`;
}

function renderChildrenReviewTab() {
    const el = document.getElementById('tabChildrenReview');
    if (!el) return;
    const data = CrmState.childrenReview;
    if (!data) {
        el.innerHTML = '<div class="crm-empty" role="status"><div class="empty-text">Завантаження…</div></div>';
        return;
    }
    const items = Array.isArray(data.items) ? data.items : [];
    const editingId = Number(CrmState.childrenReviewEditor?.customerId) || null;
    const rows = items.length ? items.map(item => {
        const issueBadges = (item.issueCodes || []).map(code =>
            `<span class="children-review-issue">${escapeHtml(customerChildReviewIssueLabel(code))}</span>`
        ).join('');
        const sourceLines = (item.sources || []).map(source =>
            `<li>${escapeHtml(customerChildReviewSourceText(source))}</li>`
        ).join('');
        const isEditing = editingId === Number(item.customerId);
        return `<tr class="children-review-row${isEditing ? ' is-editing' : ''}">
            <td data-label="Клієнт">
                <button type="button" class="link-btn children-review-name" data-review-action="open-customer" data-customer-id="${Number(item.customerId)}">${escapeHtml(item.name || 'Без імені')}</button>
            </td>
            <td data-label="Що не так">${issueBadges || '—'}</td>
            <td data-label="Що записано"><ul class="children-review-sources">${sourceLines}</ul></td>
            <td data-label="Дія">
                ${isEditing ? '' : `<button type="button" class="btn-page-secondary" data-review-action="edit-review" data-customer-id="${Number(item.customerId)}">Виправити</button>`}
            </td>
        </tr>${isEditing ? `<tr class="children-review-editor-row"><td colspan="4">${renderChildrenReviewEditor()}</td></tr>` : ''}`;
    }).join('') : `<tr><td colspan="4"><div class="crm-empty"><div class="empty-text">Усі дані дітей у порядку</div></div></td></tr>`;

    el.innerHTML = `
        <div class="children-review-panel">
            <div class="children-review-toolbar">
                <p role="status">Потребують уточнення: ${Number(data.total) > items.length ? `${Number(data.total)}, показано ${items.length}` : items.length}</p>
                <div class="children-review-actions">
                    <button type="button" class="btn-page-secondary" data-review-action="refresh">Оновити</button>
                    ${canExportCustomerData() ? '<button type="button" class="btn-page-secondary" data-review-action="export">Завантажити список</button>' : ''}
                </div>
            </div>
            <div class="crm-table-wrap children-review-table-wrap std-card">
                <table class="crm-table children-review-table std-table">
                    <thead><tr><th>Клієнт</th><th>Що не так</th><th>Що записано</th><th>Дія</th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
        </div>`;
}

async function loadChildrenReview(force = false) {
    const el = document.getElementById('tabChildrenReview');
    if (!el) return;
    if (CrmState.childrenReview && !force) {
        renderChildrenReviewTab();
        return;
    }
    el.innerHTML = '<div class="crm-empty" role="status"><div class="empty-text">Завантаження…</div></div>';
    const token = localStorage.getItem('pzp_token');
    const requestContext = customerBusinessContext();
    try {
        const res = await fetch(customerApiUrl('/api/customers/children-review?limit=200'), {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const data = await res.json().catch(() => ({}));
        if (requestContext !== customerBusinessContext()) return;
        if (!res.ok) throw new Error('Не вдалося завантажити дані дітей. Спробуйте ще раз.');
        CrmState.childrenReview = data;
        renderChildrenReviewTab();
    } catch (err) {
        if (requestContext !== customerBusinessContext()) return;
        el.innerHTML = `<div class="crm-empty error" role="alert"><div class="empty-text">Не вдалося завантажити дані дітей. Спробуйте ще раз.</div>
            <button type="button" class="btn-page-secondary" data-review-action="refresh">Повторити</button></div>`;
    }
}

function startChildrenReviewEditor(customerId) {
    const item = (CrmState.childrenReview?.items || []).find(row => Number(row.customerId) === Number(customerId));
    if (!item) return;
    const sources = item.sources || [];
    const seedChildren = sources.map(source => normalizeCustomerChildForEdit({
        id: source.id,
        name: source.name || source.originalText || '',
        birthday: source.birthday || '',
        ageSnapshot: source.ageSnapshot ?? '',
        note: source.note || '',
        dietaryTags: source.dietaryTags,
        dietaryNote: source.dietaryNote
    })).filter(customerChildHasEditData);
    CrmState.childrenReviewEditor = {
        customerId: item.customerId,
        customerName: item.name,
        sourceChildIds: item.sourceChildIds || [],
        sources,
        children: seedChildren.length ? seedChildren : [normalizeCustomerChildForEdit()],
        reviewNote: ''
    };
    renderChildrenReviewTab();
    const dateIssue = source => source.issueCodes?.some(code => code.startsWith('birthday_'));
    const index = sources.findIndex(dateIssue);
    const field = index >= 0 || dateIssue(item) ? 'birthday' : 'name';
    document.getElementById(`childrenReview-${field}-${Math.max(0, index)}`)?.focus();
}

function updateChildrenReviewEditorChild(index, field, value) {
    if (!CrmState.childrenReviewEditor) return;
    if (!Array.isArray(CrmState.childrenReviewEditor.children)) CrmState.childrenReviewEditor.children = [];
    if (!CrmState.childrenReviewEditor.children[index]) CrmState.childrenReviewEditor.children[index] = normalizeCustomerChildForEdit();
    CrmState.childrenReviewEditor.children[index] = normalizeCustomerChildForEdit({
        ...CrmState.childrenReviewEditor.children[index],
        [field]: value
    });
}

async function saveChildrenReviewEditor() {
    const editor = CrmState.childrenReviewEditor;
    if (!editor || editor.saving) return;
    if (!guardCustomerWrite('уточнювати дані дітей')) return;
    const children = normalizeChildrenReviewEditorChildren(editor.children);
    if (!children.length || children.some(child => !child.name)) {
        showNotification('Вкажіть імʼя кожної дитини', 'error');
        return;
    }
    if (children.some(child => /^[\d\s.,-]+$/.test(child.name))) {
        showNotification('Імʼя дитини не може складатися лише з цифр', 'error');
        return;
    }
    if (children.some(child => child.ageSnapshot !== '' && (!Number.isInteger(Number(child.ageSnapshot)) || Number(child.ageSnapshot) < 0 || Number(child.ageSnapshot) > 120))) {
        showNotification('Вік дитини має бути числом від 0 до 120', 'error');
        return;
    }
    if (rejectFutureChildBirthday(editor.children.map(normalizeCustomerChildForEdit), 'childrenReview-birthday-')) return;
    const token = localStorage.getItem('pzp_token');
    const saveButton = document.querySelector('[data-review-action="save-review"]');
    editor.saving = true;
    if (saveButton) saveButton.disabled = true;
    try {
        const res = await fetch(customerApiUrl(`/api/customers/children-review/${editor.customerId}/resolve`), {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(customerPayload({
                sourceChildIds: editor.sourceChildIds,
                reviewNote: document.getElementById('childrenReviewNote')?.value || editor.reviewNote || '',
                children: children.map(child => ({
                    id: child.id || null,
                    name: child.name,
                    birthday: child.birthday || null,
                    ageSnapshot: child.ageSnapshot === '' ? null : Number(child.ageSnapshot),
                    note: child.note || null,
                    dietaryTags: child.dietaryTags || [],
                    dietaryNote: child.dietaryNote || null
                }))
            }))
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Не вдалося зберегти. Спробуйте ще раз.');
        showNotification('Дані дітей збережено');
        CrmState.childrenReviewEditor = null;
        CrmState.childrenReview = null;
        await refreshData();
    } catch (err) {
        // Network failures carry browser text; server validation messages are already Ukrainian.
        showNotification(err instanceof TypeError ? 'Не вдалося зберегти. Перевірте звʼязок і спробуйте ще раз.' : (err.message || 'Не вдалося зберегти. Спробуйте ще раз.'), 'error');
    } finally {
        editor.saving = false;
        if (saveButton) saveButton.disabled = false;
    }
}

function exportChildrenReviewCsv() {
    if (!guardCustomerExport()) return;
    const token = localStorage.getItem('pzp_token');
    const touchWindow = typeof openTouchDownloadWindow === 'function'
        ? openTouchDownloadWindow('Уточнення даних дітей')
        : null;
    fetch(customerApiUrl('/api/customers/children-review?format=csv&limit=500'), {
        headers: { 'Authorization': `Bearer ${token}` }
    }).then(res => {
        if (!res.ok) throw new Error('Не вдалося завантажити список');
        return res.blob();
    }).then(blob => {
        const filename = `customer_children_review_${new Date().toISOString().slice(0, 10)}.csv`;
        if (typeof finishBlobDownload === 'function') {
            finishBlobDownload(blob, filename, { touchWindow, successMessage: 'Список підготовлено' });
        } else {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
        }
    }).catch(() => {
        if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
        showNotification('Не вдалося завантажити список. Спробуйте ще раз.', 'error');
    });
}

function bindChildrenReviewTools() {
    const el = document.getElementById('tabChildrenReview');
    if (!el || bindChildrenReviewTools.bound) return;
    bindChildrenReviewTools.bound = true;
    el.addEventListener('input', event => {
        if (event.target.id === 'childrenReviewNote' && CrmState.childrenReviewEditor) {
            CrmState.childrenReviewEditor.reviewNote = event.target.value;
            return;
        }
        const field = event.target?.dataset?.reviewChildField;
        const row = event.target?.closest?.('[data-review-child-index]');
        if (!field || !row) return;
        updateChildrenReviewEditorChild(Number.parseInt(row.dataset.reviewChildIndex, 10), field, event.target.value);
    });
    el.addEventListener('click', async event => {
        const button = event.target.closest('[data-review-action]');
        if (!button) return;
        const action = button.dataset.reviewAction;
        if (action === 'refresh') {
            CrmState.childrenReview = null;
            await loadChildrenReview(true);
        } else if (action === 'export') {
            exportChildrenReviewCsv();
        } else if (action === 'edit-review') {
            startChildrenReviewEditor(button.dataset.customerId);
        } else if (action === 'open-customer') {
            openCustomerCard(button.dataset.customerId);
        } else if (action === 'cancel-editor') {
            const customerId = Number(CrmState.childrenReviewEditor?.customerId);
            CrmState.childrenReviewEditor = null;
            renderChildrenReviewTab();
            el.querySelector(`[data-review-action="edit-review"][data-customer-id="${customerId}"]`)?.focus();
        } else if (action === 'add-child') {
            if (!CrmState.childrenReviewEditor) return;
            CrmState.childrenReviewEditor.children = [
                ...(CrmState.childrenReviewEditor.children || []),
                normalizeCustomerChildForEdit()
            ];
            renderChildrenReviewTab();
        } else if (action === 'remove-child') {
            if (!CrmState.childrenReviewEditor) return;
            const index = Number.parseInt(button.dataset.reviewChildRemove, 10);
            CrmState.childrenReviewEditor.children = (CrmState.childrenReviewEditor.children || []).filter((_, i) => i !== index);
            renderChildrenReviewTab();
        } else if (action === 'save-review') {
            await saveChildrenReviewEditor();
        }
    });
}

function customerBusinessScope() {
    return window.CrmBusinessContext?.scope?.() || { mode: 'single', activeContext: customerBusinessContext() };
}

function isMaysternyaCustomerContext() {
    const scope = customerBusinessScope();
    return scope.mode === 'single' && customerBusinessContext() === 'maysternya_doli';
}

function isCustomerBusinessReadOnly() {
    return Boolean(window.CrmBusinessContext?.isReadOnly?.(customerBusinessScope()));
}

function customerReadOnlyMessage(actionLabel = 'змінювати клієнтів') {
    return window.CrmBusinessContext?.readOnlyMessage?.(customerBusinessScope(), actionLabel)
        || 'Огляд кількох бізнесів працює тільки для перегляду. Оберіть один бізнес, щоб змінювати клієнтів.';
}

function guardCustomerWrite(actionLabel = 'змінювати клієнтів') {
    return window.CrmBusinessContext?.guardWrite
        ? window.CrmBusinessContext.guardWrite(actionLabel, customerBusinessScope())
        : !isCustomerBusinessReadOnly();
}

function applyCustomerReadOnlyControls(root = document) {
    if (!isCustomerBusinessReadOnly() || !root?.querySelectorAll) return;
    const message = customerReadOnlyMessage('редагувати клієнтів');
    const actionBox = root.querySelector('.entity-card-actions');
    if (actionBox && actionBox.children.length) {
        actionBox.innerHTML = '<span class="crm-business-readonly-chip">Тільки перегляд</span>';
    }
    root.querySelectorAll([
        '[onclick^="editCustomer"]',
        '[onclick^="confirmDeleteCustomer"]',
        '.customer-note-form textarea',
        '.customer-note-form button',
        '[onclick^="showAddTagDropdown"]',
        '.crm-tag-remove'
    ].join(',')).forEach(el => {
        el.disabled = true;
        el.setAttribute('aria-disabled', 'true');
        el.classList.add('crm-business-readonly-control');
        el.title = message;
    });
}

function syncCustomerReadOnlyUi() {
    const readOnly = isCustomerBusinessReadOnly();
    if (document.body) {
        document.body.dataset.crmBusinessReadOnly = readOnly ? 'true' : 'false';
    }

    let notice = document.getElementById('customerBusinessReadOnlyNotice');
    if (readOnly && !notice) {
        notice = document.createElement('div');
        notice.id = 'customerBusinessReadOnlyNotice';
        notice.className = 'crm-business-readonly-banner';
        notice.setAttribute('role', 'status');
        const header = document.querySelector('.page-header');
        header?.insertAdjacentElement('afterend', notice);
    }
    if (notice) {
        notice.textContent = customerReadOnlyMessage('редагувати клієнтів');
        notice.hidden = !readOnly;
    }

    const blockedIds = ['addCustomerBtn', 'importVcfBtn', 'saveCustomerBtn'];
    blockedIds.forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.disabled = readOnly;
        el.setAttribute('aria-disabled', readOnly ? 'true' : 'false');
        if (readOnly) el.title = customerReadOnlyMessage('редагувати клієнтів');
        else el.removeAttribute('title');
    });
    applyCustomerReadOnlyControls(document);
}

function syncCustomerPresentationUi() {
    const maysternyaMode = isMaysternyaCustomerContext();
    if (document.body) document.body.dataset.customerBusinessContext = customerBusinessContext();
    const title = document.querySelector('.page-header h2');
    if (title) title.textContent = maysternyaMode ? 'Клієнти Майстерні' : 'Клієнти';
    const addBtn = document.getElementById('addCustomerBtn');
    if (addBtn) addBtn.innerHTML = `+ <span class="std-hide-phone">Новий </span>клієнт${maysternyaMode ? '<span class="std-hide-phone"> Майстерні</span>' : ''}`;
    const headers = document.querySelectorAll('.crm-table thead th');
    if (headers[4]) headers[4].textContent = 'Бронювання';
    if (headers[5]) headers[5].textContent = 'Вартість бронювань';
    if (headers[6]) headers[6].textContent = 'Свята';
    const sortVisits = document.querySelector('#sortFilter option[value="total_bookings"]');
    if (sortVisits) sortVisits.textContent = 'За кількістю бронювань';
    const sortSpent = document.querySelector('#sortFilter option[value="total_spent"]');
    if (sortSpent) sortSpent.textContent = 'За вартістю бронювань';
    syncCustomerEditBusinessFields();
}

function syncCustomerEditBusinessFields() {
    const maysternyaMode = isMaysternyaCustomerContext();
    const childSection = document.getElementById('editChildrenSection');
    if (childSection) childSection.hidden = maysternyaMode;
    if (maysternyaMode) {
        setCustomerEditingChildren([]);
        renderCustomerEditChildren();
    }
}

function initCustomerBusinessContext(user) {
    const api = window.CrmBusinessContext;
    CrmState.businessContext = api?.initPage?.({
        pageId: 'customers',
        user,
        beforeChange: async () => {
            const closed = await closeEditModal(false);
            if (closed === false) return false;
            closeCustomerDetailModal();
            return true;
        },
        onChange: async ({ current }) => {
            CrmState.businessContext = current;
            resetCustomerBusinessScopedState();
            syncCustomerSectionNavigation(CrmState.activeTab);
            syncCustomerPresentationUi();
            syncCustomerReadOnlyUi();
            syncCustomerUrl();
            await refreshData();
        }
    }) || 'event_genix';
    syncCustomerPresentationUi();
    syncCustomerReadOnlyUi();
}

function customerCrmContextHref(path, params = {}, context = customerBusinessContext()) {
    const normalized = window.CrmBusinessContext?.normalize?.(context) || context || 'event_genix';
    const url = new URL(path, window.location.origin);
    if (normalized) url.searchParams.set('businessContext', normalized);
    Object.entries(params || {}).forEach(([key, value]) => {
        if (value === undefined || value === null || value === '') return;
        url.searchParams.set(key, String(value));
    });
    return `${url.pathname}${url.search}${url.hash}`;
}

function leadCrmLinkForCustomer(leadId) {
    return customerCrmContextHref('/sales-funnel', { lead: leadId, businessContext: customerBusinessContext() }, customerBusinessContext());
}

// Badge classes per stage; the stage names come from js/lead-dictionary.js (L-13).
const CUSTOMER_PIPELINE_STAGE_MAP = {
    new: { cls: 'new' },
    contacted: { cls: 'contacted' },
    info_sent: { cls: 'info-sent' },
    deal: { cls: 'deal' },
    deposit_received: { cls: 'deposit' },
    waiting: { cls: 'waiting' },
    completed: { cls: 'completed' },
    closed: { cls: 'closed' },
    lost: { cls: 'lost' }
};

function customerPipelineStageMeta(customer = {}) {
    const rawStage = customer.leadPipelineStage || customer.pipelineStage || customer.pipeline_stage || '';
    const key = String(rawStage || '').trim();
    if (!key && customer.leadId) return { label: 'Лід без етапу', cls: 'unknown', key: '' };
    if (!key) return { label: 'Без привʼязаного ліда', cls: 'none', key: '' };
    const stageClass = CUSTOMER_PIPELINE_STAGE_MAP[key];
    const label = customerLeadDictionary()?.stageLabel(key) || 'Інший етап';
    if (!stageClass) return { label: 'Інший етап', cls: 'unknown', key };
    return { label, cls: stageClass.cls, key };
}

function customerInitials(name) {
    const letters = String(name || '')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map(part => Array.from(part)[0])
        .filter(Boolean);
    return (letters.join('') || 'К').toUpperCase();
}

function pickCustomerHeaderBooking(bookings = [], asOf = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date()), nextBookingDate = null) {
    if (!Array.isArray(bookings) || bookings.length === 0) return null;
    const active = bookings.filter(b => ['confirmed', 'preliminary'].includes(String(b?.status || '').trim().toLowerCase()));
    if (nextBookingDate) {
        return active.filter(b => dateInputValue(b.date) === nextBookingDate)
            .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')))[0] || null;
    }
    const upcoming = active
        .filter(b => {
            const date = dateInputValue(b.date);
            return date && date >= asOf;
        })
        .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.time || '').localeCompare(String(b.time || '')));
    return upcoming[0] || active[0] || bookings[0] || null;
}

function customerBookingStatusLabel(status) {
    const normalized = String(status || '').toLowerCase();
    if (normalized === 'confirmed') return 'Підтверджено';
    if (normalized === 'cancelled') return 'Скасовано';
    if (normalized === 'preliminary') return 'Попереднє';
    return normalized ? normalized.replace(/_/g, ' ') : '';
}

function customerBookingIsBanquet(booking = {}) {
    const category = String(booking.category || booking.bookingCategory || '').toLowerCase();
    return category === 'banquet'
        || Boolean(booking.banquetGuests || booking.banquet_guests)
        || Boolean(booking.banquetAdults || booking.banquet_adults)
        || Boolean(booking.banquetTables || booking.banquet_tables)
        || Boolean(booking.banquetMenu || booking.banquet_menu);
}

function customerBookingDateTimeText(booking = {}) {
    const dateText = formatDateOnly(booking.date);
    const timeText = booking.time || '';
    const arrivalText = customerBookingIsBanquet(booking) && timeText ? `Прихід гостей: ${timeText}` : timeText;
    return [dateText, arrivalText].filter(Boolean).join(' · ');
}

function customerHeaderBookingDetails(booking, maysternyaMode = false) {
    if (!booking) {
        return {
            title: 'Бронювань немає',
            meta: maysternyaMode ? 'Запис ще не створено' : 'Історія порожня',
            muted: true
        };
    }
    const dateText = customerBookingDateTimeText(booking);
    const roomText = booking.room || booking.resourceName || booking.lineName || (maysternyaMode ? 'Кабінет не вказано' : 'Кімната не вказана');
    const programText = booking.label || booking.programName || '';
    const statusText = customerBookingStatusLabel(booking.status);
    return {
        title: dateText || 'Дата не вказана',
        meta: [roomText, programText, statusText].filter(Boolean).join(' · '),
        muted: false
    };
}

function customerContextualizeHref(href, context = customerBusinessContext()) {
    if (!href || /^(tel:|mailto:|https?:\/\/)/i.test(href)) return href;
    const normalized = window.CrmBusinessContext?.normalize?.(context) || context || 'event_genix';
    const url = new URL(href, window.location.origin);
    if (normalized && normalized !== 'event_genix') url.searchParams.set('businessContext', normalized);
    return `${url.pathname}${url.search}${url.hash}`;
}

function customerHeaderOmniTarget(customer = {}, communicationContext = null) {
    const links = communicationContext?.links || {};
    const rawHref = links.omniExact || links.omniChoose || links.omniSearch || null;
    const fallbackSearch = customer.phone || customer.name || customer.instagram || '';
    const href = rawHref
        ? customerContextualizeHref(rawHref, customer.businessContext || customerBusinessContext())
        : (fallbackSearch ? customerCrmContextHref('/omni', { search: fallbackSearch }, customer.businessContext || customerBusinessContext()) : null);
    const label = links.omniExact
        ? 'Omni: діалог'
        : links.omniChoose
            ? 'Omni: обрати діалог'
            : 'Omni: пошук';
    return {
        href,
        label,
        cls: links.omniExact ? 'exact' : (links.omniChoose ? 'choose' : 'search')
    };
}

function customerPluralUk(count, one, few, many) {
    const n = Math.abs(Number(count) || 0);
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
}

function customerPhoneInfo(phone) {
    const normalizer = typeof window !== 'undefined' ? window.PhoneNormalize?.normalizePhone : null;
    if (typeof normalizer === 'function') return normalizer(phone);
    return { digits: String(phone || '').replace(/\D/g, ''), e164: null, valid: false };
}

function customerDialHref(phone) {
    const raw = String(phone || '').trim();
    if (!raw) return null;
    const info = customerPhoneInfo(raw);
    return info.valid ? `tel:${info.e164}` : null;
}

function customerIdentityHandles(customer = {}, channel) {
    return parseJsonArray(customer.socialIdentities)
        .filter(item => item && String(item.channel || item.type || '').toLowerCase() === channel)
        .map(item => String(item.handle || item.username || item.value || item.url || '').trim())
        .filter(Boolean);
}

function customerTelegramHref(handle) {
    const value = String(handle || '').trim();
    if (!value) return null;
    if (/^https:\/\/t\.me\/[A-Za-z0-9_+]+$/i.test(value)) return value;
    if (/^[+\d\s()-]+$/.test(value)) {
        const phone = customerPhoneInfo(value);
        return phone.valid ? `https://t.me/${phone.e164}` : null;
    }
    const username = value.replace(/^@+/, '');
    return /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(username) ? `https://t.me/${username}` : null;
}

// Viber and Telegram shortcuts for the card header; the phone itself is the call link.
function customerQuickChannels(customer = {}) {
    const channels = [];
    const phone = customerPhoneInfo(customer.phone);
    const viberPhone = phone.valid
        ? phone
        : customerIdentityHandles(customer, 'viber').map(customerPhoneInfo).find(item => item.valid);
    if (viberPhone?.e164) {
        channels.push({ key: 'viber', label: 'Viber', href: `viber://chat?number=${encodeURIComponent(viberPhone.e164)}` });
    }
    const telegramHref = customerIdentityHandles(customer, 'telegram').map(customerTelegramHref).find(Boolean);
    if (telegramHref) channels.push({ key: 'telegram', label: 'Telegram', href: telegramHref, newTab: true });
    return channels;
}

function customerCardStatsLine(customer = {}, canViewRevenue = false, maysternyaMode = false) {
    const total = Number(customer.totalBookings) || 0;
    if (!total) return maysternyaMode ? 'Записів ще не було' : 'Бронювань ще не було';
    const parts = [maysternyaMode
        ? `${total} ${customerPluralUk(total, 'запис', 'записи', 'записів')}`
        : `${total} ${customerPluralUk(total, 'бронювання', 'бронювання', 'бронювань')}`];
    if (canViewRevenue && Number(customer.totalSpent) > 0) parts.push(formatMoney(Number(customer.totalSpent)));
    if (customer.lastVisit) parts.push(`останнє ${formatDateOnly(customer.lastVisit)}`);
    return parts.join(' · ');
}

function customerOmniWaitingNote(communicationContext = null) {
    const conversations = communicationContext?.live?.exactConversations || [];
    const waiting = conversations.find(conversation => conversation?.waitingReply);
    if (!waiting) return '';
    const since = waiting.awaitingReplySince ? ` з ${formatDateTime(waiting.awaitingReplySince)}` : '';
    const overdue = waiting.replySlaState === 'overdue' ? ' · час відповіді минув' : '';
    return `<span class="customer-card-waiting" role="status">Чекає на відповідь${escapeHtml(since)}${overdue}</span>`;
}

// X-11 / C-10: actions match the server. Editing follows the /customers page
// right (same as create, PUT /api/customers/:id); archive and restore need
// customers.manage. Archive sits in the "⋯" menu, an archived card offers restore.
function renderCustomerHeroActions(customer) {
    const id = Number(customer.id);
    const canManage = canManageCustomerActions();
    if (customer.archivedAt) {
        const since = formatDate(customer.archivedAt);
        return `<p class="customer-archived-note" role="status">В архіві${since && since !== '—' ? ` з ${escapeHtml(since)}` : ''}. Бронювання й історія збережені.</p>
            ${canManage ? `<div class="customer-hero-action-group">
                <button type="button" class="btn-page-secondary entity-card-action" onclick="restoreCustomerFromArchive(${id})">Відновити з архіву</button>
            </div>` : ''}`;
    }
    const share = typeof ChatShare === 'undefined' ? '' : ChatShare.buttonHtml({ kind: 'customer', id, businessContext: customer.businessContext, className: 'btn-page-secondary entity-card-action' });
    const editButton = canCreateCustomer() ? `<button type="button" class="btn-page-secondary entity-card-action" onclick="editCustomer(${id})">Редагувати</button>` : '';
    const edit = editButton || share ? `<div class="customer-hero-action-group">
                ${editButton}${share}
            </div>` : '';
    const more = canManage ? `<div class="customer-actions-menu customer-hero-more" data-customer-hero-menu>
                <button type="button" class="btn-page-secondary entity-card-action customer-hero-more-toggle" data-customer-hero-menu-toggle aria-haspopup="menu" aria-expanded="false" aria-controls="customerHeroMenu${id}" aria-label="Інші дії з клієнтом" title="Інші дії">⋯</button>
                <div class="customer-actions-menu-list" id="customerHeroMenu${id}" role="menu" aria-label="Інші дії з клієнтом">
                    <button type="button" class="customer-actions-menu-item customer-actions-menu-item--danger" role="menuitem" onclick="confirmDeleteCustomer(${id})">Перенести в архів</button>
                </div>
            </div>` : '';
    return edit + more;
}

function closeCustomerHeroMenus(except = null) {
    document.querySelectorAll('[data-customer-hero-menu].is-open').forEach(menu => {
        if (menu === except) return;
        menu.classList.remove('is-open');
        menu.querySelector('[data-customer-hero-menu-toggle]')?.setAttribute('aria-expanded', 'false');
    });
}

function bindCustomerHeroMenu() {
    if (bindCustomerHeroMenu.bound) return;
    bindCustomerHeroMenu.bound = true;
    const items = menu => [...menu.querySelectorAll('[role="menuitem"]')];
    document.addEventListener('click', (event) => {
        const toggle = event.target.closest?.('[data-customer-hero-menu-toggle]');
        const menu = event.target.closest?.('[data-customer-hero-menu]');
        if (toggle && menu) {
            const open = !menu.classList.contains('is-open');
            closeCustomerHeroMenus(menu);
            menu.classList.toggle('is-open', open);
            toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
            if (open) items(menu)[0]?.focus();
            return;
        }
        if (!menu || event.target.closest?.('[role="menuitem"]')) closeCustomerHeroMenus();
    });
    document.getElementById('customerDetailModal')?.addEventListener('keydown', (event) => {
        const tags = document.querySelector('#detailTags .crm-tag-dropdown');
        if (tags && event.key === 'Escape') {
            event.preventDefault();
            event.stopImmediatePropagation();
            tags.remove();
            const trigger = document.querySelector('#detailTags .crm-tag-add-btn');
            trigger?.setAttribute('aria-expanded', 'false');
            trigger?.focus();
            return;
        }
        const menu = event.target.closest?.('[data-customer-hero-menu]');
        if (!menu) return;
        const toggle = menu.querySelector('[data-customer-hero-menu-toggle]');
        const list = items(menu);
        const index = list.indexOf(document.activeElement);
        if (event.key === 'Escape' && menu.classList.contains('is-open')) {
            event.preventDefault();
            event.stopPropagation();
            closeCustomerHeroMenus();
            toggle?.focus();
        } else if (event.key === 'ArrowDown' && event.target === toggle) {
            event.preventDefault();
            closeCustomerHeroMenus(menu);
            menu.classList.add('is-open');
            toggle.setAttribute('aria-expanded', 'true');
            list[0]?.focus();
        } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && index >= 0) {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            list[(index + step + list.length) % list.length]?.focus();
        }
    });
}

// Block 1 of the customer card: who it is and how to reach them.
function renderCustomerDetailHero(customer, communicationContext = null, maysternyaMode = false, options = {}) {
    const canViewRevenue = Boolean(options.canViewRevenue);
    const phoneText = String(customer.phone || '').trim();
    const dialHref = customerDialHref(phoneText);
    const phoneHtml = phoneText
        ? (dialHref ? `<a href="${escapeHtml(dialHref)}" class="customer-hero-phone">${escapeHtml(phoneText)}</a>` : `${escapeHtml(phoneText)} · перевірте номер`)
        : 'Телефон не вказано';
    const source = normalizeCustomerSource(customer.source);
    const meta = [
        phoneHtml,
        source && source !== 'unknown' ? escapeHtml(getCustomerSourceLabel(customer.source)) : '',
        customer.createdAt ? `клієнт з ${escapeHtml(formatDate(customer.createdAt))}` : ''
    ].filter(Boolean).map(item => `<span>${item}</span>`).join('');
    const channels = customerQuickChannels(customer).map(channel => `<a class="btn-page-secondary entity-card-action customer-card-channel ${escapeHtml(channel.key)}" href="${escapeHtml(channel.href)}"${channel.newTab ? ' target="_blank" rel="noopener"' : ''}>${escapeHtml(channel.label)}</a>`).join('');
    const omniButton = renderCustomerOmniNavigation(customer, communicationContext);
    const tags = (customer.tags || []).map(tag => renderCustomerTagPill(tag, { removable: true, customerId: customer.id })).join('');

    return `<div class="customer-detail-header entity-card-header customer-detail-hero">
        <div class="customer-hero-identity">
            <div class="customer-hero-avatar" aria-hidden="true">${escapeHtml(customerInitials(customer.name))}</div>
            <div class="entity-card-title-block customer-hero-title">
                <h3 id="customerDetailTitle">${escapeHtml(customer.name)}</h3>
                <div class="entity-card-meta customer-hero-contact-summary">${meta}</div>
                <div class="customer-card-stats">${escapeHtml(customerCardStatsLine(customer, canViewRevenue, maysternyaMode))}</div>
            </div>
        </div>
        <div class="customer-hero-summary customer-card-channels" aria-label="Звʼязатися з клієнтом">
            ${channels}${omniButton}${customerOmniWaitingNote(communicationContext)}
        </div>
        <div class="crm-tags-detail customer-card-tags" id="detailTags">
            ${tags}
            <button type="button" class="crm-tag-add-btn" aria-expanded="false" onclick="showAddTagDropdown(${Number(customer.id)})">+ Тег</button>
        </div>
        <div class="entity-card-actions customer-hero-actions" aria-label="Дії з клієнтом">
            ${renderCustomerHeroActions(customer)}
        </div>
    </div>`;
}

function customerHubDialogTarget(links = {}) {
    if (links.omniExact) {
        return {
            href: links.omniExact,
            confidence: 'exact',
            icon: '💬',
            shortLabel: 'Діалог',
            label: 'Відкрити точний діалог в Omni',
            title: 'Точна Omni-розмова привʼязана до цього клієнта'
        };
    }
    if (links.omniSearch) {
        return {
            href: links.omniSearch,
            confidence: 'search',
            icon: '⌕',
            shortLabel: 'Пошук',
            label: 'Шукати клієнта в Omni',
            title: 'Точної розмови немає: відкрити пошук Omni за даними клієнта'
        };
    }
    return null;
}

function customerHubDialogIcon(target) {
    if (!target?.href) return '';
    return `<a class="btn-page-secondary entity-card-action customer-hero-omni customer-dialog-icon ${escapeHtml(target.confidence)}"
        href="${escapeHtml(target.href)}"
        title="${escapeHtml(target.title)}"
        aria-label="${escapeHtml(target.label)}"
        data-dialog-confidence="${escapeHtml(target.confidence)}">
        <span class="customer-dialog-icon-glyph" aria-hidden="true">${escapeHtml(target.icon)}</span>
        <span class="customer-dialog-icon-text">${escapeHtml(target.shortLabel)}</span>
    </a>`;
}

function renderCustomerOmniNavigation(customer, communicationContext = null) {
    const context = communicationContext || customer.omniNavigation || {};
    const businessContext = customer.businessContext || customerBusinessContext();
    const conversations = context.conversations || context.live?.exactConversations || [];
    if (conversations.length > 1) {
        return `<details class="customer-omni-choice"><summary class="btn-page-secondary entity-card-action">Обрати діалог (${conversations.length})</summary>
            <div class="customer-hub-actions">${conversations.map(conversation => {
                const href = customerCrmContextHref('/omni', { conversation: conversation.id }, businessContext);
                const label = `${conversation.channel || 'Omni'} · #${conversation.id}${conversation.status === 'closed' ? ' · закритий' : ''}`;
                return `<a class="customer-hub-action" href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
            }).join('')}</div></details>`;
    }
    const target = customerHeaderOmniTarget(customer, context);
    const dialogTarget = customerHubDialogTarget({
        omniExact: target.cls === 'exact' ? target.href : null,
        omniSearch: target.cls === 'search' ? target.href : null
    });
    if (dialogTarget && context.action === 'unavailable') {
        dialogTarget.shortLabel = 'Пошук (зв’язки не перевірено)';
        dialogTarget.title = 'Не вдалося перевірити зв’язки Omni. Відкрийте явний пошук.';
        dialogTarget.label = dialogTarget.title;
    }
    return customerHubDialogIcon(dialogTarget);
}

function parseJsonArray(value) {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string') return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

// C-18: one «Контакти» block in the customer form — phone plus channel rows.
const CUSTOMER_CHANNEL_TYPES = [
    { value: 'instagram', label: 'Instagram', placeholder: '@імʼя профілю' },
    { value: 'telegram', label: 'Telegram', placeholder: '@імʼя або номер' },
    { value: 'viber', label: 'Viber', placeholder: '+380…' },
    { value: 'whatsapp', label: 'WhatsApp', placeholder: '+380…' },
    { value: 'facebook', label: 'Facebook', placeholder: 'Посилання або імʼя' },
    { value: 'tiktok', label: 'TikTok', placeholder: '@імʼя профілю' },
    { value: 'email', label: 'Пошта', placeholder: 'Адреса пошти' },
    { value: 'phone', label: 'Ще телефон', placeholder: '+380…' },
    { value: 'site', label: 'Сайт', placeholder: 'Посилання' },
    { value: 'other', label: 'Інше', placeholder: 'Як звʼязатися' }
];

let customerEditingChannels = [];
let customerInitialPhone = '';

function customerChannelType(value) {
    return CUSTOMER_CHANNEL_TYPES.find(type => type.value === value) || CUSTOMER_CHANNEL_TYPES[CUSTOMER_CHANNEL_TYPES.length - 1];
}

function customerChannelValue(item = {}) {
    return String(item.handle || item.username || item.value || item.url || item.externalId || item.external_id || '').trim();
}

function customerChannelDisplayValue(channel, value) {
    const text = String(value || '').trim();
    if (!text) return '';
    return channel === 'instagram' ? `@${text.replace(/^@+/, '')}` : text;
}

function customerChannelsForEdit(customer = {}) {
    const rows = parseJsonArray(customer.socialIdentities)
        .filter(item => item && typeof item === 'object')
        .map(item => {
            const raw = String(item.channel || item.type || 'other').toLowerCase();
            const channel = CUSTOMER_CHANNEL_TYPES.some(type => type.value === raw) ? raw : 'other';
            return { channel, handle: customerChannelDisplayValue(channel, customerChannelValue(item)), original: { ...item } };
        })
        .filter(row => row.handle);
    const instagram = String(customer.instagram || '').replace(/^@+/, '').trim();
    const hasInstagram = rows.some(row => row.channel === 'instagram'
        && row.handle.replace(/^@+/, '').toLowerCase() === instagram.toLowerCase());
    if (instagram && !hasInstagram) rows.unshift({ channel: 'instagram', handle: `@${instagram}`, original: null });
    return rows;
}

function setCustomerEditingChannels(rows = []) {
    customerEditingChannels = rows.map(row => ({ channel: row.channel || 'other', handle: row.handle || '', original: row.original || null, savedChannel: row.handle ? row.channel || 'other' : '', drafts: {} }));
}

// EG-C31: a new contact type starts empty; the replaced value stays in the form until the new one is saved.
function switchCustomerChannelType(row, channel) {
    row.drafts = { ...row.drafts, [row.channel]: row.handle };
    row.channel = channel;
    row.handle = row.drafts[channel] || '';
}

function customerUnfinishedChannelReplacement() {
    const index = customerEditingChannels.findIndex(row => !String(row.handle || '').trim()
        && row.channel !== row.savedChannel
        && String(row.drafts?.[row.savedChannel] || '').trim());
    if (index < 0) return null;
    const previous = customerChannelType(customerEditingChannels[index].savedChannel).label;
    return { index, message: `Введіть новий контакт або поверніть тип «${previous}» — попередній контакт збережено.` };
}

function customerChannelsStateSignature() {
    return JSON.stringify(customerEditingChannels.map(row => [row.channel, String(row.handle || '').trim()]));
}

function serializedCustomerEditingChannels() {
    return customerEditingChannels.map(row => {
        const value = String(row.handle || '').trim();
        if (!value) return null;
        const handle = row.channel === 'instagram' ? value.replace(/^@+/, '') : value;
        const original = row.original && typeof row.original === 'object' ? row.original : null;
        if (original) {
            const originalChannel = String(original.channel || original.type || 'other').toLowerCase();
            const unchanged = originalChannel === row.channel
                && customerChannelDisplayValue(row.channel, customerChannelValue(original)) === value;
            // Untouched rows keep every stored field (external ids, links, notes).
            if (unchanged) return { ...original };
        }
        const base = original ? { ...original } : {};
        ['url', 'href', 'externalId', 'external_id', 'username', 'value', 'type'].forEach(key => { delete base[key]; });
        return { ...base, channel: row.channel, handle, source: base.source || 'operator' };
    }).filter(Boolean).slice(0, 12);
}

function primaryInstagramFromChannels() {
    const row = customerEditingChannels.find(item => item.channel === 'instagram' && String(item.handle || '').trim());
    return row ? String(row.handle).trim().replace(/^@+/, '') : null;
}

function renderCustomerEditChannels() {
    const list = document.getElementById('editChannelsList');
    if (!list) return;
    if (!customerEditingChannels.length) {
        list.innerHTML = '<div class="customer-channel-empty">Каналів ще немає</div>';
        return;
    }
    list.innerHTML = customerEditingChannels.map((row, index) => {
        const type = customerChannelType(row.channel);
        const options = CUSTOMER_CHANNEL_TYPES.map(option => `<option value="${option.value}"${option.value === type.value ? ' selected' : ''}>${escapeHtml(option.label)}</option>`).join('');
        return `<div class="customer-channel-row" data-channel-index="${index}">
            <select class="customer-channel-type" data-channel-field="channel" aria-label="Канал ${index + 1}: тип">${options}</select>
            <input type="text" class="customer-channel-value" data-channel-field="handle" aria-describedby="editChannel${index}Error" aria-label="Канал ${index + 1}: ${escapeHtml(type.label)}" value="${escapeHtml(row.handle)}" placeholder="${escapeHtml(type.placeholder)}" autocomplete="off">
            <button type="button" class="customer-channel-remove" data-channel-remove="${index}" aria-label="Прибрати канал ${index + 1}">×</button>
            <div id="editChannel${index}Error" class="customer-field-error" role="status" hidden></div>
        </div>`;
    }).join('');
}

function addCustomerEditChannel() {
    const used = new Set(customerEditingChannels.map(row => row.channel));
    const channel = ['instagram', 'telegram', 'viber'].find(value => !used.has(value)) || 'other';
    customerEditingChannels.push({ channel, handle: '', original: null });
    renderCustomerEditChannels();
    const inputs = document.querySelectorAll('#editChannelsList .customer-channel-value');
    inputs[inputs.length - 1]?.focus();
}

function validateCustomerContacts({ focus = false, checkPhone = true } = {}) {
    const primary = document.getElementById('editPhone');
    const raw = primary?.value.trim() || '';
    const invalid = raw && raw !== customerInitialPhone && !customerPhoneInfo(raw).valid;
    if (checkPhone) setCustomerEditFieldError('editPhone', invalid ? 'Перевірте номер телефону з кодом оператора.' : '');
    const issue = customerUnfinishedChannelReplacement() || window.customerChannelIssue(customerEditingChannels, raw);
    document.querySelectorAll('#editChannelsList .customer-channel-value').forEach((input, index) => {
        input.id = 'editChannel' + index;
        setCustomerEditFieldError(input.id, issue?.index === index ? issue.message : '');
    });
    if (focus && invalid) primary.focus();
    else if (focus && issue) document.getElementById('editChannel' + issue.index)?.focus();
    return !invalid && !issue;
}

function bindNewCustomerChannelScroll(list) {
    const panel = list.closest('#customerEditModal .customer-edit-dialog');
    const title = panel?.querySelector('#customerEditTitle');
    if (!title) return;

    const viewport = window.visualViewport;
    let settleTimer;
    let correctedEdge;
    function reveal(partialOnly = false) {
        const field = document.activeElement;
        if (CrmState.editingId != null || !list.contains(field) || !field.matches('.customer-channel-value')) return;
        const bounds = panel.getBoundingClientRect();
        const rect = field.getBoundingClientRect();
        const top = Math.max(title.getBoundingClientRect().bottom, viewport?.offsetTop || 0);
        const bottom = Math.min(bounds.bottom, viewport ? viewport.offsetTop + viewport.height : window.innerHeight);
        const room = bottom - top - rect.height;
        if (room < 0) return;
        const gap = Math.min(8, room / 2);
        // Never pin the user to this row when they keep scrolling toward another control.
        const outside = rect.bottom <= top || rect.top >= bottom;
        if (!partialOnly || outside || (rect.top > top + 9 && rect.bottom < bottom - 9)) correctedEdge = null;
        if (partialOnly && outside) return;
        if (rect.top < top && correctedEdge !== 'top') {
            panel.scrollTop += Math.floor(rect.top - top - gap);
            correctedEdge = 'top';
        } else if (rect.bottom > bottom && correctedEdge !== 'bottom') {
            panel.scrollTop += Math.ceil(rect.bottom - bottom + gap);
            correctedEdge = 'bottom';
        }
    }

    function onFocusOrResize() {
        if (list.contains(document.activeElement)) window.requestAnimationFrame?.(() => reveal());
    }
    list.addEventListener('focusin', onFocusOrResize);
    panel.addEventListener('scroll', () => {
        clearTimeout(settleTimer);
        if (list.contains(document.activeElement)) settleTimer = setTimeout(() => reveal(true), 120);
    });
    window.addEventListener('resize', onFocusOrResize);
    viewport?.addEventListener('resize', onFocusOrResize);
    viewport?.addEventListener('scroll', onFocusOrResize);
}

function bindCustomerChannelTools() {
    const list = document.getElementById('editChannelsList');
    if (list && !list.dataset.channelToolsBound) {
        list.dataset.channelToolsBound = 'true';
        bindNewCustomerChannelScroll(list);
        const update = event => {
            const field = event.target?.dataset?.channelField;
            const row = event.target?.closest?.('[data-channel-index]');
            if (!field || !row) return;
            const index = Number(row.dataset.channelIndex);
            if (!customerEditingChannels[index]) return;
            if (field === 'channel') {
                // The select fires both input and change: the second event changes nothing.
                if (customerEditingChannels[index].channel === event.target.value) return;
                switchCustomerChannelType(customerEditingChannels[index], event.target.value);
                const type = customerChannelType(event.target.value);
                const input = row.querySelector('[data-channel-field="handle"]');
                if (input) {
                    input.value = customerEditingChannels[index].handle;
                    input.placeholder = type.placeholder;
                    input.setAttribute('aria-label', `Канал ${index + 1}: ${type.label}`);
                }
            } else {
                customerEditingChannels[index][field] = event.target.value;
            }
            if (event.type === 'change' || field === 'channel' || list.querySelector('[aria-invalid]')) {
                validateCustomerContacts({ checkPhone: false });
            }
        };
        list.addEventListener('input', update);
        list.addEventListener('change', update);
        list.addEventListener('click', event => {
            const button = event.target?.closest?.('[data-channel-remove]');
            if (!button) return;
            const index = Number(button.dataset.channelRemove);
            customerEditingChannels.splice(index, 1);
            renderCustomerEditChannels();
            validateCustomerContacts({ checkPhone: false });
            const rows = list.querySelectorAll('.customer-channel-value');
            (rows[Math.min(index, rows.length - 1)] || document.getElementById('editAddChannelBtn'))?.focus();
        });
    }
    document.getElementById('editAddChannelBtn')?.addEventListener('click', addCustomerEditChannel);
}

// C-01: while the phone is typed, show an existing customer with the same number.
let customerPhoneDuplicateSeq = 0;
let customerPhoneDuplicateTimer = null;

// The last nine national digits match stored phones in any legacy format,
// both in the current digit search and in S1's canonical phone search.
function customerPhoneSearchDigits(phone) {
    const info = customerPhoneInfo(phone);
    if (!info.valid) return '';
    return info.digits.startsWith('380') ? info.digits.slice(-9) : info.digits;
}

function hideCustomerPhoneDuplicateHint() {
    const hint = document.getElementById('editPhoneDuplicateHint');
    if (!hint) return;
    hint.hidden = true;
    hint.innerHTML = '';
}

function findCustomerPhoneDuplicates(phone, candidates = [], editingId = null) {
    const target = customerPhoneInfo(phone);
    if (!target.valid) return [];
    return (Array.isArray(candidates) ? candidates : []).filter(candidate => {
        if (!candidate || (editingId && Number(candidate.id) === Number(editingId))) return false;
        const info = customerPhoneInfo(candidate.phone);
        return info.valid && info.digits === target.digits;
    });
}

function renderCustomerPhoneDuplicateHint(duplicates = []) {
    const hint = document.getElementById('editPhoneDuplicateHint');
    if (!hint) return;
    if (!duplicates.length) {
        hideCustomerPhoneDuplicateHint();
        return;
    }
    const first = duplicates[0];
    const more = duplicates.length > 1 ? ` і ще ${duplicates.length - 1}` : '';
    hint.innerHTML = `<span>Такий клієнт уже є: <strong>${escapeHtml(first.name || 'без імені')}</strong>${first.phone ? ` · ${escapeHtml(first.phone)}` : ''}${escapeHtml(more)}</span>
        <button type="button" class="btn-page-secondary customer-duplicate-open" data-customer-duplicate-open="${Number(first.id)}">Відкрити</button>`;
    hint.hidden = false;
}

async function checkCustomerPhoneDuplicate(phone) {
    const seq = ++customerPhoneDuplicateSeq;
    const digits = customerPhoneSearchDigits(phone);
    if (!customerPhoneInfo(phone).valid || !digits) {
        hideCustomerPhoneDuplicateHint();
        return [];
    }
    try {
        const token = localStorage.getItem('pzp_token');
        const res = await fetch(customerApiUrl(`/api/customers/search?q=${encodeURIComponent(digits)}`), {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (!res.ok) throw new Error('search failed');
        const rows = await res.json();
        if (seq !== customerPhoneDuplicateSeq) return [];
        const duplicates = findCustomerPhoneDuplicates(phone, rows, CrmState.editingId);
        renderCustomerPhoneDuplicateHint(duplicates);
        return duplicates;
    } catch {
        const hint = document.getElementById('editPhoneDuplicateHint');
        if (seq === customerPhoneDuplicateSeq && hint) {
            hint.textContent = 'Не вдалося перевірити, чи вже є клієнт із цим номером. Пошукайте його у списку перед збереженням.';
            hint.hidden = false;
        }
        return [];
    }
}

function scheduleCustomerPhoneDuplicateCheck() {
    clearTimeout(customerPhoneDuplicateTimer);
    const phone = document.getElementById('editPhone')?.value || '';
    if (!customerPhoneInfo(phone).valid) {
        customerPhoneDuplicateSeq += 1;
        hideCustomerPhoneDuplicateHint();
        return;
    }
    customerPhoneDuplicateTimer = setTimeout(() => checkCustomerPhoneDuplicate(phone), 350);
}

async function openCustomerDuplicateFromHint(customerId) {
    const closed = await closeEditModal(false);
    if (closed === false) return;
    await showCustomerDetail(customerId);
}

function bindCustomerPhoneDuplicateHint() {
    const phone = document.getElementById('editPhone');
    if (phone && !phone.dataset.duplicateHintBound) {
        phone.dataset.duplicateHintBound = 'true';
        phone.addEventListener('input', scheduleCustomerPhoneDuplicateCheck);
        phone.addEventListener('blur', () => validateCustomerContacts());
        phone.addEventListener('input', () => {
            if (phone.hasAttribute('aria-invalid')) validateCustomerContacts();
        });
    }
    document.getElementById('editPhoneDuplicateHint')?.addEventListener('click', event => {
        const button = event.target?.closest?.('[data-customer-duplicate-open]');
        if (!button) return;
        openCustomerDuplicateFromHint(Number(button.dataset.customerDuplicateOpen));
    });
}

// X-09: the source list comes from the server catalogue (stream S1) when it
// is available; otherwise the static options in customers.html stay.
const customerSourceCatalogCache = new Map();

function applyCustomerSourceCatalog(options = []) {
    const select = document.getElementById('editSource');
    if (!select || !Array.isArray(options) || !options.length) return false;
    const current = select.value;
    const rows = options
        .map(option => ({ key: String(option?.key || '').trim(), label: String(option?.label || '').trim() }))
        .filter(option => option.key && option.label && option.key !== 'unknown');
    if (!rows.length) return false;
    if (current && !rows.some(option => option.key === current)) {
        rows.push({ key: current, label: getCustomerSourceLabel(current) });
    }
    select.innerHTML = '<option value="">Оберіть</option>'
        + rows.map(option => `<option value="${escapeHtml(option.key)}">${escapeHtml(option.label)}</option>`).join('');
    select.value = current;
    return true;
}

// A system source (lead, booking, import) is not in the list for new customers,
// so the edit form adds it for the customer who already has it.
function setCustomerEditSource(rawSource) {
    const select = document.getElementById('editSource');
    if (!select) return;
    const key = normalizeCustomerSource(rawSource);
    const value = key === 'unknown' ? '' : key;
    if (value && !Array.from(select.options).some(option => option.value === value)) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = getCustomerSourceLabel(value);
        select.appendChild(option);
    }
    select.value = value;
}

// The list filter offers every source a record of this business can carry
// (system-only ones included); the static options stay if the catalogue fails.
function applyCustomerSourceFilterCatalog(filterOptions = []) {
    const select = document.getElementById('sourceFilter');
    if (!select || !Array.isArray(filterOptions) || !filterOptions.length) return false;
    const current = select.value || String(CrmState?.filters?.source || '');
    const seen = new Set();
    const rows = filterOptions
        .map(option => ({ key: String(option?.key || '').trim(), label: String(option?.label || '').trim() }))
        .filter(option => option.key && option.label && !seen.has(option.key) && seen.add(option.key));
    if (!rows.length) return false;
    if (current && !seen.has(current)) rows.push({ key: current, label: getCustomerSourceLabel(current) });
    select.innerHTML = '<option value="">Усі джерела</option>'
        + rows.map(option => `<option value="${escapeHtml(option.key)}">${escapeHtml(option.label)}</option>`).join('');
    select.value = current;
    return true;
}

function customerSourceFilterLabel(value) {
    const select = document.getElementById('sourceFilter');
    const option = select ? [...select.options].find(item => item.value === value) : null;
    return option?.textContent?.trim() || getCustomerSourceLabel(value);
}

async function refreshCustomerSourceCatalog() {
    try {
        const context = customerBusinessContext();
        if (!customerSourceCatalogCache.has(context)) {
            const token = localStorage.getItem('pzp_token');
            const res = await fetch(customerApiUrl('/api/customers/source-catalog'), {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (!res.ok) return false;
            const payload = await res.json();
            customerSourceCatalogCache.set(context, {
                options: Array.isArray(payload?.options) ? payload.options : [],
                filterOptions: Array.isArray(payload?.filterOptions) ? payload.filterOptions : []
            });
        }
        const catalog = customerSourceCatalogCache.get(context);
        if (applyCustomerSourceFilterCatalog(catalog.filterOptions) && typeof renderCustomerFilterControls === 'function') {
            renderCustomerFilterControls();
        }
        return applyCustomerSourceCatalog(catalog.options);
    } catch {
        return false;
    }
}

function customerBookingProgramText(booking = {}) {
    return String(booking.programName || booking.label || booking.programCode || '').trim();
}

// C-05: history rows open the canonical booking card on the timeline, which
// calls showBookingDetails(...) for the id; the booking contract is unchanged.
function customerBookingOpenHref(booking = {}, customer = {}) {
    const id = String(booking.id || '').trim();
    if (!id) return null;
    const url = new URL('/', window.location.origin);
    const date = dateInputValue(booking.date);
    if (date) url.searchParams.set('date', date);
    url.searchParams.set('open', 'booking-details');
    url.searchParams.set('booking', id);
    return customerContextualizeHref(`${url.pathname}${url.search}`, customer.businessContext || customerBusinessContext());
}

function renderCustomerBookingRow(booking = {}, customer = {}, canViewRevenue = false, maysternyaMode = false) {
    const when = customerBookingDateTimeText(booking) || 'Дата не вказана';
    const program = customerBookingProgramText(booking) || (maysternyaMode ? 'Сесія' : 'Програма не вказана');
    const room = String(booking.room || booking.resourceName || booking.lineName || '').trim();
    const status = String(booking.status || '').trim().toLowerCase();
    const statusText = status && status !== 'confirmed' ? customerBookingStatusLabel(status) : '';
    const price = canViewRevenue
        ? (booking.price == null || Number(booking.price) < 0 ? 'Вартість не вказана' : formatMoney(Number(booking.price)))
        : '';
    const inner = `<span class="customer-booking-when">${escapeHtml(when)}</span>
        <span class="customer-booking-program">${escapeHtml(program)}</span>
        ${room ? `<span class="customer-booking-room">${escapeHtml(room)}</span>` : ''}
        ${statusText ? `<span class="customer-booking-status ${escapeHtml(status)}">${escapeHtml(statusText)}</span>` : ''}
        ${price ? `<span class="customer-booking-price">${escapeHtml(price)}</span>` : ''}`;
    const href = customerBookingOpenHref(booking, customer);
    return href
        ? `<a class="detail-booking-row customer-booking-row" href="${escapeHtml(href)}" aria-label="${escapeHtml(`Відкрити бронювання: ${when}, ${program}`)}">${inner}</a>`
        : `<div class="detail-booking-row customer-booking-row">${inner}</div>`;
}

// Block 2: the nearest celebration and the children.
function renderCustomerCardEventBlock(customer = {}, maysternyaMode = false) {
    const booking = customer.nextBookingDate
        ? pickCustomerHeaderBooking(customer.bookings, customer.metricsAsOf, customer.nextBookingDate)
        : null;
    let nearest;
    if (booking) {
        nearest = `<div class="detail-bookings customer-card-nearest">${renderCustomerBookingRow(booking, customer, false, maysternyaMode)}</div>`;
    } else if (customer.nextBookingDate) {
        nearest = `<p class="customer-card-nearest-date"><strong>${escapeHtml(formatDateOnly(customer.nextBookingDate))}</strong> · деталі поза останніми 50 записами історії</p>`;
    } else {
        nearest = `<p class="customer-card-empty">${maysternyaMode ? 'Запланованих записів немає' : 'Запланованих свят немає'}</p>`;
    }
    return `<section class="detail-section customer-card-block customer-card-event" aria-labelledby="customerCardEventTitle">
        <h4 id="customerCardEventTitle">${maysternyaMode ? 'Найближчий запис' : 'Найближче свято'}</h4>
        ${nearest}
        ${maysternyaMode ? '' : renderCustomerChildrenSection(customer)}
    </section>`;
}

// X-05: the customer's leads from lead_customer_links, newest first.
function customerCardLeads(customer = {}) {
    const leads = Array.isArray(customer.leadLinks) ? customer.leadLinks.filter(lead => lead?.id) : [];
    if (leads.length) return leads;
    return customer.leadId
        ? [{ id: customer.leadId, pipelineStage: customer.leadPipelineStage || null, status: customer.leadStatus || null }]
        : [];
}

function renderCustomerCardLeads(customer = {}) {
    const leads = customerCardLeads(customer);
    if (!leads.length) return '<p class="customer-card-empty">Лідів немає</p>';
    return `<ul class="customer-lead-list">${leads.map(lead => {
        const stage = customerPipelineStageMeta({ leadPipelineStage: lead.pipelineStage, leadId: lead.id });
        const date = lead.eventDate
            ? `свято ${formatDateOnly(lead.eventDate)}`
            : (lead.createdAt ? `від ${formatDate(lead.createdAt)}` : '');
        return `<li><a class="customer-lead-link" href="${escapeHtml(leadCrmLinkForCustomer(lead.id))}" aria-label="${escapeHtml(`Відкрити лід: ${stage.label}${date ? `, ${date}` : ''}`)}">
            <span class="customer-lead-stage ${escapeHtml(stage.cls)}">${escapeHtml(stage.label)}</span>
            ${date ? `<span class="customer-lead-date">${escapeHtml(date)}</span>` : ''}
            <span class="customer-lead-open" aria-hidden="true">Відкрити</span>
        </a></li>`;
    }).join('')}</ul>`;
}

// Block 3: notes (pinned + journal with a reliable add form) and leads.
function renderCustomerCardNotesLeadsBlock(customer = {}) {
    const id = Number(customer.id);
    return `<section class="detail-section customer-card-block customer-card-notes-leads" aria-labelledby="customerCardNotesTitle">
        <h4 id="customerCardNotesTitle">Нотатки й ліди</h4>
        <div class="customer-card-columns">
            <div class="customer-card-notes">
                ${customer.notes ? `<div class="customer-card-note-pinned">${escapeHtml(customer.notes)}</div>` : ''}
                <form class="customer-note-form" data-customer-note-form="${id}" novalidate>
                    <label class="customer-note-label" for="customerNoteInput">Нова нотатка</label>
                    <textarea id="customerNoteInput" rows="2" maxlength="2000" aria-describedby="customerNoteError"></textarea>
                    <div id="customerNoteError" class="customer-note-error" role="alert" hidden></div>
                    <button type="submit" class="btn-page-secondary customer-note-submit">Додати нотатку</button>
                </form>
                <div id="detailComms" class="comm-timeline" aria-live="polite"><div class="customer-card-empty">Завантаження…</div></div>
            </div>
            <div class="customer-card-leads">
                <h5>Ліди</h5>
                ${renderCustomerCardLeads(customer)}
            </div>
        </div>
    </section>`;
}

function customerCertificateStatusLabel(status) {
    if (status === 'active') return 'Активний';
    if (status === 'used') return 'Використано';
    return 'Неактивний';
}

// Block 4: booking history (clickable) and certificates.
function renderCustomerCardHistoryBlock(customer = {}, canViewRevenue = false, maysternyaMode = false) {
    const bookings = Array.isArray(customer.bookings) ? customer.bookings : [];
    const certificates = !maysternyaMode && Array.isArray(customer.certificates) ? customer.certificates : [];
    const history = bookings.length
        ? customerBookingHistoryHtml(customer, canViewRevenue)
        : `<p class="customer-card-empty">${maysternyaMode ? 'Записів ще не було' : 'Бронювань ще не було'}</p>`;
    const certificatesHtml = certificates.length
        ? `<h5>Сертифікати</h5><div class="detail-bookings">${certificates.map(cert => `<div class="detail-booking-row customer-booking-row">
            <span class="customer-booking-when">${escapeHtml(cert.certCode)}</span>
            <span class="customer-booking-program">${escapeHtml(cert.displayValue)}</span>
            <span class="customer-booking-status">${escapeHtml(customerCertificateStatusLabel(cert.status))}</span>
            <span class="customer-booking-price">до ${escapeHtml(formatDate(cert.validUntil))}</span>
        </div>`).join('')}</div>`
        : '';
    return `<section class="detail-section customer-card-block customer-card-history" aria-labelledby="customerCardHistoryTitle">
        <h4 id="customerCardHistoryTitle">${maysternyaMode ? 'Історія сесій' : 'Історія бронювань'}</h4>
        ${history}
        ${bookings.length >= 50 ? '<p class="customer-card-empty">Показано останні 50</p>' : ''}
        ${maysternyaMode ? '' : '<div class="event-feedback" data-event-feedback hidden></div><section class="booking-chat-notes" data-customer-chat-notes aria-label="З чату" hidden></section>'}
        ${certificatesHtml}
    </section>`;
}

const CUSTOMER_JOURNAL_TYPE_LABELS = { call: 'Дзвінок', sms: 'Повідомлення', telegram: 'Telegram', email: 'Пошта', note: 'Нотатка', meeting: 'Зустріч' };

function renderCustomerJournal(entries) {
    if (entries === null) return '<div class="customer-card-empty customer-note-error-text">Нотатки не завантажились. Відкрийте картку ще раз.</div>';
    if (!entries.length) return '<div class="customer-card-empty">Нотаток ще немає</div>';
    return entries.map(entry => `<div class="comm-entry">
        <span class="comm-icon">${escapeHtml(CUSTOMER_JOURNAL_TYPE_LABELS[entry.type] || 'Нотатка')}</span>
        <span class="comm-text">${escapeHtml(entry.summary)}</span>
        <span class="comm-date">${escapeHtml([formatDate(entry.created_at || entry.createdAt), entry.created_by_name || ''].filter(Boolean).join(' · '))}</span>
    </div>`).join('');
}

async function refreshCustomerJournal(customerId, isCurrent = () => true) {
    const entries = await loadCommunications(customerId);
    if (!isCurrent()) return;
    const commsEl = document.getElementById('detailComms');
    if (commsEl) commsEl.innerHTML = renderCustomerJournal(entries);
}

// C-11: the note is saved only after the server confirms; on failure the text stays.
async function submitCustomerNote(customerId, form) {
    const textarea = form?.querySelector('textarea');
    const errorEl = form?.querySelector('.customer-note-error');
    const button = form?.querySelector('[type="submit"]');
    const showError = message => {
        if (errorEl) {
            errorEl.textContent = message;
            errorEl.hidden = false;
        }
        textarea?.setAttribute('aria-invalid', 'true');
        textarea?.focus();
    };
    if (errorEl) {
        errorEl.hidden = true;
        errorEl.textContent = '';
    }
    textarea?.removeAttribute('aria-invalid');
    if (!guardCustomerWrite('додавати нотатки')) return false;
    const draftKey = customerNoteKey(customerId);
    const summary = String(textarea?.value || '').trim();
    if (!summary) {
        showError('Напишіть текст нотатки');
        return false;
    }
    if (form.dataset.saving === 'true') return false;
    form.dataset.saving = 'true';
    if (button) button.disabled = true;
    try {
        const token = localStorage.getItem('pzp_token');
        const res = await fetch(customerApiUrl(`/api/customers/${customerId}/communications`), {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'note', direction: 'internal', summary })
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok || payload.success === false) throw new Error(res.status < 500 && payload.error ? payload.error : 'Нотатку не збережено. Спробуйте ще раз.');
        if (customerNoteDrafts.get(draftKey)?.trim() === summary) customerNoteDrafts.delete(draftKey);
        if (textarea?.value.trim() === summary) textarea.value = '';
        showNotification('Нотатку збережено');
        await refreshCustomerJournal(customerId, () => form.isConnected);
        return true;
    } catch (err) {
        const message = err?.message && !/fetch|network/i.test(err.message)
            ? err.message
            : 'Нотатку не збережено: немає звʼязку. Текст лишився в полі.';
        showError(message);
        showNotification(message, 'error');
        return false;
    } finally {
        delete form.dataset.saving;
        if (button) button.disabled = false;
    }
}

const customerNoteDrafts = new Map();

function customerNoteKey(id) {
    return [customerBusinessContext(), currentCustomerUser()?.id, id].join(':');
}

function bindCustomerNoteForm(root, customerId) {
    const form = root?.querySelector?.(`[data-customer-note-form="${Number(customerId)}"]`);
    if (!form) return;
    const key = customerNoteKey(customerId);
    const field = form.querySelector('textarea');
    if (field) {
        field.value = customerNoteDrafts.get(key) || '';
        field.addEventListener('input', () => {
            if (field.value) customerNoteDrafts.set(key, field.value);
            else customerNoteDrafts.delete(key);
        });
    }
    form.addEventListener('submit', event => {
        event.preventDefault();
        submitCustomerNote(customerId, form);
    });
    form.querySelector('textarea')?.addEventListener('keydown', event => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            submitCustomerNote(customerId, form);
        }
    });
}

// C-19 (card and form): native <dialog> elements kept in sync with the shared
// focus trap from js/ui.js, so stacked confirms and toasts stay usable.
function customerDialogLifecycle(onRequestClose) {
    return {
        show(el) {
            el.classList.remove('hidden');
            if (typeof el.show === 'function' && !el.open) {
                try { el.show(); } catch { /* already open */ }
            }
        },
        hide(el) {
            el.classList.add('hidden');
            if (typeof el.close === 'function' && el.open) {
                try { el.close(); } catch { /* already closed */ }
            }
        },
        onRequestClose
    };
}

function openCustomerDialog(modal, trigger = null, options = {}) {
    if (!modal) return;
    const lifecycle = customerDialogLifecycle(options.onRequestClose);
    if (typeof openModal === 'function') {
        openModal(modal, trigger, { ...lifecycle, initialFocus: options.initialFocus });
    } else {
        lifecycle.show(modal);
    }
}

function hideCustomerDialog(modal) {
    if (!modal) return;
    const lifecycle = customerDialogLifecycle();
    if (typeof closeModal === 'function') closeModal(modal, { force: true, hide: lifecycle.hide });
    else lifecycle.hide(modal);
    if (!modal.classList.contains('hidden')) lifecycle.hide(modal);
}

const CUSTOMER_TABS = Object.freeze(['list', 'calls', 'repeat', 'duplicates', 'nps', 'children-review', 'bulk']);
const CUSTOMER_TAB_ALIASES = Object.freeze({ rfm: 'repeat' });
// Filter state key -> short URL parameter. The list keeps these in the address so F5 and shared links restore it.
const CUSTOMER_URL_FILTER_PARAMS = Object.freeze({
    search: 'q',
    tag: 'tag',
    birthdayMonth: 'month',
    source: 'source',
    sortBy: 'sort',
    dateFrom: 'from',
    dateTo: 'to',
    archived: 'archived'
});
const CUSTOMER_URL_OWNED_PARAMS = Object.freeze([
    ...Object.values(CUSTOMER_URL_FILTER_PARAMS),
    'segment', 'repeatPage', 'repeatSort', 'search', 'page', 'open', 'highlight', 'tab', 'journey', 'minVisits', 'maxVisits'
]);

function normalizeCustomerTab(tab) {
    const value = CUSTOMER_TAB_ALIASES[tab] || tab;
    return CUSTOMER_TABS.includes(value) ? value : '';
}

// X-11: '' = active customers (default), 'only' = the archive.
function normalizeCustomerArchivedFilter(value) {
    return String(value || '').trim() === 'only' ? 'only' : '';
}

function normalizeCustomerBirthdayMonth(value) {
    const month = Number.parseInt(value, 10);
    return Number.isInteger(month) && month >= 1 && month <= 12 ? month : '';
}

function customerUrlForState() {
    const url = new URL(window.location.href);
    const params = url.searchParams;
    CUSTOMER_URL_OWNED_PARAMS.forEach(key => params.delete(key));
    params.set('businessContext', customerBusinessContext());
    const tab = normalizeCustomerTab(CrmState.activeTab) || 'list';
    if (tab !== 'list') params.set('tab', tab);
    if (tab === 'repeat') {
        params.set('segment', CrmState.repeatSalesSegment || 'lapsed');
        if (CrmState.repeatPage > 1) params.set('repeatPage', CrmState.repeatPage);
        if (CrmState.repeatSort) params.set('repeatSort', CrmState.repeatSort);
    }
    const filters = CrmState.filters || {};
    Object.entries(CUSTOMER_URL_FILTER_PARAMS).forEach(([key, param]) => {
        if (tab === 'repeat') return;
        const value = String(filters[key] ?? '').trim();
        if (!value || (key === 'sortBy' && value === 'updated_at')) return;
        params.set(param, value);
    });
    if (tab !== 'repeat' && hasVisitBound(filters.minVisits)) params.set('minVisits', filters.minVisits);
    if (tab !== 'repeat' && hasVisitBound(filters.maxVisits)) params.set('maxVisits', filters.maxVisits);
    if (tab === 'list' && CrmState.page > 1) params.set('page', CrmState.page);
    if (CrmState.openCustomerId) params.set('open', CrmState.openCustomerId);
    if (/(?:^#|[?&])id=\d+/.test(url.hash)) url.hash = '';
    return url;
}

function syncCustomerUrl() {
    if (!window.history?.replaceState) return;
    const url = customerUrlForState();
    const next = `${url.pathname}${url.search}${url.hash}`;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== current) window.history.replaceState(window.history.state, '', next);
}

function readCustomerFiltersFromUrl(params = new URLSearchParams(window.location.search)) {
    const filters = defaultCustomerFilters();
    filters.search = String(params.get('q') || params.get('search') || '').trim();
    filters.source = String(params.get('source') || '').trim();
    filters.sortBy = String(params.get('sort') || 'updated_at').trim() || 'updated_at';
    filters.dateFrom = (params.get('from') || '').trim();
    filters.dateTo = (params.get('to') || '').trim();
    filters.minVisits = parseCustomerVisitBound(params.get('minVisits'));
    filters.maxVisits = parseCustomerVisitBound(params.get('maxVisits'));
    const tag = String(params.get('tag') || '').trim();
    // Old links carry birthday months as system tags; they become the month filter.
    const tagMonth = customerBirthdayMonthFromTag(tag);
    filters.birthdayMonth = normalizeCustomerBirthdayMonth(params.get('month')) || tagMonth || '';
    filters.tag = tagMonth || tag === 'Іменинник' ? '' : tag;
    filters.archived = normalizeCustomerArchivedFilter(params.get('archived'));
    return filters;
}

function resetCustomerBusinessScopedState() {
    const previous = CrmState.filters || {};
    CrmState.filters = {
        ...defaultCustomerFilters(),
        search: previous.search || '',
        sortBy: previous.sortBy || 'updated_at'
    };
    CrmState.page = 1;
    CrmState.pages = 1;
    CrmState.openCustomerId = null;
    CrmState.stats = null;
    CrmState.childrenReview = null;
    CrmState.childrenReviewEditor = null;
    CrmState.repeatSales = null;
    CrmState.repeatSalesSegment = 'lapsed';
    CrmState.repeatPage = 1;
    CrmState.repeatSort = '';
    invalidateBulkPreview();
    setCustomerFilterInputsFromState();
}

function getCustomerDeepLinkId() {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = parseInt(params.get('open') || params.get('highlight'), 10);
    if (Number.isInteger(fromQuery) && fromQuery > 0) return fromQuery;

    const hashMatch = (window.location.hash || '').match(/(?:^#|[?&])id=(\d+)/);
    if (hashMatch) {
        const fromHash = parseInt(hashMatch[1], 10);
        if (Number.isInteger(fromHash) && fromHash > 0) return fromHash;
    }
    return null;
}

function highlightCustomerRow(customerId) {
    const row = document.querySelector(`tr[data-id="${Number(customerId)}"]`);
    if (!row) return;
    row.classList.add('is-highlighted');
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// The card owns ?open=: every way of opening it goes through here.
function openCustomerCard(customerId) {
    const id = Number.parseInt(customerId, 10);
    if (!Number.isInteger(id) || id <= 0) return Promise.resolve();
    CrmState.openCustomerId = id;
    syncCustomerUrl();
    return renderCustomerDetail(id);
}

function openCustomerDeepLink() {
    const customerId = getCustomerDeepLinkId();
    if (!customerId) return;
    openCustomerCard(customerId);
    requestAnimationFrame(() => highlightCustomerRow(customerId));
}

function isCustomerDetailVisible(modal) {
    if (!modal || !modal.isConnected) return false;
    if (modal.hidden || modal.classList.contains('hidden')) return false;
    return modal.tagName !== 'DIALOG' || modal.open;
}

// Removes ?open= when the card closes, whatever closes it (button, Esc, backdrop).
function bindCustomerDetailUrlSync() {
    const modal = document.getElementById('customerDetailModal');
    if (!modal || modal.dataset.customerUrlSyncBound === 'true' || typeof MutationObserver !== 'function') return;
    modal.dataset.customerUrlSyncBound = 'true';
    const observer = new MutationObserver(() => {
        if (isCustomerDetailVisible(modal) || !CrmState.openCustomerId) return;
        CrmState.openCustomerId = null;
        syncCustomerUrl();
    });
    observer.observe(modal, { attributes: true, attributeFilter: ['class', 'hidden', 'open'] });
}

function customerCreateHandoffRequestFromUrl(params = new URLSearchParams()) {
    const api = window.CrmCreateHandoff;
    if (!api) return null;
    const currentRequest = api.readRequestFromUrl?.(window.location.href);
    if (currentRequest?.entity === 'customer') return currentRequest;

    const token = String(params.get(CUSTOMER_CREATE_HANDOFF_PARAM) || '').trim();
    if (!token) return null;
    try {
        return api.createRequest({
            entity: 'customer',
            businessContext: customerBusinessContext(),
            token,
            returnPath: params.get(api.RETURN_PARAM) || ''
        });
    } catch (err) {
        console.warn('Invalid customer create handoff request', err);
        return null;
    }
}

function readCustomerCreateDeepLinkOptions() {
    const params = new URLSearchParams(window.location.search);
    if (params.get(CUSTOMER_CREATE_ACTION_PARAM) !== 'create') return null;
    return {
        origin: String(params.get(CUSTOMER_CREATE_ORIGIN_PARAM) || '').trim(),
        handoffRequest: customerCreateHandoffRequestFromUrl(params)
    };
}

function clearCustomerCreateUrlParams() {
    if (!window.history || !window.location) return;
    const url = new URL(window.location.href);
    const before = url.search;
    [CUSTOMER_CREATE_ACTION_PARAM, CUSTOMER_CREATE_ORIGIN_PARAM, CUSTOMER_CREATE_HANDOFF_PARAM].forEach(key => {
        url.searchParams.delete(key);
    });
    const handoffApi = window.CrmCreateHandoff;
    [
        handoffApi?.HANDOFF_PARAM,
        handoffApi?.TOKEN_PARAM,
        handoffApi?.CONTEXT_PARAM,
        handoffApi?.ENTITY_PARAM,
        handoffApi?.RETURN_PARAM
    ].filter(Boolean).forEach(key => url.searchParams.delete(key));
    if (url.search === before) return;
    const previousState = window.history.state && typeof window.history.state === 'object' ? window.history.state : {};
    window.history.replaceState({ ...previousState, customerCreateDeepLinkConsumed: true }, '', `${url.pathname}${url.search}${url.hash}`);
}

function maybeOpenCustomerCreateFromUrl() {
    const options = readCustomerCreateDeepLinkOptions();
    if (!options) return false;
    if (!canCreateCustomer()) {
        if (typeof showNotification === 'function') showNotification('Немає прав створювати клієнтів.', 'error');
        clearCustomerCreateUrlParams();
        return true;
    }
    openEditModal(null, options);
    clearCustomerCreateUrlParams();
    return true;
}
function hasVisitBound(value) {
    return value !== null && value !== undefined && value !== '';
}

function parseCustomerVisitBound(value) {
    if (!hasVisitBound(value)) return null;
    const parsed = parseInt(value, 10);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function customerBirthdayMonthFromTag(tag) {
    const text = String(tag || '').trim();
    const index = BIRTHDAY_MONTH_NAMES.findIndex(monthName => text === `Іменинники ${monthName}`);
    return index >= 0 ? index + 1 : '';
}

function customerBirthdayTagForMonth(month) {
    const value = normalizeCustomerBirthdayMonth(month);
    return value ? `Іменинники ${BIRTHDAY_MONTH_NAMES[value - 1]}` : '';
}

function currentKyivMonth() {
    try {
        const value = Number.parseInt(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', month: '2-digit' }).format(new Date()), 10);
        if (Number.isInteger(value) && value >= 1 && value <= 12) return value;
    } catch {
        // Browser fallback keeps the UI usable even if Intl timezone data is unavailable.
    }
    return new Date().getMonth() + 1;
}

// The list API accepts one `tag`: a chosen birthday month replaces the manual tag and vice versa.
function customerListTagParam(filters = CrmState.filters) {
    return customerBirthdayTagForMonth(filters.birthdayMonth) || filters.tag || '';
}

function renderBirthdayMonthOptions(selected = '') {
    const value = normalizeCustomerBirthdayMonth(selected);
    return [
        `<option value="">Усі</option>`,
        ...BIRTHDAY_MONTH_TITLES.map((title, index) => {
            const month = index + 1;
            const suffix = month === currentKyivMonth() ? ' (цей місяць)' : '';
            return `<option value="${month}"${month === value ? ' selected' : ''}>${title}${suffix}</option>`;
        })
    ].join('');
}

const CUSTOMER_FILTER_INPUT_IDS = Object.freeze({
    search: 'customerSearchInput',
    source: 'sourceFilter',
    sortBy: 'sortFilter',
    dateFrom: 'dateFromFilter',
    dateTo: 'dateToFilter',
    tag: 'tagFilter',
    birthdayMonth: 'birthdayMonthFilter',
    archived: 'archiveFilter'
});

function setCustomerFilterInputsFromState() {
    const filters = CrmState.filters || {};
    Object.entries(CUSTOMER_FILTER_INPUT_IDS).forEach(([key, id]) => {
        const el = document.getElementById(id);
        if (!el) return;
        const fallback = key === 'sortBy' ? 'updated_at' : '';
        el.value = String(filters[key] ?? '') || fallback;
    });
    renderCustomerFilterControls();
}

function applyInitialCustomerQueryParams() {
    const params = new URLSearchParams(window.location.search);
    CrmState.filters = readCustomerFiltersFromUrl(params);
    if (params.get('tab') === 'repeat') {
        CrmState.repeatSalesSegment = params.get('segment') === 'regular' ? 'regular' : 'lapsed';
        const repeatPage = Number(params.get('repeatPage'));
        CrmState.repeatPage = Number.isSafeInteger(repeatPage) && repeatPage > 0 ? repeatPage : 1;
        CrmState.repeatSort = ['last', 'count'].includes(params.get('repeatSort')) ? params.get('repeatSort') : '';
    }
    const page = Number.parseInt(params.get('page'), 10);
    CrmState.page = Number.isInteger(page) && page > 1 ? page : 1;
    setCustomerFilterInputsFromState();
    return normalizeCustomerTab(params.get('tab') || '');
}

function getCustomerActiveFilterChips() {
    const f = CrmState.filters || {};
    const chips = [];
    if (hasVisitBound(f.minVisits) || hasVisitBound(f.maxVisits)) {
        const from = hasVisitBound(f.minVisits) ? `від ${f.minVisits}` : '';
        const to = hasVisitBound(f.maxVisits) ? `до ${f.maxVisits}` : '';
        chips.push({ key: 'visits', label: 'Бронювань', value: [from, to].filter(Boolean).join(' ') });
    }
    if (f.search) chips.push({ key: 'search', label: 'Пошук', value: f.search });
    if (f.birthdayMonth) chips.push({ key: 'birthdayMonth', label: 'Іменинники', value: BIRTHDAY_MONTH_TITLES[f.birthdayMonth - 1] || '' });
    if (f.tag) chips.push({ key: 'tag', label: 'Тег', value: f.tag });
    if (f.source) chips.push({ key: 'source', label: 'Джерело', value: customerSourceFilterLabel(f.source) });
    if (f.dateFrom) chips.push({ key: 'dateFrom', label: 'Останнє свято від', value: formatDateOnly(f.dateFrom) });
    if (f.dateTo) chips.push({ key: 'dateTo', label: 'Останнє свято до', value: formatDateOnly(f.dateTo) });
    if (f.archived === 'only') chips.push({ key: 'archived', label: 'Показано', value: 'Архів' });
    return chips;
}

function getCustomerFilterSummary() {
    return getCustomerActiveFilterChips();
}

function renderCustomerFilterControls() {
    const chipsEl = document.getElementById('customerFilterChips');
    const countEl = document.getElementById('customerFilterCount');
    const chips = getCustomerActiveFilterChips();
    if (countEl) {
        countEl.textContent = String(chips.length);
        countEl.hidden = chips.length === 0;
    }
    if (!chipsEl) return;
    const found = Number.isFinite(Number(CrmState.total)) ? Number(CrmState.total) : 0;
    chipsEl.innerHTML = `
        <span class="customer-result-count" role="status">Знайдено: ${found.toLocaleString('uk-UA')}</span>
        ${chips.map(chip => `
            <span class="customer-filter-chip">
                <span>${escapeHtml(chip.label)}: ${escapeHtml(chip.value)}</span>
                <button type="button" data-customer-filter-remove="${escapeHtml(chip.key)}" aria-label="Прибрати фільтр ${escapeHtml(chip.label)}">×</button>
            </span>
        `).join('')}
        ${chips.length ? '<button type="button" class="customer-filter-reset" data-customer-filter-reset>Скинути фільтри</button>' : ''}
    `;
}

async function clearCustomerFilterCondition(key) {
    if (!key) return;
    clearTimeout(searchTimeout);
    const defaults = defaultCustomerFilters();
    if (key === 'visits') {
        CrmState.filters.minVisits = null;
        CrmState.filters.maxVisits = null;
    } else if (Object.hasOwn(defaults, key)) {
        CrmState.filters[key] = defaults[key];
    }
    CrmState.page = 1;
    setCustomerFilterInputsFromState();
    await reloadCustomers();
}

async function resetCustomerFilters() {
    clearTimeout(searchTimeout);
    CrmState.filters = defaultCustomerFilters();
    CrmState.page = 1;
    setCustomerFilterInputsFromState();
    await reloadCustomers();
}

async function applyCustomerFilterChange(key, value) {
    clearTimeout(searchTimeout);
    const search = document.getElementById('customerSearchInput');
    if (search) CrmState.filters.search = search.value.trim().replace(/\s+/g, ' ');
    CrmState.filters[key] = value;
    if (key === 'birthdayMonth' && value) CrmState.filters.tag = '';
    if (key === 'tag' && value) CrmState.filters.birthdayMonth = '';
    CrmState.page = 1;
    setCustomerFilterInputsFromState();
    await reloadCustomers();
}

function normalizeCustomerTagCatalogItem(item = {}) {
    const tag = String(item.tag || '').trim();
    if (!tag) return null;
    const count = Number.parseInt(item.count, 10);
    return {
        tag,
        color: item.color || '#6B7280',
        count: Number.isFinite(count) ? count : 0,
        liveBirthday: item.liveBirthday === true,
        system: Boolean(item.system || item.source === 'system'),
        systemKey: item.systemKey || item.system_key || null
    };
}

function mergeCustomerTagCatalogItem(existing, normalized) {
    return {
        ...(existing || {}),
        ...normalized,
        count: normalized.liveBirthday ? normalized.count
            : existing?.liveBirthday ? existing.count : Math.max(existing?.count || 0, normalized.count || 0),
        liveBirthday: Boolean(existing?.liveBirthday || normalized.liveBirthday),
        system: Boolean(existing?.system || normalized.system),
        systemKey: existing?.systemKey || normalized.systemKey || null
    };
}

function getCustomerTagCatalog({ includeBirthdaySystemTags = false } = {}) {
    const byTag = new Map();
    [
        ...(CrmState.predefinedTags || []),
        ...(CrmState.tags || []),
        ...(includeBirthdaySystemTags ? BIRTHDAY_SYSTEM_TAGS : [])
    ].forEach(item => {
        const normalized = normalizeCustomerTagCatalogItem(item);
        if (!normalized) return;
        byTag.set(normalized.tag, mergeCustomerTagCatalogItem(byTag.get(normalized.tag), normalized));
    });
    return [...byTag.values()]
        .filter(item => includeBirthdaySystemTags || !item.system)
        .sort((a, b) => a.tag.localeCompare(b.tag, 'uk'));
}

function renderCustomerTagOptions(selectedValue = '', emptyLabel = 'Усі теги', options = {}) {
    const selected = String(selectedValue || '').trim();
    // Birthday months have their own filter; this list holds only manual tags.
    const catalog = getCustomerTagCatalog({ includeBirthdaySystemTags: Boolean(options.includeBirthdaySystemTags) });
    const hasSelected = selected && catalog.some(item => item.tag === selected);
    const rows = [
        `<option value="">${escapeHtml(emptyLabel)}</option>`,
        !hasSelected && selected ? `<option value="${escapeHtml(selected)}" selected>${escapeHtml(selected)}</option>` : '',
        ...catalog.map(item => {
            const label = item.count > 0 ? `${item.tag} (${item.count})` : item.tag;
            return `<option value="${escapeHtml(item.tag)}"${item.tag === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`;
        })
    ];
    return rows.filter(Boolean).join('');
}

function setCustomerTagSelectOptions(select, emptyLabel, selectedValue, options = {}) {
    if (!select) return;
    const selected = selectedValue !== undefined ? selectedValue : select.value;
    select.innerHTML = renderCustomerTagOptions(selected, emptyLabel, options);
    select.value = selected || '';
}

function renderCustomerTagFilters() {
    setCustomerTagSelectOptions(document.getElementById('tagFilter'), 'Усі теги', CrmState.filters.tag || '');
    const monthSelect = document.getElementById('birthdayMonthFilter');
    if (monthSelect) {
        monthSelect.innerHTML = renderBirthdayMonthOptions(CrmState.filters.birthdayMonth);
        monthSelect.value = String(CrmState.filters.birthdayMonth || '');
    }
}

function renderTagFilters() {
    renderCustomerTagFilters();
}

function customerTagCatalogItem(tag) {
    const normalized = String(tag || '').trim();
    if (!normalized) return null;
    return getCustomerTagCatalog().find(item => item.tag === normalized) || null;
}

function isCustomerSystemTag(item = {}) {
    return Boolean(item.system || item.source === 'system' || item.systemKey || item.system_key);
}

function customerTagStyle(item = {}) {
    const color = escapeHtml(item.color || '#6B7280');
    return `background:${color}20;color:${color};border:1px solid ${color}40`;
}

function renderCustomerTagPill(item = {}, options = {}) {
    const tag = String(item.tag || '').trim();
    if (!tag) return '';
    const isSystem = isCustomerSystemTag(item);
    const classes = ['crm-tag-pill', isSystem ? 'crm-tag-pill--system' : ''].filter(Boolean).join(' ');
    const sourceAttr = isSystem ? 'system' : 'manual';
    const marker = isSystem
        ? '<span class="crm-tag-system-marker" aria-label="Автоматичний тег, керується датою народження" title="Керується датою народження">авто</span>'
        : '';
    const remove = options.removable && !isSystem && options.customerId && item.id
        ? `<button type="button" class="crm-tag-remove" onclick="removeTag(${options.customerId},${item.id},this)" aria-label="Прибрати тег ${escapeHtml(tag)}">×</button>`
        : '';
    const title = isSystem ? 'Керується датою народження' : '';
    if (options.filterable) {
        return `<button type="button" class="${classes} crm-tag-filter" data-customer-tag-filter="${escapeHtml(tag)}"
            aria-label="Фільтрувати клієнтів: ${escapeHtml(tag)}" data-tag-source="${sourceAttr}"
            style="${customerTagStyle(item)}" title="Фільтрувати клієнтів: ${escapeHtml(tag)}">${escapeHtml(tag)}${marker}</button>`;
    }
    return `<span class="${classes}" data-tag-source="${sourceAttr}" style="${customerTagStyle(item)}"${title ? ` title="${title}"` : ''}>${escapeHtml(tag)}${marker}${remove}</span>`;
}

function normalizeCustomerEditTag(item) {
    if (typeof item === 'object' && isCustomerSystemTag(item)) return null;
    const tag = String(typeof item === 'string' ? item : (item?.tag || '')).trim();
    if (!tag) return null;
    const catalogItem = customerTagCatalogItem(tag);
    return {
        tag,
        color: (typeof item === 'object' && item?.color) || catalogItem?.color || '#6B7280'
    };
}

function setCustomerEditingTags(tags = []) {
    const byTag = new Map();
    (Array.isArray(tags) ? tags : []).forEach(item => {
        const normalized = normalizeCustomerEditTag(item);
        if (!normalized) return;
        byTag.set(normalized.tag, {
            ...(byTag.get(normalized.tag) || {}),
            ...normalized
        });
    });
    CrmState.editingTags = [...byTag.values()].sort((a, b) => a.tag.localeCompare(b.tag, 'uk'));
}

function serializedCustomerEditingTags() {
    return JSON.stringify(CrmState.editingTags.map(item => ({
        tag: item.tag,
        color: item.color || '#6B7280'
    })).sort((a, b) => a.tag.localeCompare(b.tag, 'uk')));
}

function renderCustomerEditTags() {
    const chips = document.getElementById('editTagsChips');
    const options = document.getElementById('editTagOptions');
    if (chips) {
        chips.innerHTML = CrmState.editingTags.length
            ? CrmState.editingTags.map((item, index) => `
                <span class="crm-tag-pill" style="${customerTagStyle(item)}">
                    ${escapeHtml(item.tag)}
                    <button type="button" class="crm-tag-remove" data-edit-tag-remove="${index}" aria-label="Прибрати тег ${escapeHtml(item.tag)}">×</button>
                </span>
            `).join('')
            : '<span class="customer-edit-tags-empty">Теги не вибрані</span>';
    }
    if (options) {
        const selected = new Set(CrmState.editingTags.map(item => item.tag));
        const catalog = getCustomerTagCatalog();
        options.innerHTML = catalog.length
            ? catalog.map((item, index) => `<button type="button" class="crm-tag-option" data-edit-tag-option="${index}" ${selected.has(item.tag) ? 'disabled' : ''}>${escapeHtml(item.tag)}</button>`).join('')
            : '<span class="customer-edit-tags-empty">Каталог тегів порожній. Додайте власний тег нижче.</span>';
        options.querySelectorAll('[data-edit-tag-option]').forEach(button => {
            const item = catalog[Number.parseInt(button.dataset.editTagOption, 10)];
            if (!item) return;
            button.style.color = item.color;
            button.addEventListener('click', () => addCustomerEditTag(item));
        });
    }
}

function addCustomerEditTag(item) {
    const normalized = normalizeCustomerEditTag(item);
    if (!normalized) return;
    setCustomerEditingTags([...CrmState.editingTags, normalized]);
    renderCustomerEditTags();
}

function removeCustomerEditTag(index) {
    CrmState.editingTags = CrmState.editingTags.filter((_, i) => i !== index);
    renderCustomerEditTags();
}

function addCustomCustomerEditTag() {
    const input = document.getElementById('editCustomTagInput');
    const tag = input?.value.trim();
    if (!tag) return;
    addCustomerEditTag({ tag, color: '#6B7280' });
    if (input) input.value = '';
    syncCustomTagButton();
}

function syncCustomTagButton() {
    const button = document.getElementById('editCustomTagAddBtn');
    if (button) button.disabled = !document.getElementById('editCustomTagInput')?.value.trim();
}

function closeCustomerEditTagDropdown() {
    document.getElementById('editTagDropdown')?.classList.remove('is-open');
}

function bindCustomerEditTagTools() {
    if (bindCustomerEditTagTools.bound) return;
    bindCustomerEditTagTools.bound = true;
    document.getElementById('editAddTagBtn')?.addEventListener('click', () => {
        document.getElementById('editTagDropdown')?.classList.toggle('is-open');
    });
    document.getElementById('editCustomTagAddBtn')?.addEventListener('click', addCustomCustomerEditTag);
    document.getElementById('editCustomTagInput')?.addEventListener('input', syncCustomTagButton);
    document.getElementById('editCustomTagInput')?.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        addCustomCustomerEditTag();
    });
    document.getElementById('editTagsChips')?.addEventListener('click', (event) => {
        const button = event.target.closest('[data-edit-tag-remove]');
        if (!button) return;
        removeCustomerEditTag(Number.parseInt(button.dataset.editTagRemove, 10));
    });
}

function customerEmptyHtml() {
    const filters = getCustomerFilterSummary();
    if (filters.length === 1 && filters[0].key === 'archived') {
        const archiveTitle = 'В архіві нікого немає';
        return window.Explainability
            ? Explainability.renderEmptyState({ title: archiveTitle, message: '', clearAction: 'customers', clearLabel: 'Показати активних' })
            : archiveTitle;
    }
    if (window.Explainability) {
        return Explainability.renderEmptyState({
            icon: filters.length ? '🔍' : '👤',
            title: filters.length ? 'За цими фільтрами нікого немає' : 'Клієнтів ще немає',
            message: filters.length ? 'Змініть пошук або скиньте фільтри.' : 'Клієнт зʼявиться тут після створення або бронювання.',
            clearAction: filters.length ? 'customers' : '',
            clearLabel: 'Скинути фільтри'
        });
    }
    return filters.length ? 'За цими фільтрами нікого немає' : 'Клієнтів ще немає';
}

// ==========================================
// API CALLS
// ==========================================

async function fetchCustomers() {
    const requestSeq = ++customersRequestSeq;
    customersRequestController?.abort();
    const { dateFrom, dateTo } = CrmState.filters;
    // A link can carry a value that the native date input cannot display.
    const invalidDate = [dateFrom, dateTo].some(value => {
        if (!value) return false;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return true;
        const date = new Date(value + 'T00:00:00Z');
        return !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value;
    });
    const invalidRange = invalidDate || Boolean(dateFrom && dateTo && dateFrom > dateTo);
    const error = document.getElementById('customerRangeError');
    if (error) {
        error.hidden = !invalidRange;
        error.textContent = invalidDate ? 'Перевірте дати періоду. Список не оновлено.'
            : invalidRange ? 'Дата «від» пізніше за «до». Виправте період. Список не оновлено.' : '';
        for (const id of ['dateFromFilter', 'dateToFilter']) {
            document.getElementById(id)?.setAttribute('aria-invalid', String(invalidRange));
        }
    }
    if (invalidRange) {
        document.getElementById('customerTableBody')?.closest('table')?.removeAttribute('aria-busy');
        return false;
    }
    customersRequestController = typeof AbortController === 'function' ? new AbortController() : null;
    const token = localStorage.getItem('pzp_token');
    const params = new URLSearchParams();
    params.set('page', CrmState.page);
    params.set('limit', 50);
    const search = String(CrmState.filters.search || '').trim();
    if (search) params.set('search', search);
    if (CrmState.filters.source) params.set('source', CrmState.filters.source);
    if (CrmState.filters.sortBy) params.set('sortBy', CrmState.filters.sortBy);
    if (CrmState.filters.dateFrom) params.set('dateFrom', CrmState.filters.dateFrom);
    if (CrmState.filters.dateTo) params.set('dateTo', CrmState.filters.dateTo);
    const tag = customerListTagParam();
    if (tag) params.set('tag', tag);
    if (hasVisitBound(CrmState.filters.minVisits)) params.set('minVisits', CrmState.filters.minVisits);
    if (hasVisitBound(CrmState.filters.maxVisits)) params.set('maxVisits', CrmState.filters.maxVisits);
    if (CrmState.filters.archived === 'only') params.set('archived', 'only');

    const tableBody = document.getElementById('customerTableBody');
    const columnCount = tableBody?.closest('table')?.querySelectorAll('thead th').length || 6;
    const birthdaySummary = document.getElementById('customerBirthdaySegmentSummary');
    // Keep the current rows while typing; only an empty table shows the loading row.
    const table = tableBody?.closest('table');
    table?.setAttribute('aria-busy', 'true');
    if (tableBody && !tableBody.querySelector('tr.customer-list-row')) {
        tableBody.innerHTML = `<tr><td colspan="${columnCount}" class="empty-state" role="status">Завантаження…</td></tr>`;
    }

    try {
        const url = customerApiUrl(`/api/customers?${params}`);
        const options = { headers: { 'Authorization': `Bearer ${token}` }, signal: customersRequestController?.signal };
        let res = await fetch(url, options);
        // Renews an expired key in place; opens the login form only for a refused session.
        if (res.status === 401) res = await apiFetchWithAuthRetry(url, { ...options, authBusinessScope: false });
        if (!res) throw customerUserError('Не вдалося завантажити клієнтів.');
        const data = await res.json().catch(() => ({}));
        if (requestSeq !== customersRequestSeq) return false;
        if (res.status === 403) throw customerUserError('Немає доступу до клієнтів цього бізнесу.');
        if (!res.ok || !Array.isArray(data.customers)) throw customerUserError('Не вдалося завантажити клієнтів.');
        if (data.birthdaySegment && (!Number.isSafeInteger(data.birthdaySegment.familyCount)
            || !Number.isSafeInteger(data.birthdaySegment.childCount) || data.birthdaySegment.childCount < 0
            || data.birthdaySegment.familyCount !== data.total)) {
            throw customerUserError('Не вдалося порахувати іменинників. Спробуйте ще раз.');
        }
        CrmState.customers = data.customers || [];
        CrmState.total = data.total || 0;
        CrmState.pages = data.pages || 1;
        CrmState.page = data.page || 1;
        CrmState.birthdaySegment = data.birthdaySegment || null;
        if (birthdaySummary) {
            birthdaySummary.hidden = !data.birthdaySegment;
            birthdaySummary.textContent = data.birthdaySegment
                ? `Родин: ${data.birthdaySegment.familyCount}, дітей-іменинників: ${data.birthdaySegment.childCount}`
                : '';
        }
        return true;
    } catch (err) {
        if (err?.name === 'AbortError') return false;
        if (requestSeq === customersRequestSeq) {
            renderCustomerLoadError(tableBody, columnCount);
            throw err;
        }
        return false;
    } finally {
        if (requestSeq === customersRequestSeq) table?.removeAttribute('aria-busy');
    }
}

function customerUserError(message) {
    const error = new Error(message);
    error.userFacing = true;
    return error;
}

async function reloadCustomers() {
    try {
        const applied = await fetchCustomers();
        if (!applied) return false;
        renderCustomerTable();
        renderPagination();
        syncCustomerUrl();
        return true;
    } catch (err) {
        const tbody = document.getElementById('customerTableBody');
        if (tbody) {
            renderCustomerLoadError(tbody, tbody.closest('table')?.querySelectorAll('thead th').length || 6);
        }
        const pagination = document.getElementById('pagination');
        if (pagination) pagination.innerHTML = '';
        showNotification(err?.userFacing ? err.message : 'Не вдалося завантажити клієнтів. Перевірте звʼязок і спробуйте ще раз.', 'error');
        return false;
    }
}

async function applyCustomerTagFilter(tag) {
    await applyCustomerFilterChange('tag', String(tag || '').trim());
}

function renderCustomerLoadError(tableBody, columnCount) {
    if (!tableBody) return;
    tableBody.innerHTML = `<tr><td colspan="${columnCount}" class="empty-state" role="alert">Не вдалося завантажити клієнтів. <button type="button" class="btn-page-secondary" data-customers-retry>Повторити</button></td></tr>`;
    tableBody.querySelector('[data-customers-retry]')?.addEventListener('click', reloadCustomers);
}

async function fetchStats() {
    const token = localStorage.getItem('pzp_token');
    try {
        const res = await fetch(customerApiUrl('/api/customers/stats'), {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const data = await res.json().catch(() => ({}));
        CrmState.stats = res.ok && Number.isFinite(Number(data.total)) ? data : null;
    } catch {
        CrmState.stats = null;
    }
}

async function fetchCustomerTags() {
    const token = localStorage.getItem('pzp_token');
    try {
        const url = customerApiUrl('/api/customers/tags');
        const options = { headers: { 'Authorization': `Bearer ${token}` } };
        let res = await fetch(url, options);
        if (res.status === 401) res = await apiFetchWithAuthRetry(url, { ...options, authBusinessScope: false });
        if (!res) throw new Error('Session is not confirmed');
        const data = await res.json().catch(() => ({}));
        CrmState.tags = Array.isArray(data.tags) ? data.tags : [];
        CrmState.predefinedTags = Array.isArray(data.predefined) ? data.predefined : [];
    } catch (err) {
        console.warn('Customer tags catalog load failed', err);
        CrmState.tags = [];
        CrmState.predefinedTags = [];
    }
}

async function fetchRepeatSales(segment = CrmState.repeatSalesSegment, page = 1) {
    const token = localStorage.getItem('pzp_token');
    const params = new URLSearchParams({ segment, page: String(page) });
    if (CrmState.repeatSort) params.set('sort', CrmState.repeatSort);
    const res = await fetch(customerApiUrl(`/api/customers/repeat-sales?${params}`), {
        headers: { 'Authorization': `Bearer ${token}` }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(data.customers) || !data.counts) {
        throw new Error('Не вдалося завантажити список. Спробуйте ще раз.');
    }
    return data;
}

async function fetchCustomerDetail(id) {
    const token = localStorage.getItem('pzp_token');
    const res = await fetch(customerApiUrl(`/api/customers/${id}`), {
        headers: { 'Authorization': `Bearer ${token}` }
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(payload.error || 'Помилка завантаження клієнта');
    }
    return payload;
}

async function fetchCustomerCommunicationContext(id) {
    const token = localStorage.getItem('pzp_token');
    const res = await fetch(customerApiUrl(`/api/customers/${id}/communication-context`), {
        headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) throw new Error('communication context error');
    const data = await res.json();
    return data.context || null;
}

async function saveCustomer(data) {
    if (!guardCustomerWrite(CrmState.editingId ? 'редагувати клієнтів' : 'створювати клієнтів')) {
        throw new Error(customerReadOnlyMessage('редагувати клієнтів'));
    }
    const token = localStorage.getItem('pzp_token');
    const url = CrmState.editingId
        ? `/api/customers/${CrmState.editingId}`
        : '/api/customers';
    const method = CrmState.editingId ? 'PUT' : 'POST';

    const res = await fetch(customerApiUrl(url), {
        method,
        headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(customerPayload(data))
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
        const error = new Error(payload.error || 'Помилка збереження клієнта');
        error.code = payload.code;
        error.details = payload.details;
        throw error;
    }
    return payload;
}

// X-11: DELETE /api/customers/:id archives; POST /:id/restore brings the customer back.
// A non-2xx answer throws, so the page never reports success on 403/500.
function customerArchiveErrorMessage(res, payload, fallback) {
    if (res.status === 403) return 'Немає прав на цю дію з клієнтом.';
    if (res.status === 404) return 'Клієнта не знайдено. Оновіть список.';
    return (payload && typeof payload.error === 'string' && /[а-яіїєґ]/i.test(payload.error)) ? payload.error : fallback;
}

async function requestCustomerArchiveChange(id, { restore = false } = {}) {
    const actionLabel = restore ? 'відновлювати клієнтів' : 'архівувати клієнтів';
    if (!guardCustomerWrite(actionLabel)) {
        throw new Error(customerReadOnlyMessage(actionLabel));
    }
    const token = localStorage.getItem('pzp_token');
    const url = restore ? `/api/customers/${Number(id)}/restore` : `/api/customers/${Number(id)}`;
    const res = await fetch(customerApiUrl(url), {
        method: restore ? 'POST' : 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload?.success !== true) {
        throw new Error(customerArchiveErrorMessage(res, payload, restore ? 'Не вдалося відновити клієнта' : 'Не вдалося перенести клієнта в архів'));
    }
    return payload;
}

function deleteCustomer(id) {
    return requestCustomerArchiveChange(id);
}

function restoreCustomer(id) {
    return requestCustomerArchiveChange(id, { restore: true });
}

// ==========================================
// RENDERING
// ==========================================

function renderStats() {
    const el = document.getElementById('customerTotalCount');
    if (!el) return;
    const total = Number(CrmState.stats?.total);
    el.hidden = !Number.isFinite(total);
    el.textContent = Number.isFinite(total) ? `Клієнтів: ${total.toLocaleString('uk-UA')}` : '';
}

// Phone shown in the list and used for tel: links. Returns null when the value is not a dialable number.
function customerDialablePhone(phone) {
    const info = customerPhoneInfo(phone);
    return info.valid ? { tel: info.e164, text: String(phone).trim() } : null;
}

function renderCustomerPhoneLink(phone, options = {}) {
    const dialable = customerDialablePhone(phone);
    if (!dialable) {
        return phone ? `<span class="customer-list-phone">${escapeHtml(phone)} · перевірте номер</span>` : '<span class="customer-list-phone is-empty">Немає телефону</span>';
    }
    return `<a class="customer-list-phone customer-tel-link" href="tel:${escapeHtml(dialable.tel)}"
        aria-label="Подзвонити ${escapeHtml(options.name || '')} ${escapeHtml(dialable.text)}">${escapeHtml(dialable.text)}</a>`;
}

const CUSTOMER_CHANNEL_META = Object.freeze({
    telegram: { label: 'Telegram', icon: '<path d="M21 4 3 11l6 2 2 6 3-4 4 3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' },
    viber: { label: 'Viber', icon: '<path d="M7 4c1 0 2 2 2.5 3S9 9 8.5 9.5c1 2 2.5 3.5 4.5 4.5.5-.5 1.5-1 2.5-.5s3 1.5 3 2.5-1.5 3-3 3C9.5 19 5 14.5 5 8.5 5 6 6 4 7 4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' },
    whatsapp: { label: 'WhatsApp', icon: '<path d="M4 20l1.3-4A8 8 0 1 1 8 18.7z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' },
    instagram: { label: 'Instagram', icon: '<rect x="4" y="4" width="16" height="16" rx="5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="3.6" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="17" cy="7" r="1.1" fill="currentColor"/>' },
    facebook: { label: 'Facebook', icon: '<path d="M14 8h3V4h-3a4 4 0 0 0-4 4v3H7v4h3v5h4v-5h3l1-4h-4V8z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>' },
    tiktok: { label: 'TikTok', icon: '<path d="M14 4v10.5a3.5 3.5 0 1 1-3.5-3.5M14 4c.5 2.5 2.5 4 5 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' },
    other: { label: 'Omni', icon: '<path d="M4 5h16v11H9l-5 4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' }
});

function customerChannelKey(value) {
    const key = String(value || '').trim().toLowerCase();
    if (key.includes('telegram')) return 'telegram';
    if (key.includes('instagram')) return 'instagram';
    if (key.includes('viber')) return 'viber';
    if (key.includes('whatsapp')) return 'whatsapp';
    if (key.includes('facebook') || key === 'messenger') return 'facebook';
    if (key.includes('tiktok')) return 'tiktok';
    return CUSTOMER_CHANNEL_META[key] ? key : '';
}

function customerChannelExternalHref(channel, handle, phone) {
    const value = String(handle || '').trim();
    const username = value.replace(/^@+/, '');
    const dialable = customerDialablePhone(phone);
    if (/^https:\/\//i.test(value)) return value;
    if (channel === 'telegram' && /^[a-z][a-z0-9_]{3,}$/i.test(username)) return `https://t.me/${username}`;
    if (channel === 'instagram' && /^[a-z0-9_.]{1,30}$/i.test(username)) return `https://instagram.com/${username}`;
    if (channel === 'viber' && dialable) return `viber://chat?number=${encodeURIComponent(dialable.tel)}`;
    if (channel === 'whatsapp' && dialable) return `https://wa.me/${dialable.tel.slice(1)}`;
    return null;
}

// One icon per channel the customer really has. A linked Omni conversation wins over an external link.
function customerListChannels(customer = {}) {
    const businessContext = customer.businessContext || customerBusinessContext();
    const byChannel = new Map();
    const conversations = customer.omniNavigation?.conversations || [];
    conversations.forEach(conversation => {
        const channel = customerChannelKey(conversation.channel) || 'other';
        if (byChannel.has(channel)) return;
        byChannel.set(channel, {
            channel,
            href: customerCrmContextHref('/omni', { conversation: conversation.id }, businessContext),
            external: false
        });
    });
    const identities = [...parseJsonArray(customer.socialIdentities)];
    if (customer.instagram) identities.push({ channel: 'instagram', handle: customer.instagram });
    identities.forEach(item => {
        if (!item || typeof item !== 'object') return;
        const channel = customerChannelKey(item.channel || item.type);
        if (!channel || channel === 'other' || byChannel.has(channel)) return;
        const handle = item.handle || item.username || item.value || item.url || '';
        const external = customerChannelExternalHref(channel, handle, customer.phone);
        byChannel.set(channel, external
            ? { channel, href: external, external: true }
            : { channel, href: customerCrmContextHref('/omni', { search: String(handle || customer.phone || customer.name || '').replace(/^@+/, '') }, businessContext), external: false });
    });
    return [...byChannel.values()];
}

function renderCustomerChannelIcons(customer = {}) {
    const channels = customerListChannels(customer);
    if (!channels.length) return '';
    return `<div class="customer-channel-icons">${channels.map(item => {
        const meta = CUSTOMER_CHANNEL_META[item.channel] || CUSTOMER_CHANNEL_META.other;
        const label = `Відкрити розмову: ${meta.label}`;
        return `<a class="customer-channel-icon customer-channel-icon--${escapeHtml(item.channel)}" href="${escapeHtml(item.href)}"
            ${item.external ? 'target="_blank" rel="noopener noreferrer"' : ''} title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">${meta.icon}</svg>
        </a>`;
    }).join('')}</div>`;
}

function customerChildrenListHtml(customer = {}) {
    const children = customerChildrenForEdit(customer).filter(child => child.name || child.birthday);
    if (!children.length) return '';
    const shown = children.slice(0, 3).map(child => {
        const name = escapeHtml(child.name || 'Дитина');
        const birthday = dateInputValue(child.birthday);
        if (!birthday) return `<span class="customer-child-chip">${name}</span>`;
        if (customerChildBirthdayNeedsReview(child)) {
            return `<span class="customer-child-chip customer-child-chip--birthday" title="Дата народження ${formatDateOnly(birthday)} ще не настала">${name} · дату потрібно уточнити</span>`;
        }
        const [, month, day] = birthday.split('-');
        return `<span class="customer-child-chip customer-child-chip--birthday" title="Дата народження ${formatDateOnly(birthday)}"><span aria-hidden="true">🎂</span> ${name} · ${day}.${month}</span>`;
    });
    if (children.length > 3) shown.push(`<span class="customer-child-chip">ще ${children.length - 3}</span>`);
    return `<div class="customer-children-line">${shown.join('')}</div>`;
}

function renderCustomerTable() {
    const tbody = document.getElementById('customerTableBody');
    const maysternyaMode = isMaysternyaCustomerContext();
    const canViewRevenue = canViewCustomerRevenue();
    syncCustomerPresentationUi();
    renderCustomerFilterControls();
    if (CrmState.customers.length === 0) {
        tbody.innerHTML = `<tr><td colspan="${canViewRevenue ? 7 : 6}">
            ${customerEmptyHtml()}
        </td></tr>`;
        return;
    }

    tbody.innerHTML = CrmState.customers.map(c => {
        const id = Number(c.id);
        const sourceKey = getCustomerSourceBadgeKey(c.source);
        const sourceLabel = getCustomerSourceLabel(c.source);
        // Birthday system tags are replaced by the 🎂 date next to the child.
        const tagsHtml = (c.tags || []).filter(t => !isCustomerSystemTag(t))
            .map(t => renderCustomerTagPill(t, { filterable: true })).join('');
        const childrenHtml = maysternyaMode ? '' : customerChildrenListHtml(c);
        const lastVisit = formatDateOnly(c.lastVisit);
        const nextBooking = c.nextBookingDate ? formatDateOnly(c.nextBookingDate) : '';
        const visits = Number.isFinite(Number(c.totalBookings)) ? Number(c.totalBookings) : 0;
        const rowLabel = `Відкрити картку: ${c.name || 'без імені'}`;
        // X-04: funnel stage of the latest linked lead (GET /api/customers → leadPipelineStage).
        const leadStage = c.leadId ? customerPipelineStageMeta(c) : null;
        const leadStageHtml = leadStage
            ? `<div class="customer-list-lead-stage">Лід: <span class="customer-lead-stage ${escapeHtml(leadStage.cls)}">${escapeHtml(leadStage.label)}</span></div>`
            : '';
        return `<tr class="customer-list-row" data-id="${id}" tabindex="0" aria-label="${escapeHtml(rowLabel)}">
            <td class="customer-list-cell customer-list-cell--identity" data-label="Клієнт">
                <div class="customer-name">${escapeHtml(c.name || 'Без імені')}</div>
                ${childrenHtml}
                ${leadStageHtml}
                ${tagsHtml ? `<div class="crm-tags-row">${tagsHtml}</div>` : ''}
            </td>
            <td class="customer-list-cell customer-list-cell--phone" data-label="Телефон">${renderCustomerPhoneLink(c.phone, { name: c.name })}</td>
            <td class="customer-list-cell customer-list-cell--secondary customer-list-cell--channels" data-label="Канали">${renderCustomerChannelIcons(c)}</td>
            <td class="customer-list-cell customer-list-cell--secondary" data-label="Джерело"><span class="badge badge-source badge-source-${escapeHtml(sourceKey)}">${escapeHtml(sourceLabel)}</span></td>
            <td class="customer-list-cell customer-list-cell--visits customer-list-cell--numeric" data-label="Бронювань"><span class="badge badge-visits">${visits}</span><div class="customer-metrics-note">Минулих: ${Number(c.pastBookings) || 0} · Запланованих: ${Number(c.plannedBookings) || 0}${c.undatedBookings ? ` · Без дати: ${Number(c.undatedBookings)}` : ''}</div></td>
            ${canViewRevenue ? `<td class="customer-list-cell customer-list-cell--spent customer-list-cell--numeric customer-list-cell--secondary" data-label="Вартість бронювань"><span class="badge badge-spent">${formatMoney(c.totalSpent)}</span>${c.unpricedBookings ? '<div class="customer-metrics-note">Вартість неповна</div>' : ''}</td>` : ''}
            <td class="customer-list-cell customer-list-cell--last-visit" data-label="Свята">
                <div class="customer-next-booking${nextBooking ? '' : ' is-empty'}">${nextBooking ? `Найближче: ${nextBooking}` : 'Немає майбутніх'}</div>
                <div class="customer-metrics-note">Останнє: ${lastVisit}</div>
            </td>
        </tr>`;
    }).join('');
    const openId = Number(CrmState.openCustomerId);
    if (openId) tbody.querySelector(`tr[data-id="${openId}"]`)?.classList.add('is-highlighted');
}

function bindCustomerTableActions() {
    const tbody = document.getElementById('customerTableBody');
    if (!tbody || tbody.dataset.actionsBound === 'true') return;
    tbody.dataset.actionsBound = 'true';
    tbody.addEventListener('click', async event => {
        const row = event.target.closest('tr.customer-list-row[data-id]');
        if (!row || row.parentElement !== tbody) return;
        const tag = event.target.closest('[data-customer-tag-filter]');
        if (tag) {
            event.stopPropagation();
            await applyCustomerTagFilter(tag.dataset.customerTagFilter);
            return;
        }
        if (event.target.closest('a, button, summary, details')) return;
        openCustomerCard(row.dataset.id);
    });
    tbody.addEventListener('keydown', event => {
        const row = event.target;
        if (row.parentElement !== tbody || !row.matches('tr.customer-list-row[data-id]')) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        openCustomerCard(row.dataset.id);
    });
}

function renderPagination() {
    const el = document.getElementById('pagination');
    if (!el) return;
    if (CrmState.pages <= 1) {
        el.innerHTML = '';
        return;
    }

    el.innerHTML = `
        <button type="button" ${CrmState.page <= 1 ? 'disabled' : ''} data-page="${CrmState.page - 1}" aria-label="Попередня сторінка">‹</button>
        <span class="page-info" aria-current="page">Сторінка ${CrmState.page} з ${CrmState.pages}</span>
        <button type="button" ${CrmState.page >= CrmState.pages ? 'disabled' : ''} data-page="${CrmState.page + 1}" aria-label="Наступна сторінка">›</button>
    `;

    el.querySelectorAll('button[data-page]').forEach(btn => {
        btn.addEventListener('click', async () => {
            CrmState.page = parseInt(btn.dataset.page, 10);
            await reloadCustomers();
            document.getElementById('customerSearchInput')?.scrollIntoView({ block: 'nearest' });
        });
    });
}

// ==========================================
// REPEAT SALES (replaces the old analytics tab)
// ==========================================

function repeatSalesOmniHref(customer = {}) {
    const links = customer.omniNavigation?.links || {};
    const businessContext = customer.businessContext || customerBusinessContext();
    if (links.omniExact) return customerContextualizeHref(links.omniExact, businessContext);
    const search = customer.phone || customer.instagram || customer.name || '';
    return search ? customerCrmContextHref('/omni', { search: String(search).replace(/^@+/, '') }, businessContext) : null;
}

function renderRepeatSales() {
    const el = document.getElementById('tabRepeat');
    if (!el) return;
    const data = CrmState.repeatSales;
    const segment = CrmState.repeatSalesSegment;
    const counts = data?.counts || {};
    // Keep focused tabs mounted across loading, success and failure.
    let results = el.querySelector('#repeatSalesResults');
    if (!results) {
        el.innerHTML = `<p class="customer-hub-note">Групи охоплюють усю базу. Пошук і фільтри діють лише в каталозі.</p>
            <div class="repeat-sales-switch" role="tablist" aria-label="Групи клієнтів">
            ${Object.entries(REPEAT_SALES_SEGMENTS).map(([key, meta]) => `
                <button type="button" role="tab" class="repeat-sales-segment" id="repeatSales-${key}"
                    aria-controls="repeatSalesResults" data-repeat-segment="${key}">
                    <span class="repeat-sales-segment-label">${meta.label}</span>
                    <span class="repeat-sales-segment-count"></span>
                </button>`).join('')}
        </div>
        <p class="repeat-sales-hint"></p>
        <div id="repeatSalesResults" role="tabpanel" tabindex="0"></div>`;
        results = el.querySelector('#repeatSalesResults');
    }
    for (const tab of el.querySelectorAll('[data-repeat-segment]')) {
        const key = tab.dataset.repeatSegment;
        const selected = key === segment;
        tab.classList.toggle('is-active', selected);
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
        const count = Number(counts[key]);
        tab.querySelector('.repeat-sales-segment-count').textContent = Number.isFinite(count) ? count : '…';
    }
    el.querySelector('.repeat-sales-hint').textContent = REPEAT_SALES_SEGMENTS[segment]?.hint || '';
    results.setAttribute('aria-labelledby', 'repeatSales-' + segment);
    if (!data) {
        results.innerHTML = `<div class="crm-empty" role="status"><div class="empty-text">Завантаження…</div></div>`;
        return;
    }
    if (data.error) {
        results.innerHTML = `<div class="crm-empty error" role="alert"><div class="empty-text">${escapeHtml(data.error)}</div>
            <button type="button" class="btn-page-secondary" data-repeat-action="retry">Повторити</button></div>`;
        return;
    }
    const rows = data.customers.length ? data.customers.map(c => {
        const href = repeatSalesOmniHref(c);
        // Only offer a sales call after the server has checked the whole family.
        const phone = c.neverCall === false ? renderCustomerPhoneLink(c.phone, { name: c.name })
            : c.neverCall === true ? '<span>Не дзвонити · родина відмовилася від рекламних дзвінків</span>'
                : '<span>Дозвіл на дзвінок не перевірено. Оновіть список.</span>';
        return `<tr>
            <td data-label="Клієнт"><button type="button" class="link-btn customer-name" data-repeat-open="${Number(c.id)}">${escapeHtml(c.name || 'Без імені')}</button></td>
            <td data-label="Телефон">${phone}</td>
            <td data-label="Свят" class="customer-list-cell--numeric">${Number(c.pastBookings) || 0}</td>
            <td data-label="Останнє свято">${formatDateOnly(c.lastVisit)}</td>
            <td data-label="Дія">${href
                ? `<a class="btn-page-secondary repeat-sales-write" href="${escapeHtml(href)}" target="_blank" rel="noopener">${c.omniNavigation?.links?.omniExact ? 'Відкрити діалог в Omni' : 'Знайти в Omni'}</a>`
                : ''}</td>
        </tr>`;
    }).join('') : `<tr><td colspan="5"><div class="crm-empty"><div class="empty-text">У цій групі нікого немає</div></div></td></tr>`;
    const sort = CrmState.repeatSort || (segment === 'regular' ? 'count' : 'last');
    const sortButton = (key, title) => `<button type="button" class="btn-page-secondary" data-repeat-sort="${key}"
        aria-pressed="${sort === key}">${title}${sort === key ? ' ↓' : ''}</button>`;
    const header = (key, title) => `<th scope="col"${sort === key ? ' aria-sort="descending"' : ''}>${title}</th>`;
    const pages = Number(data.pages) || 1;
    const page = Number(data.page) || 1;
    const pagination = pages > 1 ? `<div class="crm-pagination">
        <button type="button" data-repeat-page="${page - 1}" ${page <= 1 ? 'disabled' : ''} aria-label="Попередня сторінка">‹</button>
        <span class="page-info">Сторінка ${page} з ${pages}</span>
        <button type="button" data-repeat-page="${page + 1}" ${page >= pages ? 'disabled' : ''} aria-label="Наступна сторінка">›</button>
    </div>` : '';
    results.innerHTML = `
        <div role="group" class="repeat-sales-switch" aria-label="Сортування за спаданням">
            ${sortButton('count', 'Кількість свят')}${sortButton('last', 'Останнє свято')}
        </div>
        <p class="repeat-sales-hint" role="status">За спаданням · ${sort === 'count' ? 'кількість свят' : 'останнє свято'}</p>
        <div class="crm-table-wrap std-card">
            <table class="crm-table repeat-sales-table std-table" aria-label="Повторні продажі">
                <thead><tr><th>Клієнт</th><th>Телефон</th>${header('count', 'Кількість свят')}${header('last', 'Останнє свято')}<th>Дія</th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
        ${pagination}`;
}

async function loadRepeatSales({ page = CrmState.repeatPage || 1 } = {}) {
    CrmState.repeatPage = page;
    syncCustomerUrl();
    const segment = CrmState.repeatSalesSegment;
    const requestContext = customerBusinessContext();
    const seq = (loadRepeatSales.seq = (loadRepeatSales.seq || 0) + 1);
    CrmState.repeatSales = null;
    renderRepeatSales();
    try {
        const data = await fetchRepeatSales(segment, page);
        if (seq !== loadRepeatSales.seq || requestContext !== customerBusinessContext()) return;
        CrmState.repeatSales = data;
    } catch (err) {
        if (seq !== loadRepeatSales.seq || requestContext !== customerBusinessContext()) return;
        CrmState.repeatSales = { error: 'Не вдалося завантажити список. Спробуйте ще раз.', counts: {} };
    }
    renderRepeatSales();
}

function bindRepeatSalesTools() {
    const el = document.getElementById('tabRepeat');
    if (!el || el.dataset.repeatBound === 'true') return;
    el.dataset.repeatBound = 'true';
    el.addEventListener('keydown', event => {
        const current = event.target.closest('[data-repeat-segment]');
        if (!current || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const tabs = [...el.querySelectorAll('[data-repeat-segment]')];
        const offset = event.key === 'ArrowLeft' ? -1 : 1;
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
            : (tabs.indexOf(current) + offset + tabs.length) % tabs.length;
        tabs[index].focus();
        if (tabs[index] !== current) tabs[index].click();
    });
    el.addEventListener('click', event => {
        const order = event.target.closest('[data-repeat-sort]')?.dataset.repeatSort;
        if (order) {
            CrmState.repeatSort = order;
            loadRepeatSales({ page: 1 }).then(() => el.querySelector(`[data-repeat-sort="${order}"]`)?.focus());
            return;
        }
        const segmentButton = event.target.closest('[data-repeat-segment]');
        if (segmentButton) {
            CrmState.repeatSalesSegment = REPEAT_SALES_SEGMENTS[segmentButton.dataset.repeatSegment] ? segmentButton.dataset.repeatSegment : 'lapsed';
            CrmState.repeatSort = '';
            loadRepeatSales({ page: 1 });
            return;
        }
        const pageButton = event.target.closest('[data-repeat-page]');
        if (pageButton) {
            loadRepeatSales({ page: Number.parseInt(pageButton.dataset.repeatPage, 10) || 1 });
            el.querySelector('#repeatSalesResults')?.focus();
            return;
        }
        if (event.target.closest('[data-repeat-action="retry"]')) {
            loadRepeatSales();
            return;
        }
        const open = event.target.closest('[data-repeat-open]');
        if (open) openCustomerCard(open.dataset.repeatOpen);
    });
}

let customerDetailRequestSeq = 0;

function customerBookingHistoryHtml(customer, canViewRevenue) {
    const maysternyaMode = typeof isMaysternyaCustomerContext === 'function' && isMaysternyaCustomerContext();
    const groups = new Map([
        ['planned', { label: 'Заплановані', rows: [] }],
        ['past', { label: 'Минулі', rows: [] }],
        ['cancelled', { label: 'Скасовані', rows: [] }],
        ['undated', { label: 'Без дати', rows: [] }]
    ]);
    for (const booking of customer.bookings || []) {
        const date = dateInputValue(booking.date);
        const status = String(booking.status || '').trim().toLowerCase();
        const key = status === 'cancelled' ? 'cancelled' : !date ? 'undated'
            : date < customer.metricsAsOf ? 'past' : 'planned';
        groups.get(key).rows.push(booking);
    }
    groups.get('planned').rows.sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))
        || String(a.time || '').localeCompare(String(b.time || '')));
    return [...groups.values()].filter(group => group.rows.length).map(group => `<div class="customer-booking-group">
        <h5>${escapeHtml(group.label)} (${group.rows.length})</h5>
        <div class="detail-bookings">${group.rows.map(booking => renderCustomerBookingRow(booking, customer, canViewRevenue, maysternyaMode)).join('')}</div>
    </div>`).join('');
}

async function showCustomerDetail(id) {
    return openCustomerCard(id);
}

async function renderCustomerDetail(id) {
    const modal = document.getElementById('customerDetailModal');
    const content = document.getElementById('customerDetailContent');
    const requestSeq = ++customerDetailRequestSeq;
    const requestScope = JSON.stringify(customerBusinessScope());
    const isCurrentDetail = () => requestSeq === customerDetailRequestSeq
        && requestScope === JSON.stringify(customerBusinessScope()) && !modal.classList.contains('hidden');
    const activeElement = document.activeElement;
    const returnFocus = activeElement instanceof HTMLElement
        && activeElement !== document.body
        && !modal.contains(activeElement) ? activeElement : null;
    if (returnFocus || modal.classList.contains('hidden')) modal._customerDetailReturnFocus = returnFocus;
    content.innerHTML = '<div class="customer-card-loading">Завантаження…</div>';
    if (modal.classList.contains('hidden')) {
        openCustomerDialog(modal, modal._customerDetailReturnFocus, {
            initialFocus: '[data-customer-detail-close]',
            onRequestClose: () => closeCustomerDetailModal()
        });
    }
    modal.querySelector('[data-customer-detail-close]')?.focus({ preventScroll: true });

    try {
        const [customer, communicationContext] = await Promise.all([
            fetchCustomerDetail(id),
            fetchCustomerCommunicationContext(id).catch(() => null)
        ]);
        if (!isCurrentDetail()) return;
        const maysternyaMode = isMaysternyaCustomerContext();
        const canViewRevenue = canViewCustomerRevenue();

        content.innerHTML = `<div class="entity-card-shell entity-card-shell-view entity-card-customer customer-card" data-entity-card-mode="customer">
            ${duplicateComparison(customer.id)}
            ${renderCustomerDetailHero(customer, communicationContext, maysternyaMode, { canViewRevenue })}
            ${renderCustomerCardEventBlock(customer, maysternyaMode)}
            ${renderCustomerCardNotesLeadsBlock(customer)}
            ${renderCustomerCardHistoryBlock(customer, canViewRevenue, maysternyaMode)}
        </div>`;
        applyCustomerReadOnlyControls(content);
        const other = content.querySelector('[data-duplicate-other]');
        other?.addEventListener('click', () => {
            if (duplicatePair?.current()) showCustomerDetail(Number(other.dataset.duplicateOther));
        });
        if (other) other.focus();
        bindCustomerNoteForm(content, customer.id);
        refreshCustomerJournal(customer.id, isCurrentDetail);
        window.EventFeedback?.show(content.querySelector('[data-event-feedback]'), { customer: customer.id });
        window.BookingChatNotes?.show(content.querySelector('[data-customer-chat-notes]'), { customer: customer.id });
    } catch (err) {
        if (!isCurrentDetail()) return;
        content.innerHTML = `<div class="customer-card-loading customer-note-error-text" role="alert">${escapeHtml(err?.message || 'Помилка завантаження')}</div>`;
    }
}

function closeCustomerDetailModal() {
    duplicatePair = null;
    const modal = document.getElementById('customerDetailModal');
    if (!modal) return true;
    const returnFocus = modal._customerDetailReturnFocus;
    modal._customerDetailReturnFocus = null;
    modal.dataset.backdropPointerDown = 'false';
    if (returnFocus?.isConnected) {
        const restoreFocus = () => {
            if (modal.classList.contains('hidden') && returnFocus.isConnected) {
                returnFocus.focus({ preventScroll: true });
            }
        };
        returnFocus.focus({ preventScroll: true });
        hideCustomerDialog(modal);
        requestAnimationFrame(() => requestAnimationFrame(restoreFocus));
    } else {
        hideCustomerDialog(modal);
    }
    return true;
}

function bindEntityModalSafeClose(modal, closeFn) {
    if (!modal || modal.dataset.entitySafeCloseBound === 'true') return;
    modal.dataset.entitySafeCloseBound = 'true';
    modal.dataset.backdropPointerDown = 'false';

    const content = modal.querySelector('.modal-content');
    if (content) {
        content.addEventListener('pointerdown', (event) => {
            modal.dataset.backdropPointerDown = 'false';
            event.stopPropagation();
        });
        content.addEventListener('click', (event) => event.stopPropagation());
    }

    modal.addEventListener('pointerdown', (event) => {
        modal.dataset.backdropPointerDown = String(event.target === modal);
    });

    modal.addEventListener('pointerup', (event) => {
        const startedOnBackdrop = modal.dataset.backdropPointerDown === 'true';
        modal.dataset.backdropPointerDown = 'false';
        if (!startedOnBackdrop || event.target !== modal) return;
        closeFn();
    });
}

function bindCustomerEntityEscapeClose() {
    if (bindCustomerEntityEscapeClose.bound) return;
    bindCustomerEntityEscapeClose.bound = true;

    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        if (document.querySelector('.confirm-overlay')) return;
        const editModal = document.getElementById('customerEditModal');
        const detailModal = document.getElementById('customerDetailModal');
        if (editModal && !editModal.classList.contains('hidden')) {
            event.preventDefault();
            closeEditModal(false);
            return;
        }
        if (detailModal && !detailModal.classList.contains('hidden')) {
            event.preventDefault();
            closeCustomerDetailModal();
        }
    });
}

// ==========================================
// CRUD HANDLERS
// ==========================================

let _customerEditInitialState = '';

function getCustomerEditState() {
    const ids = ['editName', 'editPhone', 'editSource', 'editNotes'];
    const fieldState = ids.map(id => {
        const el = document.getElementById(id);
        return el ? String(el.value || '') : '';
    }).join('|');
    return `${fieldState}|channels:${customerChannelsStateSignature()}|tags:${serializedCustomerEditingTags()}|children:${customerChildrenStateSignature()}`;
}

function isCustomerEditDirty() {
    // A form that is not on the screen has nothing to lose.
    if (document.getElementById('customerEditModal')?.classList.contains('hidden')) return false;
    return getCustomerEditState() !== _customerEditInitialState;
}

function setCustomerEditFieldError(fieldId, message = '') {
    const field = document.getElementById(fieldId);
    const error = document.getElementById(`${fieldId}Error`);
    if (field) {
        if (message) field.setAttribute('aria-invalid', 'true');
        else field.removeAttribute('aria-invalid');
    }
    if (error) {
        error.textContent = message;
        error.hidden = !message;
    }
}

function openEditModal(customer, options = {}) {
    CrmState.editingId = customer ? customer.id : null;
    activeCustomerCreateHandoffRequest = customer ? null : (options.handoffRequest || null);
    const maysternyaMode = isMaysternyaCustomerContext();
    document.getElementById('customerEditTitle').textContent = customer
        ? (maysternyaMode ? 'Редагувати клієнта Майстерні' : 'Редагувати клієнта')
        : (maysternyaMode ? 'Новий клієнт Майстерні' : 'Новий клієнт');

    document.getElementById('editName').value = customer?.name || '';
    document.getElementById('editPhone').value = customer?.phone || '';
    customerInitialPhone = customer?.id ? String(customer.phone || '').trim() : '';
    setCustomerEditingChannels(customerChannelsForEdit(customer || {}));
    renderCustomerEditChannels();
    customerPhoneDuplicateSeq += 1;
    hideCustomerPhoneDuplicateHint();
    ['editName', 'editPhone', 'editSource'].forEach(id => setCustomerEditFieldError(id, ''));
    setCustomerEditingChildren(maysternyaMode ? [] : customerChildrenForEdit(customer || {}));
    CrmState.savedChildren = CrmState.editingChildren.slice();
    CrmState.savedChildBirthdays = CrmState.editingChildren.map(({ id, name, birthday }) => ({ id, name, birthday }));
    if (CrmState.editingChildren.length === 1 && !CrmState.editingChildren[0].id && CrmState.editingChildren[0].birthday) {
        CrmState.editingChildren[0].legacyBirthday = true;
    }
    renderCustomerEditChildren();
    setCustomerEditSource(customer?.source);
    refreshCustomerSourceCatalog();
    document.getElementById('editNotes').value = customer?.notes || '';
    setCustomerEditingTags(customer?.tags || []);
    closeCustomerEditTagDropdown();
    const customTagInput = document.getElementById('editCustomTagInput');
    if (customTagInput) customTagInput.value = '';
    syncCustomTagButton();
    renderCustomerEditTags();
    syncCustomerEditBusinessFields();

    const modal = document.getElementById('customerEditModal');
    if (modal) modal.dataset.origin = customer ? '' : (options.origin || '');
    _customerEditInitialState = getCustomerEditState();
    openCustomerDialog(modal, options.trigger || document.activeElement, {
        initialFocus: '#editName',
        onRequestClose: () => closeEditModal(false)
    });
    if (window.UnsafeDismissGuard && modal) window.UnsafeDismissGuard.remember(modal);
    document.getElementById('editName')?.focus();
}

function completeCustomerCreateHandoff(customerId) {
    const request = activeCustomerCreateHandoffRequest;
    const handoffApi = window.CrmCreateHandoff;
    const normalizedCustomerId = Number(customerId);
    if (!request || !handoffApi || !Number.isSafeInteger(normalizedCustomerId) || normalizedCustomerId <= 0) return false;

    const result = handoffApi.sendCreated(request, 'customer.created', { customerId: normalizedCustomerId });
    if (!result?.ok) {
        if (typeof showNotification === 'function') showNotification('Клієнта створено, але бронювання не отримало handoff. Поверніться до бронювання вручну.', 'warning');
        return false;
    }

    handoffApi.completeChildAfterSend?.(result, { close: true });
    if (result.returnPath) {
        window.setTimeout(() => {
            window.location.assign(result.returnPath);
        }, 150);
    }
    return true;
}

async function closeEditModal(force = false) {
    const modal = document.getElementById('customerEditModal');
    const closeNow = () => {
        hideCustomerDialog(modal);
        CrmState.editingId = null;
        activeCustomerCreateHandoffRequest = null;
        if (modal) delete modal.dataset.origin;
        clearTimeout(customerPhoneDuplicateTimer);
        customerPhoneDuplicateSeq += 1;
        hideCustomerPhoneDuplicateHint();
        setCustomerEditingChannels([]);
        renderCustomerEditChannels();
        setCustomerEditingTags([]);
        setCustomerEditingChildren([]);
        closeCustomerEditTagDropdown();
        renderCustomerEditTags();
        renderCustomerEditChildren();
        _customerEditInitialState = getCustomerEditState();
    };
    if (window.UnsafeDismissGuard && modal) {
        return window.UnsafeDismissGuard.attemptCloseEditableSurface(modal, closeNow, {
            force,
            isDirty: isCustomerEditDirty,
            message: 'Є незбережені зміни клієнта. Закрити без збереження?',
            okText: 'Закрити без збереження',
            cancelText: 'Повернутись'
        });
    }
    closeNow();
    return true;
}

/** The server refused to remove this child: put the row back where it was, with all its data. */
function restoreCustomerEditingChild(childId) {
    const saved = CrmState.savedChildren || [];
    const position = saved.findIndex(child => Number(child.id) === Number(childId));
    const current = CrmState.editingChildren || [];
    if (position < 0 || current.some(child => Number(child.id) === Number(childId))) return false;
    CrmState.editingChildren = [...current.slice(0, position), saved[position], ...current.slice(position)];
    renderCustomerEditChildren();
    return true;
}

async function handleSave() {
    const isEditing = Boolean(CrmState.editingId);
    if (isEditing && !canCreateCustomer()) {
        showNotification('Немає прав редагувати клієнтів.', 'error');
        return;
    }
    if (!isEditing && !canCreateCustomer()) {
        showNotification('Немає прав створювати клієнтів.', 'error');
        return;
    }
    if (!guardCustomerWrite(isEditing ? 'редагувати клієнтів' : 'створювати клієнтів')) return;
    const name = document.getElementById('editName')?.value.trim();
    setCustomerEditFieldError('editName', '');
    setCustomerEditFieldError('editSource', '');
    if (!name) {
        setCustomerEditFieldError('editName', 'Вкажіть імʼя клієнта');
        document.getElementById('editName')?.focus();
        showNotification('Вкажіть імʼя клієнта', 'error');
        return;
    }
    const sourceValue = document.getElementById('editSource')?.value || '';
    if (!sourceValue) {
        setCustomerEditFieldError('editSource', 'Оберіть, звідки дізналися');
        document.getElementById('editSource')?.focus();
        return;
    }
    if (!validateCustomerContacts({ focus: true })) return;
    const childFieldsShown = !isMaysternyaCustomerContext();
    const children = childFieldsShown ? serializedCustomerEditingChildren() : [];
    const incompleteChild = children.find(child => !child.name && customerChildHasEditData(child));
    if (incompleteChild) {
        showNotification('Вкажіть імʼя для кожної дитини або очистіть порожній рядок', 'error');
        return;
    }
    const invalidAgeChild = children.find(child => child.ageSnapshot !== '' && (!Number.isInteger(Number(child.ageSnapshot)) || Number(child.ageSnapshot) < 0 || Number(child.ageSnapshot) > 120));
    if (invalidAgeChild) {
        showNotification('Вік дитини має бути числом від 0 до 120', 'error');
        return;
    }
    if (childFieldsShown && rejectFutureChildBirthday(
        (CrmState.editingChildren || []).map(normalizeCustomerChildForEdit), 'editChildBirthday', CrmState.savedChildBirthdays
    )) return;
    const firstChild = children[0] || null;

    const saveBtn = document.getElementById('saveCustomerBtn');
    const originalSaveText = saveBtn?.textContent;
    if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = CrmState.editingId ? 'Зберігаю...' : 'Створюю...';
    }

    const data = {
        name,
        phone: document.getElementById('editPhone')?.value.trim() || null,
        instagram: primaryInstagramFromChannels(),
        // The Maysternya form has no child fields; sending them empty would erase saved children.
        ...(childFieldsShown ? {
            childName: firstChild?.name || null,
            childBirthday: firstChild?.birthday || null,
            children: children.map(child => ({
                ...(child.id ? { id: child.id } : {}),
                name: child.name,
                birthday: child.birthday || null,
                ageSnapshot: child.ageSnapshot === '' ? null : Number(child.ageSnapshot),
                note: child.note || null,
                dietaryTags: child.dietaryTags || [],
                dietaryNote: child.dietaryNote || null
            }))
        } : {}),
        socialIdentities: serializedCustomerEditingChannels(),
        source: sourceValue,
        notes: document.getElementById('editNotes')?.value.trim() || null,
        tags: CrmState.editingTags.map(item => ({ tag: item.tag, color: item.color }))
    };

    try {
        const wasEditing = Boolean(CrmState.editingId);
        const result = await saveCustomer(data);
        if (result.error) {
            showNotification(result.error, 'error');
            return;
        }
        const handoffSent = !wasEditing && result?.id ? completeCustomerCreateHandoff(result.id) : false;
        await closeEditModal(true);
        showNotification(wasEditing ? 'Клієнта оновлено' : 'Клієнта створено');
        if (handoffSent) return;
        await refreshData();
        if (result?.id) {
            await showCustomerDetail(result.id);
        }
    } catch (err) {
        const restored = err.code === 'CUSTOMER_CHILD_IN_USE' && restoreCustomerEditingChild(err.details?.childId);
        showNotification(`${err.message || 'Помилка збереження'}${restored ? ' Дитину повернуто до списку, збережіть ще раз.' : ''}`, 'error');
    } finally {
        if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.textContent = originalSaveText || 'Зберегти';
        }
    }
}

// Global function called from detail modal
window.editCustomer = async function(id) {
    if (!canCreateCustomer()) {
        showNotification('Немає прав редагувати клієнтів.', 'error');
        return;
    }
    if (!guardCustomerWrite('редагувати клієнтів')) return;
    let customer;
    try {
        customer = await fetchCustomerDetail(id);
    } catch (err) {
        showNotification(err.message || 'Не вдалося відкрити клієнта', 'error');
        return;
    }
    const detailModal = document.getElementById('customerDetailModal');
    const returnFocus = detailModal?._customerDetailReturnFocus || null;
    closeCustomerDetailModal();
    openEditModal(customer, { trigger: returnFocus });
};

window.confirmDeleteCustomer = async function(id) {
    if (!canManageCustomerActions()) {
        showNotification('Немає прав архівувати клієнтів.', 'error');
        return;
    }
    if (!guardCustomerWrite('архівувати клієнтів')) return;
    const name = customerNameForConfirm(id);
    const question = name
        ? `Перенести клієнта «${name}» в архів?`
        : 'Перенести клієнта в архів?';
    if (!await confirmModal(`${question} Бронювання, сертифікати й історія залишаться. Клієнта можна відновити з фільтра «Архів».`, { type: 'danger', okText: 'Перенести в архів' })) return;
    try {
        await deleteCustomer(id);
        closeCustomerDetailModal();
        showNotification(name ? `Клієнта «${name}» перенесено в архів` : 'Клієнта перенесено в архів', 'success');
        await refreshData();
    } catch (err) {
        showNotification(err.message || 'Не вдалося перенести клієнта в архів', 'error');
    }
};

window.restoreCustomerFromArchive = async function(id) {
    if (!canManageCustomerActions()) {
        showNotification('Немає прав відновлювати клієнтів.', 'error');
        return;
    }
    if (!guardCustomerWrite('відновлювати клієнтів')) return;
    const name = customerNameForConfirm(id);
    try {
        await restoreCustomer(id);
        closeCustomerDetailModal();
        showNotification(name ? `Клієнта «${name}» відновлено` : 'Клієнта відновлено', 'success');
        await refreshData();
    } catch (err) {
        showNotification(err.message || 'Не вдалося відновити клієнта', 'error');
    }
};

function customerNameForConfirm(id) {
    const numericId = Number(id);
    const fromList = (CrmState.customers || []).find(item => Number(item?.id) === numericId);
    const title = document.getElementById('customerDetailTitle')?.textContent;
    return String(fromList?.name || title || '').trim().slice(0, 120);
}

// ==========================================
// v30.4: TAG MANAGEMENT
// ==========================================

const pendingCustomerTagActions = new Set();

function setCustomerTagActionButtonState(button, busyText) {
    if (!button) return () => {};
    const previous = {
        disabled: button.disabled,
        text: button.textContent,
        ariaBusy: button.getAttribute('aria-busy')
    };
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.classList.add('is-loading');
    if (busyText) button.textContent = busyText;
    return () => {
        button.disabled = previous.disabled;
        if (previous.ariaBusy === null) button.removeAttribute('aria-busy');
        else button.setAttribute('aria-busy', previous.ariaBusy);
        button.classList.remove('is-loading');
        button.textContent = previous.text;
    };
}

async function refreshCustomerTagSurfaces(customerId) {
    await showCustomerDetail(customerId);
    await refreshData();
    renderCustomerTable();
    renderPagination();
    renderTagFilters();
}

window.removeTag = async function(customerId, tagId, button) {
    if (!guardCustomerWrite('редагувати теги клієнта')) return;
    const actionKey = `remove:${customerId}:${tagId}`;
    if (pendingCustomerTagActions.has(actionKey)) return;
    pendingCustomerTagActions.add(actionKey);
    const restoreButton = setCustomerTagActionButtonState(button, '...');
    const token = localStorage.getItem('pzp_token');
    try {
        const res = await fetch(customerApiUrl(`/api/customers/${customerId}/tags/${tagId}`), {
            method: 'DELETE', headers: { 'Authorization': `Bearer ${token}` }
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw new Error(payload.error || 'Не вдалося видалити тег');
        }
        await refreshCustomerTagSurfaces(customerId);
    } catch (err) {
        console.error('removeTag error', err);
        if (typeof showNotification === 'function') showNotification('Помилка видалення тегу: ' + err.message, 'error');
    } finally {
        restoreButton();
        pendingCustomerTagActions.delete(actionKey);
    }
};

window.showAddTagDropdown = function(customerId) {
    if (!guardCustomerWrite('редагувати теги клієнта')) return;
    const container = document.getElementById('detailTags');
    if (!container) return;
    // Remove existing dropdown
    const old = container.querySelector('.crm-tag-dropdown');
    const trigger = container.querySelector('.crm-tag-add-btn');
    trigger?.setAttribute('aria-expanded', String(!old));
    if (old) { old.remove(); trigger?.focus(); return; }
    const catalog = getCustomerTagCatalog();
    const dropdown = document.createElement('div');
    dropdown.className = 'crm-tag-dropdown';
    dropdown.innerHTML = catalog.length
        ? catalog.map((item, index) => `<button type="button" class="crm-tag-option" data-tag-index="${index}">${escapeHtml(item.tag)}</button>`).join('')
        : '<div class="crm-tag-option" aria-disabled="true">Немає доступних тегів</div>';
    dropdown.querySelectorAll('[data-tag-index]').forEach(button => {
        const item = catalog[Number.parseInt(button.dataset.tagIndex, 10)];
        if (!item) return;
        button.style.color = item.color;
        button.addEventListener('click', () => window.addTag(customerId, item.tag, item.color, button));
    });
    container.appendChild(dropdown);
    dropdown.querySelector('button')?.focus();
};

window.addTag = async function(customerId, tag, color, button) {
    if (!guardCustomerWrite('редагувати теги клієнта')) return;
    const actionKey = `add:${customerId}:${String(tag || '').trim()}`;
    if (pendingCustomerTagActions.has(actionKey)) return;
    pendingCustomerTagActions.add(actionKey);
    const restoreButton = setCustomerTagActionButtonState(button, 'Додаю...');
    const token = localStorage.getItem('pzp_token');
    try {
        const res = await fetch(customerApiUrl(`/api/customers/${customerId}/tags`), {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ tag, color })
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw new Error(payload.error || 'Не вдалося додати тег');
        }
        if (payload.message && !payload.tag && typeof showNotification === 'function') {
            showNotification(payload.message, 'info');
        }
        await refreshCustomerTagSurfaces(customerId);
    } catch (err) {
        console.error('addTag error', err);
        if (typeof showNotification === 'function') showNotification('Помилка додавання тегу: ' + err.message, 'error');
    } finally {
        restoreButton();
        pendingCustomerTagActions.delete(actionKey);
    }
};

// ==========================================
// v30.4: DUPLICATES
// ==========================================

let duplicatesRequestController = null;
let duplicatesRequestSeq = 0;
const duplicatePreviewControllers = new Set();

let duplicatePair = null;

function duplicateComparison(id) {
    if (!duplicatePair || !duplicatePair.current() || !duplicatePair.ids.includes(Number(id))) return '';
    const other = duplicatePair.ids.find(value => value !== Number(id));
    return `<section class="customer-hub-note customer-pair-context">
        <p>Порівняння карток №${id} і №${other}. ${escapeHtml(duplicatePair.difference)}</p>
        <button type="button" class="btn-page-secondary" data-duplicate-other="${other}">До парної картки №${other}</button>
    </section>`;
}

function renderDuplicateCustomerCard(duplicate, side) {
    const id = Number(duplicate['id' + side]);
    return `<div class="dup-card">
        <b>${escapeHtml(duplicate['name' + side])}</b><br>
        📞 ${escapeHtml(duplicate['phone' + side] || '—')} · IG: ${escapeHtml(duplicate['ig' + side] || '—')}<br>
        <span class="customer-hub-note">Актуальні бронювання — у картці клієнта.</span>
        <div style="margin-top:8px">
            <button type="button" class="btn-page-secondary" data-duplicate-customer-id="${id}"
                aria-label="Відкрити картку ${side} · №${id} · ${escapeHtml(duplicate['name' + side] || String(id))}">Відкрити картку ${side} · №${id}</button>
        </div>
    </div>`;
}

// Hides the pair from the list; customer cards stay unchanged. The same button brings the pair back.
async function toggleDuplicateDismissal(button, isCurrent) {
    if (button.disabled || !isCurrent()) return;
    const restoring = button.dataset.dismissed === 'true';
    if (!guardCustomerWrite('позначати дублікати')) return;
    button.disabled = true;
    try {
        const res = await fetch(customerApiUrl('/api/customers/duplicates/dismiss'), {
            method: restoring ? 'DELETE' : 'POST',
            headers: { 'Authorization': `Bearer ${localStorage.getItem('pzp_token')}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(customerPayload({ id1: Number(button.dataset.id1), id2: Number(button.dataset.id2) }))
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success !== true) throw new Error('Duplicate mark failed');
        if (!isCurrent()) return;
        button.dataset.dismissed = restoring ? 'false' : 'true';
        button.textContent = restoring ? 'Це різні люди' : 'Повернути пару';
        button.closest('.duplicate-pair')?.classList.toggle('is-dismissed', !restoring);
        showNotification(restoring ? 'Пару повернуто до списку' : 'Позначено: це різні люди. Картки не змінено.');
    } catch {
        if (isCurrent()) showNotification('Не вдалося зберегти позначку. Спробуйте ще раз.', 'error');
    } finally {
        button.disabled = false;
    }
}

async function loadDuplicates() {
    const el = document.getElementById('tabDuplicates');
    if (!el) return false;
    duplicatesRequestController?.abort();
    duplicatePreviewControllers.forEach(controller => controller.abort());
    duplicatePreviewControllers.clear();
    const controller = new AbortController();
    duplicatesRequestController = controller;
    const requestSeq = ++duplicatesRequestSeq;
    const scopeKey = JSON.stringify(customerBusinessScope());
    const isCurrent = () => requestSeq === duplicatesRequestSeq
        && scopeKey === JSON.stringify(customerBusinessScope());
    const restoreFocus = el.contains(document.activeElement);
    const token = localStorage.getItem('pzp_token');
    el.setAttribute('aria-busy', 'true');
    el.innerHTML = '<div class="crm-empty" role="status"><div class="empty-text">Пошук можливих дублікатів...</div></div>';
    try {
        const res = await fetch(customerApiUrl('/api/customers/duplicates'), {
            headers: { 'Authorization': `Bearer ${token}` },
            signal: controller.signal
        });
        const data = await res.json();
        if (!isCurrent()) return false;
        if (!res.ok || data.success !== true) throw new Error('Duplicate lookup failed');
        if (!Array.isArray(data.duplicates) || data.duplicates.some(d => !d
            || !Number.isInteger(Number(d.id1)) || Number(d.id1) <= 0
            || !Number.isInteger(Number(d.id2)) || Number(d.id2) <= 0)) {
            throw new Error('Invalid duplicate lookup response');
        }
        const notice = '<p class="customer-hub-note">Об’єднання тимчасово недоступне: перевіряємо перенесення всіх зв’язків. Відкрийте обидві картки для ручної перевірки. Збіг контактів не доводить, що це одна людина.</p>';
        if (data.duplicates.length === 0) {
            el.innerHTML = `<h4 tabindex="-1">Можливі дублікати</h4>${notice}<div class="crm-empty" role="status"><div class="empty-icon">✅</div><div class="empty-text">Можливих дублікатів не знайдено</div></div>`;
        } else {
            el.innerHTML = `<h4 tabindex="-1" style="margin-bottom:12px">Пар можливих дублікатів у списку: ${data.duplicates.length} (до 100)</h4>
                ${notice}<div class="duplicates-list">${data.duplicates.map(d => `
                    <div class="duplicate-pair">
                        ${renderDuplicateCustomerCard(d, 1)}
                        <span class="dup-match">${d.match_type === 'phone' ? 'Збіг телефону' : d.match_type === 'instagram' ? 'Збіг Instagram' : 'Збіг контактів'}</span>
                        ${renderDuplicateCustomerCard(d, 2)}
                        <button type="button" class="btn-page-secondary" disabled aria-disabled="true"
                            title="Об’єднання недоступне до перевірки перенесення всіх зв’язків">Об’єднання недоступне</button>
                        ${canManageCustomerActions() && customerBusinessScope().mode === 'single' ? `
                            <button type="button" class="btn-page-secondary" data-duplicate-dismiss
                                data-id1="${Number(d.id1)}" data-id2="${Number(d.id2)}">Це різні люди</button>
                            <button type="button" class="btn-page-secondary" data-duplicate-preview
                                data-primary-id="${Number(d.id1)}" data-duplicate-id="${Number(d.id2)}"
                                aria-expanded="false" aria-controls="duplicatePreview-${Number(d.id1)}-${Number(d.id2)}">Перевірити зв’язки</button>
                            <div id="duplicatePreview-${Number(d.id1)}-${Number(d.id2)}" data-duplicate-preview-result
                                style="width:100%;min-width:0;overflow-wrap:anywhere" hidden></div>
                        ` : ''}
                    </div>
                `).join('')}</div>`;
            el.querySelectorAll('[data-duplicate-customer-id]').forEach(button => {
                button.addEventListener('click', () => {
                    if (!isCurrent()) return;
                    const pair = button.closest('.duplicate-pair');
                    const ids = [...pair.querySelectorAll('[data-duplicate-customer-id]')].map(el => Number(el.dataset.duplicateCustomerId));
                    const row = data.duplicates.find(d => Number(d.id1) === ids[0] && Number(d.id2) === ids[1]);
                    const diff = Object.entries({ name: 'ім’я', phone: 'телефон', ig: 'Instagram' })
                        .filter(([field]) => row[field + 1] !== row[field + 2]).map(([, label]) => label);
                    duplicatePair = { ids, current: isCurrent, difference: diff.length ? 'Відрізняються ' + diff.join(', ') : 'Ім’я, телефон та Instagram збігаються.' };
                    showCustomerDetail(Number(button.dataset.duplicateCustomerId));
                });
            });
        }
        el.querySelectorAll('[data-duplicate-dismiss]').forEach(button => {
            button.addEventListener('click', () => toggleDuplicateDismissal(button, isCurrent));
        });
        el.querySelectorAll('[data-duplicate-preview]').forEach(button => {
            button.addEventListener('click', () => loadDuplicatePreview(button, isCurrent));
        });
        if (restoreFocus) el.querySelector('h4')?.focus();
        return true;
    } catch (err) {
        if (!isCurrent() || err?.name === 'AbortError') return false;
        el.innerHTML = `<div class="crm-empty error" role="alert">
            <div class="empty-text">Не вдалося перевірити дублікати. Це не означає, що збігів немає.</div>
            <button type="button" class="btn-page-secondary" data-duplicates-retry>Повторити пошук</button>
        </div>`;
        const retry = el.querySelector('[data-duplicates-retry]');
        retry.addEventListener('click', loadDuplicates);
        if (restoreFocus) retry.focus();
        return false;
    } finally {
        if (requestSeq === duplicatesRequestSeq) {
            el.setAttribute('aria-busy', 'false');
            duplicatesRequestController = null;
            if (scopeKey !== JSON.stringify(customerBusinessScope())) {
                el.innerHTML = '<div class="crm-empty" role="status"><div class="empty-text">Бізнес-контекст змінився. Повторіть пошук дублікатів.</div><button type="button" class="btn-page-secondary" data-duplicates-retry>Повторити пошук</button></div>';
                el.querySelector('[data-duplicates-retry]').addEventListener('click', loadDuplicates);
            }
        }
    }
}

async function loadDuplicatePreview(button, isCurrent) {
    const result = document.getElementById(button.getAttribute('aria-controls'));
    if (!result) return false;
    if (!isCurrent()) {
        result.hidden = true;
        result.textContent = '';
        button.setAttribute('aria-expanded', 'false');
        return false;
    }
    if (button.getAttribute('aria-disabled') === 'true' || button.disabled || !canManageCustomerActions()) return false;
    const controller = new AbortController();
    duplicatePreviewControllers.add(controller);
    const restoreFocus = document.activeElement === button;
    const scopeKey = JSON.stringify(customerBusinessScope());
    const current = () => isCurrent() && button.isConnected && scopeKey === JSON.stringify(customerBusinessScope());
    result.hidden = false;
    result.setAttribute('aria-busy', 'true');
    result.setAttribute('role', 'status');
    result.textContent = 'Перевіряємо зв’язки без змін даних...';
    button.setAttribute('aria-disabled', 'true');
    button.setAttribute('aria-expanded', 'true');
    try {
        const url = customerApiUrl('/api/customers/' + button.dataset.primaryId + '/merge-preview');
        const separator = url.includes('?') ? '&' : '?';
        const response = await fetch(url + separator + 'duplicateId=' + encodeURIComponent(button.dataset.duplicateId), {
            headers: { Authorization: 'Bearer ' + localStorage.getItem('pzp_token') }, signal: controller.signal
        });
        const data = await response.json();
        if (!current()) return false;
        const preview = data.preview;
        if (!response.ok || data.success !== true || !preview || preview.canMerge !== false
            || preview.changesPerformed !== false
            || Number(preview.primary?.id) !== Number(button.dataset.primaryId)
            || Number(preview.duplicate?.id) !== Number(button.dataset.duplicateId)
            || preview.businessContext !== customerBusinessScope().activeContext || !Array.isArray(preview.records) || !Array.isArray(preview.blockers)
            || preview.records.some(row => !row || !Number.isSafeInteger(row.count) || row.count < 0 || typeof row.label !== 'string')
            || preview.blockers.some(row => !row || typeof row.message !== 'string')) {
            throw new Error('Invalid reference preview');
        }
        result.innerHTML = '<p><b>Зв’язки другої картки:</b></p><ul style="margin:8px 0;padding-left:20px">'
            + preview.records.map(row => '<li>' + escapeHtml(row.label) + ': ' + row.count + '</li>').join('') + '</ul>'
            + (preview.blockers.length ? '<p><b>Потребує уточнення:</b></p><ul style="margin:8px 0;padding-left:20px">'
                + preview.blockers.map(row => '<li>' + escapeHtml(row.message) + '</li>').join('') + '</ul>'
                : '<p>Конфліктів під час цієї перевірки не виявлено. Це не гарантує безпечного об’єднання.</p>')
            + '<p class="customer-hub-note">Дані не змінено. Об’єднання залишається недоступним.</p>';
        return true;
    } catch (error) {
        if (!current() || error?.name === 'AbortError') return false;
        result.setAttribute('role', 'alert');
        result.textContent = 'Не вдалося перевірити зв’язки. Це не означає, що конфліктів немає. Натисніть «Повторити перевірку».';
        return false;
    } finally {
        duplicatePreviewControllers.delete(controller);
        if (button.isConnected) button.removeAttribute('aria-disabled');
        if (result.isConnected) {
            result.setAttribute('aria-busy', 'false');
            if (!current()) {
                result.setAttribute('role', 'status');
                result.textContent = 'Бізнес-контекст змінився. Повторіть пошук дублікатів.';
                result.hidden = true;
                button.setAttribute('aria-expanded', 'false');
            }
        }
        if (current()) {
            button.textContent = 'Повторити перевірку';
            const collapse = document.createElement('button');
            collapse.type = 'button';
            collapse.className = 'btn-page-secondary';
            collapse.textContent = 'Згорнути';
            collapse.addEventListener('click', () => {
                result.hidden = true;
                button.setAttribute('aria-expanded', 'false');
                button.focus();
            });
            result.appendChild(collapse);
            if (restoreFocus && (document.activeElement === document.body || document.activeElement === button)) {
                button.focus({ preventScroll: true });
            }
        }
    }
}

// ==========================================
// v30.4: COMMUNICATIONS
// ==========================================

// Returns the journal entries, or null when they could not be loaded.
async function loadCommunications(customerId) {
    const token = localStorage.getItem('pzp_token');
    try {
        const res = await fetch(customerApiUrl(`/api/customers/${customerId}/communications`), { headers: { 'Authorization': `Bearer ${token}` } });
        if (!res.ok) return null;
        const data = await res.json();
        return Array.isArray(data.communications) ? data.communications : [];
    } catch { return null; }
}

// ==========================================
// NPS REVIEWS
// ==========================================

const NPS_GROUPS = Object.freeze({
    promoter: Object.freeze({ label: 'Прихильники', range: '9–10' }),
    passive: Object.freeze({ label: 'Нейтральні', range: '7–8' }),
    detractor: Object.freeze({ label: 'Критики', range: '0–6' })
});

function npsSegment(score) {
    const value = parseInt(score, 10);
    const key = value >= 9 ? 'promoter' : value >= 7 ? 'passive' : 'detractor';
    return { key, label: NPS_GROUPS[key].label };
}

function npsScoreTone(score) {
    return score >= 50 ? 'promoter' : score >= 0 ? 'passive' : 'detractor';
}

function formatNpsPercent(value) {
    const number = Number(value) || 0;
    return `${(Math.round(number * 10) / 10).toLocaleString('uk-UA')}%`;
}

function renderNpsDistribution(distribution = []) {
    const counts = new Map((distribution || []).map(item => [parseInt(item.score, 10), parseInt(item.count, 10) || 0]));
    const maxCount = Math.max(1, ...Array.from(counts.values()));
    return [10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0].map(score => {
        const count = counts.get(score) || 0;
        const pct = Math.round(count / maxCount * 100);
        const segment = npsSegment(score);
        return `<div class="nps-bar-row">
            <span class="nps-bar-label">${score}</span>
            <div class="nps-bar-track"><div class="nps-bar-fill nps-tone--${segment.key}" style="width:${pct}%"></div></div>
            <span class="nps-bar-count">${count}</span>
        </div>`;
    }).join('');
}

function renderLegacyReviewsSection(legacyReviews = {}) {
    const total = parseInt(legacyReviews.total, 10) || 0;
    if (!total) return '';
    const avg = parseFloat(legacyReviews.avgRating) || 0;
    const distribution = legacyReviews.distribution || [];
    const counts = new Map(distribution.map(item => [parseInt(item.rating, 10), parseInt(item.count, 10) || 0]));
    const maxCount = Math.max(1, ...Array.from(counts.values()));
    const recent = legacyReviews.recent || [];
    const bars = [5, 4, 3, 2, 1].map(rating => {
        const count = counts.get(rating) || 0;
        const pct = Math.round(count / maxCount * 100);
        return `<div class="nps-bar-row">
            <span class="nps-bar-label">${rating}</span>
            <div class="nps-bar-track"><div class="nps-bar-fill nps-tone--neutral" style="width:${pct}%"></div></div>
            <span class="nps-bar-count">${count}</span>
        </div>`;
    }).join('');
    const recentRows = recent.length ? recent.map(r => `<tr>
        <td class="customer-name">${escapeHtml(r.customer_name || r.customerName || '—')}</td>
        <td>${parseInt(r.rating, 10) || 0} з 5</td>
        <td>${escapeHtml(r.comment || '—')}</td>
        <td>${formatDate(r.created_at || r.createdAt)}</td>
    </tr>`).join('') : `<tr><td colspan="4">Останніх оцінок немає</td></tr>`;
    return `<section class="nps-legacy-section" aria-labelledby="npsLegacyTitle">
        <h3 class="nps-section-title" id="npsLegacyTitle">Оцінки від 1 до 5</h3>
        <div class="nps-dashboard">
            <div class="nps-score-card">
                <div class="nps-big-score">${avg.toLocaleString('uk-UA', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</div>
                <div class="nps-score-label">Середня оцінка</div>
                <div class="nps-score-meta">Відповідей: ${total}</div>
            </div>
            <div class="nps-score-card">
                <div class="nps-section-title nps-section-title--compact">Скільки яких оцінок</div>
                ${bars}
            </div>
        </div>
        <div class="nps-table-block">
            <div class="nps-section-title nps-section-title--compact">Останні оцінки</div>
            <div class="crm-table-wrap std-card"><table class="crm-table std-table"><thead><tr><th>Клієнт</th><th>Оцінка</th><th>Коментар</th><th>Дата</th></tr></thead><tbody>${recentRows}</tbody></table></div>
        </div>
    </section>`;
}

async function loadNps() {
    const token = localStorage.getItem('pzp_token');
    const el = document.getElementById('tabNps');
    if (!el) return;
    const requestContext = customerBusinessContext();
    const seq = (loadNps.seq = (loadNps.seq || 0) + 1);
    el.innerHTML = '<div class="crm-empty" role="status"><div class="empty-text">Завантаження…</div></div>';
    try {
        const res = await fetch(customerApiUrl('/api/customers/nps-stats'), { headers: { 'Authorization': `Bearer ${token}` } });
        const data = await res.json().catch(() => ({}));
        if (seq !== loadNps.seq || requestContext !== customerBusinessContext()) return;
        if (!res.ok || !data.success) throw new Error('nps_unavailable');

        const npsScore = parseInt(data.npsScore ?? data.avgNps ?? 0, 10) || 0;
        const total = parseInt(data.totalResponses ?? data.totalReviews, 10) || 0;
        const dist = data.distribution || [];
        const recent = data.recentResponses || data.recentReviews || data.recent || [];
        const sentCount = parseInt(data.sentCount, 10) || 0;
        const responseRatePct = Math.round(Number(data.responseRate || 0) * 1000) / 10;
        const groups = {
            promoter: { count: parseInt(data.promoters, 10) || 0, percent: data.promoterPercent },
            passive: { count: parseInt(data.passives, 10) || 0, percent: data.passivePercent },
            detractor: { count: parseInt(data.detractors, 10) || 0, percent: data.detractorPercent }
        };
        const legacy = renderLegacyReviewsSection(data.legacyReviews || {});

        if (!total) {
            el.innerHTML = `<div class="nps-empty">
                <h3 class="nps-section-title">Оцінок за шкалою 0–10 ще немає</h3>
                <p class="nps-hint">Оцінка зʼявиться, коли клієнт відповість на запит у Telegram після свята.${sentCount ? ` Запитів надіслано: ${sentCount}.` : ''}</p>
            </div>${legacy}`;
            return;
        }

        const recentRows = recent.length ? recent.map(r => {
            const score = parseInt(r.nps_score ?? r.npsScore, 10);
            const segment = npsSegment(score);
            return `<tr>
                <td class="customer-name">${escapeHtml(r.customer_name || r.customerName || '—')}</td>
                <td><span class="nps-pill nps-tone--${segment.key}">${Number.isInteger(score) ? score : 0}</span></td>
                <td>${segment.label}</td>
                <td>${escapeHtml(r.comment || '—')}</td>
                <td>${formatDate(r.created_at || r.createdAt)}</td>
            </tr>`;
        }).join('') : `<tr><td colspan="5">Останніх відповідей немає</td></tr>`;

        el.innerHTML = `<p class="nps-hint">Індекс = частка прихильників (9–10) мінус частка критиків (0–6), від −100 до 100.</p>
        <div class="nps-dashboard">
            <div class="nps-score-card">
                <div class="nps-big-score nps-text-tone--${npsScoreTone(npsScore)}">${npsScore}</div>
                <div class="nps-score-label">Індекс рекомендацій</div>
                <div class="nps-score-meta">Відповідей: ${total}</div>
            </div>
            <div class="nps-score-card">
                <div class="nps-big-score">${formatNpsPercent(responseRatePct)}</div>
                <div class="nps-score-label">Відповіли на запит</div>
                <div class="nps-score-meta">${total} із ${sentCount}</div>
            </div>
            <div class="nps-score-card">
                <div class="nps-section-title nps-section-title--compact">Групи</div>
                <div class="nps-breakdown">
                    ${Object.entries(NPS_GROUPS).map(([key, meta]) => `<div>
                        <strong class="nps-text-tone--${key}">${groups[key].count}</strong>
                        <span>${meta.label} (${meta.range}) · ${formatNpsPercent(groups[key].percent)}</span>
                    </div>`).join('')}
                </div>
            </div>
            <div class="nps-score-card">
                <div class="nps-section-title nps-section-title--compact">Скільки яких оцінок</div>
                ${renderNpsDistribution(dist)}
            </div>
        </div>
        <div class="nps-table-block">
            <h3 class="nps-section-title">Останні відповіді</h3>
            <div class="crm-table-wrap std-card"><table class="crm-table std-table"><thead><tr><th>Клієнт</th><th>Оцінка</th><th>Група</th><th>Коментар</th><th>Дата</th></tr></thead><tbody>${recentRows}</tbody></table></div>
        </div>
        ${legacy}`;
    } catch {
        if (seq !== loadNps.seq || requestContext !== customerBusinessContext()) return;
        el.innerHTML = '<div class="crm-empty error" role="alert"><div class="empty-text">Не вдалося завантажити відгуки.</div><button type="button" class="btn-page-secondary" data-nps-retry>Повторити</button></div>';
        el.querySelector('[data-nps-retry]')?.addEventListener('click', loadNps);
    }
}

// ==========================================
// BIRTHDAY GREETINGS (dry-run preview only)
// ==========================================

let bulkPreviewRequestSeq = 0;

function bulkPreviewError(message) {
    const error = new Error(message);
    error.userFacing = true;
    return error;
}

const BIRTHDAY_GREETING_DEFAULT_TEMPLATE = 'Добрий день! Запрошуємо вашу родину відсвяткувати день народження в нас. Напишіть, коли зручно обговорити деталі.';

function invalidateBulkPreview() {
    bulkPreviewRequestSeq++;
    document.getElementById('bulkTemplate')?.removeAttribute('aria-invalid');
    const preview = document.getElementById('bulkPreview');
    if (preview) {
        preview.style.display = 'none';
        preview.innerHTML = '';
    }
    const status = document.getElementById('bulkPreviewStatus');
    if (status) status.textContent = '';
    const button = document.getElementById('bulkPreviewButton');
    if (button) button.disabled = false;
}

function loadBulkTab() {
    bulkPreviewRequestSeq++;
    const el = document.getElementById('tabBulk');
    if (!el) return;
    const month = normalizeCustomerBirthdayMonth(CrmState.filters?.birthdayMonth) || currentKyivMonth();
    el.innerHTML = `<div class="bulk-form greetings-form">
        <div class="greetings-controls">
            <div class="greetings-field">
                <label for="bulkMonth">Місяць народження</label>
                <select id="bulkMonth">${BIRTHDAY_MONTH_TITLES.map((title, index) =>
                    `<option value="${index + 1}"${index + 1 === month ? ' selected' : ''}>${title}</option>`).join('')}</select>
            </div>
            <div class="greetings-field greetings-field--wide">
                <label for="bulkTemplate">Текст привітання</label>
                <textarea id="bulkTemplate" aria-describedby="bulkTemplateHint">${escapeHtml(BIRTHDAY_GREETING_DEFAULT_TEMPLATE)}</textarea>
                <p id="bulkTemplateHint" class="greetings-hint">{name} — імʼя клієнта, {childName} — імʼя дитини, {childBirthday} — дата народження, {phone} — телефон. Для кількох дітей підставляють короткий список.</p>
            </div>
        </div>
        <button type="button" id="bulkPreviewButton" class="btn-page-primary" onclick="previewBulk()">Показати список</button>
        <p id="bulkPreviewStatus" class="bulk-preview-note" role="status" aria-live="polite"></p>
        <div id="bulkPreview" class="bulk-preview" style="display:none" aria-live="polite"></div>
    </div>`;
    ['bulkMonth', 'bulkTemplate'].forEach(id => {
        const field = document.getElementById(id);
        field.addEventListener('input', invalidateBulkPreview);
        field.addEventListener('change', invalidateBulkPreview);
    });
    el.querySelector('#bulkPreview').addEventListener('click', handleBulkPreviewClick);
}

function birthdayGreetingChildrenHtml(children = []) {
    const items = (Array.isArray(children) ? children : []).map(child => {
        const birthday = dateInputValue(child.birthday);
        const date = birthday ? ` · ${birthday.slice(8, 10)}.${birthday.slice(5, 7)}` : '';
        return `<span class="customer-child-chip customer-child-chip--birthday"><span aria-hidden="true">🎂</span> ${escapeHtml(child.name || 'Дитина')}${date}</span>`;
    });
    return items.length ? `<div class="customer-children-line">${items.join('')}</div>` : '';
}

async function copyBulkMessage(button) {
    const text = button.closest('.bulk-preview-customer')?.querySelector('.bulk-preview-message')?.textContent || '';
    try {
        await navigator.clipboard.writeText(text);
        button.textContent = 'Скопійовано';
    } catch {
        showNotification('Не вдалося скопіювати. Виділіть текст вручну.', 'error');
    }
}

function handleBulkPreviewClick(event) {
    const copy = event.target.closest('[data-bulk-copy]');
    if (copy) {
        copyBulkMessage(copy);
        return;
    }
    const open = event.target.closest('[data-bulk-open]');
    if (open) {
        open.classList.add('is-visited');
        open.closest('.bulk-preview-customer')?.classList.add('is-opened');
        return;
    }
    const page = event.target.closest('[data-bulk-page]');
    if (page) window.previewBulk(Number.parseInt(page.dataset.bulkPage, 10) || 1);
}

window.previewBulk = async function(page = 1) {
    const token = localStorage.getItem('pzp_token');
    const month = normalizeCustomerBirthdayMonth(document.getElementById('bulkMonth')?.value);
    const filters = {
        tags: month ? [customerBirthdayTagForMonth(month)] : [],
        page: Number.isInteger(page) && page > 0 ? page : 1
    };
    const template = document.getElementById('bulkTemplate')?.value || '';
    invalidateBulkPreview();
    const status = document.getElementById('bulkPreviewStatus');
    if (!status) return;
    if (!template.trim()) {
        status.textContent = 'Введіть текст привітання.';
        return;
    }
    const templateField = document.getElementById('bulkTemplate');
    const unknown = template.replace(/\{(?:name|childName|childBirthday|phone)\}/g, token => ' '.repeat(token.length)).match(/[{}]/);
    if (unknown) {
        status.textContent = 'Перевірте дужки й назви підстановок у тексті.';
        templateField.setAttribute('aria-invalid', 'true');
        templateField.setAttribute('aria-describedby', 'bulkTemplateHint bulkPreviewStatus');
        templateField.focus();
        const end = template.indexOf('}', unknown.index);
        templateField.setSelectionRange(unknown.index, end < 0 ? template.length : end + 1);
        return;
    }
    templateField.removeAttribute('aria-invalid');
    const requestSeq = ++bulkPreviewRequestSeq;
    const businessContext = customerBusinessContext();
    const button = document.getElementById('bulkPreviewButton');
    button.disabled = true;
    status.textContent = 'Готуємо список…';
    try {
        const res = await fetch(customerApiUrl('/api/customers/bulk-message'), {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(customerPayload({ filters, template, dryRun: true }))
        });
        const data = await res.json().catch(() => ({}));
        if (requestSeq !== bulkPreviewRequestSeq || businessContext !== customerBusinessContext()) return;
        if (!res.ok || data.success !== true) {
            throw bulkPreviewError(res.status === 403 ? 'Список доступний менеджерам.' : 'Не вдалося підготувати список. Спробуйте ще раз.');
        }
        if (!Number.isSafeInteger(data.segmentCount) || data.segmentCount < 0 || !Array.isArray(data.previews)
            || data.previews.length > data.segmentCount || (data.segmentCount > 0 && !data.previews.length)
            || data.previews.some(item => !Number.isSafeInteger(item.customerId) || item.customerId <= 0
                || typeof item.name !== 'string' || typeof item.message !== 'string')) {
            throw bulkPreviewError('Не вдалося отримати повний список. Спробуйте ще раз.');
        }
        const preview = document.getElementById('bulkPreview');
        if (data.birthdaySegment && (!Number.isSafeInteger(data.birthdaySegment.childCount)
            || data.birthdaySegment.childCount < 0 || data.birthdaySegment.familyCount !== data.segmentCount)) {
            throw bulkPreviewError('Не вдалося порахувати іменинників. Спробуйте ще раз.');
        }
        const pages = Number.isSafeInteger(data.pages) && data.pages > 0 ? data.pages : 1;
        const currentPage = Number.isSafeInteger(data.page) && data.page > 0 ? data.page : 1;
        preview.style.display = '';
        preview.innerHTML = `<div class="greetings-summary">Родин: ${data.segmentCount}${data.birthdaySegment ? ` · дітей-іменинників: ${data.birthdaySegment.childCount}` : ''}</div>
            ${data.segmentCount === 0 ? '<p class="bulk-preview-note">У цьому місяці іменинників немає.</p>' : ''}
            ${data.previews.map(item => `<article class="bulk-preview-customer">
                <div class="bulk-preview-customer-header">
                    <strong>${escapeHtml(item.name || 'Без імені')}</strong>
                    ${birthdayGreetingChildrenHtml(item.birthdayChildren)}
                    <span>${escapeHtml(({ past: 'Свято вже минуло', today: 'Свято сьогодні', future: 'Свято попереду', mixed: 'Різні дати' })[item.timing] || '')}</span>
                </div>
                <div class="bulk-preview-message">${escapeHtml(item.message)}</div>
                ${item.neutralGreeting ? '<p class="bulk-preview-note">Імені дитини немає — звернення загальне.</p>' : ''}
                <div class="bulk-preview-actions">
                    <button type="button" class="btn-page-secondary" data-bulk-copy>Копіювати текст</button>
                    ${typeof item.omniHref === 'string' && item.omniHref.startsWith('/')
                        ? `<a class="btn-page-secondary" href="${escapeHtml(item.omniHref)}" target="_blank" rel="noopener" data-bulk-open>Відкрити розмову</a>`
                        : `<button type="button" class="btn-page-secondary" onclick="openBulkCustomerDialog(this, ${item.customerId})">Відкрити розмову</button>`}
                </div>
            </article>`).join('')}
            ${pages > 1 ? `<div class="crm-pagination">
                <button type="button" data-bulk-page="${currentPage - 1}" ${currentPage <= 1 ? 'disabled' : ''} aria-label="Попередня сторінка">‹</button>
                <span class="page-info">Сторінка ${currentPage} з ${pages}</span>
                <button type="button" data-bulk-page="${currentPage + 1}" ${currentPage >= pages ? 'disabled' : ''} aria-label="Наступна сторінка">›</button>
            </div>` : ''}`;
        status.textContent = '';
    } catch (err) {
        if (requestSeq !== bulkPreviewRequestSeq || businessContext !== customerBusinessContext()) return;
        status.textContent = err?.userFacing ? err.message : 'Не вдалося підготувати список. Перевірте звʼязок і спробуйте ще раз.';
        showNotification(status.textContent, 'error');
    } finally {
        if (requestSeq === bulkPreviewRequestSeq) button.disabled = false;
    }
};

// Fallback when the preview has no ready link: resolve the conversation, then open it in a new tab.
window.openBulkCustomerDialog = async function(button, customerId) {
    const businessContext = customerBusinessContext();
    const tab = window.open('', '_blank');
    button.disabled = true;
    try {
        const context = await fetchCustomerCommunicationContext(customerId);
        if (businessContext !== customerBusinessContext() || !button.isConnected) {
            tab?.close();
            return;
        }
        const target = customerHeaderOmniTarget({ businessContext }, context);
        if (!target.href) throw new Error('Розмову з цим клієнтом не знайдено.');
        if (tab) {
            tab.opener = null;
            tab.location.href = target.href;
        } else {
            window.location.assign(target.href);
        }
    } catch (err) {
        tab?.close();
        if (businessContext === customerBusinessContext() && button.isConnected) {
            showNotification(err instanceof TypeError ? 'Не вдалося відкрити розмову. Спробуйте ще раз.' : (err.message || 'Не вдалося відкрити розмову. Спробуйте ще раз.'), 'error');
        }
    } finally {
        button.disabled = false;
    }
};

// ==========================================
// v30.4: VCARD EXPORT/IMPORT
// ==========================================

function exportVcf() {
    if (!guardCustomerExport()) return;
    const token = localStorage.getItem('pzp_token');
    const touchWindow = typeof openTouchDownloadWindow === 'function'
        ? openTouchDownloadWindow('vCard клієнтів')
        : null;
    fetch(customerApiUrl('/api/customers/export-vcf'), {
        headers: { 'Authorization': `Bearer ${token}` }
    }).then(res => {
        if (!res.ok) throw new Error('vCard export failed');
        return res.blob();
    }).then(blob => {
        const filename = `customers_${new Date().toISOString().slice(0, 10)}.vcf`;
        if (typeof finishBlobDownload === 'function') {
            finishBlobDownload(blob, filename, { touchWindow, successMessage: 'vCard підготовлено' });
        } else {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
            showNotification('vCard завантажено');
        }
    }).catch(() => {
        if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
        showNotification('Помилка експорту vCard', 'error');
    });
}

// C-03: vCard import with a «створити / пропустити» preview. The menu item stays
// hidden until the owner approves Red block VCF-IMPORT; then this flag and the
// server flag (services/customerVcfImport.js) are turned on in one release.
const CUSTOMER_VCF_IMPORT_UI_ENABLED = false;
const VCF_PREVIEW_STATUS_LABELS = Object.freeze({
    create: 'Створити',
    skip_existing: 'Вже є',
    invalid: 'Не імпортується'
});
const VCF_PREVIEW_REASON_LABELS = Object.freeze({
    phone: 'той самий телефон',
    instagram: 'той самий Instagram',
    duplicate_in_file: 'повтор у файлі',
    no_name: 'немає імені',
    invalid_phone: 'некоректний телефон',
    no_contact: 'немає телефону й Instagram'
});

async function postVcfFile(path, file, extra = {}) {
    const token = localStorage.getItem('pzp_token');
    const formData = new FormData();
    formData.append('vcf', file);
    for (const [key, value] of Object.entries(extra)) formData.append(key, value);
    const res = await fetch(customerApiUrl(path), {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` },
        body: formData
    });
    return res.json();
}

function renderVcfPreviewDialog(preview) {
    const dialog = document.createElement('dialog');
    dialog.className = 'customer-vcf-dialog';
    dialog.setAttribute('aria-labelledby', 'customerVcfDialogTitle');
    const rows = preview.items.map(item => {
        const reason = item.reason ? ` · ${VCF_PREVIEW_REASON_LABELS[item.reason] || item.reason}` : '';
        const checkbox = item.status === 'create'
            ? `<input type="checkbox" data-vcf-index="${item.index}" checked aria-label="Створити ${escapeHtml(item.name || '')}">`
            : '<input type="checkbox" disabled aria-hidden="true">';
        return `<li class="customer-vcf-row customer-vcf-row--${item.status}"><label>${checkbox}
            <span>${escapeHtml(item.name || 'Без імені')}</span>
            <span class="customer-vcf-meta">${escapeHtml(item.phone || item.instagram || '')}</span>
            <span class="customer-vcf-status">${VCF_PREVIEW_STATUS_LABELS[item.status] || item.status}${escapeHtml(reason)}</span></label></li>`;
    }).join('');
    dialog.innerHTML = `<form method="dialog">
        <h2 id="customerVcfDialogTitle">Імпорт vCard: перевірка</h2>
        <p>Створити: ${preview.counts.create} · Вже є: ${preview.counts.skip_existing} · Не імпортується: ${preview.counts.invalid}</p>
        <p>Наявні клієнти не змінюються. Позначте контакти, які треба створити.</p>
        <ul class="customer-vcf-list">${rows}</ul>
        <div class="customer-vcf-actions">
            <button type="submit" value="cancel" class="btn btn-secondary">Скасувати</button>
            <button type="submit" value="import" class="btn btn-primary" ${preview.counts.create ? '' : 'disabled'}>Імпортувати позначені</button>
        </div>
    </form>`;
    return dialog;
}

async function importVcf(file) {
    if (!CUSTOMER_VCF_IMPORT_UI_ENABLED) return;
    if (!guardCustomerWrite('імпортувати клієнтів')) return;
    try {
        const preview = await postVcfFile('/api/customers/import-vcf/preview', file);
        if (!preview.success) {
            showNotification(preview.error || 'Помилка імпорту', 'error');
            return;
        }
        const dialog = renderVcfPreviewDialog(preview);
        document.body.appendChild(dialog);
        dialog.addEventListener('close', async () => {
            const selected = [...dialog.querySelectorAll('input[data-vcf-index]:checked')]
                .map(input => Number(input.dataset.vcfIndex));
            const confirmed = dialog.returnValue === 'import';
            dialog.remove();
            if (!confirmed || !selected.length) return;
            try {
                const data = await postVcfFile('/api/customers/import-vcf', file, {
                    selected: JSON.stringify(selected),
                    fileHash: preview.fileHash
                });
                if (data.success) {
                    showNotification(`Створено: ${data.created || 0}, пропущено: ${data.skipped || 0}`);
                    await refreshData();
                } else {
                    showNotification(data.error || 'Помилка імпорту', 'error');
                }
            } catch { showNotification('Помилка імпорту vCard', 'error'); }
        }, { once: true });
        dialog.showModal();
    } catch { showNotification('Помилка імпорту vCard', 'error'); }
}

// ==========================================
// TAB SWITCHING
// ==========================================

const CUSTOMER_TOOL_DESCRIPTIONS = Object.freeze({
    calls: { title: 'Дзвінки перед днем народження', text: 'Кому подзвонити сьогодні: спершу ті, хто вже святкував, потім нові родини.' },
    repeat: { title: 'Повторні продажі', text: 'Кому написати, щоб клієнт повернувся на нове свято.' },
    nps: { title: 'Відгуки', text: 'Оцінки клієнтів після свята.' },
    'children-review': { title: 'Уточнення даних дітей', text: 'Виправте записи, де дані дітей неповні або переплутані.' },
    duplicates: { title: 'Можливі дублікати', text: 'Збіг телефону або Instagram — перевірте обидві картки.' },
    bulk: { title: 'Привітання іменинників', text: 'Оберіть місяць, перевірте текст і відкривайте розмову з кожною родиною.' }
});

const CUSTOMER_TAB_PANELS = Object.freeze({
    list: 'tabList',
    calls: 'tabCalls',
    repeat: 'tabRepeat',
    duplicates: 'tabDuplicates',
    nps: 'tabNps',
    'children-review': 'tabChildrenReview',
    bulk: 'tabBulk'
});

function syncCustomerSectionNavigation(tab) {
    document.querySelectorAll('.crm-tab[data-tab]').forEach(link => {
        const selected = link.dataset.tab === tab;
        link.classList.toggle('active', selected);
        if (selected) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
        const url = new URL(window.location.href);
        ['open', 'highlight', 'page'].forEach(key => url.searchParams.delete(key));
        url.searchParams.set('businessContext', customerBusinessContext());
        url.searchParams.set('tab', link.dataset.tab);
        link.href = url.pathname + url.search + url.hash;
    });
    revealActiveCustomerTab();
    const info = CUSTOMER_TOOL_DESCRIPTIONS[tab];
    const intro = document.getElementById('customerToolIntro');
    if (intro) intro.hidden = !info;
    if (info) {
        document.getElementById('customerToolTitle').textContent = info.title;
        document.getElementById('customerToolDescription').textContent = info.text;
    }
}

// The tabs are one scrollable row: on narrow screens keep the open tab on screen.
function revealActiveCustomerTab() {
    const active = document.querySelector?.('.std-tabs .crm-tab.active');
    const strip = active?.closest?.('.std-tabs');
    if (!strip || strip.scrollWidth <= strip.clientWidth) return;
    const tabBox = active.getBoundingClientRect();
    const stripBox = strip.getBoundingClientRect();
    if (tabBox.left >= stripBox.left && tabBox.right <= stripBox.right) return;
    strip.scrollLeft += tabBox.left - stripBox.left - (stripBox.width - tabBox.width) / 2;
}

function bindCustomerSectionNavigation() {
    document.querySelectorAll('.crm-tab').forEach(tab => {
        tab.addEventListener('click', event => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
            event.preventDefault();
            switchTab(tab.dataset.tab);
        });
    });
    syncCustomerSectionNavigation('list');
    document.getElementById('customerReturnToList')?.addEventListener('click', () => {
        switchTab('list');
        document.getElementById('customerSearchInput')?.focus({ preventScroll: true });
    });
}

function isCustomerTabAllowed(tab) {
    const link = document.querySelector(`.crm-tab[data-tab="${tab}"]`);
    return !link || link.style.display !== 'none';
}

function loadCustomerTool(tab) {
    if (tab === 'calls') window.CustomerBirthdayCalls?.load();
    if (tab === 'repeat') loadRepeatSales();
    if (tab === 'duplicates') loadDuplicates();
    if (tab === 'nps') loadNps();
    if (tab === 'children-review') loadChildrenReview();
    if (tab === 'bulk') {
        loadBulkTab();
        if (typeof window.previewBulk === 'function') window.previewBulk();
    }
}

function switchTab(tab) {
    tab = normalizeCustomerTab(tab) || 'list';
    if (!isCustomerTabAllowed(tab)) {
        showNotification('Цей розділ вам недоступний', 'error');
        tab = 'list';
    }
    CrmState.activeTab = tab;
    syncCustomerSectionNavigation(tab);
    Object.entries(CUSTOMER_TAB_PANELS).forEach(([key, id]) => {
        const el = document.getElementById(id);
        if (el) el.style.display = key === tab ? '' : 'none';
    });
    if (typeof syncCustomerUrl === 'function') syncCustomerUrl();
    loadCustomerTool(tab);
}

// ==========================================
// REFRESH
// ==========================================

async function refreshData() {
    await Promise.all([reloadCustomers(), fetchStats(), fetchCustomerTags()]);
    renderTagFilters();
    renderStats();
    syncCustomerReadOnlyUi();
    if (CrmState.activeTab === 'bulk' && document.getElementById('bulkTemplate')) {
        // Keep the typed greeting; only the list is rebuilt.
        window.previewBulk?.();
    } else if (CrmState.activeTab !== 'list') {
        CrmState.childrenReview = null;
        loadCustomerTool(CrmState.activeTab);
    }
}

// ==========================================
// EXPORT
// ==========================================

function downloadCSV() {
    if (!guardCustomerExport(true)) return;
    const token = localStorage.getItem('pzp_token');
    const touchWindow = typeof openTouchDownloadWindow === 'function'
        ? openTouchDownloadWindow('Excel клієнтів')
        : null;
    // C-17: the menu offers Excel (XLSX keeps phones as text); CSV stays as an API.
    fetch(customerApiUrl('/api/customers/export-xlsx'), {
        headers: { 'Authorization': `Bearer ${token}` }
    }).then(res => {
        if (!res.ok) throw new Error('Customer Excel export failed');
        return res.blob();
    }).then(blob => {
        const filename = `customers_${new Date().toISOString().slice(0, 10)}.xlsx`;
        if (typeof finishBlobDownload === 'function') {
            finishBlobDownload(blob, filename, { touchWindow, successMessage: 'Файл Excel підготовлено' });
        } else {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
            showNotification('Файл Excel завантажено');
        }
    }).catch(() => {
        if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
        showNotification('Помилка експорту', 'error');
    });
}

function customerActionMenuItems() {
    return Array.from(document.querySelectorAll('.customer-actions-menu-item'));
}

function isCustomerActionVisible(item) {
    return item && item.style.display !== 'none';
}

function closeCustomerActionsMenu() {
    const menu = document.getElementById('customerActionsMenu');
    const toggle = document.getElementById('customerActionsMenuBtn');
    menu?.classList.remove('is-open');
    toggle?.setAttribute('aria-expanded', 'false');
}

function openCustomerActionsMenu({ focusFirst = false } = {}) {
    const menu = document.getElementById('customerActionsMenu');
    const toggle = document.getElementById('customerActionsMenuBtn');
    if (!menu || !toggle || menu.style.display === 'none') return;
    menu.classList.add('is-open');
    toggle.setAttribute('aria-expanded', 'true');
    if (focusFirst) customerActionMenuItems().find(isCustomerActionVisible)?.focus();
}

function syncCustomerActionsMenu() {
    const menu = document.getElementById('customerActionsMenu');
    if (!menu) return;
    const hasActions = customerActionMenuItems().some(isCustomerActionVisible);
    menu.style.display = hasActions ? '' : 'none';
    if (!hasActions) closeCustomerActionsMenu();
}

function bindCustomerActionsMenu() {
    const menu = document.getElementById('customerActionsMenu');
    const toggle = document.getElementById('customerActionsMenuBtn');
    if (!menu || !toggle) return;
    toggle.addEventListener('click', () => {
        if (menu.classList.contains('is-open')) closeCustomerActionsMenu();
        else openCustomerActionsMenu({ focusFirst: true });
    });
    toggle.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowDown') return;
        event.preventDefault();
        openCustomerActionsMenu({ focusFirst: true });
    });
    menu.addEventListener('keydown', (event) => {
        const items = customerActionMenuItems().filter(isCustomerActionVisible);
        const currentIndex = items.indexOf(document.activeElement);
        if (event.key === 'Escape') {
            event.preventDefault();
            closeCustomerActionsMenu();
            toggle.focus();
        } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            items[(currentIndex + 1 + items.length) % items.length]?.focus();
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            items[(currentIndex - 1 + items.length) % items.length]?.focus();
        } else if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            items[event.key === 'Home' ? 0 : items.length - 1]?.focus();
        }
    });
    menu.addEventListener('click', (event) => {
        if (event.target.closest('.customer-actions-menu-item')) closeCustomerActionsMenu();
    });
    document.addEventListener('click', (event) => {
        if (!menu.contains(event.target)) closeCustomerActionsMenu();
    });
    document.addEventListener('focusin', (event) => {
        if (!menu.contains(event.target)) closeCustomerActionsMenu();
    });
}

function bindCustomerFilterControls() {
    const toggle = document.getElementById('customerFilterToggle');
    const panel = document.getElementById('customerFiltersPanel');
    toggle?.addEventListener('click', () => {
        const isOpen = panel?.classList.toggle('is-open');
        toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });
    document.getElementById('customerFilterChips')?.addEventListener('click', async (event) => {
        const remove = event.target.closest('[data-customer-filter-remove]');
        if (remove) {
            event.preventDefault();
            await clearCustomerFilterCondition(remove.dataset.customerFilterRemove);
            return;
        }
        const reset = event.target.closest('[data-customer-filter-reset]');
        if (reset) {
            event.preventDefault();
            await resetCustomerFilters();
        }
    });
}

// ==========================================
// INIT
// ==========================================

let searchTimeout = null;

async function initPage() {
    initDarkMode();


    const user = await apiVerifyToken();
    if (!user) {
        if (typeof handleTransientAuthSessionBootstrap === 'function'
            && handleTransientAuthSessionBootstrap({ retry: () => window.location.reload(), containerId: 'main-content' })) {
            return;
        }
        window.location.href = '/';
        return;
    }

    AppState.currentUser = user;
    const permissions = typeof hydrateActionPermissions === 'function'
        ? await hydrateActionPermissions(user)
        : null;
    if (!permissions) {
        if (typeof showAuthenticatedPageShell === 'function') {
            showAuthenticatedPageShell({ markRuntimeReady: false });
        }
        if (typeof renderPermissionBootstrapError === 'function') {
            renderPermissionBootstrapError({ overlay: true, retry: () => window.location.reload() });
        }
        return;
    }
    const _userEl = document.getElementById('currentUser'); if (_userEl) _userEl.textContent = user.name;
    initCustomerBusinessContext(user);
    const initialTab = applyInitialCustomerQueryParams();

    const canManage = canManageCustomerActions(user);
    const canCreate = canCreateCustomer(user);
    const canReviewChildren = customerCapability(user, 'customers.children.review');
    const canViewRevenue = canViewCustomerRevenue();
    document.getElementById('addCustomerBtn').style.display = canCreate ? '' : 'none';
    document.getElementById('exportCsvBtn').style.display = canManage && canExportCustomerData(true) ? '' : 'none';
    document.getElementById('exportVcfBtn').style.display = canManage && canExportCustomerData() ? '' : 'none';
    // C-03: vCard import stays hidden until it returns with a preview (Red VCF-IMPORT).
    document.getElementById('importVcfBtn').style.display = 'none';
    if (CUSTOMER_VCF_IMPORT_UI_ENABLED && canManage) document.getElementById('importVcfBtn').style.display = '';
    syncCustomerActionsMenu();
    const childrenReviewTab = document.querySelector('.crm-tab[data-tab="children-review"]');
    if (childrenReviewTab) childrenReviewTab.style.display = canReviewChildren ? '' : 'none';
    const greetingsTab = document.querySelector('.crm-tab[data-tab="bulk"]');
    if (greetingsTab) greetingsTab.style.display = canManage ? '' : 'none';
    const spentHeader = document.getElementById('customerSpentHeader');
    if (spentHeader) spentHeader.style.display = canViewRevenue ? '' : 'none';
    if (!canViewRevenue) {
        const sortFilter = document.getElementById('sortFilter');
        sortFilter?.querySelectorAll('option[value="total_spent"]')
            .forEach(option => option.remove());
        if (CrmState.filters.sortBy === 'total_spent') {
            CrmState.filters.sortBy = 'updated_at';
            if (sortFilter) sortFilter.value = 'updated_at';
        }
    }
    syncCustomerReadOnlyUi();

    if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
    else if (typeof Sidebar !== 'undefined' && Sidebar.markShellReady) Sidebar.markShellReady();

    if (typeof bindLogoutButton === 'function') bindLogoutButton();
    bindCustomerActionsMenu();
    bindCustomerHeroMenu();
    bindCustomerFilterControls();
    bindCustomerTableActions();
    renderCustomerFilterControls();

    bindCustomerSectionNavigation();
    bindChildrenReviewTools();

    bindRepeatSalesTools();
    bindCustomerDetailUrlSync();
    refreshCustomerSourceCatalog();

    // Filters with debounce
    document.getElementById('customerSearchInput')?.addEventListener('input', (e) => {
        clearTimeout(searchTimeout);
        searchTimeout = setTimeout(async () => {
            CrmState.filters.search = e.target.value.trim().replace(/\s+/g, ' ');
            CrmState.page = 1;
            await reloadCustomers();
        }, 300);
    });

    [['sourceFilter', 'source'], ['sortFilter', 'sortBy'], ['dateFromFilter', 'dateFrom'], ['dateToFilter', 'dateTo'], ['archiveFilter', 'archived']]
        .forEach(([id, key]) => {
            document.getElementById(id)?.addEventListener('change', async (e) => {
                await applyCustomerFilterChange(key, e.target.value);
            });
        });
    document.getElementById('birthdayMonthFilter')?.addEventListener('change', async (e) => {
        await applyCustomerFilterChange('birthdayMonth', normalizeCustomerBirthdayMonth(e.target.value));
    });

    // Add customer
    document.getElementById('addCustomerBtn')?.addEventListener('click', event => {
        if (!canCreateCustomer()) {
            showNotification('Немає прав створювати клієнтів.', 'error');
            return;
        }
        if (!guardCustomerWrite('створювати клієнтів')) return;
        openEditModal(null, { trigger: event.currentTarget });
    });

    // Export
    document.getElementById('exportCsvBtn')?.addEventListener('click', downloadCSV);

    // vCard
    document.getElementById('exportVcfBtn')?.addEventListener('click', exportVcf);
    document.getElementById('importVcfBtn')?.addEventListener('click', () => {
        if (!guardCustomerWrite('імпортувати клієнтів')) return;
        document.getElementById('vcfFileInput')?.click();
    });
    document.getElementById('vcfFileInput')?.addEventListener('change', (e) => {
        if (e.target.files[0]) { importVcf(e.target.files[0]); e.target.value = ''; }
    });

    // Tag filter
    document.getElementById('tagFilter')?.addEventListener('change', async (e) => {
        await applyCustomerTagFilter(e.target.value);
    });

    // Save customer
    bindCustomerChannelTools();
    bindCustomerPhoneDuplicateHint();
    bindCustomerEditTagTools();
    bindCustomerEditChildrenTools();
    document.getElementById('saveCustomerBtn')?.addEventListener('click', handleSave);
    document.getElementById('cancelEditBtn')?.addEventListener('click', () => closeEditModal(false));

    // Modal close buttons
    document.querySelectorAll('.modal-close').forEach(btn => {
        btn.addEventListener('click', (event) => {
            const modal = btn.closest('.modal');
            if (modal?.id === 'customerEditModal') closeEditModal(false);
            else if (modal?.id === 'customerDetailModal') {
                event.preventDefault();
                closeCustomerDetailModal();
            }
            else modal?.classList.add('hidden');
        });
    });

    document.querySelectorAll('.modal').forEach(modal => {
        if (modal.id === 'customerEditModal' || modal.id === 'customerDetailModal') return;
        bindEntityModalSafeClose(modal, () => modal.classList.add('hidden'));
    });
    bindEntityModalSafeClose(document.getElementById('customerDetailModal'), closeCustomerDetailModal);
    bindEntityModalSafeClose(document.getElementById('customerEditModal'), () => closeEditModal(false));
    bindCustomerEntityEscapeClose();

    // The first load of the list rewrites the address: without this it would drop the linked customer.
    CrmState.openCustomerId = getCustomerDeepLinkId();
    await refreshData();
    if (initialTab && initialTab !== 'list') switchTab(initialTab);
    if (!maybeOpenCustomerCreateFromUrl()) openCustomerDeepLink();
}

document.addEventListener('DOMContentLoaded', initPage);
