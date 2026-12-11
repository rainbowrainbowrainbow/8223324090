/**
 * js/hr-team/card-docs.js — Staff profile card, "Документи" tab: documents, medical book, issued resources.
 *
 * Classic script extracted from js/hr-page.js (TEAM-036). It shares the
 * global scope with js/hr-page.js and the other js/hr-team/*.js files and must be
 * loaded after js/hr-page.js in the order listed in hr.html.
 *
 * Stream D (TEAM-030): three flat sections, each with its list on top, one
 * Активні / Архів switch and an add form that stays closed behind «Додати…».
 * Row actions, endpoints, payloads and dirty scopes are unchanged.
 */

const STAFF_DOCS_ADD_SECTIONS = {
    documents: { regionId: 'editStaffDocumentsAdd', toggleId: 'editStaffDocumentsAddToggle', scope: 'documents', focusId: 'editDocumentType' },
    medical: { regionId: 'editStaffMedicalAdd', toggleId: 'editStaffMedicalAddToggle', scope: 'medical', focusId: 'editMedicalIssuedAt' },
    resources: { regionId: 'editStaffResourcesAdd', toggleId: 'editStaffResourcesAddToggle', scope: 'resourceIssue', focusId: 'editResourceKind' }
};

function staffDocsStatus(tone, text) {
    if (globalThis.HrTeamUi?.status) return globalThis.HrTeamUi.status(tone, text);
    return `<span class="ht-status" data-tone="${escapeHtml(tone)}">${escapeHtml(text)}</span>`;
}

function staffDocsIcon(name) {
    return globalThis.HrTeamUi?.icon ? globalThis.HrTeamUi.icon(name) : '';
}

function staffDocsDueTone(value) {
    const tone = staffDateTone(value);
    if (tone === 'hr-staff-foundation-danger') return 'danger';
    if (tone === 'hr-staff-foundation-warning') return 'warn';
    return '';
}

function staffDocsFocusField(field) {
    if (!field) return;
    const proxy = field.closest?.('.ht-date')?.querySelector('.ht-date-text');
    (proxy || field).focus?.({ preventScroll: true });
}

function isStaffDocsAddOpen(section) {
    const config = STAFF_DOCS_ADD_SECTIONS[section];
    const region = config ? document.getElementById(config.regionId) : null;
    return Boolean(region && !region.hidden);
}

function setStaffDocsAddOpen(section, open, options = {}) {
    const config = STAFF_DOCS_ADD_SECTIONS[section];
    const region = config ? document.getElementById(config.regionId) : null;
    const toggle = config ? document.getElementById(config.toggleId) : null;
    if (!region) return false;
    const next = Boolean(open);
    region.hidden = !next;
    region.dataset.openKey = next ? staffDocsOpenKey() : '';
    if (toggle) toggle.setAttribute('aria-expanded', next ? 'true' : 'false');
    if (next && options.focus !== false) {
        region.scrollIntoView?.({ block: 'nearest' });
        staffDocsFocusField(document.getElementById(options.focusId || config.focusId));
    }
    return true;
}

function resetStaffDocsAddForm(section) {
    if (section === 'documents') {
        ['editDocumentTitle', 'editDocumentNotes'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = '';
        });
        const file = document.getElementById('editDocumentFile');
        if (file) file.value = '';
        const type = document.getElementById('editDocumentType');
        if (type) type.value = 'other';
        syncStaffDocumentFileStatus();
    } else if (section === 'medical') {
        setStaffMedicalBookEditMode();
    } else if (section === 'resources') {
        ['editResourceTitle', 'editResourceDueReturnAt', 'editResourceNotes'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = '';
        });
        const kind = document.getElementById('editResourceKind');
        if (kind) kind.value = 'custom';
        const source = document.getElementById('editResourceSourceId');
        if (source) source.innerHTML = '<option value="">Ручний запис</option>';
        const quantity = document.getElementById('editResourceQuantity');
        if (quantity) quantity.value = '1';
        resetStaffResourceReturnMode();
        updateResourcePickerVisibility();
        setStaffResourceOptionsState();
    }
    const scope = STAFF_DOCS_ADD_SECTIONS[section]?.scope;
    if (scope) markStaffProfileScopesClean([scope]);
}

function cancelStaffDocsAdd(section) {
    resetStaffDocsAddForm(section);
    if (section === 'medical') setStaffWorkspaceFeedback('medical');
    setStaffDocsAddOpen(section, false);
    document.getElementById(STAFF_DOCS_ADD_SECTIONS[section]?.toggleId)?.focus({ preventScroll: true });
}

// Closes the form after a successful add, unless the user typed a new draft meanwhile.
function closeStaffDocsAddIfClean(section) {
    const scope = STAFF_DOCS_ADD_SECTIONS[section]?.scope;
    if (!scope || staffProfileDirtyScopes().includes(scope)) return false;
    const toggle = document.getElementById(STAFF_DOCS_ADD_SECTIONS[section].toggleId);
    const region = document.getElementById(STAFF_DOCS_ADD_SECTIONS[section].regionId);
    const hadFocus = Boolean(region?.contains(document.activeElement));
    setStaffDocsAddOpen(section, false);
    if (hadFocus) toggle?.focus({ preventScroll: true });
    return true;
}

// Each opening of a card starts with closed forms.
function staffDocsOpenKey() {
    const openSeq = typeof staffEditOpenSeq !== 'undefined' ? staffEditOpenSeq : 0;
    return `${activeEditStaffId() || ''}:${openSeq}`;
}

function closeStaffDocsAddIfStale(section) {
    const region = document.getElementById(STAFF_DOCS_ADD_SECTIONS[section]?.regionId);
    if (region && !region.hidden && region.dataset.openKey !== staffDocsOpenKey()) {
        setStaffDocsAddOpen(section, false);
    }
}

// Called from the «Додати…» buttons in hr.html (inline handlers, like the view switch).
function toggleStaffDocsAdd(section) {
    return setStaffDocsAddOpen(section, !isStaffDocsAddOpen(section));
}

// The team list «Документи» shortcut highlights this panel and focuses the file
// field; open the add form first so that field can take focus. Bound lazily because
// the card markup can be mounted after this script runs.
function watchStaffDocumentsAttention() {
    const panel = document.getElementById('editStaffDocumentsPanel');
    if (!panel || panel.dataset.docsAttentionBound || typeof MutationObserver !== 'function') return;
    panel.dataset.docsAttentionBound = 'true';
    new MutationObserver(() => {
        if (!panel.classList.contains('is-attention') || !canManage || isStaffDocsAddOpen('documents')) return;
        setStaffDocsAddOpen('documents', true, { focusId: 'editDocumentFile' });
    }).observe(panel, { attributes: true, attributeFilter: ['class'] });
}

function setStaffResourceOptionsState(state = '', message = '') {
    const root = document.getElementById('editResourceOptionsState');
    if (!root) return;
    root.hidden = !state || !message;
    root.dataset.state = state || '';
    root.setAttribute('role', state === 'error' ? 'alert' : 'status');
    if (!state || !message) {
        root.textContent = '';
        return;
    }
    const retry = state === 'error'
        ? `<button type="button" class="hr-staff-action hr-staff-action--secondary" onclick="retryStaffResourceOptions(this)">Повторити</button>`
        : '';
    root.innerHTML = `<span class="hr-staff-resource-options-state__message">${escapeHtml(message)}</span>${retry}`;
}

function renderStaffResourceOptions(items = [], selected = '') {
    if (!items.length) return '<option value="">Немає доступних позицій</option>';
    return [
        '<option value="">Виберіть позицію</option>',
        ...items.map(item => {
            const label = item.subtitle ? `${item.label} · ${item.subtitle}` : item.label;
            return `<option value="${escapeHtml(item.id)}" data-title="${escapeHtml(item.label || '')}"${String(item.id) === String(selected) ? ' selected' : ''}>${escapeHtml(label)}</option>`;
        })
    ].join('');
}

