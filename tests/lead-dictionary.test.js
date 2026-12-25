'use strict';

// S10 (clients/leads audit, L-13 and L-14): one dictionary of names for lead
// stages, statuses, lead types and sources. Synthetic fixtures only.
require('./helpers/forbid-real-db');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const LeadDictionary = require('../js/lead-dictionary');
const { SOURCE_CATALOG, UNKNOWN_SOURCE } = require('../services/sourceCatalog');

const EMOJI = /\p{Extended_Pictographic}/u;
const UKRAINIAN = /^[А-ЯҐЄІЇа-яґєії][А-ЯҐЄІЇа-яґєії ʼ'-]*$/u;
const BRANDS = new Set(['Instagram', 'Telegram', 'Facebook', 'Viber', 'TikTok', 'Google', 'Turbo']);

function objectKeys(sourceText, constName) {
    const start = sourceText.indexOf(`const ${constName} = Object.freeze({`);
    assert.ok(start >= 0, `${constName} exists`);
    const body = sourceText.slice(start, sourceText.indexOf('});', start));
    return [...body.matchAll(/^\s*([a-z_]+):\s*'([a-z_]+)'/gm)].map(match => ({ key: match[1], value: match[2] }));
}

function arrayItems(sourceText, constName) {
    const start = sourceText.indexOf(`const ${constName} = `);
    assert.ok(start >= 0, `${constName} exists`);
    const body = sourceText.slice(start, sourceText.indexOf(']', start));
    return [...body.matchAll(/'([a-z_-]+)'/g)].map(match => match[1]);
}

function selectOptions(html, id) {
    const start = html.indexOf(`<select id="${id}"`);
    assert.ok(start >= 0, `#${id} exists`);
    const body = html.slice(start, html.indexOf('</select>', start));
    return [...body.matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)]
        .filter(match => match[1])
        .map(match => ({ key: match[1], label: match[2] }));
}

test('the dictionary covers every stage, status and lead type key used by the server', () => {
    const transition = read('services/leadStageTransition.js');
    const stageToStatus = objectKeys(transition, 'LEAD_STAGE_TO_STATUS');
    assert.ok(stageToStatus.length >= 9);
    for (const { key, value } of stageToStatus) {
        assert.ok(LeadDictionary.stage(key), `stage ${key} has a name`);
        assert.notEqual(LeadDictionary.statusLabel(value), LeadDictionary.FALLBACK.status, `status ${value} has a name`);
    }
    for (const key of arrayItems(transition, 'LEAD_PIPELINE_STAGE_ORDER')) {
        assert.ok(LeadDictionary.stage(key), `ordered stage ${key} has a name`);
    }
    assert.deepEqual([...LeadDictionary.STAGE_KEYS], arrayItems(transition, 'LEAD_PIPELINE_STAGE_ORDER'), 'same stage order as the server');

    const { LEAD_OPEN_STAGES, LEAD_FINISHED_STAGES } = require('../services/leadBoardFilters');
    for (const key of [...LEAD_OPEN_STAGES, ...LEAD_FINISHED_STAGES]) assert.ok(LeadDictionary.stage(key), `board stage ${key}`);

    for (const key of arrayItems(read('routes/leads.js'), 'LEAD_TYPE_ORDER')) {
        assert.ok(LeadDictionary.leadType(key), `lead type ${key} has a name`);
    }
});

test('source labels equal the server source catalog, key by key', () => {
    const catalog = Object.fromEntries([[UNKNOWN_SOURCE.key, UNKNOWN_SOURCE.label], ...SOURCE_CATALOG.map(entry => [entry.key, entry.label])]);
    assert.deepEqual({ ...LeadDictionary.SOURCE_LABELS }, catalog);
    for (const { key } of selectOptions(read('leads.html'), 'leadSource')) {
        assert.ok(Object.prototype.hasOwnProperty.call(catalog, key), `form source ${key} is in the catalog`);
    }
});

