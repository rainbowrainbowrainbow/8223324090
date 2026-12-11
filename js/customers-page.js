/**
 * customers-page.js — CRM customer management page (v15.1)
 *
 * LLM HINT: Frontend for /customers page.
 * Shows customer list with filters, RFM analytics, CRUD, CSV export.
 * API: GET /api/customers, GET /api/customers/rfm, GET /api/customers/stats,
 *      GET /api/customers/export, POST/PUT/DELETE /api/customers/:id.
 * State is in CrmState object.
 */

// ==========================================
// STATE
// ==========================================

const CUSTOMER_MANAGE_ROLES = Object.freeze(['creator', 'director', 'vice_director', 'senior_manager', 'manager']);
const CUSTOMER_CREATE_ROLES = Object.freeze([
    ...CUSTOMER_MANAGE_ROLES,
    'accountant',
    'art_director',
    'marketer',
    'it_specialist',
    'hr',
    'admin',
    'reception'
]);

const CUSTOMER_CREATE_ACTION_PARAM = 'action';
const CUSTOMER_CREATE_ORIGIN_PARAM = 'origin';
const CUSTOMER_CREATE_HANDOFF_PARAM = 'handoff';
const CUSTOMER_BOOKING_CREATE_ORIGIN = 'booking';

let activeCustomerCreateHandoffRequest = null;
const CrmState = {
    customers: [],
    tags: [],
    predefinedTags: [],
    editingTags: [],
    editingChildren: [],
    childrenReview: null,
    childrenReviewEditor: null,
    rfmData: null,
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
        minVisits: null,
        maxVisits: null,
        journeySegment: '',
        journeyLabel: ''
    }
};

const SOURCE_LABELS = {
    telegram:       'Telegram',
    facebook:       'Facebook',
    instagram:      'Instagram',
    viber:          'Viber',
    tiktok:         'TikTok',
    turbo:          'Turbo',
    bnderoga:       'BnD',
    google:         'Google',
    recommendation: 'За рекомендацією',
    repeat:         'Повторне звернення',
    maysternya_site:'Сайт Майстерні',
    maysternya_bot: 'Бот Майстерні',
    manual:         'Ручне внесення',
    lead:           'Лід',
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
    return SOURCE_BY_ALIAS.get(key) || (SOURCE_LABELS[key] ? key : 'other');
}

function getCustomerSourceLabel(value) {
    return SOURCE_LABELS[normalizeCustomerSource(value)] || SOURCE_LABELS.other;
}

function getCustomerSourceBadgeKey(value) {
    return normalizeCustomerSource(value) || 'unknown';
}

const RFM_SEGMENTS = {
    champion: { label: 'Чемпіони', icon: '🏆', color: '#059669' },
    loyal: { label: 'Лояльні', icon: '💚', color: '#2563EB' },
    potential: { label: 'Потенційні', icon: '⭐', color: '#D97706' },
    at_risk: { label: 'Під загрозою', icon: '⚠️', color: '#DC2626' },
    lost: { label: 'Втрачені', icon: '💤', color: '#64748B' },
    no_history: { label: 'Без підтвердженої минулої історії', icon: '○', color: '#64748B' }
};

const CUSTOMER_LIFECYCLE_SEGMENTS = [
    {
        id: 'prospects',
        label: 'Перспективні (0 бронювань)',
        countKey: 'prospects',
        color: '#7C3AED',
        icon: '◎',
        kind: 'customers',
        minVisits: 0,
        maxVisits: 0,
        actionLabel: 'Показати клієнтів без бронювань'
    },
    {
        id: 'first_timers',
        label: 'Нові (1 бронювання)',
        countKey: 'first_timers',
        color: '#3B82F6',
        icon: '🆕',
        kind: 'customers',
        minVisits: 1,
        maxVisits: 1,
        actionLabel: 'Показати нових клієнтів'
    },
    {
        id: 'returning',
        label: 'Повторні (2-4)',
        countKey: 'returning',
        color: '#10B981',
        icon: '↻',
        kind: 'customers',
        minVisits: 2,
        maxVisits: 4,
        actionLabel: 'Показати повторних клієнтів'
    },
    {
        id: 'loyal',
        label: 'Лояльні (5+)',
        countKey: 'loyal',
        color: '#F59E0B',
        icon: '★',
        kind: 'customers',
        minVisits: 5,
        maxVisits: null,
        actionLabel: 'Показати лояльних клієнтів'
    }
];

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

function formatDateOnly(value) {
    const dateOnly = dateInputValue(value);
    if (!dateOnly) return '—';
    const [year, month, day] = dateOnly.split('-');
    return `${day}.${month}.${year}`;
}

function customerChildAgeDisplay(child = {}) {
    if (child.ageSnapshot !== '' && child.ageSnapshot !== null && child.ageSnapshot !== undefined) {
        return `${escapeHtml(String(child.ageSnapshot))} р.`;
    }
    const dateOnly = dateInputValue(child.birthday);
    if (!dateOnly) return '—';
    const [year, month, day] = dateOnly.split('-').map(Number);
    const today = new Date();
    let age = today.getFullYear() - year;
    const birthdayPassed = (today.getMonth() + 1) > month || ((today.getMonth() + 1) === month && today.getDate() >= day);
    if (!birthdayPassed) age -= 1;
    return age >= 0 && age <= 120 ? `${age} р.` : '—';
}