function selectedStaffResourceOption() {
    const select = document.getElementById('editResourceSourceId');
    const option = select?.selectedOptions?.[0];
    if (!select || !option || !option.value) return null;
    return {
        id: option.value,
        title: option.dataset.title || option.textContent || ''
    };
}

function syncResourceTitleFromOption() {
    const kind = document.getElementById('editResourceKind')?.value || 'custom';
    const title = document.getElementById('editResourceTitle');
    const selected = selectedStaffResourceOption();
    if (kind !== 'custom' && title && selected?.title) title.value = selected.title;
}

function updateResourcePickerVisibility() {
    const kind = document.getElementById('editResourceKind')?.value || 'custom';
    const sourceGroup = document.getElementById('editResourceSourceGroup');
    const titleGroup = document.getElementById('editResourceTitleGroup');
    if (sourceGroup) sourceGroup.hidden = kind === 'custom';
    if (titleGroup) titleGroup.hidden = false;
}

const STAFF_WORKSPACE_VIEW_STORAGE_KEYS = {
    documents: 'eventgenix.hr.staff.documents.view',
    medical: 'eventgenix.hr.staff.medical.view',
    resources: 'eventgenix.hr.staff.resources.view'
};
// Every section has the same two views: Активні and Архів. Resources keep their
// stored value «history» for the archive so saved session state still applies.
const STAFF_WORKSPACE_VIEWS = {
    documents: ['active', 'archive'],
    medical: ['active', 'archive'],
    resources: ['active', 'history']
};
const staffWorkspaceViewMemory = new Map();
let staffMedicalListView = 'active';

function readStaffWorkspaceStoredView(section, fallback = 'active') {
    const allowed = STAFF_WORKSPACE_VIEWS[section] || [];
    try {
        const value = window.sessionStorage?.getItem(STAFF_WORKSPACE_VIEW_STORAGE_KEYS[section]);
        if (allowed.includes(value)) return value;
    } catch (_) { /* session storage may be unavailable */ }
    const memoryValue = staffWorkspaceViewMemory.get(section);
    if (allowed.includes(memoryValue)) return memoryValue;
    return fallback;
}

function currentStaffWorkspaceView(section) {
    if (section === 'documents') return staffDocumentListView;
    if (section === 'medical') return staffMedicalListView;
    if (section === 'resources') return staffResourceListView;
    return 'active';
}

function syncStaffWorkspaceViewControls(section) {
    const activeView = currentStaffWorkspaceView(section);
    document.querySelectorAll(`[data-staff-workspace-view^="${section}:"]`).forEach(button => {
        const view = String(button.dataset.staffWorkspaceView || '').split(':')[1];
        button.setAttribute('aria-pressed', view === activeView ? 'true' : 'false');
    });
}

async function setStaffWorkspaceView(section, view, button = null) {
    const allowed = STAFF_WORKSPACE_VIEWS[section] || [];
    if (!allowed.includes(view)) return { success: false, error: 'invalid_workspace_view' };
    if (section === 'documents') staffDocumentListView = view;
    if (section === 'medical') staffMedicalListView = view;
    if (section === 'resources') staffResourceListView = view;
    staffWorkspaceViewMemory.set(section, view);
    try { window.sessionStorage?.setItem(STAFF_WORKSPACE_VIEW_STORAGE_KEYS[section], view); } catch (_) { /* optional persistence */ }
    syncStaffWorkspaceViewControls(section);
    return retryStaffWorkspaceSection(section, button);
}

function restoreStaffWorkspaceViews() {
    staffDocumentListView = readStaffWorkspaceStoredView('documents');
    staffMedicalListView = readStaffWorkspaceStoredView('medical');
    staffResourceListView = readStaffWorkspaceStoredView('resources');
    Object.keys(STAFF_WORKSPACE_VIEWS).forEach(syncStaffWorkspaceViewControls);
}

function syncStaffDocumentPermissionState(allowed = canManage) {
    const permitted = Boolean(allowed);
    watchStaffDocumentsAttention();
    const upload = document.getElementById('editDocumentUpload');
    const form = document.getElementById('editStaffDocumentsForm');
    const restricted = document.getElementById('editStaffDocumentsRestricted');
    if (upload) {
        upload.hidden = !permitted;
        upload.disabled = !permitted;
    }
    if (form) form.hidden = !permitted;
    if (restricted) restricted.hidden = permitted;
    const toggle = document.getElementById('editStaffDocumentsAddToggle');
    if (toggle) toggle.hidden = !permitted;
    if (!permitted) setStaffDocsAddOpen('documents', false);
}

function syncStaffMedicalBookPermissionState(allowed = canManage) {
    const permitted = Boolean(allowed);
    const form = document.getElementById('editStaffMedicalForm');
    const restricted = document.getElementById('editStaffMedicalRestricted');
    const save = document.getElementById('editMedicalSave');
    const cancel = document.getElementById('editMedicalCancel');
    if (form) form.hidden = !permitted;
    if (restricted) restricted.hidden = permitted;
    if (save) {
        save.hidden = !permitted;
        if (!permitted) save.disabled = true;
        else if (save.dataset.staffActionPending !== 'true') save.disabled = false;
    }
    if (cancel) cancel.hidden = !permitted;
    const toggle = document.getElementById('editStaffMedicalAddToggle');
    if (toggle) toggle.hidden = !permitted;
    if (!permitted) setStaffDocsAddOpen('medical', false);
}

function syncStaffMedicalDocumentOptions(rows = []) {
    const select = document.getElementById('editMedicalDocumentId');
    if (!select) return;
    const currentValue = String(select.value || '');
    const currentLabel = select.selectedOptions?.[0]?.textContent || '';
    const available = rows.filter(item => item.status !== 'archived');
    const options = available.map(item => {
        const type = STAFF_DOCUMENT_TYPE_LABELS[item.document_type] || item.document_type || 'Документ';
        const label = `${type} · ${item.title || item.original_name || `#${item.id}`}`;
        return `<option value="${Number(item.id)}">${escapeHtml(label)}</option>`;
    });
    if (currentValue && !available.some(item => String(item.id) === currentValue)) {
        options.push(`<option value="${escapeHtml(currentValue)}">${escapeHtml(currentLabel || `Документ #${currentValue}`)}</option>`);
    }
    select.innerHTML = `<option value="">Без привʼязаного документа</option>${options.join('')}`;
    if (currentValue) select.value = currentValue;
}

function syncStaffMedicalBookDuplicateWarning() {
    const warning = document.getElementById('editMedicalDuplicateWarning');
    if (!warning) return false;
    const editingId = Number(document.getElementById('editMedicalCertificationId')?.value || 0);
    const issuedAt = document.getElementById('editMedicalIssuedAt')?.value || '';
    const expiresAt = document.getElementById('editMedicalExpiresAt')?.value || '';
    const duplicate = staffMedicalBookRows.find(item => item.status === 'active'
        && Number(item.id) !== editingId
        && String(item.issued_at || '').slice(0, 10) === issuedAt
        && String(item.expires_at || '').slice(0, 10) === expiresAt);
    warning.hidden = !duplicate;
    warning.textContent = duplicate
        ? `Уже є активна медкнижка з такими датами (запис #${duplicate.id}). Повторне створення буде заблоковано.`
        : '';
    return Boolean(duplicate);
}

function setStaffMedicalBookEditMode(item = null) {
    const certificationId = document.getElementById('editMedicalCertificationId');
    const issuedAt = document.getElementById('editMedicalIssuedAt');
    const expiresAt = document.getElementById('editMedicalExpiresAt');
    const documentId = document.getElementById('editMedicalDocumentId');
    const notes = document.getElementById('editMedicalNotes');
    const save = document.getElementById('editMedicalSave');
    const cancel = document.getElementById('editMedicalCancel');
    const editing = Boolean(item?.id);
    if (certificationId) certificationId.value = editing ? String(item.id) : '';
    if (issuedAt) issuedAt.value = editing ? String(item.issued_at || '').slice(0, 10) : '';
    if (expiresAt) expiresAt.value = editing ? String(item.expires_at || '').slice(0, 10) : '';
    if (documentId) {
        const value = editing && item.document_id ? String(item.document_id) : '';
        if (value && !Array.from(documentId.options).some(option => option.value === value)) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = item.document_title || `Документ #${value}`;
            documentId.appendChild(option);
        }
        documentId.value = value;
    }
    if (notes) notes.value = editing ? item.notes || '' : '';
    if (save) {
        const label = editing ? 'Зберегти зміни' : 'Додати медкнижку';
        save.textContent = label;
        save.dataset.staffActionLabel = label;
    }
    if (cancel) cancel.hidden = !canManage;
    const title = document.getElementById('editStaffMedicalAddTitle');
    if (title) title.textContent = editing ? 'Редагування запису медкнижки' : 'Новий запис медкнижки';
    syncStaffMedicalBookDuplicateWarning();
}