test('every label is short Ukrainian text (brand names aside), never a key or an emoji', () => {
    const lists = [LeadDictionary.STAGES, LeadDictionary.STATUSES, LeadDictionary.LEAD_TYPES, LeadDictionary.SOURCES];
    for (const item of lists.flat()) {
        assert.doesNotMatch(item.label, EMOJI, item.key);
        assert.equal(LeadDictionary.isTechnicalLabel(item.label), false, item.key);
        if (!BRANDS.has(item.label)) assert.match(item.label, UKRAINIAN, item.key);
    }
    for (const stage of LeadDictionary.STAGES) {
        assert.doesNotMatch(stage.hint, EMOJI, stage.key);
        assert.doesNotMatch(stage.hint, /[A-Za-z]/, `${stage.key} hint has no English words`);
    }
    // One name per meaning: «Провалено» and «Проведено» everywhere, never «Втрачено» or «Відбулось».
    const all = lists.flat().map(item => item.label);
    assert.ok(!all.includes('Втрачено') && !all.includes('Відбулось'));
});

test('unknown keys fall back to neutral words instead of leaking the stored value', () => {
    assert.equal(LeadDictionary.stageLabel('negotiation_v2'), 'Інший етап');
    assert.equal(LeadDictionary.statusLabel('archived'), 'Інший стан');
    assert.equal(LeadDictionary.leadTypeLabel('partner_x'), 'Інший тип');
    assert.equal(LeadDictionary.sourceLabel('maysternya_site_test'), 'Інше');
    assert.equal(LeadDictionary.sourceLabel(''), 'Не вказано');
    assert.equal(LeadDictionary.stageDotHtml('weird"><img>'), '<span class="lead-stage-dot lead-stage-dot--unknown" aria-hidden="true"></span>');
    assert.ok(LeadDictionary.isTechnicalLabel('pipeline_stage=new'));
    assert.ok(LeadDictionary.isTechnicalLabel('info_sent'));
    assert.ok(!LeadDictionary.isTechnicalLabel('Надання інфо'));
});

test('stage dots are coloured through theme classes for light and dark (L-14)', () => {
    const css = read('css/pages-leads.css');
    for (const stage of LeadDictionary.STAGES) {
        assert.match(css, new RegExp(`\\.lead-stage-dot--${stage.tone}[ ,]`), `${stage.tone} light`);
        assert.match(css, new RegExp(`body\\.dark-mode \\.lead-stage-dot--${stage.tone}[ ,]`), `${stage.tone} dark`);
    }
    const leadsJs = read('js/leads-page.js');
    assert.doesNotMatch(leadsJs, /stage\.color|stage\.emoji|\.emoji\b/);
    assert.doesNotMatch(leadsJs, /style="background:\$\{/);
});

test('pages read names from the dictionary instead of keeping their own copies', () => {
    const html = read('leads.html');
    for (const page of ['leads.html', 'customers.html', 'dashboard.html']) {
        const text = read(page);
        const dictionaryAt = text.indexOf('<script src="js/lead-dictionary.js?v=');
        const pageScript = text.search(/<script src="js\/(leads|customers|dashboard)-page\.js\?v=/);
        assert.ok(dictionaryAt > 0 && dictionaryAt < pageScript, `${page} loads the dictionary before its page script`);
    }
    // Static form options carry the dictionary names, without emoji.
    assert.deepEqual(selectOptions(html, 'leadPipelineStage'), LeadDictionary.STAGES.map(({ key, label }) => ({ key, label })));
    assert.deepEqual(selectOptions(html, 'leadLeadType'), [LeadDictionary.LEAD_UNRATED, ...LeadDictionary.LEAD_TYPES].map(({ key, label }) => ({ key, label })));
    for (const option of selectOptions(html, 'leadSource')) {
        assert.equal(option.label, LeadDictionary.sourceLabel(option.key), option.key);
    }
    // No local stage-name copies left in the consumers.
    for (const file of ['js/leads-page.js', 'js/customers-page.js', 'js/dashboard-page.js', 'js/dashboard-widgets/signals.js', 'services/workQueue.js']) {
        const code = read(file);
        assert.doesNotMatch(code, /info_sent:\s*'[^']*[А-Яа-яІі]/, `${file} has no own name for info_sent`);
        assert.doesNotMatch(code, /deposit_received:\s*'[^']*[А-Яа-яІі]/, `${file} has no own name for deposit_received`);
    }
});

