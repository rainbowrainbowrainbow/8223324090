'use strict';

// L-12: the sidebar new-leads chip reads /api/business/live-counters,
// shows «–» when the counters are unavailable and uses Ukrainian plurals.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'components', 'sidebar.js'), 'utf8');

function loadFunnelWidget(liveCounters, { businessAllowsLeads = true } = {}) {
    const nodes = {};
    const makeNode = id => {
        const classes = new Set();
        return {
            id, textContent: '', hidden: false, href: '', dataset: {},
            classList: {
                add: (...names) => names.forEach(name => classes.add(name)),
                remove: (...names) => names.forEach(name => classes.delete(name)),
                toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
                contains: name => classes.has(name)
            }
        };
    };
    ['focusChipFunnel', 'focusChipFunnelValue', 'focusChipFunnelLabel']
        .forEach(id => { nodes[id] = makeNode(id); });
    const descriptions = [];
    const polls = [];
    const fetchCalls = [];
    const context = vm.createContext({
        document: { getElementById: id => nodes[id] || null },
        localStorage: { getItem: () => 'synthetic-token' },
        _isAuthenticatedSidebarRuntimeReady: () => true,
        _cancelOperationalPoll: () => {},
        _scheduleOperationalPoll: fn => polls.push(fn),
        _getCurrentSidebarUser: () => ({ id: 1, role: 'manager' }),
        _getSidebarActiveRole: () => 'manager',
        // The server snapshot answers by page address, so an item without href is denied.
        hasAccess: item => item?.href === '/sales-funnel',
        _businessAllowsSidebarItem: () => businessAllowsLeads,
        _syncFocusDeckAccess: () => {},
        _sidebarAuthHeaders: () => ({}),
        _fetchBusinessLiveCounters: async () => { fetchCalls.push('/api/business/live-counters'); return liveCounters; },
        _businessLiveCounterScope: () => ({ mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'] }),
        _businessScopeCounterLabel: () => 'активний бізнес',
        _businessLiveCounterBucket: payload => payload.counters.byBusiness.event_genix,
        _toSidebarCounterValue: value => Math.max(0, Math.floor(Number(value) || 0)),
        _setCommandDescription: (_widget, text) => descriptions.push(text),
        _setFocusChipOperationalState: () => {},
        _commandState: { hotLeads: 0, newLeads: 0 },
        Math, Number, String
    });
    const start = source.indexOf('    function _renderFunnelWidgetUnavailable(');
    const end = source.indexOf('    function _getCurrentSidebarUser(', start);
    assert.ok(start >= 0 && end > start, 'funnel widget block is present');
    const pluralStart = source.indexOf('    function _pluralUk(');
    const pluralEnd = source.indexOf('\n    }\n', pluralStart) + 7;
    assert.ok(pluralStart >= 0 && pluralEnd > pluralStart, 'plural helper is present');
    vm.runInContext(source.slice(pluralStart, pluralEnd) + source.slice(start, end), context);
    return { context, nodes, descriptions, polls, fetchCalls };
}

function counters(newCount, hot = 0) {
    return { success: true, counters: { byBusiness: { event_genix: { leads: { new: newCount, hot } } } } };
}

test('L-12: lead noun follows Ukrainian plural rules', () => {
    const { context } = loadFunnelWidget(counters(0));
    const cases = [[0, 'лідів'], [1, 'лід'], [2, 'ліди'], [4, 'ліди'], [5, 'лідів'], [11, 'лідів'],
        [12, 'лідів'], [14, 'лідів'], [21, 'лід'], [22, 'ліди'], [101, 'лід'], [111, 'лідів']];
    for (const [count, noun] of cases) assert.equal(context._pluralUk(count, 'лід', 'ліди', 'лідів'), noun, String(count));
});

test('L-12: chip shows the new-lead count from live counters with a plural label', async () => {
    const harness = loadFunnelWidget(counters(3));
    await harness.context._refreshFunnelWidget();
    assert.deepEqual(harness.fetchCalls, ['/api/business/live-counters']);
    assert.equal(harness.nodes.focusChipFunnelValue.textContent, '3');
    assert.equal(harness.nodes.focusChipFunnelLabel.textContent, 'ліди');
    assert.match(harness.descriptions.at(-1), /нових лідів — 3/);
    assert.equal(harness.context._commandState.newLeads, 3);
    assert.equal(harness.polls.length, 1);
});

test('L-12: zero and one use the right noun', async () => {
    const zero = loadFunnelWidget(counters(0));
    await zero.context._refreshFunnelWidget();
    assert.equal(zero.nodes.focusChipFunnelValue.textContent, '0');
    assert.equal(zero.nodes.focusChipFunnelLabel.textContent, 'лідів');
    const one = loadFunnelWidget(counters(1));
    await one.context._refreshFunnelWidget();
    assert.equal(one.nodes.focusChipFunnelLabel.textContent, 'лід');
});

test('L-12: a business without leads hides the chip and sends no request', async () => {
    const harness = loadFunnelWidget(counters(3), { businessAllowsLeads: false });
    await harness.context._refreshFunnelWidget();
    assert.equal(harness.nodes.focusChipFunnel.hidden, true);
    assert.deepEqual(harness.fetchCalls, []);
});

test('L-12: failed live-counters request shows a dash, not zero', async () => {
    const harness = loadFunnelWidget(null);
    harness.context._commandState.newLeads = 7;
    await harness.context._refreshFunnelWidget();
    assert.equal(harness.nodes.focusChipFunnelValue.textContent, '–');
    assert.equal(harness.context._commandState.newLeads, 7, 'stale state is not overwritten with 0');
    assert.match(harness.descriptions.at(-1), /не вдалося/);
    assert.equal(harness.polls.length, 1, 'keeps polling after an error');
});

test('L-12: chip has no separate legacy new-count request', () => {
    assert.ok(!source.includes('/api/leads/new-count'));
    assert.ok(source.includes('id="focusChipFunnelLabel"'));
});