function editStaffMedicalBook(certificationId) {
    const item = staffMedicalBookById.get(Number(certificationId));
    if (!item || item.status === 'revoked') return false;
    setStaffMedicalBookEditMode(item);
    markStaffProfileScopesClean(['medical']);
    setStaffDocsAddOpen('medical', true);
    setStaffWorkspaceFeedback('medical', 'success', `Редагування запису #${item.id}.`);
    return true;
}

function cancelStaffMedicalBookEdit() {
    cancelStaffDocsAdd('medical');
}

function staffDocsDueLine(prefix, value, tone) {
    if (!value) return '';
    const text = `${prefix} ${formatStaffDateValue(value)}`;
    if (tone === 'danger') return staffDocsStatus('danger', `${text} · строк минув`);
    if (tone === 'warn') return staffDocsStatus('warn', `${text} · спливає`);
    return escapeHtml(text);
}

function renderStaffDocsRow({ attrs = '', className = '', title = '', status = '', lines = [], actions = '' }) {
    const body = lines.filter(Boolean).map(line => `<span class="ht-docs-row-line">${line}</span>`).join('');
    return `<article class="hr-staff-foundation-item ht-docs-row ${className}" ${attrs}>
            <div class="ht-docs-row-main">
                <div class="ht-docs-row-title"><b>${escapeHtml(title)}</b>${status}</div>
                ${body}
            </div>
            ${actions ? `<div class="hr-staff-foundation-actions ht-docs-row-actions">${actions}</div>` : ''}
        </article>`;
}

function renderStaffDocuments(rows = []) {
    syncStaffMedicalDocumentOptions(rows);
    closeStaffDocsAddIfStale('documents');
    const view = currentStaffWorkspaceView('documents');
    rows = rows.filter(doc => view === 'archive' ? doc.status === 'archived' : doc.status !== 'archived');
    staffDocumentMetaById = new Map(rows.map(doc => [Number(doc.id), { ...doc }]));
    if (!rows.length) return renderStaffWorkspaceState('documents', 'empty', view === 'archive' ? 'В архіві документів немає.' : 'Документи ще не додані.');
    return rows.map(doc => {
        const title = doc.title || doc.original_name || 'Документ';
        const type = STAFF_DOCUMENT_TYPE_LABELS[doc.document_type] || 'Документ';
        const fileFormat = String(doc.file_ext || '').replace(/^\./, '').toUpperCase();
        const archived = doc.status === 'archived';
        const statusText = STAFF_DOCUMENT_STATUS_LABELS[doc.status] || 'Активний';
        const meta = [type, fileFormat, formatStaffFileSize(doc.file_size)].filter(Boolean).map(escapeHtml).join(' · ');
        const uploaded = `Завантажив: ${doc.uploaded_by || 'не вказано'}${doc.created_at ? ` · ${formatStaffDateValue(doc.created_at)}` : ''}`;
        const validity = [
            doc.issued_at ? escapeHtml(`видано ${formatStaffDateValue(doc.issued_at)}`) : '',
            staffDocsDueLine('діє до', doc.expires_at, archived ? '' : staffDocsDueTone(doc.expires_at))
        ].filter(Boolean).join(' · ');
        const archiveAudit = archived
            ? `До архіву: ${doc.archived_at ? formatStaffDateValue(doc.archived_at) : 'дату не вказано'}${doc.archived_by ? ` · ${doc.archived_by}` : ''}`
            : '';
        const actions = `${doc.preview_url ? `<button type="button" class="btn-secondary hr-staff-action hr-staff-action--secondary" onclick="previewStaffDocument(${Number(doc.id)}, this)">Переглянути</button>` : ''}
                <button type="button" class="btn-secondary hr-staff-action hr-staff-action--secondary" onclick="downloadStaffDocument(${Number(doc.id)}, 'staff-document', this)">Завантажити</button>
                ${archived
                    ? `<button type="button" class="btn-secondary hr-staff-action hr-staff-action--secondary" onclick="restoreStaffDocument(${Number(doc.id)}, this)">Відновити</button>`
                    : `<button type="button" class="btn-secondary hr-staff-action hr-staff-action--secondary" onclick="archiveStaffDocument(${Number(doc.id)}, this)">До архіву</button>`}`;
        return renderStaffDocsRow({
            attrs: `data-document-status="${escapeHtml(doc.status || 'active')}"`,
            className: archived ? 'is-archived' : staffDateTone(doc.expires_at),
            title,
            lines: [
                `${meta} · ${staffDocsStatus(archived ? 'muted' : 'ok', statusText)}`,
                escapeHtml(uploaded),
                validity,
                doc.notes ? escapeHtml(doc.notes) : '',
                archiveAudit ? escapeHtml(archiveAudit) : ''
            ],
            actions
        });
    }).join('');
}

const STAFF_MEDICAL_BOOK_STATUS_TONES = { active: 'ok', expired: 'danger', revoked: 'muted' };

function renderStaffMedicalBook(rows = []) {
    staffMedicalBookRows = rows.map(item => ({ ...item }));
    staffMedicalBookById = new Map(staffMedicalBookRows.map(item => [Number(item.id), item]));
    syncStaffMedicalBookDuplicateWarning();
    closeStaffDocsAddIfStale('medical');
    const view = currentStaffWorkspaceView('medical');
    const visibleRows = rows.filter(item => view === 'archive' ? item.status === 'revoked' : item.status !== 'revoked');
    if (!visibleRows.length) {
        return renderStaffWorkspaceState('medical', 'empty', view === 'archive' ? 'В архіві записів немає.' : 'Медкнижку ще не додано.');
    }
    return visibleRows.map(item => {
        const status = String(item.status || 'active');
        const statusLabel = STAFF_MEDICAL_BOOK_STATUS_LABELS[status] || 'Активна';
        const dates = [
            item.issued_at ? escapeHtml(`видано ${formatStaffDateValue(item.issued_at)}`) : '',
            staffDocsDueLine('діє до', item.expires_at, status === 'active' ? staffDocsDueTone(item.expires_at) : '')
        ].filter(Boolean).join(' · ');
        const documentText = item.document_title ? `Скан: ${item.document_title}` : 'Скан не привʼязано';
        const actions = status === 'revoked'
            ? ''
            : `<button type="button" class="btn-secondary hr-staff-action hr-staff-action--secondary" onclick="editStaffMedicalBook(${Number(item.id)})">Редагувати</button>
                <button type="button" class="btn-danger hr-staff-action hr-staff-action--danger" onclick="revokeStaffMedicalBook(${Number(item.id)}, this)">Видалити запис</button>`;
        return renderStaffDocsRow({
            attrs: `data-medical-book-id="${Number(item.id)}" data-medical-book-status="${escapeHtml(status)}"`,
            className: status === 'revoked' ? 'is-revoked' : staffDateTone(item.expires_at),
            title: 'Медкнижка',
            status: staffDocsStatus(STAFF_MEDICAL_BOOK_STATUS_TONES[status] || 'muted', statusLabel),
            lines: [
                dates || 'Дати не вказано',
                escapeHtml(documentText),
                item.expires_at && status !== 'revoked' ? renderStaffReminderAvailability() : '',
                item.notes ? escapeHtml(item.notes) : ''
            ],
            actions
        });
    }).join('');
}