test('the funnel help «i» has at most five lines and no technical values (L-13)', () => {
    const html = read('leads.html');
    const start = html.indexOf('id="leadWorkflowInfoModal"');
    const modal = html.slice(start, html.indexOf('lead-loss-report-entry', start));
    const lines = modal.match(/<li>(?!<span class="lead-stage-dot)/g) || [];
    assert.ok(lines.length > 0 && lines.length <= 5, `${lines.length} lines`);
    assert.doesNotMatch(modal, /<code>|pipeline_stage|status=|Sales Funnel|Kanban|канбан/i);
    assert.doesNotMatch(modal, EMOJI);
    assert.match(html, /<title>Event Genix \| Ліди<\/title>/);
    // Leftovers seen on live 0.85.102: no «Технічно:» tails and no stored keys in help or stage hints.
    for (const file of ['leads.html', 'js/leads-page.js']) {
        assert.doesNotMatch(read(file), /Технічно|pipeline_stage=|status=lost|Ставить лід назад/, file);
    }
});

function leadsHarness(t) {
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', error => {
        if (!error.message.includes('Not implemented')) throw error;
    });
    const dom = new JSDOM(read('leads.html'), {
        runScripts: 'outside-only', pretendToBeVisual: true,
        url: 'https://crm.example/sales-funnel', virtualConsole
    });
    t.after(() => dom.window.close());
    const { window } = dom;
    window.HTMLElement.prototype.scrollIntoView = function () {};
    window.canAccess = () => true;
    const addEventListener = window.document.addEventListener.bind(window.document);
    window.document.addEventListener = (event, listener, opts) => {
        if (event !== 'DOMContentLoaded') addEventListener(event, listener, opts);
    };
    const context = dom.getInternalVMContext();
    vm.runInContext(read('js/lead-dictionary.js'), context, { filename: 'js/lead-dictionary.js' });
    vm.runInContext(read('js/leads-page.js'), context, { filename: 'js/leads-page.js' });
    window.document.addEventListener = addEventListener;
    vm.runInContext(`
        window.__s10 = {
            setLeads(rows) { leadsData = rows; },
            renderTable, renderKanbanCard, renderLeadWorkspaceContent, leadSourceLabel, leadPipelineStageLabel,
            showTypeMenu, leadFilterSummary: () => getLeadFilterSummary(),
            setStageFilter(value) { currentPipelineStage = value; currentFilter = 'lost'; }
        };
    `, context);
    return { window, document: window.document, app: window.__s10 };
}

function visibleStrings(root) {
    const strings = [root.textContent];
    for (const element of root.querySelectorAll('*')) {
        for (const name of ['title', 'aria-label', 'placeholder', 'data-tooltip']) {
            if (element.hasAttribute(name)) strings.push(element.getAttribute(name));
        }
    }
    return strings;
}

function assertNoTechnicalText(strings, stored) {
    for (const text of strings) {
        assert.equal(LeadDictionary.isTechnicalLabel(text), false, `technical text: ${text}`);
        for (const key of stored) {
            assert.ok(!new RegExp(`(^|[^\\w-])${key}([^\\w-]|$)`).test(text), `stored key «${key}» leaked: ${text}`);
        }
    }
}

const STORED_KEYS = ['info_sent', 'deposit_received', 'low_quality', 'contacted', 'maysternya_bot', 'walk-in', 'bnderoga', 'weird_source'];