function formatMoney(amount) {
    if (!amount) return '0 ₴';
    return amount.toLocaleString('uk-UA') + ' ₴';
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

function customerUserRoles(user = currentCustomerUser()) {
    const roles = [];
    if (user?.role) roles.push(user.role);
    if (Array.isArray(user?.roles)) roles.push(...user.roles);
    if (Array.isArray(user?.extra_roles)) roles.push(...user.extra_roles);
    if (Array.isArray(user?.extraRoles)) roles.push(...user.extraRoles);
    return Array.from(new Set(roles.filter(Boolean).map(String)));
}

function customerUserHasAnyRole(user, allowedRoles = []) {
    const roles = customerUserRoles(user);
    return roles.includes('creator') || roles.some(role => allowedRoles.includes(role));
}

function canCreateCustomer(user = currentCustomerUser()) {
    return customerUserHasAnyRole(user, CUSTOMER_CREATE_ROLES);
}

function canManageCustomerActions(user = currentCustomerUser()) {
    return customerUserHasAnyRole(user, CUSTOMER_MANAGE_ROLES);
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

function renderCustomerChildrenValue(customer = {}) {
    const children = customerChildrenForEdit(customer);
    if (!children.length) return '<div class="customer-children-empty">Дітей не вказано</div>';
    return `<div class="customer-children-view" role="list">${children.map((child, index) => {
        const title = child.name || `#${index + 1}`;
        const dietaryTags = (child.dietaryTags || [])
            .map(tag => `<span class="customer-child-dietary-tag">${escapeHtml(customerChildDietaryTagLabel(tag))}</span>`)
            .join('');
        const dietaryNote = child.dietaryNote ? escapeHtml(child.dietaryNote) : '';
        return `<div class="customer-child-card" role="listitem">
            <div class="customer-child-card-head">
                <strong>${escapeHtml(title)}</strong>
            </div>
            <dl class="customer-child-facts">
                <div>
                    <dt>ДН</dt>
                    <dd>${child.birthday ? formatDateOnly(child.birthday) : '—'}</dd>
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

function customerChildrenInlineLabel(customer = {}) {
    const children = customerChildrenForEdit(customer);
    if (!children.length) return '';
    if (children.length === 1) {
        const child = children[0];
        const ageSnapshot = child.ageSnapshot !== '' && child.ageSnapshot !== null && child.ageSnapshot !== undefined ? `${child.ageSnapshot} р.` : '';
        return [child.name, ageSnapshot, child.birthday ? formatDateOnly(child.birthday) : '']
            .filter(Boolean)
            .join(', ');
    }
    const names = children.map(child => child.name).filter(Boolean).slice(0, 3).join(', ');
    return names ? `${children.length} дітей: ${names}` : `${children.length} дітей`;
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
                    <input type="date" id="editChildBirthday${index}" class="customer-child-input" data-child-field="birthday" value="${escapeHtml(child.birthday)}">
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

function customerChildReviewIssueLabel(code) {
    const labels = {
        needs_review: 'Потребує ревізії',
        suspected_age_in_name: 'Вік у полі імені',
        birthday_rejected: 'Дата відхилена',
        birthday_missing: 'Немає ДН',
        suspected_multi_child_text: 'Можливо кілька дітей'
    };
    return labels[code] || code;
}

function customerChildReviewSourceText(source = {}) {
    return source.originalText || source.name || '—';
}

function customerChildReviewSourceJson(source = {}) {
    try {
        return JSON.stringify(source.sourcePayload || {}, null, 2);
    } catch {
        return '{}';
    }
}

function normalizeChildrenReviewEditorChildren(children = []) {
    return (Array.isArray(children) ? children : [])
        .map(normalizeCustomerChildForEdit)
        .filter(child => child.name || child.birthday || child.ageSnapshot || child.note);
}

function renderChildrenReviewEditorRows() {
    const rows = (Array.isArray(CrmState.childrenReviewEditor?.children) ? CrmState.childrenReviewEditor.children : [])
        .map(normalizeCustomerChildForEdit);
    CrmState.childrenReviewEditor.children = rows;
    if (!rows.length) {
        CrmState.childrenReviewEditor.children = [normalizeCustomerChildForEdit()];
    }
    return (CrmState.childrenReviewEditor.children || []).map((child, index) => `
        <div class="customer-child-edit-row children-review-edit-row" data-review-child-index="${index}">
            <div class="customer-child-field">
                <label>Ім'я</label>
                <input type="text" data-review-child-field="name" value="${escapeHtml(child.name)}" placeholder="Ім'я дитини">
            </div>
            <div class="customer-child-field">
                <label>ДН</label>
                <input type="date" data-review-child-field="birthday" value="${escapeHtml(child.birthday)}">
            </div>
            <div class="customer-child-field customer-child-field--age">
                <label>Вік</label>
                <input type="number" min="0" max="120" data-review-child-field="ageSnapshot" value="${escapeHtml(child.ageSnapshot)}" placeholder="4">
            </div>
            <div class="customer-child-field customer-child-field--note">
                <label>Нотатка</label>
                <input type="text" data-review-child-field="note" value="${escapeHtml(child.note)}" placeholder="опційно">
            </div>
            <button type="button" class="customer-child-remove-btn" data-review-action="remove-child" data-review-child-remove="${index}" aria-label="Прибрати дитину">×</button>
        </div>
    `).join('');
}

function renderChildrenReviewEditor() {
    const editor = CrmState.childrenReviewEditor;
    if (!editor) return '';
    const sources = editor.sources || [];
    return `<div class="children-review-editor">
        <div class="children-review-editor-head">
            <div>
                <h4>Ручна ревізія: ${escapeHtml(editor.customerName || `#${editor.customerId}`)}</h4>
                <p>Original legacy/source рядки лишаться в audit. Нижче введи правильний список дітей.</p>
            </div>
            <button type="button" class="btn-page-secondary" data-review-action="cancel-editor">Закрити</button>
        </div>
        <div class="children-review-originals">
            ${sources.map(source => `
                <details class="children-review-original">
                    <summary>${escapeHtml(customerChildReviewSourceText(source))}</summary>
                    <pre>${escapeHtml(customerChildReviewSourceJson(source))}</pre>
                </details>
            `).join('')}
        </div>
        <div class="customer-children-list children-review-edit-list" aria-live="polite">
            ${renderChildrenReviewEditorRows()}
        </div>
        <div class="children-review-note-row">
            <label for="childrenReviewNote">Коментар до уточнення</label>
            <input type="text" id="childrenReviewNote" value="${escapeHtml(editor.reviewNote || '')}" placeholder="що саме виправлено">
        </div>
        <div class="children-review-actions">
            <button type="button" class="btn-page-secondary" data-review-action="add-child">+ Дитина</button>
            <button type="button" class="btn-page-primary" data-review-action="save-review">Зберегти ревізію</button>
        </div>
    </div>`;
}

function renderChildrenReviewTab() {
    const el = document.getElementById('tabChildrenReview');
    if (!el) return;
    const data = CrmState.childrenReview;
    if (!data) {
        el.innerHTML = '<div class="crm-empty"><div class="empty-text">Завантаження даних дітей...</div></div>';
        return;
    }
    const items = Array.isArray(data.items) ? data.items : [];
    const rows = items.length ? items.map(item => {
        const issueBadges = (item.issueCodes || []).map(code =>
            `<span class="children-review-issue">${escapeHtml(customerChildReviewIssueLabel(code))}</span>`
        ).join('');
        const sourcePreview = (item.sources || []).map(source => `
            <details class="children-review-source">
                <summary>${escapeHtml(customerChildReviewSourceText(source))}</summary>
                <pre>${escapeHtml(customerChildReviewSourceJson(source))}</pre>
            </details>
        `).join('');
        return `<tr>
            <td>
                <button type="button" class="link-btn" data-review-action="open-customer" data-customer-id="${item.customerId}">#${item.customerId}</button>
                <div class="children-review-name">${escapeHtml(item.name || 'Без імені')}</div>
            </td>
            <td>${issueBadges || '—'}</td>
            <td>${sourcePreview}</td>
            <td>
                <button type="button" class="btn-page-secondary" data-review-action="edit-review" data-customer-id="${item.customerId}">Розкласти</button>
            </td>
        </tr>`;
    }).join('') : `<tr><td colspan="4"><div class="crm-empty"><div class="empty-text">Немає активних записів для уточнення</div></div></td></tr>`;

    el.innerHTML = `
        <div class="children-review-panel">
            <div class="children-review-toolbar">
                <div>
                    <h4>Уточнення даних дітей</h4>
                    <p>${items.length} клієнтів, ${data.sourceRows || 0} пов’язаних записів. Дату народження не визначаємо лише за віком.</p>
                </div>
                <div class="children-review-actions">
                    <button type="button" class="btn-page-secondary" data-review-action="refresh">Оновити</button>
                    ${canExportCustomerData() ? '<button type="button" class="btn-page-secondary" data-review-action="export">Експорт CSV</button>' : ''}
                </div>
            </div>
            ${renderChildrenReviewEditor()}
            <div class="crm-table-wrap children-review-table-wrap">
                <table class="crm-table children-review-table">
                    <thead><tr><th>Клієнт</th><th>Причини</th><th>Джерело даних</th><th>Дія</th></tr></thead>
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
    el.innerHTML = '<div class="crm-empty"><div class="empty-text">Завантаження даних дітей...</div></div>';
    const token = localStorage.getItem('pzp_token');
    try {
        const res = await fetch(customerApiUrl('/api/customers/children-review?limit=200'), {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Помилка завантаження даних дітей');
        CrmState.childrenReview = data;
        renderChildrenReviewTab();
    } catch (err) {
        el.innerHTML = `<div class="crm-empty error"><div class="empty-text">${escapeHtml(err.message || 'Помилка завантаження')}</div></div>`;
    }
}

function startChildrenReviewEditor(customerId) {
    const item = (CrmState.childrenReview?.items || []).find(row => Number(row.customerId) === Number(customerId));
    if (!item) return;
    const sources = item.sources || [];
    const seedChildren = sources.map(source => normalizeCustomerChildForEdit({
        name: source.name || source.originalText || '',
        birthday: source.birthday || '',
        ageSnapshot: source.ageSnapshot ?? '',
        note: source.note || ''
    })).filter(child => child.name || child.birthday || child.ageSnapshot || child.note);
    CrmState.childrenReviewEditor = {
        customerId: item.customerId,
        customerName: item.name,
        sourceChildIds: item.sourceChildIds || [],
        sources,
        children: seedChildren.length ? seedChildren : [normalizeCustomerChildForEdit()],
        reviewNote: ''
    };
    renderChildrenReviewTab();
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
    if (!editor) return;
    const children = normalizeChildrenReviewEditorChildren(editor.children);
    if (!children.length || children.some(child => !child.name)) {
        showNotification('Для кожної дитини в ревізії потрібно вказати імʼя', 'error');
        return;
    }
    if (children.some(child => child.ageSnapshot !== '' && (!Number.isInteger(Number(child.ageSnapshot)) || Number(child.ageSnapshot) < 0 || Number(child.ageSnapshot) > 120))) {
        showNotification('Вік дитини має бути числом від 0 до 120', 'error');
        return;
    }
    const token = localStorage.getItem('pzp_token');
    try {
        const res = await fetch(customerApiUrl(`/api/customers/children-review/${editor.customerId}/resolve`), {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(customerPayload({
                sourceChildIds: editor.sourceChildIds,
                reviewNote: document.getElementById('childrenReviewNote')?.value || editor.reviewNote || '',
                children: children.map(child => ({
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
        if (!res.ok) throw new Error(data.error || 'Помилка збереження ревізії');
        showNotification('Уточнення даних дітей збережено');
        CrmState.childrenReviewEditor = null;
        CrmState.childrenReview = null;
        await refreshData();
    } catch (err) {
        showNotification(err.message || 'Помилка збереження ревізії', 'error');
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
        if (!res.ok) throw new Error('Помилка експорту ревізії');
        return res.blob();
    }).then(blob => {
        const filename = `customer_children_review_${new Date().toISOString().slice(0, 10)}.csv`;
        if (typeof finishBlobDownload === 'function') {
            finishBlobDownload(blob, filename, { touchWindow, successMessage: 'CSV ревізії підготовлено' });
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
        showNotification('Помилка експорту ревізії', 'error');
    });
}

function bindChildrenReviewTools() {
    const el = document.getElementById('tabChildrenReview');
    if (!el || bindChildrenReviewTools.bound) return;
    bindChildrenReviewTools.bound = true;
    el.addEventListener('input', event => {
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
            await showCustomerDetail(button.dataset.customerId);
        } else if (action === 'cancel-editor') {
            CrmState.childrenReviewEditor = null;
            renderChildrenReviewTab();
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
        '[onclick^="mergeCustomers"]',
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
    if (title) title.textContent = maysternyaMode ? 'Клієнти Майстерні' : 'База клієнтів';
    const addBtn = document.getElementById('addCustomerBtn');
    if (addBtn) addBtn.textContent = maysternyaMode ? '+ Новий клієнт Майстерні' : '+ Новий клієнт';
    const headers = document.querySelectorAll('.crm-table thead th');
    if (headers[4]) headers[4].textContent = 'Бронювання';
    if (headers[5]) headers[5].textContent = 'Вартість бронювань';
    if (headers[6]) headers[6].textContent = 'Дати бронювань';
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
            CrmState.page = 1;
            CrmState.rfmData = null;
            syncCustomerSectionNavigation(CrmState.activeTab);
            syncCustomerPresentationUi();
            syncCustomerReadOnlyUi();
            if (CrmState.activeTab === 'bulk') loadBulkTab();
            await refreshData();
            openCustomerDeepLink();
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

const CUSTOMER_PIPELINE_STAGE_MAP = {
    new: { label: 'Новий лід', cls: 'new' },
    contacted: { label: 'Контакт', cls: 'contacted' },
    info_sent: { label: 'Надання інфо', cls: 'info-sent' },
    deal: { label: 'Угода', cls: 'deal' },
    deposit_received: { label: 'Завдаток', cls: 'deposit' },
    waiting: { label: 'В очікуванні', cls: 'waiting' },
    completed: { label: 'Проведено', cls: 'completed' },
    closed: { label: 'Закрито', cls: 'closed' },
    lost: { label: 'Провалено', cls: 'lost' }
};

function customerPipelineStageMeta(customer = {}) {
    const rawStage = customer.leadPipelineStage || customer.pipelineStage || customer.pipeline_stage || '';
    const key = String(rawStage || '').trim();
    if (!key && customer.leadId) return { label: 'Лід без етапу', cls: 'unknown', key: '' };
    if (!key) return { label: 'Без привʼязаного ліда', cls: 'none', key: '' };
    const meta = CUSTOMER_PIPELINE_STAGE_MAP[key] || {
        label: 'Інший етап',
        cls: 'unknown'
    };
    return { ...meta, key };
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
    const dial = info.e164 || raw.replace(/[^\d+]/g, '');
    return dial ? `tel:${dial}` : null;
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

// Block 1 of the customer card: who it is and how to reach them.
function renderCustomerDetailHero(customer, communicationContext = null, maysternyaMode = false, options = {}) {
    const canViewRevenue = Boolean(options.canViewRevenue);
    const phoneText = String(customer.phone || '').trim();
    const dialHref = customerDialHref(phoneText);
    const phoneHtml = phoneText
        ? (dialHref ? `<a href="${escapeHtml(dialHref)}" class="customer-hero-phone">${escapeHtml(phoneText)}</a>` : escapeHtml(phoneText))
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
            <button type="button" class="crm-tag-add-btn" onclick="showAddTagDropdown(${Number(customer.id)})">+ Тег</button>
        </div>
        <div class="entity-card-actions customer-hero-actions" aria-label="Дії з клієнтом">
            ${canManageCustomerActions() ? `<div class="customer-hero-action-group">
                <button type="button" class="btn-page-secondary entity-card-action" onclick="editCustomer(${Number(customer.id)})">Редагувати</button>
            </div>
            <div class="customer-hero-action-group customer-hero-danger-group">
                <button type="button" class="btn-page-secondary entity-card-action danger" onclick="confirmDeleteCustomer(${Number(customer.id)})">Видалити</button>
            </div>` : ''}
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
    customerEditingChannels = rows.map(row => ({ channel: row.channel || 'other', handle: row.handle || '', original: row.original || null }));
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
            <input type="text" class="customer-channel-value" data-channel-field="handle" aria-label="Канал ${index + 1}: ${escapeHtml(type.label)}" value="${escapeHtml(row.handle)}" placeholder="${escapeHtml(type.placeholder)}" autocomplete="off">
            <button type="button" class="customer-channel-remove" data-channel-remove="${index}" aria-label="Прибрати канал ${index + 1}">×</button>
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

function bindCustomerChannelTools() {
    const list = document.getElementById('editChannelsList');
    if (list && !list.dataset.channelToolsBound) {
        list.dataset.channelToolsBound = 'true';
        const update = event => {
            const field = event.target?.dataset?.channelField;
            const row = event.target?.closest?.('[data-channel-index]');
            if (!field || !row) return;
            const index = Number(row.dataset.channelIndex);
            if (!customerEditingChannels[index]) return;
            customerEditingChannels[index][field] = event.target.value;
            if (field === 'channel') {
                const type = customerChannelType(event.target.value);
                const input = row.querySelector('[data-channel-field="handle"]');
                if (input) {
                    input.placeholder = type.placeholder;
                    input.setAttribute('aria-label', `Канал ${index + 1}: ${type.label}`);
                }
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
        if (seq === customerPhoneDuplicateSeq) hideCustomerPhoneDuplicateHint();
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
            customerSourceCatalogCache.set(context, Array.isArray(payload?.options) ? payload.options : []);
        }
        return applyCustomerSourceCatalog(customerSourceCatalogCache.get(context));
    } catch {
        return false;
    }
}

function renderSocialIdentities(identities = [], instagram = '') {
    const items = [...parseJsonArray(identities)];
    if (instagram) items.push({ channel: 'instagram', handle: instagram });
    if (!items.length) return '-';
    const labels = { telegram: 'Telegram', whatsapp: 'WhatsApp', instagram: 'Instagram', facebook: 'Facebook', viber: 'Viber', phone: 'Телефон', email: 'Email', site: 'Сайт', tiktok: 'TikTok' };
    const seen = new Set();
    return items.filter(item => item && typeof item === 'object').map(item => {
        const channel = String(item.channel || item.type || 'other').toLowerCase();
        let value = String(item.handle || item.username || item.value || item.externalId || item.url || '');
        if (!value) return '';
        if (channel === 'instagram') value = '@' + value.replace(/^@+/, '');
        const key = channel + ':' + value.toLowerCase();
        if (seen.has(key)) return '';
        seen.add(key);
        return escapeHtml([labels[channel] || channel, value].join(': '));
    }).filter(Boolean).join('<br>') || '-';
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
        if (textarea) textarea.value = '';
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

function bindCustomerNoteForm(root, customerId) {
    const form = root?.querySelector?.(`[data-customer-note-form="${Number(customerId)}"]`);
    if (!form) return;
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
    const row = document.querySelector(`tr[data-id="${customerId}"]`);
    if (!row) return;
    row.style.outline = '2px solid #2563EB';
    row.style.outlineOffset = '-2px';
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function openCustomerDeepLink() {
    const customerId = getCustomerDeepLinkId();
    if (!customerId) return;
    showCustomerDetail(customerId);
    requestAnimationFrame(() => highlightCustomerRow(customerId));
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
function getCustomerLifecycleSegment(segmentId) {
    return CUSTOMER_LIFECYCLE_SEGMENTS.find(segment => segment.id === segmentId) || null;
}

function hasVisitBound(value) {
    return value !== null && value !== undefined && value !== '';
}

function parseJourneyVisitBound(value) {
    if (!hasVisitBound(value)) return null;
    const parsed = parseInt(value, 10);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function setCustomerFilterInputsFromState() {
    const fields = {
        searchInput: CrmState.filters.search || '',
        sourceFilter: CrmState.filters.source || '',
        sortFilter: CrmState.filters.sortBy || 'updated_at',
        dateFromFilter: CrmState.filters.dateFrom || '',
        dateToFilter: CrmState.filters.dateTo || '',
        tagFilter: CrmState.filters.tag || ''
    };
    Object.entries(fields).forEach(([id, value]) => {
        const el = document.getElementById(id);
        if (el) el.value = value;
    });
    renderCustomerFilterControls();
}

function customerLifecycleUrl(stage) {
    const url = new URL('/customers', window.location.origin);
    url.searchParams.set('tab', 'list');
    url.searchParams.set('journey', stage.id);
    if (customerBusinessContext() !== 'event_genix') url.searchParams.set('businessContext', customerBusinessContext());
    if (hasVisitBound(stage.minVisits)) url.searchParams.set('minVisits', stage.minVisits);
    if (hasVisitBound(stage.maxVisits)) url.searchParams.set('maxVisits', stage.maxVisits);
    return url;
}

function syncCustomerLifecycleUrl(stage) {
    if (!window.history?.replaceState || !stage) return;
    const url = customerLifecycleUrl(stage);
    window.history.replaceState(null, '', `${url.pathname}${url.search}`);
}

function applyCustomerLifecycleSegment(stage, options = {}) {
    if (!stage || stage.kind !== 'customers') return false;
    CrmState.filters = {
        ...CrmState.filters,
        search: '',
        source: '',
        sortBy: 'total_bookings',
        dateFrom: '',
        dateTo: '',
        tag: '',
        minVisits: hasVisitBound(stage.minVisits) ? stage.minVisits : null,
        maxVisits: hasVisitBound(stage.maxVisits) ? stage.maxVisits : null,
        journeySegment: stage.id,
        journeyLabel: stage.label
    };
    CrmState.page = 1;
    setCustomerFilterInputsFromState();
    if (!options.skipUrl) syncCustomerLifecycleUrl(stage);
    return true;
}

function applyInitialCustomerQueryParams() {
    const params = new URLSearchParams(window.location.search);
    const requestedTab = params.get('tab') || '';
    const requestedJourney = params.get('journey') || '';
    const stage = getCustomerLifecycleSegment(requestedJourney);
    if (stage?.kind === 'customers') {
        applyCustomerLifecycleSegment(stage, { skipUrl: true });
        return ['list', 'rfm', 'duplicates', 'nps', 'children-review', 'bulk'].includes(requestedTab) ? requestedTab : 'list';
    }
    const minVisits = params.get('minVisits');
    const maxVisits = params.get('maxVisits');
    if (hasVisitBound(minVisits) || hasVisitBound(maxVisits)) {
        CrmState.filters.minVisits = parseJourneyVisitBound(minVisits);
        CrmState.filters.maxVisits = parseJourneyVisitBound(maxVisits);
        CrmState.filters.sortBy = 'total_bookings';
        setCustomerFilterInputsFromState();
    }
    return ['list', 'rfm', 'duplicates', 'nps', 'children-review', 'bulk'].includes(requestedTab) ? requestedTab : '';
}

function getCustomerFilterSummary() {
    const f = CrmState.filters;
    return [
        f.journeyLabel ? { label: 'Сегмент клієнтів', value: f.journeyLabel } : null,
        f.search ? { label: 'Пошук', value: f.search } : null,
        f.tag ? { label: 'Тег', value: f.tag } : null,
        f.source ? { label: 'Джерело', value: getCustomerSourceLabel(f.source) } : null,
        f.dateFrom ? { label: 'Останнє минуле від', value: f.dateFrom } : null,
        f.dateTo ? { label: 'Останнє минуле до', value: f.dateTo } : null
    ].filter(Boolean);
}

function renderCustomerExplainability() {
    if (!window.Explainability) return;
    const filters = getCustomerFilterSummary();
    const html = Explainability.renderFilterSummary(filters, {
        label: 'Фільтри клієнтів',
        clearAction: filters.length ? 'customers' : '',
        clearLabel: 'Показати всіх клієнтів'
    });
    Explainability.setRegion('customerExplainability', html);
}

function customerSelectText(id, value, fallback = '') {
    if (!value) return fallback;
    const select = document.getElementById(id);
    const option = select ? Array.from(select.options || []).find(item => item.value === String(value)) : null;
    return option?.textContent?.replace(/\s+\(\d+\)$/, '').trim() || fallback || String(value);
}

function getCustomerActiveFilterChips() {
    const f = CrmState.filters || {};
    const chips = [];
    if (f.journeyLabel) chips.push({ key: 'journey', label: 'Сегмент', value: f.journeyLabel });
    else if (hasVisitBound(f.minVisits) || hasVisitBound(f.maxVisits)) {
        const from = hasVisitBound(f.minVisits) ? `${f.minVisits}+` : 'будь-яка';
        const to = hasVisitBound(f.maxVisits) ? `до ${f.maxVisits}` : 'без межі';
        chips.push({ key: 'visits', label: 'Бронювання', value: `${from}, ${to}` });
    }
    if (f.search) chips.push({ key: 'search', label: 'Пошук', value: f.search });
    if (f.tag) chips.push({ key: 'tag', label: 'Тег', value: f.tag });
    if (f.source) chips.push({ key: 'source', label: 'Джерело', value: getCustomerSourceLabel(f.source) });
    if (f.sortBy && f.sortBy !== 'updated_at') {
        chips.push({ key: 'sort', label: 'Сортування', value: customerSelectText('sortFilter', f.sortBy, f.sortBy) });
    }
    if (f.dateFrom) chips.push({ key: 'dateFrom', label: 'Останнє минуле від', value: f.dateFrom });
    if (f.dateTo) chips.push({ key: 'dateTo', label: 'Останнє минуле до', value: f.dateTo });
    return chips;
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
    chipsEl.innerHTML = chips.length ? `
        ${chips.map(chip => `
            <span class="customer-filter-chip">
                <span>${escapeHtml(chip.label)}: ${escapeHtml(chip.value)}</span>
                <button type="button" data-customer-filter-remove="${escapeHtml(chip.key)}" aria-label="Прибрати фільтр ${escapeHtml(chip.label)}">×</button>
            </span>
        `).join('')}
        <button type="button" class="customer-filter-reset" data-customer-filter-reset>Скинути фільтри</button>
    ` : '';
}

async function clearCustomerFilterCondition(key) {
    if (!key) return;
    clearTimeout(searchTimeout);
    if (key === 'journey' || key === 'visits') {
        CrmState.filters.journeySegment = '';
        CrmState.filters.journeyLabel = '';
        CrmState.filters.minVisits = null;
        CrmState.filters.maxVisits = null;
    } else if (key === 'search') {
        CrmState.filters.search = '';
    } else if (key === 'tag') {
        CrmState.filters.tag = '';
    } else if (key === 'source') {
        CrmState.filters.source = '';
    } else if (key === 'sort') {
        CrmState.filters.sortBy = 'updated_at';
    } else if (key === 'dateFrom') {
        CrmState.filters.dateFrom = '';
    } else if (key === 'dateTo') {
        CrmState.filters.dateTo = '';
    }
    CrmState.page = 1;
    setCustomerFilterInputsFromState();
    await reloadCustomers();
}

async function resetCustomerFilters() {
    CrmState.filters = {
        search: '',
        source: '',
        sortBy: 'updated_at',
        dateFrom: '',
        dateTo: '',
        tag: '',
        minVisits: null,
        maxVisits: null,
        journeySegment: '',
        journeyLabel: ''
    };
    CrmState.page = 1;
    const fields = {
        searchInput: '',
        sourceFilter: '',
        sortFilter: 'updated_at',
        dateFromFilter: '',
        dateToFilter: '',
        tagFilter: ''
    };
    Object.entries(fields).forEach(([id, value]) => {
        const el = document.getElementById(id);
        if (el) el.value = value;
    });
    renderCustomerFilterControls();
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

function currentKyivBirthdayMonthTag() {
    let month = new Date().getMonth() + 1;
    try {
        const value = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Europe/Kyiv',
            month: '2-digit'
        }).format(new Date());
        const parsed = Number.parseInt(value, 10);
        if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 12) month = parsed;
    } catch {
        // Browser fallback keeps the UI usable even if Intl timezone data is unavailable.
    }
    const systemKey = `birthday_month_${String(month).padStart(2, '0')}`;
    return BIRTHDAY_SYSTEM_TAGS.find(item => item.systemKey === systemKey)?.tag || '';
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

function renderCustomerTagOptions(selectedValue = '', emptyLabel = 'Всі теги', options = {}) {
    const selected = String(selectedValue || '').trim();
    const catalog = getCustomerTagCatalog({
        includeBirthdaySystemTags: Boolean(options.includeBirthdaySystemTags)
    });
    const currentBirthdayTag = options.includeCurrentBirthdayShortcut ? currentKyivBirthdayMonthTag() : '';
    const hasSelected = selected && catalog.some(item => item.tag === selected);
    const rows = [
        `<option value="">${escapeHtml(emptyLabel)}</option>`,
        currentBirthdayTag
            ? `<option value="${escapeHtml(currentBirthdayTag)}"${selected === currentBirthdayTag ? ' selected' : ''}>Іменинники цього місяця</option>`
            : '',
        !hasSelected && selected ? `<option value="${escapeHtml(selected)}" selected>${escapeHtml(selected)}</option>` : '',
        ...catalog.map(item => {
            const label = item.count > 0 ? `${item.tag} (${item.count})` : item.tag;
            const isSelected = item.tag === selected && item.tag !== currentBirthdayTag;
            return `<option value="${escapeHtml(item.tag)}"${isSelected ? ' selected' : ''}>${escapeHtml(label)}</option>`;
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
    const birthdayFilterOptions = {
        includeBirthdaySystemTags: true,
        includeCurrentBirthdayShortcut: true
    };
    setCustomerTagSelectOptions(document.getElementById('tagFilter'), 'Всі теги', CrmState.filters.tag || '', birthdayFilterOptions);
    setCustomerTagSelectOptions(document.getElementById('bulkTagFilter'), 'Всі клієнти', undefined, birthdayFilterOptions);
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
    if (window.Explainability) {
        return Explainability.renderEmptyState({
            icon: '👥',
            title: filters.length ? 'Клієнтів за цими фільтрами не знайдено' : 'Клієнтів ще немає',
            message: filters.length
                ? 'Поточний пошук, тег, джерело або діапазон дат приховали всі записи. Скиньте фільтри, щоб повернути повний список.'
                : 'Коли клієнта буде створено або привʼязано до бронювання, він зʼявиться у цьому списку.',
            clearAction: filters.length ? 'customers' : '',
            clearLabel: 'Показати всіх клієнтів'
        });
    }
    return filters.length ? 'Клієнтів за цими фільтрами не знайдено' : 'Клієнтів ще немає';
}

// ==========================================
// API CALLS
// ==========================================

async function fetchCustomers() {
    const requestSeq = ++customersRequestSeq;
    customersRequestController?.abort();
    customersRequestController = typeof AbortController === 'function' ? new AbortController() : null;
    const token = localStorage.getItem('pzp_token');
    const params = new URLSearchParams();
    params.set('page', CrmState.page);
    params.set('limit', 50);
    if (CrmState.filters.search) params.set('search', CrmState.filters.search);
    if (CrmState.filters.source) params.set('source', CrmState.filters.source);
    if (CrmState.filters.sortBy) params.set('sortBy', CrmState.filters.sortBy);
    if (CrmState.filters.dateFrom) params.set('dateFrom', CrmState.filters.dateFrom);
    if (CrmState.filters.dateTo) params.set('dateTo', CrmState.filters.dateTo);
    if (CrmState.filters.tag) params.set('tag', CrmState.filters.tag);
    if (hasVisitBound(CrmState.filters.minVisits)) params.set('minVisits', CrmState.filters.minVisits);
    if (hasVisitBound(CrmState.filters.maxVisits)) params.set('maxVisits', CrmState.filters.maxVisits);

    const tableBody = document.getElementById('customerTableBody');
    const columnCount = tableBody?.closest('table')?.querySelectorAll('thead th').length || 7;
    const birthdaySummary = document.getElementById('customerBirthdaySegmentSummary');
    if (birthdaySummary) { birthdaySummary.hidden = true; birthdaySummary.textContent = ''; }
    if (tableBody) tableBody.innerHTML = `<tr><td colspan="${columnCount}" class="empty-state">Завантаження...</td></tr>`;

    try {
        const res = await fetch(customerApiUrl(`/api/customers?${params}`), {
            headers: { 'Authorization': `Bearer ${token}` },
            signal: customersRequestController?.signal
        });
        if (res.status === 401 || res.status === 403) {
            window.location.href = '/';
            return false;
        }
        const data = await res.json();
        if (requestSeq !== customersRequestSeq) return false;
        if (!res.ok || !Array.isArray(data.customers)) throw new Error(data.error || 'Не вдалося завантажити клієнтів.');
        if (data.birthdaySegment && (!Number.isSafeInteger(data.birthdaySegment.familyCount)
            || !Number.isSafeInteger(data.birthdaySegment.childCount) || data.birthdaySegment.childCount < 0
            || data.birthdaySegment.familyCount !== data.total)) {
            throw new Error('Не вдалося отримати підрахунок іменинників. Спробуйте ще раз.');
        }
        CrmState.customers = data.customers || [];
        CrmState.total = data.total || 0;
        CrmState.pages = data.pages || 1;
        CrmState.page = data.page || 1;
        CrmState.birthdaySegment = data.birthdaySegment || null;
        if (birthdaySummary && data.birthdaySegment) {
            birthdaySummary.hidden = false;
            birthdaySummary.textContent = `Сімей (клієнтів) у сегменті: ${data.birthdaySegment.familyCount}. Дітей-іменинників: ${data.birthdaySegment.childCount}. Підрахунок охоплює весь сегмент.`;
        }
        return true;
    } catch (err) {
        if (err?.name === 'AbortError') return false;
        if (requestSeq === customersRequestSeq) {
            renderCustomerLoadError(tableBody, columnCount);
            throw err;
        }
        return false;
    }
}

async function reloadCustomers() {
    try {
        const applied = await fetchCustomers();
        if (!applied) return false;
        renderCustomerTable();
        renderPagination();
        return true;
    } catch (err) {
        const tbody = document.getElementById('customerTableBody');
        if (tbody) {
            renderCustomerLoadError(tbody, tbody.closest('table')?.querySelectorAll('thead th').length || 7);
        }
        const pagination = document.getElementById('pagination');
        if (pagination) pagination.innerHTML = '';
        showNotification(err.message || 'Помилка завантаження клієнтів.', 'error');
        return false;
    }
}

async function applyCustomerTagFilter(tag) {
    CrmState.filters.tag = tag;
    CrmState.page = 1;
    const select = document.getElementById('tagFilter');
    if (select) select.value = tag;
    try {
        await reloadCustomers();
    } catch (err) {
        const tbody = document.getElementById('customerTableBody');
        if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="empty-state">Не вдалося завантажити клієнтів. Спробуйте ще раз.</td></tr>';
        showNotification(err.message || 'Помилка завантаження клієнтів.', 'error');
    }
}

function renderCustomerLoadError(tableBody, columnCount) {
    if (!tableBody) return;
    tableBody.innerHTML = `<tr><td colspan="${columnCount}" class="empty-state" role="alert">Не вдалося завантажити клієнтів. <button type="button" class="btn-page-secondary" data-customers-retry>Повторити</button></td></tr>`;
    tableBody.querySelector('[data-customers-retry]')?.addEventListener('click', reloadCustomers);
}

async function fetchStats() {
    const token = localStorage.getItem('pzp_token');
    const res = await fetch(customerApiUrl('/api/customers/stats'), {
        headers: { 'Authorization': `Bearer ${token}` }
    });
    CrmState.stats = await res.json();
}

async function fetchCustomerTags() {
    const token = localStorage.getItem('pzp_token');
    try {
        const res = await fetch(customerApiUrl('/api/customers/tags'), {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (res.status === 401 || res.status === 403) {
            window.location.href = '/';
            return;
        }
        const data = await res.json().catch(() => ({}));
        CrmState.tags = Array.isArray(data.tags) ? data.tags : [];
        CrmState.predefinedTags = Array.isArray(data.predefined) ? data.predefined : [];
    } catch (err) {
        console.warn('Customer tags catalog load failed', err);
        CrmState.tags = [];
        CrmState.predefinedTags = [];
    }
}

async function fetchRFM() {
    const token = localStorage.getItem('pzp_token');
    const res = await fetch(customerApiUrl('/api/customers/rfm'), {
        headers: { 'Authorization': `Bearer ${token}` }
    });
    const data = await res.json();
    if (!res.ok || !Array.isArray(data.customers) || !data.segments) {
        throw new Error('Не вдалося завантажити RFM-аналітику.');
    }
    CrmState.rfmData = data;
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
        throw new Error(payload.error || 'Помилка збереження клієнта');
    }
    return payload;
}

async function deleteCustomer(id) {
    if (!guardCustomerWrite('видаляти клієнтів')) {
        throw new Error(customerReadOnlyMessage('видаляти клієнтів'));
    }
    const token = localStorage.getItem('pzp_token');
    const res = await fetch(customerApiUrl(`/api/customers/${id}`), {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
    });
    return await res.json();
}

// ==========================================
// RENDERING
// ==========================================

function renderStats() {
    const el = document.getElementById('crmStats');
    if (!CrmState.stats) {
        el.innerHTML = '';
        return;
    }
    const s = CrmState.stats;
    const maysternyaMode = isMaysternyaCustomerContext();
    const revenueCard = canViewCustomerRevenue() ? `
        <div class="stat-card">
            <div class="stat-value">${formatMoney(parseInt(s.averages?.avg_spent) || 0)}</div>
            <div class="stat-label">Сер. вартість бронювань на клієнта</div>
        </div>
    ` : '';
    el.innerHTML = `
        <div class="stat-card">
            <div class="stat-value">${s.total}</div>
            <div class="stat-label">Клієнтів</div>
        </div>
        <div class="stat-card">
            <div class="stat-value">${s.averages?.avg_bookings || 0}</div>
            <div class="stat-label">Сер. бронювань на клієнта</div>
        </div>
        ${revenueCard}
        <div class="stat-card">
            <div class="stat-value">${s.bySource?.length || 0}</div>
            <div class="stat-label">Джерел</div>
        </div>
    `;
}

function renderCustomerTable() {
    const tbody = document.getElementById('customerTableBody');
    const maysternyaMode = isMaysternyaCustomerContext();
    const canViewRevenue = canViewCustomerRevenue();
    const visitLabel = 'Бронювань';
    const lastVisitLabel = 'Останнє минуле';
    syncCustomerPresentationUi();
    renderCustomerExplainability();
    renderCustomerFilterControls();
    if (CrmState.customers.length === 0) {
        tbody.innerHTML = `<tr><td colspan="${canViewRevenue ? 7 : 6}">
            ${customerEmptyHtml()}
        </td></tr>`;
        return;
    }

    tbody.innerHTML = CrmState.customers.map(c => {
        const sourceKey = getCustomerSourceBadgeKey(c.source);
        const sourceLabel = getCustomerSourceLabel(c.source);
        const tagsHtml = (c.tags || []).map(t => renderCustomerTagPill(t, { filterable: true })).join('');
        const childrenLabel = customerChildrenInlineLabel(c);
        const phone = c.phone ? escapeHtml(c.phone) : 'Немає телефону';
        const lastVisit = formatDateOnly(c.lastVisit);
        const visits = Number.isFinite(Number(c.totalBookings)) ? Number(c.totalBookings) : 0;
        const rowLabel = `Відкрити картку клієнта ${c.name || 'без імені'}, телефон ${c.phone || 'не вказано'}, ${visitLabel.toLowerCase()} ${visits}, ${lastVisitLabel.toLowerCase()} ${lastVisit}`;
        return `<tr class="customer-list-row" data-id="${c.id}" tabindex="0" aria-label="${escapeHtml(rowLabel)}">
            <td class="customer-list-cell customer-list-cell--identity" data-label="Клієнт">
                <div class="customer-name">${escapeHtml(c.name)}</div>
                ${!maysternyaMode && childrenLabel ? `<div class="customer-child">${escapeHtml(childrenLabel)}</div>` : ''}
                ${tagsHtml ? `<div class="crm-tags-row">${tagsHtml}</div>` : ''}
            </td>
            <td class="customer-list-cell customer-list-cell--phone" data-label="Телефон"><span class="customer-list-phone">${phone}</span></td>
            <td class="customer-list-cell customer-list-cell--secondary" data-label="Контакти">${renderSocialIdentities(c.socialIdentities, c.instagram)}<div>${renderCustomerOmniNavigation(c)}</div></td>
            <td class="customer-list-cell customer-list-cell--secondary" data-label="Джерело"><span class="badge badge-source badge-source-${escapeHtml(sourceKey)}">${escapeHtml(sourceLabel)}</span></td>
            <td class="customer-list-cell customer-list-cell--visits customer-list-cell--numeric" data-label="${escapeHtml(visitLabel)}"><span class="badge badge-visits">${visits}</span><div class="customer-child customer-metrics-note">Минулих: ${c.pastBookings || 0} · Запланованих: ${c.plannedBookings || 0}${c.undatedBookings ? ` · Без дати: ${c.undatedBookings}` : ''}</div></td>
            ${canViewRevenue ? `<td class="customer-list-cell customer-list-cell--spent customer-list-cell--numeric customer-list-cell--secondary" data-label="Вартість бронювань"><span class="badge badge-spent">${formatMoney(c.totalSpent)}</span>${c.unpricedBookings ? '<div class="customer-child">Вартість неповна</div>' : ''}</td>` : ''}
            <td class="customer-list-cell customer-list-cell--last-visit" data-label="${escapeHtml(lastVisitLabel)}"><div>${lastVisit}</div><div class="customer-child customer-metrics-note">Найближче: ${formatDateOnly(c.nextBookingDate)}</div></td>
        </tr>`;
    }).join('');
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
        showCustomerDetail(Number.parseInt(row.dataset.id, 10));
    });
    tbody.addEventListener('keydown', event => {
        const row = event.target;
        if (row.parentElement !== tbody || !row.matches('tr.customer-list-row[data-id]')) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        showCustomerDetail(Number.parseInt(row.dataset.id, 10));
    });
}

function renderPagination() {
    const el = document.getElementById('pagination');
    if (CrmState.pages <= 1) {
        el.innerHTML = '';
        return;
    }

    el.innerHTML = `
        <button ${CrmState.page <= 1 ? 'disabled' : ''} data-page="${CrmState.page - 1}">‹</button>
        <span class="page-info">${CrmState.page} / ${CrmState.pages} (${CrmState.total})</span>
        <button ${CrmState.page >= CrmState.pages ? 'disabled' : ''} data-page="${CrmState.page + 1}">›</button>
    `;

    el.querySelectorAll('button[data-page]').forEach(btn => {
        btn.addEventListener('click', async () => {
            CrmState.page = parseInt(btn.dataset.page);
            await reloadCustomers();
        });
    });
}

function renderRFM() {
    if (!CrmState.rfmData) return;

    const overviewEl = document.getElementById('rfmOverview');
    const segments = CrmState.rfmData.segments || {};

    overviewEl.innerHTML = Object.entries(RFM_SEGMENTS).map(([key, seg]) => {
        const count = segments[({ champion: 'champions', at_risk: 'atRisk', no_history: 'noHistory' })[key] || key] || 0;
        return `<div class="rfm-segment-card">
            <div class="rfm-segment-icon" style="background: ${seg.color}15">${seg.icon}</div>
            <div class="rfm-segment-info">
                <div class="rfm-count" style="color: ${seg.color}">${count}</div>
                <div class="rfm-label">${seg.label}</div>
            </div>
        </div>`;
    }).join('');

    const tbody = document.getElementById('rfmTableBody');
    const customers = CrmState.rfmData.customers || [];

    if (customers.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6">
            <div class="crm-empty">
                <div class="empty-icon">📊</div>
                <div class="empty-text">Недостатньо даних для аналітики</div>
            </div>
        </td></tr>`;
        return;
    }

    tbody.innerHTML = customers.map(c => {
        const seg = RFM_SEGMENTS[c.rfmSegment] || RFM_SEGMENTS.potential;
        return `<tr data-id="${c.id}">
            <td><span class="customer-name">${escapeHtml(c.name)}</span></td>
            <td>${c.recencyDays !== null ? c.recencyDays + ' дн.' : '—'}</td>
            <td>${c.frequency}</td>
            <td>${formatMoney(c.monetary)}</td>
            <td>${c.rfmScore == null ? '—' : `<b>${c.rfmScore}</b> (${c.rScore}/${c.fScore}/${c.mScore})`}</td>
            <td><span class="badge rfm-${c.rfmSegment}">${seg.icon} ${seg.label}</span></td>
        </tr>`;
    }).join('');

    tbody.querySelectorAll('tr[data-id]').forEach(row => {
        row.addEventListener('click', () => {
            showCustomerDetail(parseInt(row.dataset.id));
        });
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
            ${renderCustomerDetailHero(customer, communicationContext, maysternyaMode, { canViewRevenue })}
            ${renderCustomerCardEventBlock(customer, maysternyaMode)}
            ${renderCustomerCardNotesLeadsBlock(customer)}
            ${renderCustomerCardHistoryBlock(customer, canViewRevenue, maysternyaMode)}
        </div>`;
        applyCustomerReadOnlyControls(content);
        bindCustomerNoteForm(content, customer.id);
        refreshCustomerJournal(customer.id, isCurrentDetail);
    } catch (err) {
        if (!isCurrentDetail()) return;
        content.innerHTML = `<div class="customer-card-loading customer-note-error-text" role="alert">${escapeHtml(err?.message || 'Помилка завантаження')}</div>`;
    }
}

function closeCustomerDetailModal() {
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
    setCustomerEditingChannels(customerChannelsForEdit(customer || {}));
    renderCustomerEditChannels();
    customerPhoneDuplicateSeq += 1;
    hideCustomerPhoneDuplicateHint();
    ['editName', 'editSource'].forEach(id => setCustomerEditFieldError(id, ''));
    setCustomerEditingChildren(maysternyaMode ? [] : customerChildrenForEdit(customer || {}));
    renderCustomerEditChildren();
    const source = normalizeCustomerSource(customer?.source);
    document.getElementById('editSource').value = source === 'unknown' ? '' : source;
    refreshCustomerSourceCatalog();
    document.getElementById('editNotes').value = customer?.notes || '';
    setCustomerEditingTags(customer?.tags || []);
    closeCustomerEditTagDropdown();
    const customTagInput = document.getElementById('editCustomTagInput');
    if (customTagInput) customTagInput.value = '';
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

async function handleSave() {
    const isEditing = Boolean(CrmState.editingId);
    if (isEditing && !canManageCustomerActions()) {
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
        showNotification('Оберіть, звідки дізналися про нас', 'error');
        return;
    }
    const children = isMaysternyaCustomerContext() ? [] : serializedCustomerEditingChildren();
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
        childName: firstChild?.name || null,
        childBirthday: firstChild?.birthday || null,
        children: children.map(child => ({
            name: child.name,
            birthday: child.birthday || null,
            ageSnapshot: child.ageSnapshot === '' ? null : Number(child.ageSnapshot),
            note: child.note || null,
            dietaryTags: child.dietaryTags || [],
            dietaryNote: child.dietaryNote || null
        })),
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
        showNotification(err.message || 'Помилка збереження', 'error');
    } finally {
        if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.textContent = originalSaveText || 'Зберегти';
        }
    }
}

// Global function called from detail modal
window.editCustomer = async function(id) {
    if (!canManageCustomerActions()) {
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
        showNotification('Немає прав видаляти клієнтів.', 'error');
        return;
    }
    if (!guardCustomerWrite('видаляти клієнтів')) return;
    if (!await confirmModal('Видалити клієнта? Бронювання будуть відв\'язані.', { type: 'danger', okText: 'Видалити' })) return;
    try {
        await deleteCustomer(id);
        closeCustomerDetailModal();
        showNotification('Клієнта видалено');
        await refreshData();
    } catch (err) {
        showNotification('Помилка видалення', 'error');
    }
};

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
    if (old) { old.remove(); return; }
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

function renderDuplicateCustomerCard(duplicate, side) {
    const id = Number(duplicate['id' + side]);
    return `<div class="dup-card">
        <b>${escapeHtml(duplicate['name' + side])}</b><br>
        📞 ${escapeHtml(duplicate['phone' + side] || '—')} · IG: ${escapeHtml(duplicate['ig' + side] || '—')}<br>
        <span class="customer-hub-note">Актуальні бронювання — у картці клієнта.</span>
        <div style="margin-top:8px">
            <button type="button" class="btn-page-secondary" data-duplicate-customer-id="${id}"
                aria-label="Відкрити картку клієнта ${escapeHtml(duplicate['name' + side] || String(id))}">Відкрити картку</button>
        </div>
    </div>`;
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
                    if (isCurrent()) showCustomerDetail(Number(button.dataset.duplicateCustomerId));
                });
            });
        }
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
    if (button.disabled || !canManageCustomerActions()) return false;
    const controller = new AbortController();
    duplicatePreviewControllers.add(controller);
    const restoreFocus = document.activeElement === button;
    const scopeKey = JSON.stringify(customerBusinessScope());
    const current = () => isCurrent() && button.isConnected && scopeKey === JSON.stringify(customerBusinessScope());
    result.hidden = false;
    result.setAttribute('aria-busy', 'true');
    result.setAttribute('role', 'status');
    result.textContent = 'Перевіряємо зв’язки без змін даних...';
    button.disabled = true;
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
        if (button.isConnected) button.disabled = false;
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
            if (restoreFocus && (document.activeElement === document.body || document.activeElement === button)) {
                button.focus({ preventScroll: true });
            }
        }
    }
}

// Keep stale inline handlers safe without sending a merge request.
window.mergeCustomers = function() {
    showNotification('Об’єднання клієнтів тимчасово недоступне до перевірки перенесення всіх зв’язків.', 'info');
    return false;
};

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
// v30.4: NPS DASHBOARD
// ==========================================

function npsSegment(score) {
    const value = parseInt(score, 10);
    if (value >= 9) return { key: 'promoter', label: 'Promoter', color: '#059669' };
    if (value >= 7) return { key: 'passive', label: 'Passive', color: '#D97706' };
    return { key: 'detractor', label: 'Detractor', color: '#DC2626' };
}

function renderNpsExplainer(totalResponses) {
    const zeroChecklist = totalResponses > 0 ? '' : `
        <ol class="nps-zero-checklist">
            <li>Ще немає NPS-відповідей у цьому бізнес-контексті.</li>
            <li>NPS з'явиться після відповіді клієнта на кнопку 0-10 у Telegram.</li>
        </ol>`;
    return `<div class="nps-explainer">
        <div class="nps-explainer-title">NPS 0-10</div>
        <p class="nps-explainer-text">NPS = % promoters - % detractors. Promoters: 9-10, passives: 7-8, detractors: 0-6.</p>
        <div class="nps-explainer-grid">
            <div class="nps-explainer-item">
                <strong>Promoters</strong>
                <span>9-10, готові рекомендувати.</span>
            </div>
            <div class="nps-explainer-item">
                <strong>Passives</strong>
                <span>7-8, нейтральні відповіді.</span>
            </div>
            <div class="nps-explainer-item">
                <strong>Detractors</strong>
                <span>0-6, потребують уваги.</span>
            </div>
        </div>
        ${zeroChecklist}
    </div>`;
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
            <div class="nps-bar-track"><div class="nps-bar-fill" style="width:${pct}%;background:${segment.color}"></div></div>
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
            <span class="nps-bar-label">${rating}/5</span>
            <div class="nps-bar-track"><div class="nps-bar-fill" style="width:${pct}%;background:#64748B"></div></div>
            <span class="nps-bar-count">${count}</span>
        </div>`;
    }).join('');
    const recentRows = recent.length ? recent.map(r => `<tr>
        <td class="customer-name">${escapeHtml(r.customer_name || r.customerName || '—')}</td>
        <td>${parseInt(r.rating, 10) || 0}/5</td>
        <td>${escapeHtml(r.comment || '—')}</td>
        <td>${formatDate(r.created_at || r.createdAt)}</td>
    </tr>`).join('') : `<tr><td colspan="4">Немає останніх legacy оцінок</td></tr>`;
    return `<div class="nps-legacy-section">
        <div class="nps-section-title">Післяподієві оцінки 1-5</div>
        <div class="nps-dashboard">
            <div class="nps-score-card">
                <div class="nps-big-score nps-legacy-score">${avg.toFixed(1)}</div>
                <div class="nps-score-label">Середня legacy оцінка</div>
                <div class="nps-score-meta">${total} відповідей 1-5</div>
            </div>
            <div class="nps-score-card">
                <div class="nps-section-title nps-section-title--compact">Розподіл 1-5</div>
                ${bars}
            </div>
        </div>
        <div class="nps-table-block">
            <div class="nps-section-title nps-section-title--compact">Останні legacy оцінки</div>
            <div class="crm-table-wrap"><table class="crm-table"><thead><tr><th>Клієнт</th><th>Оцінка</th><th>Коментар</th><th>Дата</th></tr></thead><tbody>${recentRows}</tbody></table></div>
        </div>
    </div>`;
}

async function loadNps() {
    const token = localStorage.getItem('pzp_token');
    const el = document.getElementById('tabNps');
    try {
        const res = await fetch(customerApiUrl('/api/customers/nps-stats'), { headers: { 'Authorization': `Bearer ${token}` } });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error('NPS unavailable');

        const npsScore = parseInt(data.npsScore ?? data.avgNps ?? 0, 10) || 0;
        const total = parseInt(data.totalResponses ?? data.totalReviews, 10) || 0;
        const dist = data.distribution || [];
        const recent = data.recentResponses || data.recentReviews || data.recent || [];
        const sentCount = parseInt(data.sentCount, 10) || 0;
        const responseRate = Number(data.responseRate || 0);
        const responseRatePct = Math.round(responseRate * 1000) / 10;
        const promoters = parseInt(data.promoters, 10) || 0;
        const passives = parseInt(data.passives, 10) || 0;
        const detractors = parseInt(data.detractors, 10) || 0;
        const promoterPercent = Number(data.promoterPercent || 0);
        const passivePercent = Number(data.passivePercent || 0);
        const detractorPercent = Number(data.detractorPercent || 0);

        const scoreColor = npsScore >= 50 ? '#059669' : npsScore >= 0 ? '#D97706' : '#DC2626';
        const recentRows = recent.length ? recent.map(r => {
            const score = parseInt(r.nps_score ?? r.npsScore, 10);
            const segment = npsSegment(score);
            return `<tr>
                <td class="customer-name">${escapeHtml(r.customer_name || r.customerName || '—')}</td>
                <td><span class="nps-pill" style="background:${segment.color}">${Number.isInteger(score) ? score : 0}/10</span></td>
                <td>${segment.label}</td>
                <td>${escapeHtml(r.comment || '—')}</td>
                <td>${formatDate(r.created_at || r.createdAt)}</td>
            </tr>`;
        }).join('') : `<tr><td colspan="5">NPS-відповідей ще немає</td></tr>`;

        el.innerHTML = `${renderNpsExplainer(total)}
        <div class="nps-dashboard">
            <div class="nps-score-card">
                <div class="nps-big-score" style="color:${scoreColor}">${npsScore}</div>
                <div class="nps-score-label">NPS</div>
                <div class="nps-score-meta">${total} відповідей · діапазон -100..100</div>
            </div>
            <div class="nps-score-card">
                <div class="nps-big-score nps-response-rate">${responseRatePct.toFixed(1)}%</div>
                <div class="nps-score-label">Response rate</div>
                <div class="nps-score-meta">${total} відповідей із ${sentCount} запитів</div>
            </div>
            <div class="nps-score-card">
                <div class="nps-section-title nps-section-title--compact">Breakdown</div>
                <div class="nps-breakdown">
                    <div><strong>${promoters}</strong><span>Promoters ${promoterPercent.toFixed(1)}%</span></div>
                    <div><strong>${passives}</strong><span>Passives ${passivePercent.toFixed(1)}%</span></div>
                    <div><strong>${detractors}</strong><span>Detractors ${detractorPercent.toFixed(1)}%</span></div>
                </div>
            </div>
            <div class="nps-score-card">
                <div class="nps-section-title nps-section-title--compact">Розподіл 0-10</div>
                ${renderNpsDistribution(dist)}
            </div>
        </div>
        <div class="nps-table-block">
            <div class="nps-section-title">Останні NPS-відповіді</div>
            <div class="crm-table-wrap"><table class="crm-table"><thead><tr><th>Клієнт</th><th>NPS</th><th>Група</th><th>Коментар</th><th>Дата</th></tr></thead><tbody>${recentRows}</tbody></table></div>
        </div>
        ${renderLegacyReviewsSection(data.legacyReviews || {})}`;
    } catch { el.innerHTML = '<div class="crm-empty" role="alert"><div class="empty-icon">📊</div><div class="empty-text">Помилка завантаження NPS</div></div>'; }
}

// ==========================================
// v30.4: BULK MESSAGING
// ==========================================

let bulkPreviewRequestSeq = 0;

function invalidateBulkPreview() {
    bulkPreviewRequestSeq++;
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

async function loadBulkTab() {
    bulkPreviewRequestSeq++;
    const el = document.getElementById('tabBulk');
    el.innerHTML = `<div class="bulk-form">
        <h4 style="margin-bottom:12px;font-size:14px;font-weight:800">Підготовка повідомлень</h4>
        <p class="bulk-preview-note">Виберіть сегмент і перевірте текст для клієнтів. Масова доставка недоступна. Для особистого звернення відкрийте діалог в Omni.</p>
        <label for="bulkTagFilter">Фільтр по тегу</label>
        <select id="bulkTagFilter">
            ${renderCustomerTagOptions(CrmState.filters.tag || '', 'Всі клієнти', { includeBirthdaySystemTags: true, includeCurrentBirthdayShortcut: true })}
        </select>
        <label for="bulkMinVisits">Мін. кількість бронювань</label>
        <input type="number" id="bulkMinVisits" value="0" min="0">
        <label for="bulkSourceFilter">Джерело</label>
        <select id="bulkSourceFilter">
            <option value="">Всі джерела</option>
            <option value="telegram">Telegram</option>
            <option value="instagram">Instagram</option>
            <option value="facebook">Facebook</option>
        </select>
        <label for="bulkTemplate">Текст повідомлення</label>
        <textarea id="bulkTemplate" placeholder="Привіт, {name}! Запрошуємо {childName} на свято 🎉"></textarea>
        <div style="font-size:11px;color:var(--gray-400);margin-top:-8px;margin-bottom:12px">Доступні змінні: {name}, {childName}, {childBirthday}, {phone}. Для кількох дітей {childName} і {childBirthday} підставляють короткий список.</div>
        <button type="button" id="bulkPreviewButton" class="btn-page-secondary" onclick="previewBulk()">Попередній перегляд</button>
        <p id="bulkPreviewStatus" class="bulk-preview-note" role="status" aria-live="polite"></p>
        <div id="bulkPreview" class="bulk-preview" style="display:none" aria-live="polite"></div>
    </div>`;
    ['bulkTagFilter', 'bulkMinVisits', 'bulkSourceFilter', 'bulkTemplate'].forEach(id => {
        const field = document.getElementById(id);
        field.addEventListener('input', invalidateBulkPreview);
        field.addEventListener('change', invalidateBulkPreview);
    });
}

window.previewBulk = async function() {
    const token = localStorage.getItem('pzp_token');
    const filters = {
        tags: document.getElementById('bulkTagFilter')?.value ? [document.getElementById('bulkTagFilter')?.value] : [],
        minVisits: parseInt(document.getElementById('bulkMinVisits')?.value) || 0,
        source: document.getElementById('bulkSourceFilter')?.value || undefined
    };
    const template = document.getElementById('bulkTemplate')?.value || '';
    invalidateBulkPreview();
    const status = document.getElementById('bulkPreviewStatus');
    if (!template.trim()) {
        status.textContent = 'Введіть текст повідомлення.';
        return;
    }
    const requestSeq = ++bulkPreviewRequestSeq;
    const businessContext = customerBusinessContext();
    const button = document.getElementById('bulkPreviewButton');
    button.disabled = true;
    status.textContent = 'Готуємо попередній перегляд…';
    try {
        const res = await fetch(customerApiUrl('/api/customers/bulk-message'), {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(customerPayload({ filters, template, dryRun: true }))
        });
        const data = await res.json().catch(() => ({}));
        if (requestSeq !== bulkPreviewRequestSeq || businessContext !== customerBusinessContext()) return;
        if (!res.ok || data.success !== true) {
            throw new Error(data.error || 'Не вдалося підготувати повідомлення. Спробуйте ще раз.');
        }
        if (!Number.isSafeInteger(data.segmentCount) || data.segmentCount < 0 || !Array.isArray(data.previews)
            || data.previews.length > data.segmentCount || (data.segmentCount > 0 && !data.previews.length)
            || data.previews.some(item => !Number.isSafeInteger(item.customerId) || item.customerId <= 0
                || typeof item.name !== 'string' || typeof item.message !== 'string')) {
            throw new Error('Не вдалося отримати повний попередній перегляд. Спробуйте ще раз.');
        }
        const preview = document.getElementById('bulkPreview');
        if (data.birthdaySegment && (!Number.isSafeInteger(data.birthdaySegment.childCount)
            || data.birthdaySegment.childCount < 0 || data.birthdaySegment.familyCount !== data.segmentCount)) {
            throw new Error('Не вдалося отримати підрахунок іменинників. Спробуйте ще раз.');
        }
        preview.style.display = '';
        preview.innerHTML = `<div>Клієнтів у сегменті: ${data.segmentCount}</div>
            ${data.birthdaySegment ? `<div>Дітей-іменинників у сегменті: ${data.birthdaySegment.childCount}</div>` : ''}
            <p class="bulk-preview-note">${data.segmentCount === 0 ? 'За цими фільтрами клієнтів немає.' : `Попередній перегляд: ${data.previews.length} із ${data.segmentCount} клієнтів. Наявність клієнта в сегменті не означає доступність доставки.`}</p>
            ${data.previews.map(item => `<article class="bulk-preview-customer">
                <div class="bulk-preview-customer-header"><strong>${escapeHtml(item.name || 'Клієнт #' + item.customerId)}</strong>
                    <button type="button" class="btn-page-secondary" onclick="openBulkCustomerDialog(this, ${item.customerId})">Відкрити в Omni</button></div>
                <div class="bulk-preview-message">${escapeHtml(item.message)}</div>
                ${item.neutralGreeting ? '<p class="bulk-preview-note">Використано нейтральне звернення: ім’я дитини не вказане або немає дітей обраного місяця.</p>' : ''}
            </article>`).join('')}`;
        status.textContent = '';
    } catch (err) {
        if (requestSeq !== bulkPreviewRequestSeq || businessContext !== customerBusinessContext()) return;
        status.textContent = err.message || 'Помилка попереднього перегляду. Спробуйте ще раз.';
        showNotification(status.textContent, 'error');
    } finally {
        if (requestSeq === bulkPreviewRequestSeq) button.disabled = false;
    }
};

window.openBulkCustomerDialog = async function(button, customerId) {
    const businessContext = customerBusinessContext();
    button.disabled = true;
    try {
        const context = await fetchCustomerCommunicationContext(customerId);
        if (businessContext !== customerBusinessContext() || !button.isConnected) return;
        const target = customerHeaderOmniTarget({ businessContext }, context);
        if (!target.href) throw new Error('Діалог або пошук цього клієнта в Omni недоступний.');
        window.location.assign(target.href);
    } catch (err) {
        if (businessContext === customerBusinessContext() && button.isConnected) {
            showNotification(err.message || 'Не вдалося відкрити Omni. Спробуйте ще раз.', 'error');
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

async function importVcf(file) {
    if (!guardCustomerWrite('імпортувати клієнтів')) return;
    const token = localStorage.getItem('pzp_token');
    const formData = new FormData();
    formData.append('vcf', file);
    try {
        const res = await fetch(customerApiUrl('/api/customers/import-vcf'), {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}` },
            body: formData
        });
        const data = await res.json();
        if (data.success) {
            showNotification(`Імпортовано: ${data.imported || 0}, оновлено: ${data.updated || 0}`);
            await refreshData();
        } else {
            showNotification(data.error || 'Помилка імпорту', 'error');
        }
    } catch { showNotification('Помилка імпорту vCard', 'error'); }
}

// ==========================================
// TAB SWITCHING
// ==========================================

const CUSTOMER_TOOL_DESCRIPTIONS = Object.freeze({
    rfm: { title: 'RFM-аналітика', text: 'Попередній поділ клієнтів за минулими підтвердженими бронюваннями. Вартість бронювань не означає оплату. Клієнти без такої історії показані окремо.' },
    nps: { title: 'NPS / відгуки', text: 'Оцінки й відгуки клієнтів: переглядайте історію та збирайте зворотний зв’язок через наявний інструмент.' },
    'children-review': { title: 'Уточнення даних дітей', text: 'Перевіряйте неповні або суперечливі відомості про дітей і уточнюйте їх після звірки. Цей інструмент не об’єднує клієнтів.' },
    duplicates: { title: 'Можливі дублікати', text: 'Збіг телефону або Instagram — привід перевірити обидві картки. Об’єднання заблоковане до перевірки перенесення всіх зв’язків.' },
    bulk: { title: 'Підготовка повідомлень', text: 'Виберіть сегмент і перевірте підстановку тексту. Preview не відправляє повідомлень. Для особистого звернення відкрийте Omni.' }
});

function syncCustomerSectionNavigation(tab) {
    document.querySelectorAll('.crm-tab[data-tab]').forEach(link => {
        const selected = link.dataset.tab === tab;
        link.classList.toggle('active', selected);
        if (selected) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
        const url = new URL(window.location.href);
        url.searchParams.set('businessContext', customerBusinessContext());
        url.searchParams.set('tab', link.dataset.tab);
        link.href = url.pathname + url.search + url.hash;
    });
    const info = CUSTOMER_TOOL_DESCRIPTIONS[tab];
    const intro = document.getElementById('customerToolIntro');
    if (intro) intro.hidden = !info;
    if (info) {
        document.getElementById('customerToolTitle').textContent = info.title;
        document.getElementById('customerToolDescription').textContent = info.text;
    }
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

function switchTab(tab) {
    if (!['list', 'rfm', 'duplicates', 'nps', 'children-review', 'bulk'].includes(tab)) tab = 'list';
    if (tab === 'rfm' && !canViewCustomerRevenue()) {
        showNotification('Недостатньо прав для перегляду фінансової RFM-аналітики', 'error');
        tab = 'list';
    }
    CrmState.activeTab = tab;
    syncCustomerSectionNavigation(tab);
    const tabs = ['tabList', 'tabRfm', 'tabDuplicates', 'tabNps', 'tabChildrenReview', 'tabBulk'];
    const map = { list: 'tabList', rfm: 'tabRfm', duplicates: 'tabDuplicates', nps: 'tabNps', 'children-review': 'tabChildrenReview', bulk: 'tabBulk' };
    tabs.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = id === map[tab] ? '' : 'none';
    });

    if (tab === 'rfm' && !CrmState.rfmData) {
        const tbody = document.getElementById('rfmTableBody');
        tbody.innerHTML = '<tr><td colspan="6" role="status">Завантаження RFM...</td></tr>';
        fetchRFM().then(renderRFM).catch(() => {
            document.getElementById('rfmOverview').innerHTML = '';
            tbody.innerHTML = '<tr><td colspan="6" role="alert">Не вдалося завантажити RFM. Відкрийте цю вкладку повторно.</td></tr>';
        });
    }
    if (tab === 'duplicates') loadDuplicates();
    if (tab === 'nps') loadNps();
    if (tab === 'children-review') loadChildrenReview();
    if (tab === 'bulk') loadBulkTab();
}

// ==========================================
// REFRESH
// ==========================================

async function refreshData() {
    await Promise.all([reloadCustomers(), fetchStats(), fetchCustomerTags()]);
    renderTagFilters();
    renderStats();
    syncCustomerReadOnlyUi();
    if (CrmState.activeTab === 'duplicates') {
        await loadDuplicates();
    }
    if (CrmState.activeTab === 'rfm' && canViewCustomerRevenue()) {
        await fetchRFM();
        renderRFM();
    }
    if (CrmState.activeTab === 'children-review') {
        CrmState.childrenReview = null;
        await loadChildrenReview(true);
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
    const canReviewChildren = canManage || user.role === 'admin';
    const canViewRevenue = canViewCustomerRevenue();
    document.getElementById('addCustomerBtn').style.display = canCreate ? '' : 'none';
    document.getElementById('exportCsvBtn').style.display = canManage && canExportCustomerData(true) ? '' : 'none';
    document.getElementById('exportVcfBtn').style.display = canManage && canExportCustomerData() ? '' : 'none';
    // C-03: vCard import stays hidden until it returns with a preview (Red VCF-IMPORT).
    document.getElementById('importVcfBtn').style.display = 'none';
    syncCustomerActionsMenu();
    const childrenReviewTab = document.querySelector('.crm-tab[data-tab="children-review"]');
    if (childrenReviewTab) childrenReviewTab.style.display = canReviewChildren ? '' : 'none';
    const rfmTab = document.querySelector('.crm-tab[data-tab="rfm"]');
    if (rfmTab) rfmTab.style.display = canViewRevenue ? '' : 'none';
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
    bindCustomerFilterControls();
    bindCustomerTableActions();
    renderCustomerFilterControls();

    bindCustomerSectionNavigation();
    bindChildrenReviewTools();

    // Filters with debounce
    document.getElementById('customerSearchInput')?.addEventListener('input', (e) => {
        clearTimeout(searchTimeout);
        searchTimeout = setTimeout(async () => {
            CrmState.filters.search = e.target.value;
            CrmState.page = 1;
            await reloadCustomers();
        }, 300);
    });

    document.getElementById('sourceFilter')?.addEventListener('change', async (e) => {
        CrmState.filters.source = e.target.value;
        CrmState.page = 1;
        await reloadCustomers();
    });

    document.getElementById('sortFilter')?.addEventListener('change', async (e) => {
        CrmState.filters.sortBy = e.target.value;
        CrmState.page = 1;
        await reloadCustomers();
    });

    document.getElementById('dateFromFilter')?.addEventListener('change', async (e) => {
        CrmState.filters.dateFrom = e.target.value;
        CrmState.page = 1;
        await reloadCustomers();
    });

    document.getElementById('dateToFilter')?.addEventListener('change', async (e) => {
        CrmState.filters.dateTo = e.target.value;
        CrmState.page = 1;
        await reloadCustomers();
    });

    // Add customer
    document.getElementById('addCustomerBtn')?.addEventListener('click', () => {
        if (!canCreateCustomer()) {
            showNotification('Немає прав створювати клієнтів.', 'error');
            return;
        }
        if (!guardCustomerWrite('створювати клієнтів')) return;
        openEditModal(null);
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
    document.addEventListener('click', async (e) => {
        const clear = e.target.closest('[data-explain-clear="customers"]');
        if (!clear) return;
        e.preventDefault();
        await resetCustomerFilters();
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

    // Load initial data
    await refreshData();
    if (initialTab && initialTab !== 'list' && (initialTab !== 'rfm' || canViewRevenue)) switchTab(initialTab);
    if (!maybeOpenCustomerCreateFromUrl()) openCustomerDeepLink();
}

document.addEventListener('DOMContentLoaded', initPage);