function staffResourceSourceText(item = {}) {
    if (item.resource_kind === 'warehouse_stock') {
        return `Склад · ${item.warehouse_stock_name || item.title || 'Позиція'}${item.warehouse_stock_id ? ` · № ${item.warehouse_stock_id}` : ''}`;
    }
    if (item.resource_kind === 'costume') {
        return `Костюм · ${item.costume_name || item.title || 'Позиція'}${item.costume_id ? ` · № ${item.costume_id}` : ''}`;
    }
    return 'Ручний запис HR';
}

function staffResourceTerminalActionLabel(status) {
    if (status === 'returned') return 'Повернуто';
    if (status === 'lost') return 'Позначено втраченим';
    if (status === 'written_off') return 'Списано';
    return 'Видано';
}

function staffResourceTransitionConsequences(item = {}, targetStatus) {
    const source = item.resource_kind;
    if (targetStatus === 'returned') {
        if (source === 'warehouse_stock') return 'Кількість буде повернена на склад і буде створено один складський рух повернення.';
        if (source === 'costume') return 'Костюм буде звільнено та знову стане доступним для видачі.';
        return 'Ручний запис буде закрито як повернений.';
    }
    if (targetStatus === 'lost') {
        if (source === 'warehouse_stock') return 'Кількість не повернеться на склад і нового складського руху не буде.';
        if (source === 'costume') return 'Костюм залишиться недоступним для повторної видачі.';
        return 'Ручний запис буде закрито як втрачений.';
    }
    if (source === 'warehouse_stock') return 'Кількість не повернеться на склад і нового складського руху не буде.';
    if (source === 'costume') return 'Костюм буде списано, і він зникне зі списку для видачі.';
    return 'Ручний запис буде закрито як списаний.';
}

function renderStaffResourceActions(item = {}, options = {}) {
    const detailAction = options.includeDetails === false
        ? ''
        : `<button type="button" class="btn-secondary hr-staff-action hr-staff-action--secondary" onclick="showStaffResourceDetails(${Number(item.id)}, this)">Деталі</button>`;
    if (item.status !== 'issued') return detailAction;
    return `${detailAction}
        <button type="button" class="btn-secondary hr-staff-action hr-staff-action--secondary" onclick="returnStaffResource(${Number(item.id)}, this)">Повернути</button>
        <button type="button" class="btn-secondary hr-staff-action hr-staff-action--warning" onclick="transitionStaffResourceStatus(${Number(item.id)}, 'lost', this)">Втрачено</button>
        <button type="button" class="btn-danger hr-staff-action hr-staff-action--danger" onclick="transitionStaffResourceStatus(${Number(item.id)}, 'written_off', this)">Списати</button>`;
}

function renderStaffReminderAvailability(scopeKnown = true) {
    const staff = teamStaff.find(item => Number(item.id) === Number(activeEditStaffId()));
    if (staff && !staffHasCrmAccount(staff)) return staffDocsStatus('warn', 'Нагадування не прийде: у працівника немає акаунта в CRM');
    if (!scopeKnown) return staffDocsStatus('warn', 'Нагадування не прийде: у старій видачі не вказано заклад');
    return '';
}

const STAFF_RESOURCE_STATUS_TONES = { issued: 'info', returned: 'ok', lost: 'warn', written_off: 'muted' };

function renderStaffResources(rows = []) {
    closeStaffDocsAddIfStale('resources');
    const view = currentStaffWorkspaceView('resources');
    const visibleRows = rows.filter(item => view === 'history'
        ? ['returned', 'lost', 'written_off'].includes(item.status)
        : item.status === 'issued');
    staffResourceById = new Map(rows.map(item => [Number(item.id), { ...item }]));
    if (!visibleRows.length) {
        return renderStaffWorkspaceState('resources', 'empty', view === 'history'
            ? 'В архіві ресурсів немає.'
            : 'Немає виданих ресурсів.');
    }
    return visibleRows.map(item => {
        const kind = STAFF_RESOURCE_KIND_LABELS[item.resource_kind] || 'Ресурс';
        const status = String(item.status || 'issued');
        const statusLabel = STAFF_RESOURCE_STATUS_LABELS[status] || 'Видано';
        const due = item.return_on_employment_end ? escapeHtml('При завершенні співпраці')
            : item.due_return_at ? staffDocsDueLine('Повернути до', item.due_return_at, status === 'issued' ? staffDocsDueTone(item.due_return_at) : '')
                : escapeHtml('Без строку повернення');
        const terminalAudit = status === 'issued'
            ? ''
            : `${staffResourceTerminalActionLabel(status)}${item.returned_at ? ` · ${formatStaffDateValue(item.returned_at)}` : ''}${item.returned_by ? ` · ${item.returned_by}` : ''}`;
        const issueAudit = `Видано${item.issued_at ? ` · ${formatStaffDateValue(item.issued_at)}` : ''}${item.issued_by ? ` · ${item.issued_by}` : ''}`;
        const tone = status === 'issued' ? staffDateTone(item.due_return_at) : '';
        return renderStaffDocsRow({
            attrs: `data-resource-id="${Number(item.id)}" data-resource-status="${escapeHtml(status)}"`,
            className: `hr-resource-card is-${escapeHtml(status)} ${tone}`,
            title: item.title || 'Ресурс',
            status: staffDocsStatus(STAFF_RESOURCE_STATUS_TONES[status] || 'muted', statusLabel),
            lines: [
                escapeHtml(`${kind} · ${item.quantity || 1} шт. · ${staffResourceSourceText(item)}`),
                due,
                item.due_return_at && status === 'issued' ? renderStaffReminderAvailability(item.reminder_scope_known !== false) : '',
                escapeHtml(issueAudit),
                terminalAudit ? escapeHtml(terminalAudit) : ''
            ],
            actions: renderStaffResourceActions(item)
        });
    }).join('');
}

function closeStaffResourceDetails(options = {}) {
    document.getElementById('staffResourceDetailOverlay')?.remove();
    const restoreFocus = staffResourceDetailRestoreFocus;
    staffResourceDetailRestoreFocus = null;
    if (options.restoreFocus !== false && restoreFocus?.isConnected) {
        window.setTimeout(() => restoreFocus?.isConnected && restoreFocus.focus({ preventScroll: true }), 0);
    }
}