test('rendered table rows show dictionary names for every stage, type and source', t => {
    const h = leadsHarness(t);
    const rows = LeadDictionary.STAGES.map((stage, index) => ({
        id: index + 1,
        client_name: `Тестовий клієнт ${index + 1}`,
        phone: '+380000000000',
        pipeline_stage: stage.key,
        status: 'new',
        lead_type: LeadDictionary.LEAD_TYPES[index % LeadDictionary.LEAD_TYPES.length].key,
        source_channel: ['info_sent', 'walk-in', 'bnderoga', 'maysternya_bot', 'weird_source', 'phone'][index % 6],
        created_at: '2099-01-01T10:00:00Z'
    }));
    h.app.setLeads(rows);
    h.app.renderTable();
    const tbody = h.document.getElementById('leadsTableBody');
    const text = tbody.textContent;
    for (const stage of LeadDictionary.STAGES) assert.ok(text.includes(stage.label), stage.label);
    for (const type of LeadDictionary.LEAD_TYPES) assert.ok(text.includes(type.label), type.label);
    assert.ok(text.includes('Прийшли особисто') && text.includes('Бендерога') && text.includes('Бот Майстерні'));
    assert.ok(text.includes('Забронювати'));
    for (const cell of tbody.querySelectorAll('.lead-col-source, .lead-col-type, .lead-col-stage')) {
        assert.doesNotMatch(cell.textContent, EMOJI);
    }
    const dots = [...tbody.querySelectorAll('.lead-stage-dot')];
    assert.equal(dots.length, rows.length);
    for (const dot of dots) {
        assert.match(dot.className, /lead-stage-dot--(new|contacted|info|deal|deposit|waiting|completed|closed|lost)$/);
        assert.equal(dot.getAttribute('style'), null);
    }
    assertNoTechnicalText(visibleStrings(tbody), STORED_KEYS);

    const card = h.document.createElement('div');
    card.innerHTML = h.app.renderKanbanCard({ ...rows[4], lead_type: 'low_quality' });
    assert.ok(card.textContent.includes('Неякісний'));
    assert.doesNotMatch(card.querySelector('.lead-type-select')?.textContent || '', EMOJI);
    assertNoTechnicalText(visibleStrings(card), STORED_KEYS);

    h.app.setStageFilter('info_sent');
    const summary = h.app.leadFilterSummary();
    assert.deepEqual(summary.find(item => item.label === 'Етап')?.value, 'Надання інфо');
    assert.deepEqual(summary.find(item => item.label === 'Статус')?.value, 'Провалено');
    assert.equal(h.app.leadPipelineStageLabel('negotiation_v2'), 'Інший етап');
});

test('the lead type menu and workspace badges use the dictionary without emoji', t => {
    const h = leadsHarness(t);
    h.app.setLeads([{ id: 7, client_name: 'Тестовий клієнт', pipeline_stage: 'deal', lead_type: 'quality' }]);
    const trigger = h.document.createElement('button');
    h.document.body.appendChild(trigger);
    h.app.showTypeMenu(7, { stopPropagation() {}, target: trigger });
    const menu = h.document.querySelector('.type-menu-popup');
    assert.deepEqual([...menu.querySelectorAll('button')].map(button => button.textContent), LeadDictionary.LEAD_TYPES.map(type => type.label));

    h.app.renderLeadWorkspaceContent({
        lead: { id: 7, clientName: 'Тестовий клієнт', pipelineStage: 'deposit_received', status: 'booked', leadType: 'informational', businessContext: 'event_genix' },
        canonical: { stage: 'deposit_received' },
        customer: null, tasks: [], bookings: [], interactions: [], conversations: [],
        conversationContext: { confirmedLinks: [], suggestions: [], resolution: { action: 'empty' } }
    });
    const badges = h.document.querySelector('.workspace-badge-row');
    assert.ok(badges.querySelector('.workspace-badge.stage .lead-stage-dot--deposit'));
    assert.ok(badges.textContent.includes('Завдаток') && badges.textContent.includes('Інформаційний'));
    assert.doesNotMatch(badges.textContent, EMOJI);
    const stageSelect = h.document.querySelector('.workspace-stage-control select');
    if (stageSelect) {
        assert.deepEqual([...stageSelect.options].map(option => option.textContent), LeadDictionary.STAGES.map(stage => stage.label));
    }
    assertNoTechnicalText(visibleStrings(h.document.getElementById('leadWorkspaceBody')), ['info_sent', 'deposit_received', 'informational']);
});

