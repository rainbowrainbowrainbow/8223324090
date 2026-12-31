'use strict';

// X-03 (booking drawer offers to link/create the customer's lead) and
// L-07 (one «Забронювати» action on the leads page, no irrelevant modes).

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function sliceSource(source, start, end) {
    const first = source.indexOf(start);
    const last = source.indexOf(end, first + start.length);
    assert.ok(first >= 0 && last > first, `missing source block ${start}`);
    return source.slice(first, last);
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function fakeElement(id) {
    return {
        id,
        value: '',
        hidden: true,
        innerHTML: '',
        dataset: {},
        classes: new Set(['hidden']),
        listeners: {},
        classList: {
            add(name) { this.owner.classes.add(name); },
            remove(name) { this.owner.classes.delete(name); },
            contains(name) { return this.owner.classes.has(name); }
        },
        addEventListener(type, fn) { this.listeners[type] = fn; }
    };
}

function drawerFixture({ editing = false, maysternya = false, explicit = false, canLeads = true } = {}) {
    const elements = {};
    for (const id of ['bookingLeadLinkChoice', 'selectedCustomerId', 'customerName']) {
        elements[id] = fakeElement(id);
        elements[id].classList.owner = elements[id];
    }
    const context = {
        AppState: { editingBookingId: editing ? 'BK-1' : null },
        BookingDrawerState: { clientMode: 'search', leadHandoffContext: null, leadLinkOptOut: false },
        window: {},
        document: { getElementById: id => elements[id] || null },
        escapeHtml,
        isMaysternyaBookingContext: () => maysternya,
        bookingHasExplicitLeadContext: () => explicit,
        canOpenBookingLeadCreateWorkflow: () => canLeads,
        bookingPositiveIntegerId: value => {
            const id = Number.parseInt(value, 10);
            return Number.isInteger(id) && id > 0 && String(id) === String(value).trim() ? id : null;
        }
    };
    vm.createContext(context);
    const booking = read('js/booking.js');
    vm.runInContext(sliceSource(booking, 'const BOOKING_LEAD_LINKABLE_STAGES', 'function normalizeBookingCustomerSelection('), context);
    return { context, elements };
}

describe('booking drawer lead choice (X-03)', () => {
    it('offers to link the selected customer’s single open lead without a booking', () => {
        const { context, elements } = drawerFixture();
        elements.selectedCustomerId.value = '701';
        context.BookingDrawerState.clientMode = 'existing';
        context.BookingDrawerState.leadHandoffContext = { leadId: 55, customerId: 701, pipelineStage: 'deal', bookingId: null, explicit: false };
        const model = context.renderBookingLeadLinkChoice();
        assert.deepEqual({ ...model }, { mode: 'link', leadId: 55, stage: 'deal' });
        const host = elements.bookingLeadLinkChoice;
        assert.equal(host.hidden, false);
        assert.match(host.innerHTML, /Прив’язати до ліда #55/);
        assert.match(host.innerHTML, /type="checkbox" id="bookingLeadLinkToggle" data-lead-link-mode="link" checked aria-describedby="bookingLeadLinkHint"/);
        assert.deepEqual({ ...context.bookingLeadLinkPayload() }, { leadId: 55 });
    });

    it('falls back to "create" when the lead is closed, already booked, ambiguous or another customer’s', () => {
        const cases = [
            { leadId: 55, customerId: 701, pipelineStage: 'completed', bookingId: null },
            { leadId: 55, customerId: 701, pipelineStage: 'deal', bookingId: 'BK-9' },
            { leadId: 55, customerId: 702, pipelineStage: 'deal', bookingId: null },
            null
        ];
        for (const ctx of cases) {
            const { context, elements } = drawerFixture();
            elements.selectedCustomerId.value = '701';
            context.BookingDrawerState.leadHandoffContext = ctx;
            assert.equal(context.renderBookingLeadLinkChoice().mode, 'create');
            assert.match(elements.bookingLeadLinkChoice.innerHTML, /Створити лід для клієнта/);
            assert.deepEqual({ ...context.bookingLeadLinkPayload() }, { leadAction: 'create' });
        }
    });

    it('offers "create" for a new customer typed in the drawer', () => {
        const { context, elements } = drawerFixture();
        context.BookingDrawerState.clientMode = 'new';
        assert.equal(context.renderBookingLeadLinkChoice(), null, 'hidden until a name is typed');
        elements.customerName.value = 'Нова картка';
        assert.equal(context.renderBookingLeadLinkChoice().mode, 'create');
    });

    it('unchecking the box sends no lead request', () => {
        const { context, elements } = drawerFixture();
        elements.selectedCustomerId.value = '701';
        context.initBookingLeadLinkChoice();
        context.renderBookingLeadLinkChoice();
        elements.bookingLeadLinkChoice.listeners.change({ target: { id: 'bookingLeadLinkToggle', checked: false } });
        assert.equal(context.BookingDrawerState.leadLinkOptOut, true);
        assert.equal(context.bookingLeadLinkPayload(), null);
        context.renderBookingLeadLinkChoice();
        assert.doesNotMatch(elements.bookingLeadLinkChoice.innerHTML, / checked/);
        context.resetBookingLeadLinkChoice();
        assert.equal(context.BookingDrawerState.leadLinkOptOut, false);
    });

    it('stays hidden when editing, in Maysternya, with an explicit lead, or without lead access', () => {
        for (const options of [{ editing: true }, { maysternya: true }, { explicit: true }, { canLeads: false }]) {
            const { context, elements } = drawerFixture(options);
            elements.selectedCustomerId.value = '701';
            assert.equal(context.renderBookingLeadLinkChoice(), null, JSON.stringify(options));
            assert.equal(elements.bookingLeadLinkChoice.hidden, true);
            assert.equal(context.bookingLeadLinkPayload(), null);
        }
    });

    it('the booking payload and drawer markup carry the choice; edits never do', () => {
        const booking = read('js/booking.js');
        assert.match(booking, /\} else if \(!AppState\.editingBookingId\) \{\s*\/\/ X-03[^\n]*\n\s*const leadLink = bookingLeadLinkPayload\(\);\s*if \(leadLink\?\.leadId\) obj\.leadId = leadLink\.leadId;\s*else if \(leadLink\?\.leadAction\) obj\.leadAction = leadLink\.leadAction;/);
        assert.match(booking, /pipelineStage: value\.pipelineStage \|\| value\.pipeline_stage/);
        const html = read('index.html');
        assert.match(html, /<div id="bookingLeadLinkChoice" class="booking-lead-link-choice hidden" role="group" aria-label="Лід для бронювання" hidden><\/div>/);
        assert.match(read('css/panel.css'), /\.booking-lead-link-choice\[hidden\]/);
    });
});

function leadsFixture({ maysternya = false } = {}) {
    const context = { escapeHtml, isMaysternyaLeadContext: () => maysternya };
    vm.createContext(context);
    const leads = read('js/leads-page.js');
    vm.runInContext(sliceSource(leads, 'function leadConversionActionLabel()', 'const LEAD_BOOKING_CONVERSION_MODES'), context);
    vm.runInContext(sliceSource(leads, 'function renderLeadBookingConversionButton(', 'function updateKanbanLoadMoreButton('), context);
    return context;
}

describe('leads page booking action (L-07)', () => {
    it('is offered on sales stages while the lead has no live booking', () => {
        const ctx = leadsFixture();
        assert.equal(ctx.leadBookingActionState({ pipeline_stage: 'deal' }).canBook, true);
        assert.equal(ctx.leadBookingActionState({ pipeline_stage: 'waiting', booking_id: null }).canBook, true);
        assert.equal(ctx.leadBookingActionState({ pipeline_stage: 'deal', booking_id: 'BK-1', linked_booking_status: 'confirmed' }).canBook, false);
        assert.equal(ctx.leadBookingActionState({ pipeline_stage: 'deal', booking_id: 'BK-1', linked_booking_status: 'cancelled' }).canBook, true);
        assert.equal(ctx.leadBookingActionState({ pipeline_stage: 'completed' }).canBook, false);
        assert.equal(ctx.leadBookingActionState({ pipeline_stage: 'lost' }).canBook, false);
        // X-11: an archived lead is read-only until it is restored.
        assert.equal(ctx.leadBookingActionState({ pipeline_stage: 'deal', archived_at: '2026-12-15T10:00:00Z' }).canBook, false);
        // Workspace shape: camelCase lead + the exact linked booking.
        assert.equal(ctx.leadBookingActionState({ pipelineStage: 'deal', bookingId: 'BK-2' }, { status: 'preliminary' }).hasLiveBooking, true);
        assert.equal(ctx.leadBookingActionState({ pipelineStage: 'deal', bookingId: 'BK-2' }, null).canBook, true);
    });

    it('Event Genix shows «Забронювати» with the booking-type menu; Maysternya opens its draft directly', () => {
        const eg = leadsFixture();
        assert.equal(eg.leadConversionActionLabel(), 'Забронювати');
        assert.equal(eg.leadBookingActionState({ pipeline_stage: 'new' }).needsModeChoice, true);
        assert.match(eg.renderLeadBookingConversionButton({ id: 7, client_name: 'Тест', pipeline_stage: 'deal' }),
            /data-lead-booking-convert data-kanban-interactive="true" data-lead-id="7" aria-haspopup="menu" aria-expanded="false" aria-label="Забронювати: Тест"/);
        assert.equal(eg.renderLeadBookingConversionButton({ id: 7, pipeline_stage: 'deal', booking_id: 'BK-1', linked_booking_status: 'confirmed' }), '');

        const md = leadsFixture({ maysternya: true });
        assert.equal(md.leadConversionActionLabel(), 'Створити запис');
        assert.equal(md.leadBookingActionState({ pipeline_stage: 'new' }).needsModeChoice, false);
        assert.doesNotMatch(md.renderLeadBookingConversionButton({ id: 8, pipeline_stage: 'new' }), /aria-haspopup/);
    });

    it('table, kanban and workspace use the same action and the list knows the booking status', () => {
        const leads = read('js/leads-page.js');
        assert.match(leads, /const bookingAction = leadBookingActionState\(l\);/);
        // The row owns data-lead-id; the table/workspace trigger uses its own attribute.
        assert.match(leads, /class="btn-convert" data-lead-booking-convert data-booking-lead-id=/);
        // S7+S8 pack: the "⋯" archive menu and the booking button share the row; only the <tr> carries data-lead-id.
        const table = sliceSource(leads, 'function renderTable(', 'function leadActiveFilterCount(');
        const rowStart = table.indexOf('const convertBtn');
        const row = table.slice(rowStart, table.indexOf('</tr>`', rowStart));
        assert.equal((row.match(/data-lead-id=/g) || []).length, 1);
        assert.ok(row.includes('leadRowMoreMenuHtml(l, name, convertBtn, maysternyaMode)'));
        const moreMenu = sliceSource(leads, 'function leadRowMoreMenuHtml(', 'function setLeadViewButtons(');
        assert.ok(moreMenu.includes('${convertBtn}'));
        assert.doesNotMatch(moreMenu, /data-lead-id=|data-booking-lead-id=/);
        assert.match(leads, /Number\(trigger\.dataset\.bookingLeadId \|\| trigger\.dataset\.leadId \|\| 0\)/);
        assert.doesNotMatch(leads, /const canConvert = \['new', 'contact', 'proposal'\]\.includes\(l\.status\)/);
        const strip = sliceSource(leads, 'function renderManagerActionStrip(', 'function leadConversationTags(');
        assert.match(strip, /const bookingAction = leadBookingActionState\(lead, exactBooking \|\| null\);/);
        assert.match(strip, /label: maysternyaMode \? 'Відкрити запис' : 'Відкрити бронювання'/);
        assert.match(strip, /bookingConvertLeadId: bookingAction\.needsModeChoice \? lead\.id : null/);
        assert.doesNotMatch(strip, /label: maysternyaMode \? 'Запис' : 'Бронювання'/);
        const trigger = sliceSource(leads, 'function handleKanbanBookingConversionTriggerEvent(', 'function bindKanbanBookingConversionTriggerControls(');
        assert.match(trigger, /if \(isMaysternyaLeadContext\(\)\) \{[\s\S]*convertLead\(leadId\);[\s\S]*return;\s*\}\s*showKanbanBookingConversionMenu/);
        assert.match(read('routes/leads.js'), /AS linked_booking_status,/);
    });
});