function showStaffResourceDetails(assignmentId, button = null) {
    const item = staffResourceById.get(Number(assignmentId));
    if (!item) {
        setStaffWorkspaceFeedback('resources', 'error', 'Не вдалося відкрити деталі ресурсу. Оновіть секцію.');
        return false;
    }
    closeStaffResourceDetails({ restoreFocus: false });
    staffResourceDetailRestoreFocus = button || document.activeElement || null;
    const status = String(item.status || 'issued');
    const statusLabel = STAFF_RESOURCE_STATUS_LABELS[status] || status;
    const issueMovement = item.warehouse_issue_movement_id ? `#${item.warehouse_issue_movement_id}` : '—';
    const returnMovement = item.warehouse_return_movement_id ? `#${item.warehouse_return_movement_id}` : '—';
    const overlay = document.createElement('div');
    overlay.id = 'staffResourceDetailOverlay';
    overlay.className = 'candidate-detail-overlay hr-resource-detail-overlay ht-scope';
    overlay.style.zIndex = '31000';
    overlay.innerHTML = `<div class="candidate-detail-modal hr-resource-detail-modal" role="dialog" aria-modal="true" aria-labelledby="staffResourceDetailTitle">
        <div class="candidate-detail-head">
            <div>
                <div class="candidate-detail-kicker">Журнал виданого ресурсу · #${Number(item.id)}</div>
                <h3 id="staffResourceDetailTitle">${escapeHtml(item.title || 'Ресурс')}</h3>
                <p>${staffDocsStatus(STAFF_RESOURCE_STATUS_TONES[status] || 'muted', statusLabel)}</p>
            </div>
            <button type="button" class="candidate-detail-close" aria-label="Закрити деталі ресурсу">×</button>
        </div>
        <dl class="hr-resource-detail-grid">
            <div><dt>Тип і джерело</dt><dd>${escapeHtml(staffResourceSourceText(item))}</dd></div>
            <div><dt>Кількість</dt><dd>${escapeHtml(item.quantity || 1)} шт.</dd></div>
            <div><dt>Видано</dt><dd>${escapeHtml(item.issued_at ? formatStaffDateValue(item.issued_at) : '—')}</dd></div>
            <div><dt>Строк повернення</dt><dd>${escapeHtml(item.return_on_employment_end
                ? 'При завершенні співпраці' : item.due_return_at ? formatStaffDateValue(item.due_return_at) : '—')}</dd></div>
            <div><dt>${status === 'returned' ? 'Прийнято' : status === 'issued' ? 'Завершення' : 'Закрито'}</dt><dd>${escapeHtml(item.returned_at ? formatStaffDateValue(item.returned_at) : '—')}</dd></div>
            <div><dt>Видав</dt><dd>${escapeHtml(item.issued_by || '—')}</dd></div>
            <div><dt>${status === 'returned' ? 'Прийняв' : 'Закрив запис'}</dt><dd>${escapeHtml(item.returned_by || '—')}</dd></div>
            <div><dt>Рух видачі</dt><dd>${escapeHtml(issueMovement)}</dd></div>
            <div><dt>Рух повернення</dt><dd>${escapeHtml(returnMovement)}</dd></div>
            <div class="is-wide"><dt>Нотатки</dt><dd>${escapeHtml(item.notes || '—')}</dd></div>
        </dl>
        <div class="hr-resource-detail-actions">${renderStaffResourceActions(item, { includeDetails: false })}</div>
    </div>`;
    overlay.querySelector('.candidate-detail-close')?.addEventListener('click', () => closeStaffResourceDetails());
    overlay.addEventListener('click', event => {
        if (event.target === overlay) closeStaffResourceDetails();
    });
    overlay.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            closeStaffResourceDetails();
        }
    });
    document.body.appendChild(overlay);
    overlay.querySelector('.candidate-detail-close')?.focus();
    return true;
}

async function loadStaffResourceOptions(kind = document.getElementById('editResourceKind')?.value || 'custom') {
    updateResourcePickerVisibility();
    const sourceSelect = document.getElementById('editResourceSourceId');
    const hint = document.getElementById('editResourceSourceHint');
    if (!sourceSelect) return { success: false, error: 'resource_picker_unavailable' };
    if (kind === 'custom') {
        sourceSelect.innerHTML = '<option value="">Ручний запис</option>';
        sourceSelect.disabled = false;
        if (hint) hint.textContent = 'Для ручного ресурсу достатньо назви.';
        setStaffResourceOptionsState();
        return { success: true, data: [] };
    }
    const seq = ++staffResourceOptionsLoadSeq;
    const staffId = Number(activeEditStaffId());
    const openSeq = staffEditOpenSeq;
    sourceSelect.innerHTML = '<option value="">Завантаження...</option>';
    sourceSelect.disabled = true;
    if (hint) hint.textContent = kind === 'costume' ? 'Підтягується з розділу Склад → Костюми.' : 'Підтягується з активних складських позицій.';
    setStaffResourceOptionsState('loading', 'Завантажуємо доступні позиції…');
    const data = await hrFetch(`/resource-options?kind=${encodeURIComponent(kind)}&limit=80`).catch(() => null);
    if (seq !== staffResourceOptionsLoadSeq || openSeq !== staffEditOpenSeq || !isActiveStaffEditLoad(staffId)) return { success: false, stale: true };
    if (!data?.success) {
        sourceSelect.innerHTML = '<option value="">Не вдалося завантажити</option>';
        sourceSelect.disabled = true;
        setStaffResourceOptionsState('error', data?.error || 'Не вдалося завантажити доступні позиції.');
        return data || { success: false, error: 'resource_options_failed' };
    }
    const items = data.data || [];
    sourceSelect.innerHTML = renderStaffResourceOptions(items);
    sourceSelect.disabled = !items.length;
    setStaffResourceOptionsState(items.length ? '' : 'empty', items.length ? '' : 'Немає доступних позицій для видачі.');
    syncResourceTitleFromOption();
    return data;
}

async function retryStaffResourceOptions(button = null) {
    return runStaffProfileAction(button, {
        loadingLabel: 'Оновлення…',
        successLabel: 'Оновлено',
        errorLabel: 'Помилка'
    }, () => loadStaffResourceOptions(document.getElementById('editResourceKind')?.value || 'custom'));
}

function syncStaffDocumentFileStatus() {
    const status = document.getElementById('editDocumentFileStatus');
    if (!status) return;
    const file = document.getElementById('editDocumentFile')?.files?.[0];
    status.textContent = file ? 'Файл обрано, але ще не завантажено. Натисніть «Додати скан».' : '';
}

async function uploadStaffDocument(button = null) {
    const staffId = activeEditStaffId();
    const isCurrent = staffProfileSaveIsCurrent(staffId);
    return runStaffProfileAction(button || 'editDocumentUpload', {
        workspaceSection: 'documents',
        workspaceErrorMessage: 'Не вдалося завантажити документ. Спробуйте ще раз.',
        isCurrent,
        loadingLabel: 'Завантаження…',
        successLabel: 'Додано',
        errorLabel: 'Помилка'
    }, async () => {
        const fileInput = document.getElementById('editDocumentFile');
        const file = fileInput?.files?.[0];
        if (!staffId || !file) {
            setStaffWorkspaceFeedback('documents', 'error', 'Виберіть файл документа перед завантаженням.');
            showNotification('Виберіть файл документа', 'error');
            return { success: false, error: 'missing_document_file' };
        }
        const body = new FormData();
        const title = document.getElementById('editDocumentTitle')?.value || '';
        const notes = document.getElementById('editDocumentNotes')?.value || '';
        const type = document.getElementById('editDocumentType')?.value || 'other';
        body.append('document', file);
        body.append('document_type', type);
        body.append('title', title || file.name);
        body.append('notes', notes);
        const data = await hrFetch(`/staff/${staffId}/documents`, { method: 'POST', body });
        if (!isCurrent()) return { success: false, stale: true };
        if (!data?.success) {
            setStaffWorkspaceFeedback('documents', 'error', data?.error || 'Не вдалося завантажити документ.');
            showNotification(data?.error || 'Не вдалося завантажити документ', 'error');
            return data || { success: false };
        }
        if (fileInput.files?.[0] === file) {
            fileInput.value = '';
            for (const [id, previous] of [['editDocumentTitle', title], ['editDocumentNotes', notes]]) {
                const el = document.getElementById(id);
                if (el?.value === previous) el.value = '';
            }
            const cleanFields = ['editDocumentFile'];
            for (const [id, value] of [['editDocumentTitle', ''], ['editDocumentNotes', ''], ['editDocumentType', type]]) {
                if (document.getElementById(id)?.value === value) cleanFields.push(id);
            }
            markStaffProfileScopeFieldsClean('documents', captureStaffProfileScopeFields('documents', cleanFields));
        }
        syncStaffDocumentFileStatus();
        await loadStaffDocumentsAndResources(staffId);
        if (!isCurrent()) return { success: false, stale: true };
        setStaffWorkspaceFeedback('documents', 'success', 'Документ додано до картки працівника.');
        closeStaffDocsAddIfClean('documents');
        showNotification('Документ додано', 'success');
        return data;
    });
}