test('customers show the lead stage name from the dictionary', () => {
    const code = read('js/customers-page.js');
    const start = code.indexOf('// Badge classes per stage');
    const end = code.indexOf('function customerInitials(');
    assert.ok(start > 0 && end > start);
    const context = { window: { LeadDictionary } };
    vm.createContext(context);
    vm.runInContext(`${code.slice(code.indexOf('function customerLeadDictionary('), code.indexOf('function getCustomerSourceLabel('))}${code.slice(start, end)}\nthis.meta = customerPipelineStageMeta;`, context);
    for (const stage of LeadDictionary.STAGES) {
        assert.equal(context.meta({ leadPipelineStage: stage.key }).label, stage.label);
    }
    assert.deepEqual({ ...context.meta({ leadPipelineStage: 'negotiation_v2' }) }, { label: 'Інший етап', cls: 'unknown', key: 'negotiation_v2' });
});

test('the dashboard funnel names stages from the dictionary and never shows a raw key', () => {
    const code = read('js/dashboard-widgets/signals.js');
    const start = code.indexOf('    const FUNNEL_STAGE_LABELS = Object.freeze({');
    const fnStart = code.indexOf('    function funnelStageLabel(');
    const fnEnd = code.indexOf('\n    }\n', fnStart) + 7;
    const context = { window: { LeadDictionary }, global: { LeadDictionary } };
    vm.createContext(context);
    vm.runInContext(`${code.slice(start, code.indexOf('});', start) + 3)}\n${code.slice(fnStart, fnEnd)}\nthis.label = funnelStageLabel;`, context);
    assert.equal(context.label({ stage: 'deposit_received' }), 'Завдаток');
    assert.equal(context.label({ stage: 'booked' }), 'Заброньовано');
    assert.equal(context.label({ label: 'info_sent' }), 'Надання інфо');
    assert.equal(context.label({ stage: 'negotiation_v2', label: 'negotiation_v2' }), 'Етап');

    const workQueue = read('services/workQueue.js');
    assert.match(workQueue, /require\('\.\.\/js\/lead-dictionary'\)/);
    assert.match(workQueue, /\.\.\.LeadDictionary\.STAGE_LABELS/);
});

test('customers name catalog source keys (site, phone, walk-in, booking, landing, universal) in Ukrainian', () => {
    const code = read('js/customers-page.js');
    const part = (from, to) => {
        const a = code.indexOf(from);
        const b = code.indexOf(to, a);
        assert.ok(a >= 0 && b > a, from);
        return code.slice(a, b);
    };
    const context = { window: { LeadDictionary } };
    vm.createContext(context);
    vm.runInContext([
        part('const SOURCE_LABELS = {', 'let customersRequestController'),
        part('const SOURCE_BY_ALIAS = ', 'function getCustomerSourceBadgeKey('),
        'this.label = getCustomerSourceLabel;'
    ].join('\n'), context);
    for (const key of ['site', 'phone', 'walk-in', 'booking', 'landing', 'universal', 'bnderoga']) {
        assert.equal(context.label(key), LeadDictionary.sourceLabel(key), key);
        assert.equal(LeadDictionary.isTechnicalLabel(context.label(key)), false, key);
    }
    assert.equal(context.label('something_else'), 'Інше');
});