function closeStaffDocumentPreview(options = {}) {
    document.getElementById('staffDocumentPreviewOverlay')?.remove();
    if (staffDocumentPreviewUrl) URL.revokeObjectURL(staffDocumentPreviewUrl);
    staffDocumentPreviewUrl = '';
    const restoreFocus = staffDocumentPreviewRestoreFocus;
    staffDocumentPreviewRestoreFocus = null;
    if (options.restoreFocus !== false && restoreFocus?.isConnected) {
        window.setTimeout(() => {
            if (!restoreFocus.isConnected) return;
            if (restoreFocus.dataset?.staffActionPending === 'true') resetStaffProfileActionState(restoreFocus);
            restoreFocus.focus({ preventScroll: true });
        }, 0);
    }
}

function showStaffDocumentPreview(documentMeta, blob, button = null) {
    closeStaffDocumentPreview({ restoreFocus: false });
    const mimeType = String(blob?.type || documentMeta?.mime_type || '').toLowerCase();
    const isPdf = mimeType === 'application/pdf';
    const isImage = ['image/jpeg', 'image/png', 'image/webp'].includes(mimeType);
    if (!isPdf && !isImage) return false;

    staffDocumentPreviewUrl = URL.createObjectURL(blob);
    staffDocumentPreviewRestoreFocus = button || document.activeElement || null;
    const overlay = document.createElement('div');
    overlay.id = 'staffDocumentPreviewOverlay';
    overlay.className = 'candidate-detail-overlay ht-scope';
    overlay.style.zIndex = '31000';
    overlay.innerHTML = `<div class="candidate-detail-modal" role="dialog" aria-modal="true" aria-labelledby="staffDocumentPreviewTitle">
        <div class="candidate-detail-head">
            <div>
                <div class="candidate-detail-kicker">Документ працівника</div>
                <h3 id="staffDocumentPreviewTitle">${escapeHtml(documentMeta?.title || documentMeta?.original_name || 'Перегляд документа')}</h3>
                <p>${escapeHtml(isPdf ? 'PDF · захищений перегляд' : 'Зображення · захищений перегляд')}</p>
            </div>
            <button type="button" class="candidate-detail-close" aria-label="Закрити перегляд">×</button>
        </div>
        <div data-staff-document-preview-host></div>
    </div>`;
    const modal = overlay.querySelector('.candidate-detail-modal');
    if (modal) {
        modal.style.width = 'min(1100px, 100%)';
        modal.style.maxHeight = 'calc(100dvh - 32px)';
    }
    const host = overlay.querySelector('[data-staff-document-preview-host]');
    if (host) {
        host.style.display = 'grid';
        host.style.placeItems = 'center';
        host.style.minHeight = 'min(72vh, 760px)';
        host.style.overflow = 'auto';
        host.style.borderRadius = '12px';
        host.style.background = 'var(--ht-surface-2)';
        const viewer = document.createElement(isPdf ? 'iframe' : 'img');
        viewer.src = staffDocumentPreviewUrl;
        viewer.setAttribute('data-staff-document-preview', isPdf ? 'pdf' : 'image');
        if (isPdf) {
            viewer.title = 'Попередній перегляд HR-документа';
            viewer.style.width = '100%';
            viewer.style.height = 'min(72vh, 760px)';
            viewer.style.border = '0';
            viewer.style.background = '#fff';
        } else {
            viewer.alt = documentMeta?.title || documentMeta?.original_name || 'HR-документ';
            viewer.style.display = 'block';
            viewer.style.maxWidth = '100%';
            viewer.style.maxHeight = '72vh';
            viewer.style.objectFit = 'contain';
        }
        host.appendChild(viewer);
    }
    overlay.querySelector('.candidate-detail-close')?.addEventListener('click', () => closeStaffDocumentPreview());
    overlay.addEventListener('click', event => {
        if (event.target === overlay) closeStaffDocumentPreview();
    });
    overlay.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            closeStaffDocumentPreview();
        }
    });
    document.body.appendChild(overlay);
    overlay.querySelector('.candidate-detail-close')?.focus();
    return true;
}

async function previewStaffDocument(documentId, button = null) {
    return runStaffProfileAction(button, {
        workspaceSection: 'documents',
        workspaceErrorMessage: 'Не вдалося відкрити документ. Спробуйте завантаження.',
        loadingLabel: 'Відкриваємо…',
        successLabel: 'Відкрито',
        errorLabel: 'Помилка'
    }, async () => {
        const staffId = activeEditStaffId();
        const documentMeta = staffDocumentMetaById.get(Number(documentId));
        if (!staffId || !documentMeta?.preview_url) {
            setStaffWorkspaceFeedback('documents', 'error', 'Для цього документа доступне лише завантаження.');
            return { success: false, error: 'preview_unavailable' };
        }
        const context = staffProfileContextKey;
        try {
            const resp = typeof apiFetchWithAuthRetry === 'function'
                ? await apiFetchWithAuthRetry(documentMeta.preview_url)
                : await fetch(documentMeta.preview_url);
            if (!resp?.ok) {
                const payload = await resp?.json?.().catch(() => ({}));
                const message = payload?.error || 'Не вдалося відкрити документ.';
                setStaffWorkspaceFeedback('documents', 'error', message);
                showNotification(message, 'error');
                return { success: false, error: message };
            }
            const blob = await resp.blob();
            if (context !== teamAccessContext() || activeEditStaffId() !== staffId) return { success: false, stale: true };
            if (!showStaffDocumentPreview(documentMeta, blob, button)) {
                setStaffWorkspaceFeedback('documents', 'error', 'Формат не підтримує безпечний перегляд. Завантажте файл.');
                return { success: false, error: 'preview_format_unsupported' };
            }
            setStaffWorkspaceFeedback('documents', 'success', 'Документ відкрито в захищеному перегляді.');
            return { success: true };
        } catch (err) {
            setStaffWorkspaceFeedback('documents', 'error', 'Не вдалося відкрити документ. Спробуйте завантаження.');
            showNotification('Не вдалося відкрити документ', 'error');
            return { success: false, error: err?.message || 'preview_failed' };
        }
    });
}

async function downloadStaffDocument(documentId, fallbackName = 'staff-document', button = null) {
    return runStaffProfileAction(button, {
        workspaceSection: 'documents',
        workspaceErrorMessage: 'Не вдалося скачати документ. Спробуйте ще раз.',
        loadingLabel: 'Підготовка…',
        successLabel: 'Готово',
        errorLabel: 'Помилка'
    }, async () => {
        const staffId = activeEditStaffId();
        if (!staffId || !documentId) {
            setStaffWorkspaceFeedback('documents', 'error', 'Не вдалося визначити документ для завантаження.');
            return { success: false, error: 'missing_document_id' };
        }
        const touchWindow = typeof openTouchDownloadWindow === 'function'
            ? openTouchDownloadWindow('Документ працівника')
            : null;
        const context = staffProfileContextKey;
        try {
            const resp = typeof apiFetchWithAuthRetry === 'function'
                ? await apiFetchWithAuthRetry(`/api/hr/staff/${staffId}/documents/${documentId}/download`)
                : await fetch(`/api/hr/staff/${staffId}/documents/${documentId}/download`);
            if (!resp?.ok) {
                const payload = await resp?.json?.().catch(() => ({}));
                setStaffWorkspaceFeedback('documents', 'error', payload?.error || 'Не вдалося скачати документ.');
                showNotification(payload?.error || 'Не вдалося скачати документ', 'error');
                if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
                return { success: false, error: payload?.error || 'download_failed' };
            }
            const blob = await resp.blob();
            if (context !== teamAccessContext() || activeEditStaffId() !== staffId) {
                if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
                return { success: false, stale: true };
            }
            const documentMeta = staffDocumentMetaById.get(Number(documentId));
            const filename = documentMeta?.original_name || documentMeta?.title || fallbackName || 'staff-document';
            if (typeof finishBlobDownload === 'function') {
                finishBlobDownload(blob, filename, { touchWindow, successMessage: 'Документ підготовлено' });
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
            setStaffWorkspaceFeedback('documents', 'success', 'Документ підготовлено до завантаження.');
            return { success: true };
        } catch (err) {
            if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
            setStaffWorkspaceFeedback('documents', 'error', 'Не вдалося скачати документ. Спробуйте ще раз.');
            showNotification('Не вдалося скачати документ', 'error');
            return { success: false, error: err?.message || 'download_failed' };
        }
    });
}

async function archiveStaffDocument(documentId, button = null) {
    return runStaffProfileAction(button, {
        workspaceSection: 'documents',
        workspaceErrorMessage: 'Не вдалося архівувати документ. Спробуйте ще раз.',
        loadingLabel: 'До архіву…',
        successLabel: 'В архіві',
        errorLabel: 'Помилка'
    }, async () => {
        const staffId = activeEditStaffId();
        if (!staffId || !documentId) {
            setStaffWorkspaceFeedback('documents', 'error', 'Не вдалося визначити документ для архівації.');
            return { success: false, error: 'missing_document_id' };
        }
        const ok = await confirmHrAction(
            'Перенести документ до архіву? Файл зникне з активного списку, але залишиться доступним для відновлення та аудиту.',
            { type: 'warning', okText: 'До архіву' }
        );
        if (!ok) return { success: false, cancelled: true };
        const data = await hrFetch(`/staff/${staffId}/documents/${documentId}`, { method: 'DELETE' });
        if (!data?.success) {
            setStaffWorkspaceFeedback('documents', 'error', data?.error || 'Не вдалося архівувати документ.');
            showNotification(data?.error || 'Не вдалося архівувати документ', 'error');
            return data || { success: false };
        }
        await loadStaffDocumentsAndResources(staffId, { sections: ['documents'], force: true });
        setStaffWorkspaceFeedback('documents', 'success', 'Документ перенесено в архів.');
        showNotification('Документ перенесено в архів', 'success');
        return data;
    });
}

async function restoreStaffDocument(documentId, button = null) {
    return runStaffProfileAction(button, {
        workspaceSection: 'documents',
        workspaceErrorMessage: 'Не вдалося відновити документ. Спробуйте ще раз.',
        loadingLabel: 'Відновлення…',
        successLabel: 'Відновлено',
        errorLabel: 'Помилка'
    }, async () => {
        const staffId = activeEditStaffId();
        if (!staffId || !documentId) {
            setStaffWorkspaceFeedback('documents', 'error', 'Не вдалося визначити документ для відновлення.');
            return { success: false, error: 'missing_document_id' };
        }
        const data = await hrFetch(`/staff/${staffId}/documents/${documentId}/restore`, { method: 'PUT' });
        if (!data?.success) {
            setStaffWorkspaceFeedback('documents', 'error', data?.error || 'Не вдалося відновити документ.');
            showNotification(data?.error || 'Не вдалося відновити документ', 'error');
            return data || { success: false };
        }
        await loadStaffDocumentsAndResources(staffId, { sections: ['documents'], force: true });
        setStaffWorkspaceFeedback('documents', 'success', 'Документ повернено до активного списку.');
        showNotification('Документ відновлено', 'success');
        return data;
    });
}

async function saveStaffMedicalBook(button = null) {
    return runStaffProfileAction(button || 'editMedicalSave', {
        workspaceSection: 'medical',
        workspaceErrorMessage: 'Не вдалося зберегти медкнижку. Спробуйте ще раз.',
        loadingLabel: 'Збереження…',
        successLabel: 'Збережено',
        errorLabel: 'Помилка'
    }, async () => {
        const staffId = activeEditStaffId();
        if (!staffId) {
            setStaffWorkspaceFeedback('medical', 'error', 'Не вдалося визначити картку працівника.');
            return { success: false, error: 'missing_staff_id' };
        }
        const certificationId = Number(document.getElementById('editMedicalCertificationId')?.value || 0);
        const body = {
            issued_at: document.getElementById('editMedicalIssuedAt')?.value || null,
            expires_at: document.getElementById('editMedicalExpiresAt')?.value || null,
            document_id: Number(document.getElementById('editMedicalDocumentId')?.value || 0) || null,
            notes: document.getElementById('editMedicalNotes')?.value || null
        };
        if (!body.issued_at && !body.expires_at) {
            setStaffWorkspaceFeedback('medical', 'error', 'Вкажіть дату видачі або дату завершення медкнижки.');
            showNotification('Вкажіть дату медкнижки', 'error');
            return { success: false, error: 'missing_medical_date' };
        }
        if (syncStaffMedicalBookDuplicateWarning()) {
            setStaffWorkspaceFeedback('medical', 'warning', 'Повторне створення заблоковано: активна медкнижка з такими датами вже існує.');
            return { success: false, error: 'medical_book_duplicate' };
        }
        const data = await hrFetch(
            certificationId ? `/staff/${staffId}/medical-book/${certificationId}` : `/staff/${staffId}/medical-book`,
            { method: certificationId ? 'PATCH' : 'POST', body }
        );
        if (!data?.success) {
            const state = data?.code === 'medical_book_duplicate' ? 'warning' : 'error';
            setStaffWorkspaceFeedback('medical', state, data?.error || 'Не вдалося зберегти медкнижку.');
            showNotification(data?.error || 'Не вдалося зберегти медкнижку', state === 'warning' ? 'warning' : 'error');
            return data || { success: false };
        }
        const wasEditing = Boolean(certificationId);
        setStaffMedicalBookEditMode();
        await loadStaffDocumentsAndResources(staffId, { sections: ['medical'], force: true });
        setStaffWorkspaceFeedback('medical', 'success', wasEditing ? 'Зміни медкнижки збережено.' : 'Медкнижку додано.');
        markStaffProfileScopesClean(['medical']);
        closeStaffDocsAddIfClean('medical');
        showNotification(wasEditing ? 'Медкнижку оновлено' : 'Медкнижку додано', 'success');
        return data;
    });
}

async function revokeStaffMedicalBook(certificationId, button = null) {
    return runStaffProfileAction(button, {
        workspaceSection: 'medical',
        workspaceErrorMessage: 'Не вдалося видалити помилковий запис. Спробуйте ще раз.',
        loadingLabel: 'Видалення…',
        successLabel: 'Видалено',
        errorLabel: 'Помилка'
    }, async () => {
        const staffId = activeEditStaffId();
        const item = staffMedicalBookById.get(Number(certificationId));
        if (!staffId || !item || item.status === 'revoked') {
            setStaffWorkspaceFeedback('medical', 'error', 'Не вдалося визначити активний запис медкнижки.');
            return { success: false, error: 'missing_medical_book' };
        }
        const confirmed = await confirmHrAction(
            `Видалити запис медкнижки #${item.id}? Він отримає статус «Відкликана» і залишиться в історії та аудиті.`,
            { type: 'warning', okText: 'Видалити запис' }
        );
        if (!confirmed) return { success: false, cancelled: true };
        const data = await hrFetch(`/staff/${staffId}/medical-book/${item.id}`, {
            method: 'PATCH',
            body: { status: 'revoked' }
        });
        if (!data?.success) {
            setStaffWorkspaceFeedback('medical', 'error', data?.error || 'Не вдалося видалити помилковий запис.');
            showNotification(data?.error || 'Не вдалося видалити запис медкнижки', 'error');
            return data || { success: false };
        }
        if (Number(document.getElementById('editMedicalCertificationId')?.value || 0) === Number(item.id)) {
            setStaffMedicalBookEditMode();
            markStaffProfileScopesClean(['medical']);
        }
        await loadStaffDocumentsAndResources(staffId, { sections: ['medical'], force: true });
        setStaffWorkspaceFeedback('medical', 'success', 'Помилковий запис відкликано. Історію збережено.');
        showNotification('Запис медкнижки відкликано', 'success');
        return data;
    });
}
function syncStaffResourceReturnFields() {
    const date = document.getElementById('editResourceDueReturnAt');
    if (date) date.disabled = document.getElementById('editResourceReturnOnEmploymentEnd')?.checked === true;
}

function resetStaffResourceReturnMode() {
    const checkbox = document.getElementById('editResourceReturnOnEmploymentEnd');
    if (checkbox) checkbox.checked = false;
    syncStaffResourceReturnFields();
}

async function issueStaffResource(button = null) {
    return runStaffProfileAction(button || 'editResourceIssue', {
        workspaceSection: 'resources',
        workspaceErrorMessage: 'Не вдалося видати ресурс. Спробуйте ще раз.',
        loadingLabel: 'Видача…',
        successLabel: 'Видано',
        errorLabel: 'Помилка'
    }, async () => {
        const staffId = activeEditStaffId();
        if (!staffId) {
            setStaffWorkspaceFeedback('resources', 'error', 'Не вдалося визначити картку працівника.');
            return { success: false, error: 'missing_staff_id' };
        }
        const resourceKind = document.getElementById('editResourceKind')?.value || 'custom';
        const selectedResource = selectedStaffResourceOption();
        const returnOnEmploymentEnd = document.getElementById('editResourceReturnOnEmploymentEnd')?.checked === true;
        const body = {
            resource_kind: resourceKind,
            title: document.getElementById('editResourceTitle')?.value || selectedResource?.title || null,
            quantity: Number(document.getElementById('editResourceQuantity')?.value || 1),
            due_return_at: returnOnEmploymentEnd ? null : document.getElementById('editResourceDueReturnAt')?.value || null,
            return_on_employment_end: returnOnEmploymentEnd,
            notes: document.getElementById('editResourceNotes')?.value || null
        };
        if (resourceKind === 'warehouse_stock') body.warehouse_stock_id = selectedResource?.id || null;
        if (resourceKind === 'costume') body.costume_id = selectedResource?.id || null;
        if (resourceKind !== 'custom' && !selectedResource?.id) {
            setStaffWorkspaceFeedback('resources', 'error', 'Виберіть доступну позицію ресурсу перед видачею.');
            showNotification('Виберіть позицію ресурсу', 'error');
            return { success: false, error: 'missing_resource_option' };
        }
        if (!body.title) {
            setStaffWorkspaceFeedback('resources', 'error', 'Вкажіть назву ручного ресурсу.');
            showNotification('Вкажіть назву ресурсу', 'error');
            return { success: false, error: 'missing_resource_title' };
        }
        const data = await hrFetch(`/staff/${staffId}/resources`, { method: 'POST', body });
        if (!data?.success) {
            setStaffWorkspaceFeedback('resources', 'error', data?.error || 'Не вдалося видати ресурс.');
            showNotification(data?.error || 'Не вдалося видати ресурс', 'error');
            return data || { success: false };
        }
        ['editResourceTitle', 'editResourceDueReturnAt', 'editResourceNotes'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = '';
        });
        resetStaffResourceReturnMode();
        const source = document.getElementById('editResourceSourceId');
        if (source) source.value = '';
        const quantity = document.getElementById('editResourceQuantity');
        if (quantity) quantity.value = '1';
        if (resourceKind !== 'custom') loadStaffResourceOptions(resourceKind);
        await loadStaffDocumentsAndResources(staffId);
        setStaffWorkspaceFeedback('resources', 'success', 'Ресурс видано працівнику.');
        markStaffProfileScopesClean(['resourceIssue']);
        closeStaffDocsAddIfClean('resources');
        showNotification('Ресурс видано', 'success');
        return data;
    });
}

async function transitionStaffResourceStatus(assignmentId, targetStatus, button = null) {
    const item = staffResourceById.get(Number(assignmentId));
    const config = {
        returned: { action: 'повернути', loading: 'Повернення…', success: 'Повернути', message: 'Ресурс позначено як повернутий.', type: 'warning' },
        lost: { action: 'позначити втраченим', loading: 'Збереження…', success: 'Втрачено', message: 'Ресурс позначено як втрачений.', type: 'warning' },
        written_off: { action: 'списати', loading: 'Списання…', success: 'Списати', message: 'Ресурс списано.', type: 'danger' }
    }[targetStatus];
    if (!item || !config) {
        setStaffWorkspaceFeedback('resources', 'error', 'Не вдалося визначити ресурс або новий статус.');
        return { success: false, error: 'missing_resource_transition' };
    }
    const confirmed = await confirmHrAction(
        `Ви справді хочете ${config.action} «${item.title || 'цей ресурс'}»?\n\n${staffResourceTransitionConsequences(item, targetStatus)}`,
        { type: config.type, okText: config.success }
    );
    if (!confirmed) return { success: false, cancelled: true };

    return runStaffProfileAction(button, {
        workspaceSection: 'resources',
        workspaceErrorMessage: 'Не вдалося оновити статус ресурсу. Спробуйте ще раз.',
        loadingLabel: config.loading,
        successLabel: config.success,
        errorLabel: 'Помилка'
    }, async () => {
        const staffId = activeEditStaffId();
        if (!staffId) {
            setStaffWorkspaceFeedback('resources', 'error', 'Не вдалося визначити працівника.');
            return { success: false, error: 'missing_staff_id' };
        }
        const data = await hrFetch(`/staff/${staffId}/resources/${assignmentId}/status`, {
            method: 'PUT',
            body: { status: targetStatus }
        });
        if (!data?.success) {
            setStaffWorkspaceFeedback('resources', 'error', data?.error || 'Не вдалося оновити статус ресурсу.');
            showNotification(data?.error || 'Не вдалося оновити статус ресурсу', 'error');
            return data || { success: false };
        }
        closeStaffResourceDetails({ restoreFocus: false });
        loadStaffResourceOptions(document.getElementById('editResourceKind')?.value || 'custom');
        await loadStaffDocumentsAndResources(staffId);
        setStaffWorkspaceFeedback('resources', 'success', config.message);
        showNotification(config.message, 'success');
        return data;
    });
}

async function returnStaffResource(assignmentId, button = null) {
    return transitionStaffResourceStatus(assignmentId, 'returned', button);
}
