const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, '..', 'omni.html'), 'utf8');

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

function conversation(id, channel = 'telegram') {
    return { id, channel, customerName: 'Customer ' + id, externalId: 'external-' + id, meta: {}, sendCapable: true };
}

function message(id, conversationId = 1) {
    return { id, conversationId, content: 'Message ' + id, direction: 'inbound', createdAt: new Date(Date.UTC(2026, 0, 1, 0, id)).toISOString() };
}

function harness(t, records = [conversation(1), conversation(2)]) {
    const dom = new JSDOM(html, { url: 'https://crm.example/omni', runScripts: 'outside-only', pretendToBeVisual: true });
    t.after(() => dom.window.close());
    const { window } = dom;
    let context = 'event_genix';
    window.CrmBusinessContext = { current: () => context };
    window.apiVerifyToken = () => new Promise(() => {});
    const script = Array.from(window.document.scripts).find(node => node.textContent.includes('OmniClaw Page —')).textContent;
    const exports = `window.__omniTest = {
        loadConversations, loadMessages, loadOmniAccounts, loadCaseContext, reloadOmniForBusinessContext,
        selectConversation, selectConversationFromQuery, sendMessage, closeConversation, clearConversationSelection, renderMessages,
        runAccountAction, setOmniMode, refreshOmniWorkspace, analyzeLeadAssistant,
        openLeadAssistantPanel, createLeadFromDraft, fillLeadDraftFromAi,
        accountNeedsAttention, renderOmniAccountsAlarm, setSendFeedback,
        canSendConversation,
        updateConversationField, syncConversationControls,
        request: api,
        setApi(fn) { api = fn; },
        setRecords(value) { conversations = value; conversationTotal = value.length; renderConversations(); },
        setQueryConversation(value) { selectedConversationQueryId = value; conversationQueryApplied = false; },
        state() { return { currentConvId, conversations, conversationTotal, messageHistory, messageTotal,
            accounts: omniAccounts, analysis: leadAssistantState.analysis, leadMode: leadAssistantState.mode,
            leadDrafts: Array.from(leadDrafts.entries()), selectedDraftKey, messagesLoading }; }
    };`;
    const end = script.lastIndexOf('})();');
    vm.runInContext(script.slice(0, end) + exports + script.slice(end), dom.getInternalVMContext());
    const app = window.__omniTest;
    const defaultApi = async requestPath => {
        if (requestPath.startsWith('/conversations?')) return { success: true, data: { conversations: records, total: records.length } };
        if (requestPath.includes('/messages?')) return { success: true, data: { messages: [], total: 0 } };
        if (requestPath.endsWith('/context')) return { success: true, data: null };
        if (requestPath === '/accounts') return { success: true, accounts: [] };
        return { success: true, data: {} };
    };
    app.setApi(defaultApi);
    app.setRecords(records);
    return {
        app, window, document: window.document, defaultApi,
        setContext(value) { context = value; },
        async flush() { await new Promise(resolve => setImmediate(resolve)); }
    };
}

test('an inbound failure requires attention even when sending still works', t => {
    const h = harness(t);
    assert.equal(h.app.accountNeedsAttention({ channel: 'telegram', connected: true, sendCapable: true, receiveCapable: false }), true);
    assert.equal(h.app.accountNeedsAttention({ channel: 'sms', connected: true, sendCapable: true, receiveCapable: false }), false);
});

for (const channel of ['facebook', 'instagram']) {
    test(`${channel} immediate send feedback removes legacy copy but preserves real failures`, async t => {
        const h = harness(t, [conversation(1, channel)]);
        h.app.selectConversation(1); await h.flush();
        h.app.setSendFeedback({ channel, status: 'provider_attempted', providerAccepted: true,
            message: 'Фінальна доставка у v1 не підтверджується.' });
        const feedback = h.document.querySelector('.omni-send-truth');
        assert.equal(feedback.textContent, 'Надіслано');
        assert.equal(feedback.classList.contains('warning'), false);
        h.app.setSendFeedback({ channel, status: 'provider_failed_immediate', error: 'Permission denied' });
        assert.match(feedback.textContent, /Не надіслано.*Permission denied/);
        assert.equal(feedback.classList.contains('error'), true);
    });

    test(`${channel} renders evidence-based compact statuses and ignores legacy success copy`, async t => {
        const h = harness(t, [conversation(1, channel)]);
        h.app.selectConversation(1); await h.flush();
        const legacy = { status: 'provider_attempted', message: 'Фінальна доставка у v1 не підтверджується.' };
        for (const [deliveryStatus, label] of Object.entries({ saved: 'Надсилається', accepted: 'Надіслано',
            delivered: 'Доставлено', read: 'Прочитано', failed: 'Не надіслано', later_failed: 'Не доставлено',
            attempted: 'Статус невідомий', unknown: 'Статус невідомий' })) {
            h.app.renderMessages([{ ...message(1), direction: 'outbound', deliveryStatus,
                meta: JSON.stringify({ sendTruth: legacy }), deliveryError: deliveryStatus === 'failed' ? 'Permission denied <script>' : null }]);
            const bubble = h.document.querySelector('.omni-msg.outbound');
            assert.equal(bubble.querySelector('.omni-msg-footer .omni-status-label')?.textContent, label, deliveryStatus);
            assert.ok(bubble.querySelector('.omni-msg-footer .omni-msg-time'));
            assert.doesNotMatch(bubble.textContent, /у v1/);
            if (deliveryStatus === 'accepted') {
                const hint = bubble.querySelector('details');
                assert.equal(hint.open, false);
                assert.match(hint.textContent, /Meta прийняла повідомлення. Підтвердження доставки ще немає/);
                assert.equal(bubble.querySelector('.omni-send-error'), null);
            }
            if (deliveryStatus === 'failed') {
                assert.match(bubble.querySelector('.omni-send-error').textContent, /Permission denied <script>/);
                assert.equal(bubble.querySelector('script'), null);
            }
        }
    });

    test(`${channel} refreshes receipt status from the server and preserves a draft`, async t => {
        const h = harness(t, [conversation(1, channel)]);
        let status = 'accepted';
        h.app.setApi(requestPath => requestPath.includes('/messages?')
            ? Promise.resolve({ success: true, data: { messages: [{ ...message(1), direction: 'outbound', deliveryStatus: status,
                meta: { sendTruth: { status: 'provider_attempted', message: 'Old success text' } } }], total: 1 } })
            : h.defaultApi(requestPath));
        h.app.selectConversation(1); await h.flush();
        h.document.getElementById('omniInput').value = 'Unsent draft';
        for (const [next, label] of [['accepted', 'Надіслано'], ['delivered', 'Доставлено'], ['read', 'Прочитано']]) {
            status = next;
            await h.app.refreshOmniWorkspace();
            assert.equal(h.document.querySelector('.omni-status-label').textContent, label);
            assert.equal(h.document.getElementById('omniInput').value, 'Unsent draft');
        }
    });
}

test('Meta timeout and persistence failures remain visible without claiming delivery', async t => {
    const h = harness(t, [conversation(1, 'facebook')]);
    h.app.selectConversation(1); await h.flush();
    const warning = 'CRM не змогла зберегти статус. Не надсилайте повторно.';
    h.app.renderMessages([
        { ...message(1), direction: 'outbound', sendTruth: { status: 'provider_unknown', error: 'Timeout' } },
        { ...message(2), direction: 'outbound', deliveryStatus: 'attempted', sendTruth: {
            status: 'provider_attempted', providerAccepted: true, persistencePending: true, message: warning } },
        { ...message(3), direction: 'outbound' }
    ]);
    const bubbles = h.document.querySelectorAll('.omni-msg.outbound');
    assert.equal(bubbles[0].querySelector('.omni-status-label').textContent, 'Статус невідомий');
    assert.match(bubbles[0].textContent, /Timeout/);
    assert.match(bubbles[1].querySelector('.omni-send-error').textContent, /Не надсилайте повторно/);
    assert.equal(bubbles[2].querySelector('.omni-status-label').textContent, 'Статус невідомий');
    assert.equal(h.document.querySelector('[data-delivery-reconcile]') !== null, true);
    h.app.renderMessages([{ ...message(4), direction: 'outbound', deliveryStatus: 'failed',
        meta: { sendTruth: { status: 'provider_failed_immediate', error: 'Legacy error reason' } } }]);
    assert.match(h.document.querySelector('.omni-send-error').textContent, /Legacy error reason/);
});

test('non-Meta channels keep their existing send explanations', async t => {
    const h = harness(t);
    h.app.selectConversation(1); await h.flush();
    h.app.renderMessages([{ ...message(1), direction: 'outbound', deliveryStatus: 'accepted',
        sendTruth: { status: 'provider_attempted', message: 'Provider-specific explanation' } }]);
    assert.equal(h.document.querySelector('.omni-send-state').textContent, 'Provider-specific explanation');
    assert.equal(h.document.querySelector('.omni-msg-footer'), null);
});

test('live account status overrides a stale conversation send snapshot', async t => {
    const staleConversation = { ...conversation(1, 'whatsapp'), sendCapable: false };
    const h = harness(t, [staleConversation]);
    h.app.setApi(requestPath => requestPath === '/accounts'
        ? Promise.resolve({ success: true, accounts: [{ channel: 'whatsapp', connected: true, sendCapable: true, receiveCapable: true }] })
        : h.defaultApi(requestPath));

    await h.app.loadOmniAccounts();

    assert.equal(h.app.canSendConversation(staleConversation), true);
});

test('live account status still blocks sending when the connector is unavailable', async t => {
    const staleConversation = { ...conversation(1, 'whatsapp'), sendCapable: true };
    const h = harness(t, [staleConversation]);
    h.app.setApi(requestPath => requestPath === '/accounts'
        ? Promise.resolve({ success: true, accounts: [{ channel: 'whatsapp', connected: true, sendCapable: false, receiveCapable: true }] })
        : h.defaultApi(requestPath));

    await h.app.loadOmniAccounts();

    assert.equal(h.app.canSendConversation(staleConversation), false);
});

test('search typing rejects an older response immediately and clear keeps the channel filter', async t => {
    const h = harness(t);
    const pending = deferred();
    const requests = [];
    h.app.setApi(async requestPath => { requests.push(requestPath); return pending.promise; });
    const previous = h.app.loadConversations();
    const search = h.document.getElementById('omniSearch');
    search.value = 'New query';
    search.dispatchEvent(new h.window.Event('input'));
    pending.resolve({ success: true, data: { conversations: [conversation(99)], total: 1 } });
    await previous;
    assert.notEqual(h.app.state().conversations[0]?.id, 99);
    h.app.setApi(h.defaultApi);
    const channel = h.document.getElementById('omniChannelSelect');
    channel.value = 'telegram'; channel.dispatchEvent(new h.window.Event('change'));
    await h.flush();
    h.app.setApi(async requestPath => { requests.push(requestPath); return h.defaultApi(requestPath); });
    h.document.getElementById('omniClearSearch').click();
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(search.value, '');
    assert.equal(h.document.getElementById('omniClearSearch').hidden, true);
    assert.ok(requests.at(-1).includes('channel=telegram'));
    assert.ok(!requests.at(-1).includes('search='));
});

test('a direct conversation link opens its exact record despite the active list filters', async t => {
    const h = harness(t, [conversation(1, 'telegram')]);
    const linked = { ...conversation(77, 'instagram'), customerName: 'НВ' };
    const requests = [];
    h.app.setQueryConversation(77);
    h.app.setApi(async requestPath => {
        requests.push(requestPath);
        if (requestPath.startsWith('/conversations?')) return { success: true, data: { conversations: [conversation(1)], total: 1 } };
        if (requestPath === '/conversations/77/context') return { success: true, data: { conversation: linked, confirmed: { leads: [] } } };
        return h.defaultApi(requestPath);
    });

    await h.app.loadConversations();

    assert.equal(h.app.state().currentConvId, 77);
    assert.equal(h.document.getElementById('omniChatName').textContent, 'НВ');
    assert.ok(requests.includes('/conversations/77/context'));
    assert.ok(h.app.state().conversations.some(item => item.id === 77));
});

function linkHarness(t, answer) {
    const h = harness(t, [conversation(1)]);
    h.app.setQueryConversation(77);
    h.app.setApi(requestPath => requestPath === '/conversations/77/context' ? answer() : h.defaultApi(requestPath));
    return h;
}

test('a direct link that fails to load says so and opens after a retry', async t => {
    let answer = { success: false, error: 'Помилка мережі' };
    const h = linkHarness(t, async () => answer);
    await h.app.loadConversations();

    const list = h.document.getElementById('omniConvList');
    assert.match(list.textContent, /Не вдалося відкрити розмову за посиланням: Помилка мережі/);
    assert.doesNotMatch(list.textContent, /не знайдено/);
    assert.ok(list.querySelector('.omni-conv-item[data-id="1"]'), 'the list stays usable');

    list.querySelector('[data-omni-conversation-link-retry]').click();
    assert.equal(list.querySelector('[data-omni-conversation-link-retry]').disabled, true);
    await h.flush();
    assert.equal(list.querySelector('[data-omni-conversation-link-retry]').disabled, false, 'a second failure can be retried again');

    answer = { success: true, data: { conversation: conversation(77) } };
    list.querySelector('[data-omni-conversation-link-retry]').click();
    await h.flush();
    assert.equal(h.app.state().currentConvId, 77);
    assert.equal(list.querySelector('[data-omni-conversation-link-retry]'), null);
});

test('a failed direct link recovers on the next refresh but never replaces a manual choice', async t => {
    let answer = { success: false, error: 'Помилка сервера: 500', httpStatus: 500 };
    const h = linkHarness(t, async () => answer);
    await h.app.loadConversations();
    answer = { success: true, data: { conversation: conversation(77) } };
    await h.app.loadConversations();
    assert.equal(h.app.state().currentConvId, 77);

    const pending = deferred();
    const other = linkHarness(t, () => pending.promise);
    const loading = other.app.loadConversations(); await other.flush();
    other.app.selectConversation(1);
    pending.resolve(answer); await loading;
    assert.equal(other.app.state().currentConvId, 1);
});

test('a direct link to a missing conversation says it is missing and offers no retry', async t => {
    let requests = 0;
    const h = linkHarness(t, async () => { requests += 1; return { success: false, error: 'Розмову не знайдено', httpStatus: 404 }; });
    await h.app.loadConversations(); await h.app.loadConversations();
    const list = h.document.getElementById('omniConvList');
    assert.match(list.textContent, /Розмову за посиланням не знайдено/);
    assert.equal(list.querySelector('[data-omni-conversation-link-retry]'), null);
    assert.equal(requests, 1);
    h.app.selectConversation(1);
    await h.app.loadConversations();
    assert.doesNotMatch(list.textContent, /не знайдено/);
});

test('Omni exposes every confirmed lead as an explicit selectable CRM context', async t => {
    const h = harness(t);
    h.app.selectConversation(1);
    h.app.setApi(async requestPath => {
        if (requestPath === '/conversations/1/context') {
            return {
                success: true,
                data: {
                    conversation: conversation(1, 'instagram'),
                    confirmed: {
                        leads: [
                            { lead: { id: 137, clientName: 'НВ' }, link: { isPrimary: true, isOrigin: true } },
                            { lead: { id: 138, clientName: 'Повторне звернення' }, link: { isPrimary: false, isOrigin: false } }
                        ]
                    },
                    exact: { lead: { id: 137, clientName: 'НВ' } },
                    suggestions: {}, links: {}, suggestedLinks: {}, relatedBookings: []
                }
            };
        }
        return h.defaultApi(requestPath);
    });

    await h.app.loadCaseContext(1);

    const context = h.document.getElementById('omniCaseContext');
    assert.match(context.textContent, /Підтверджені звернення: 2/);
    assert.match(context.textContent, /НВ/);
    assert.match(context.textContent, /Повторне звернення/);
    assert.equal(context.querySelectorAll('.omni-case-confirmed-lead a').length, 2);
});

test('IME confirmation and Shift+Enter do not send a draft', async t => {
    const h = harness(t);
    h.app.selectConversation(1);
    await h.flush();
    let sends = 0;
    h.app.setApi(async requestPath => { if (requestPath.endsWith('/send')) sends++; return h.defaultApi(requestPath); });
    const input = h.document.getElementById('omniInput');
    input.value = 'Draft being composed';
    input.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
    input.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    await h.flush();
    assert.equal(sends, 0);
    assert.equal(input.value, 'Draft being composed');
});

test('manager refresh updates open status and assignee without replacing a draft', async t => {
    let record = { ...conversation(1), status: 'open', assignedTo: 'first' };
    const h = harness(t, [record]);
    h.app.setApi(async requestPath => requestPath === '/operators'
        ? { success: true, data: [{ username: 'first', label: 'First' }, { username: 'second', label: 'Second' }] }
        : requestPath.startsWith('/conversations?') ? { success: true, data: { conversations: [record], total: 1 } }
        : h.defaultApi(requestPath));
    h.app.selectConversation(1); await h.flush();
    h.document.getElementById('omniInput').value = 'Preserve draft';
    record = { ...record, status: 'closed', assignedTo: 'second' };
    await h.app.loadConversations();
    assert.equal(h.document.getElementById('omniConversationStatus').value, 'closed');
    assert.equal(h.document.getElementById('omniAssignee').value, 'second');
    assert.equal(h.document.getElementById('omniInput').value, 'Preserve draft');
});

test('a focused manager control retains its original expectation and a conflict shows the current record', async t => {
    let record = { ...conversation(1), status: 'open' }; let patch;
    const h = harness(t, [record]);
    h.app.setApi(async (requestPath, options) => {
        if (options?.method === 'PATCH') {
            patch = JSON.parse(options.body);
            return { success: false, code: 'OMNI_CONVERSATION_CONFLICT', error: 'Changed by another manager', data: record };
        }
        if (requestPath.startsWith('/conversations?')) return { success: true, data: { conversations: [record], total: 1 } };
        return h.defaultApi(requestPath);
    });
    h.app.selectConversation(1); await h.flush();
    const control = h.document.getElementById('omniConversationStatus');
    control.focus();
    record = { ...record, status: 'closed' }; await h.app.loadConversations();
    assert.equal(control.value, 'open');
    control.value = 'pending'; await h.app.updateConversationField(control, 'status');
    assert.equal(patch.expected.status, 'open');
    assert.equal(control.value, 'closed');
    assert.match(h.document.querySelector('.omni-send-truth').textContent, /Changed by another manager/);
});

test('forbidden requests preserve the authenticated session', async t => {
    const h = harness(t);
    h.window.localStorage.setItem('pzp_token', 'fixture-session');
    h.window.fetch = async () => ({ status: 403, ok: false, json: async () => ({ success: false, error: 'Forbidden' }) });
    assert.equal((await h.app.request('/accounts')).success, false);
    assert.equal(h.window.localStorage.getItem('pzp_token'), 'fixture-session');
    assert.equal(h.window.location.pathname, '/omni');
});

test('unknown delivery can be reconciled without invoking send and manual notes are escaped', async t => {
    const h = harness(t); const writes = [];
    h.app.selectConversation(1); await h.flush();
    h.app.setApi(async (requestPath, options) => {
        if (options?.method === 'POST') { writes.push(requestPath); return { success: true, data: { nextAction: 'Still unknown' } }; }
        return h.defaultApi(requestPath);
    });
    h.app.renderMessages([{ ...message(1), direction: 'outbound', deliveryStatus: 'unknown',
        meta: { manualVerification: { outcome: 'unresolved', note: '<img src=x onerror=alert(1)>', by: 'Manager' } } }]);
    assert.equal(h.document.querySelector('.omni-delivery-review img'), null);
    h.document.querySelector('[data-delivery-reconcile]').click(); await h.flush();
    assert.deepEqual(writes, ['/messages/1/reconcile']);
    assert.match(h.document.querySelector('.omni-send-truth').textContent, /Still unknown/);
});

test('Meta comments require an explicit public or private target and retain the clicked mode', async t => {
    const h = harness(t, [{ ...conversation(1, 'facebook'), externalId: 'comment:123' }]);
    h.app.selectConversation(1); await h.flush();
    h.app.renderMessages([{ ...message(12), meta: { eventType: 'comment', commentId: '123', postUrl: 'https://www.facebook.com/12_34' } }]);
    assert.equal(h.document.querySelector('#omniSendBtn').disabled, true);
    assert.equal(h.document.querySelector('#omniChooseFile').disabled, true);
    let sent;
    h.app.setApi(async (path, options) => {
        if (path.endsWith('/send')) { sent = JSON.parse(options.body); return { success: true, data: {} }; }
        return h.defaultApi(path);
    });
    h.document.querySelector('[data-comment-reply="public_comment"]').click();
    assert.match(h.document.querySelector('#omniReplyTarget').textContent, /публічною/);
    h.document.querySelector('#omniInput').value = 'Explicit public fixture'; await h.app.sendMessage();
    assert.equal(sent.reply_mode, 'public_comment'); assert.equal(sent.reply_to_message_id, 12);
});

test('normally accepted Telegram messages do not repeat an unavailable delivery-check action', async t => {
    const h = harness(t); h.app.selectConversation(1); await h.flush();
    h.app.renderMessages([{ ...message(1), direction: 'outbound', deliveryStatus: 'accepted' }]);
    assert.equal(h.document.querySelector('[data-delivery-reconcile]'), null);
});

test('send hashing preserves the clicked recipient, business and reply expectation across navigation', async t => {
    const h = harness(t); const hash = deferred(); const sent = [];
    Object.defineProperty(h.window.crypto, 'subtle', { value: { digest: () => hash.promise } });
    h.window.TextEncoder = TextEncoder;
    h.app.setApi(async (path, options) => { if (path.endsWith('/send')) { sent.push({ path, options }); return { success: true, data: {} }; } return h.defaultApi(path); });
    h.app.selectConversation(1); await h.flush();
    h.document.getElementById('omniInput').value = 'First business';
    h.document.getElementById('omniReplyExpected').checked = true;
    const pending = h.app.sendMessage();
    h.setContext('dar'); h.app.selectConversation(2);
    h.document.getElementById('omniReplyExpected').checked = false;
    hash.resolve(new Uint8Array(32).buffer); await pending;
    assert.equal(sent[0].path, '/conversations/1/send');
    assert.equal(sent[0].options.requestBusinessContext, 'event_genix');
    assert.equal(JSON.parse(sent[0].options.body).reply_expected, true);
});

test('send retries retain the request identifier until acknowledged', async t => {
    const h = harness(t); const sent = [];
    h.app.setApi(async (path, options) => {
        if (path.endsWith('/send')) { sent.push(JSON.parse(options.body)); return { success: sent.length > 1, data: {} }; }
        return h.defaultApi(path);
    });
    h.app.selectConversation(1); await h.flush();
    h.document.getElementById('omniInput').value = 'Retry fixture';
    await h.app.sendMessage(); await h.app.sendMessage();
    assert.match(sent[0].client_request_id, /^[a-f0-9]{40}$/);
    assert.equal(sent[0].client_request_id, sent[1].client_request_id);
});

test('attachments are accessible without exposing Telegram credentials or unsafe URLs', async t => {
    const h = harness(t); h.app.selectConversation(1); await h.flush();
    h.app.renderMessages([{ ...message(1), mediaUrl: 'telegram-file-id', contentType: 'image' }]);
    assert.ok(h.document.querySelector('[data-omni-attachment="1"]'));
    h.app.setRecords([conversation(2, 'facebook')]); h.app.selectConversation(2); await h.flush();
    h.app.renderMessages([{ ...message(2), meta: { attachments: [{ url: 'https://cdn.example/a.jpg' }, { url: 'javascript:alert(1)' }, { url: 'https://cdn.example/b.jpg' }] } }]);
    assert.equal(h.document.querySelectorAll('#omniMessages a').length, 2);
    assert.equal(h.document.querySelector('#omniMessages a').rel, 'noopener noreferrer');
});

test('status filter participates in requests and reset restores the full list', async t => {
    const h = harness(t); const calls = [];
    h.app.setApi(async path => { calls.push(path); return h.defaultApi(path); });
    const filter = h.document.getElementById('omniStatusSelect'); filter.value = 'closed'; filter.dispatchEvent(new h.window.Event('change'));
    await h.flush(); assert.ok(calls.some(path => path.includes('status=closed')));
    const closed = { ...conversation(1), status: 'closed' }; h.app.setRecords([closed]); h.app.selectConversation(1);
    assert.equal(h.document.getElementById('omniCloseConv').textContent, 'Відкрити діалог');
});

test('conversation avatars use safe URLs and fall back to initials on load failure', t => {
    const h = harness(t, [{ ...conversation(1), meta: { avatarUrl: 'https://cdn.example/avatar.jpg' } }]);
    const avatar = h.document.querySelector('.omni-conv-avatar');
    const image = avatar.querySelector('[data-omni-avatar-image]');
    assert.ok(image);
    image.dispatchEvent(new h.window.Event('error'));
    assert.equal(avatar.textContent, 'CU');
    h.app.setRecords([{ ...conversation(1), meta: { avatarUrl: 'javascript:alert(1)' } }]);
    assert.equal(h.document.querySelector('[data-omni-avatar-image]'), null);
});

test('mine view delegates ownership filtering to the server', async t => {
    const h = harness(t); const calls = [];
    h.app.setApi(async path => { calls.push(path); return h.defaultApi(path); });
    h.document.querySelector('[data-omni-view-filter="mine"]').click();
    await h.flush();
    assert.ok(calls.some(path => path.includes('mine=true')));
});

test('opening visible history clears only the acknowledged unread boundary', async t => {
    const h = harness(t, [{ ...conversation(1), unreadCount: 3 }]); const calls = [];
    h.app.setApi(async (path, options) => {
        if (path.includes('/messages?')) return { success: true, data: { messages: [message(2), message(3)], total: 3 } };
        if (path.endsWith('/read')) { calls.push(JSON.parse(options.body)); return { success: true, data: { unreadCount: 1 } }; }
        return h.defaultApi(path);
    });
    h.app.selectConversation(1); await h.flush();
    assert.deepEqual(calls, [{ through_message_id: 3 }]);
    assert.equal(h.app.state().conversations[0].unreadCount, 1);
});

test('rapid channel changes keep the latest filter response', async t => {
    const h = harness(t);
    const telegram = deferred();
    const all = deferred();
    h.app.setApi(requestPath => requestPath.includes('channel=telegram') ? telegram.promise : all.promise);
    const channel = h.document.getElementById('omniChannelSelect');
    channel.value = 'telegram'; channel.dispatchEvent(new h.window.Event('change'));
    channel.value = 'all'; channel.dispatchEvent(new h.window.Event('change'));
    all.resolve({ success: true, data: { conversations: [conversation(2, 'viber')], total: 1 } });
    await h.flush();
    telegram.resolve({ success: true, data: { conversations: [conversation(1)], total: 1 } });
    await h.flush();
    assert.equal(h.app.state().conversations[0].id, 2);
    assert.equal(h.document.getElementById('omniChannelSelect').value, 'all');
});

test('late history and context responses cannot replace a different selected chat', async t => {
    const h = harness(t);
    const firstHistory = deferred();
    const secondHistory = deferred();
    const firstContext = deferred();
    h.app.setApi(requestPath => {
        if (requestPath.startsWith('/conversations/1/messages')) return firstHistory.promise;
        if (requestPath.startsWith('/conversations/2/messages')) return secondHistory.promise;
        if (requestPath === '/conversations/1/context') return firstContext.promise;
        return h.defaultApi(requestPath);
    });
    h.app.selectConversation(1);
    h.app.selectConversation(2);
    secondHistory.resolve({ success: true, data: { messages: [message(20, 2)], total: 1 } });
    await h.flush();
    firstHistory.resolve({ success: true, data: { messages: [message(10)], total: 1 } });
    firstContext.resolve({ success: true, data: { confidence: 'exact', conversation: conversation(1) } });
    await h.flush();
    assert.equal(h.document.getElementById('omniChatName').textContent, 'Customer 2');
    assert.match(h.document.getElementById('omniMessages').textContent, /Message 20/);
    assert.doesNotMatch(h.document.getElementById('omniMessages').textContent, /Message 10/);
    assert.match(h.document.getElementById('omniCaseContext').textContent, /CRM-контекст недоступний/);
});

test('drafts and pending send completion stay with their original conversation', async t => {
    const h = harness(t);
    h.app.selectConversation(1);
    await h.flush();
    const input = h.document.getElementById('omniInput');
    input.value = 'First draft';
    h.app.selectConversation(2);
    assert.equal(input.value, '');
    input.value = 'Second draft';
    h.app.selectConversation(1);
    assert.equal(input.value, 'First draft');
    const send = deferred();
    let sentPath;
    h.app.setApi((requestPath, options) => {
        if (options?.method === 'POST') { sentPath = requestPath; return send.promise; }
        return h.defaultApi(requestPath);
    });
    const pending = h.app.sendMessage();
    h.app.selectConversation(2);
    assert.equal(input.value, 'Second draft');
    assert.equal(input.disabled, false);
    send.resolve({ success: true, sendTruth: { status: 'provider_attempted' } });
    await pending;
    assert.equal(sentPath, '/conversations/1/send');
    assert.equal(h.app.state().currentConvId, 2);
    assert.equal(input.value, 'Second draft');
    h.app.selectConversation(1);
    assert.equal(input.value, '');
});

test('failed close keeps the selected chat and draft with a visible error', async t => {
    const h = harness(t);
    h.app.selectConversation(1);
    await h.flush();
    h.document.getElementById('omniInput').value = 'Unsent draft';
    h.app.setApi(async () => ({ success: false, error: 'Server unavailable' }));
    await h.app.closeConversation();
    assert.equal(h.app.state().currentConvId, 1);
    assert.equal(h.document.getElementById('omniChatHeader').style.display, 'flex');
    assert.equal(h.document.getElementById('omniInput').value, 'Unsent draft');
    assert.match(h.document.getElementById('omniSendTruth').textContent, /Server unavailable/);
});

test('history begins with newest 100 and loads older records without duplication', async t => {
    const h = harness(t);
    const all = Array.from({ length: 105 }, (_, index) => message(index + 1));
    const requests = [];
    h.app.setApi(requestPath => {
        if (!requestPath.includes('/messages?')) return h.defaultApi(requestPath);
        const url = new URL(requestPath, 'https://crm.example');
        requests.push(url.searchParams);
        const end = all.length - Number(url.searchParams.get('offset'));
        return Promise.resolve({ success: true, data: { messages: all.slice(Math.max(0, end - 100), end), total: all.length } });
    });
    h.app.selectConversation(1);
    await h.flush();
    assert.equal(h.app.state().messageHistory[0].id, 6);
    assert.equal(h.app.state().messageHistory.at(-1).id, 105);
    assert.equal(requests[0].get('latest'), 'true');
    h.document.querySelector('[data-omni-history="older"]').click();
    await h.flush();
    assert.equal(requests[1].get('offset'), '100');
    assert.equal(h.app.state().messageHistory.length, 105);
    assert.equal(h.app.state().messageHistory[0].id, 1);
    assert.equal(h.document.querySelector('[data-omni-history="older"]'), null);
});

test('polling updates open history without scrolling away from an older message', async t => {
    const h = harness(t);
    let page = [message(1), message(2)];
    h.app.setApi(requestPath => requestPath.includes('/messages?')
        ? Promise.resolve({ success: true, data: { messages: page, total: page.length } })
        : h.defaultApi(requestPath));
    h.app.selectConversation(1);
    await h.flush();
    const messages = h.document.getElementById('omniMessages');
    Object.defineProperty(messages, 'scrollHeight', { configurable: true, get: () => h.app.state().messageHistory.length * 200 });
    Object.defineProperty(messages, 'clientHeight', { value: 100 });
    messages.scrollTop = 50;
    page = [message(1), message(2), message(3)];
    await h.app.refreshOmniWorkspace();
    assert.equal(h.app.state().messageHistory.at(-1).id, 3);
    assert.equal(messages.scrollTop, 50);
});

test('list pagination reaches conversations after the first 100', async t => {
    const records = Array.from({ length: 105 }, (_, index) => conversation(index + 1));
    const h = harness(t, records);
    h.app.setApi(requestPath => {
        if (!requestPath.startsWith('/conversations?')) return h.defaultApi(requestPath);
        const offset = Number(new URL(requestPath, 'https://crm.example').searchParams.get('offset'));
        return Promise.resolve({ success: true, data: { conversations: records.slice(offset, offset + 100), total: records.length } });
    });
    await h.app.loadConversations();
    assert.equal(h.app.state().conversations.length, 100);
    h.document.querySelector('[data-omni-conversations-more]').click();
    await h.flush();
    assert.equal(h.app.state().conversations.length, 105);
    assert.equal(h.document.querySelector('[data-omni-conversations-more]'), null);
});

test('channel checks report their result outside the hidden chat feedback', async t => {
    const h = harness(t);
    h.app.setOmniMode('channels');
    h.app.setApi(async () => ({ success: false, error: 'Provider unavailable' }));
    const button = h.document.createElement('button');
    await h.app.runAccountAction('viber', 'test', button);
    const feedback = h.document.getElementById('omniChannelActionFeedback');
    assert.equal(feedback.hidden, false);
    assert.equal(feedback.textContent, 'Provider unavailable');
    assert.equal(button.disabled, false);
});

test('refresh resets the contiguous page when new arrivals shift it, then more reaches every record', async t => {
    let records = Array.from({ length: 105 }, (_, index) => conversation(index + 1));
    const h = harness(t, records);
    h.app.setApi(requestPath => {
        if (!requestPath.startsWith('/conversations?')) return h.defaultApi(requestPath);
        const offset = Number(new URL(requestPath, 'https://crm.example').searchParams.get('offset'));
        return Promise.resolve({ success: true, data: { conversations: records.slice(offset, offset + 100), total: records.length } });
    });
    await h.app.loadConversations();
    await h.app.loadConversations({ append: true });
    records = [conversation(106), { ...records[0], customerName: 'Updated name' }].concat(records.slice(1));
    await h.app.loadConversations();
    assert.equal(h.app.state().conversations.length, 100);
    assert.equal(h.app.state().conversations[0].id, 106);
    assert.equal(h.app.state().conversations.find(conv => conv.id === 1).customerName, 'Updated name');
    h.document.querySelector('[data-omni-conversations-more]').click();
    await h.flush();
    assert.equal(h.app.state().conversations.length, 106);
    assert.ok(h.app.state().conversations.find(conv => conv.id === 100));
});

test('overlapping refresh ticks do not duplicate in-flight requests', async t => {
    const h = harness(t);
    const accounts = deferred();
    let accountRequests = 0;
    h.app.setApi(requestPath => {
        if (requestPath === '/accounts') { accountRequests++; return accounts.promise; }
        return h.defaultApi(requestPath);
    });
    const pending = h.app.refreshOmniWorkspace();
    await h.app.refreshOmniWorkspace();
    assert.equal(accountRequests, 1);
    accounts.resolve({ success: true, accounts: [] });
    await pending;
});

test('business switch rejects old accounts/history and separates drafts', async t => {
    const h = harness(t);
    h.app.selectConversation(1);
    await h.flush();
    h.document.getElementById('omniInput').value = 'Park draft';
    const staleAccounts = deferred();
    let first = true;
    h.app.setApi(requestPath => {
        if (requestPath === '/accounts' && first) { first = false; return staleAccounts.promise; }
        return h.defaultApi(requestPath);
    });
    const pending = h.app.loadOmniAccounts();
    h.setContext('dar');
    await h.app.reloadOmniForBusinessContext();
    staleAccounts.resolve({ success: true, accounts: [{ channel: 'telegram', accountName: 'Stale account' }] });
    await pending;
    assert.equal(h.app.state().accounts.length, 0);
    h.app.selectConversation(1);
    assert.equal(h.document.getElementById('omniInput').value, '');
});

test('filter excluding a selected chat clears it safely and preserves its draft', async t => {
    const h = harness(t);
    await h.app.loadConversations();
    h.app.selectConversation(1);
    h.document.getElementById('omniInput').value = 'Keep this draft';
    const requests = [];
    h.app.setApi(requestPath => {
        requests.push(requestPath);
        return requestPath.includes('channel=viber') || requestPath.includes('channel=whatsapp')
            ? Promise.resolve({ success: true, data: { conversations: [], total: 0 } })
            : h.defaultApi(requestPath);
    });
    const channel = h.document.getElementById('omniChannelSelect');
    assert.ok([...channel.options].some(option => option.value === 'whatsapp'));
    channel.value = 'whatsapp'; channel.dispatchEvent(new h.window.Event('change'));
    await h.flush();
    assert.ok(requests.some(requestPath => requestPath.includes('channel=whatsapp')));
    channel.value = 'viber'; channel.dispatchEvent(new h.window.Event('change'));
    await h.flush();
    assert.equal(h.app.state().currentConvId, null);
    assert.equal(h.document.getElementById('omniInputArea').style.display, 'none');
    channel.value = 'all'; channel.dispatchEvent(new h.window.Event('change'));
    await h.flush();
    h.app.selectConversation(1);
    assert.equal(h.document.getElementById('omniInput').value, 'Keep this draft');
});

test('keyboard selection and back restore an accessible list', async t => {
    const h = harness(t);
    h.document.querySelector('.omni-conv-item').dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    assert.equal(h.app.state().currentConvId, 1);
    assert.equal(h.document.getElementById('omniContainer').classList.contains('has-conversation'), true);
    h.document.getElementById('omniMobileBack').click();
    assert.equal(h.app.state().currentConvId, null);
    assert.equal(h.document.activeElement.dataset.id, '1');
    h.app.selectConversation(2);
    h.window.history.replaceState({}, '', '/omni');
    h.window.dispatchEvent(new h.window.PopStateEvent('popstate'));
    assert.equal(h.app.state().currentConvId, null);
});

test('stale AI analysis is discarded after switching conversations', async t => {
    const h = harness(t);
    const analysis = deferred();
    h.app.setApi(requestPath => requestPath.endsWith('/lead-assistant/analyze') ? analysis.promise : h.defaultApi(requestPath));
    h.app.selectConversation(1);
    const pending = h.app.analyzeLeadAssistant();
    h.app.selectConversation(2);
    analysis.resolve({ success: true, analysis: { summary: 'Wrong customer result' } });
    await pending;
    assert.equal(h.app.state().analysis, null);
});

test('manual lead draft opens without starting AI analysis', async t => {
    const h = harness(t);
    const requests = [];
    h.app.setApi((requestPath, options) => {
        requests.push({ requestPath, method: options?.method || 'GET' });
        return h.defaultApi(requestPath);
    });
    h.app.selectConversation(1);
    await h.flush();
    await h.app.openLeadAssistantPanel('draft');
    assert.equal(h.app.state().leadMode, 'draft');
    assert.equal(h.document.getElementById('omniLeadDraftClientName').value, 'Customer 1');
    assert.equal(h.document.getElementById('omniLeadAssistantSettingsPanel').hidden, true);
    assert.equal(requests.some(item => item.requestPath.endsWith('/lead-assistant/analyze')), false);
    assert.equal(requests.some(item => item.requestPath === '/lead-assistant/settings'), false);
    assert.equal(requests.some(item => item.requestPath.endsWith('/lead-assistant/create-lead')), false);
});

test('conversation header uses reviewed lead and assistant labels without legacy AI styling', async t => {
    const record = { ...conversation(1), meta: { ai_enabled: true } };
    const h = harness(t, [record]);
    h.app.selectConversation(1);
    await h.flush();
    const ai = h.document.getElementById('omniToggleAI');
    const close = h.document.getElementById('omniCloseConv');
    assert.equal(ai.textContent, 'AI-помічник');
    assert.equal(ai.title, 'AI-помічник для ліда і відповіді');
    assert.equal(ai.style.background, '');
    assert.equal(ai.style.color, '');
    assert.equal(close.textContent, 'Закрити діалог');
    assert.equal(close.title, 'Закрити діалог');
});

test('AI draft fill previews chat data without creating a lead or overwriting manual edits', async t => {
    const h = harness(t);
    const requests = [];
    h.app.setApi(async (requestPath, options) => {
        requests.push({ requestPath, options });
        if (requestPath.endsWith('/lead-assistant/preview-draft')) {
            return {
                success: true,
                preview: {
                    provider: { name: 'openai_direct', model: 'gpt-test', status: 'ok' },
                    draft: {
                        clientName: 'AI Name',
                        phone: '+380501112233',
                        instagram: null,
                        eventType: 'birthday',
                        eventDate: '2026-06-14',
                        childrenCount: 12,
                        adultsCount: null,
                        childAge: 8,
                        programPreferences: 'квест',
                        notes: 'Клієнт хоче квест.'
                    },
                    evidence: {},
                    missing: ['adultsCount'],
                    conflicts: [],
                    confidence: { overall: 0.8 },
                    snapshot: { window: { newestMessageId: 22 } }
                }
            };
        }
        return h.defaultApi(requestPath, options);
    });
    h.app.selectConversation(1);
    await h.flush();
    await h.app.openLeadAssistantPanel('draft');
    h.document.getElementById('omniLeadDraftClientName').value = 'Manual Manager Name';
    await h.app.fillLeadDraftFromAi();

    assert.equal(h.document.getElementById('omniLeadDraftClientName').value, 'Manual Manager Name');
    assert.equal(h.document.getElementById('omniLeadDraftPhone').value, '+380501112233');
    assert.equal(h.document.getElementById('omniLeadDraftEventDate').value, '2026-06-14');
    assert.equal(h.document.getElementById('omniLeadDraftChildrenCount').value, '12');
    assert.ok(requests.some(item => item.requestPath === '/conversations/1/lead-assistant/preview-draft'));
    assert.equal(requests.some(item => item.requestPath.endsWith('/lead-assistant/analyze')), false);
    assert.equal(requests.some(item => item.requestPath.endsWith('/lead-assistant/create-lead')), false);
    assert.match(h.document.getElementById('omniLeadAssistantContent').textContent, /AI заповнення з чату/);
});

test('legacy AI assistant transfers analysis into reviewed draft instead of creating a lead', async t => {
    const h = harness(t);
    const requests = [];
    h.app.setApi(async (requestPath, options) => {
        requests.push({ requestPath, options });
        if (requestPath.endsWith('/lead-assistant/analyze')) {
            return {
                success: true,
                analysis: {
                    provider: { name: 'openrouter', model: 'legacy-model', status: 'ok' },
                    summary: 'Клієнт просить день народження',
                    lead: {
                        clientName: 'AI Name',
                        phone: '+380501112233',
                        eventType: 'birthday',
                        eventDate: '2026-06-14',
                        childrenCount: 12,
                        childAge: 8,
                        programPreferences: 'квест'
                    }
                }
            };
        }
        return h.defaultApi(requestPath, options);
    });
    h.app.selectConversation(1);
    await h.flush();
    await h.app.openLeadAssistantPanel('ai', { analyze: true });
    assert.match(h.document.getElementById('omniLeadAssistantStatus').textContent, /Перенести в чернетку/);
    h.document.querySelector('[data-ai-action="transfer-to-draft"]').click();
    await h.flush();

    assert.equal(h.app.state().leadMode, 'draft');
    assert.equal(h.document.getElementById('omniLeadDraftClientName').value, 'Customer 1');
    assert.equal(h.document.getElementById('omniLeadDraftPhone').value, '+380501112233');
    assert.equal(h.document.getElementById('omniLeadDraftEventDate').value, '2026-06-14');
    assert.equal(h.document.getElementById('omniLeadDraftChildrenCount').value, '12');
    assert.equal(requests.some(item => item.requestPath.endsWith('/lead-assistant/create-lead')), false);
});

test('stale AI draft preview is ignored after switching chats', async t => {
    const h = harness(t);
    const preview = deferred();
    h.app.setApi((requestPath, options) => requestPath.endsWith('/lead-assistant/preview-draft')
        ? preview.promise
        : h.defaultApi(requestPath, options));
    h.app.selectConversation(1);
    await h.flush();
    await h.app.openLeadAssistantPanel('draft');
    const pending = h.app.fillLeadDraftFromAi();
    h.app.selectConversation(2);
    preview.resolve({
        success: true,
        preview: {
            draft: { phone: '+380501112233', eventDate: '2026-06-14' },
            missing: [],
            conflicts: [],
            provider: { model: 'gpt-test' }
        }
    });
    await pending;
    assert.equal(h.app.state().currentConvId, 2);
    assert.equal(h.app.state().leadDrafts.some(([, draft]) => draft.phone === '+380501112233'), false);
});

test('manual lead draft creates a lead from reviewed fields without analysis payload', async t => {
    const h = harness(t);
    let sent;
    h.app.setApi(async (requestPath, options) => {
        if (requestPath.endsWith('/lead-assistant/create-lead')) {
            sent = { requestPath, options, body: JSON.parse(options.body) };
            return { success: true, created: true, lead: { id: 501 } };
        }
        return h.defaultApi(requestPath);
    });
    h.app.selectConversation(1);
    await h.flush();
    await h.app.openLeadAssistantPanel('draft');
    h.document.getElementById('omniLeadDraftClientName').value = 'Nataly Fedorova';
    h.document.getElementById('omniLeadDraftPhone').value = '+380501112233';
    h.document.getElementById('omniLeadDraftEventType').value = 'День народження';
    h.document.getElementById('omniLeadDraftChildrenCount').value = '12';
    await h.app.createLeadFromDraft();
    assert.equal(sent.requestPath, '/conversations/1/lead-assistant/create-lead');
    assert.equal(sent.options.requestBusinessContext, 'event_genix');
    assert.equal(sent.body.analysis, undefined);
    assert.equal(sent.body.newOpportunity, false);
    assert.equal(sent.body.draft.clientName, 'Nataly Fedorova');
    assert.equal(sent.body.draft.childrenCount, 12);
    assert.equal(h.document.getElementById('omniCreateLead').textContent, 'Відкрити лід');
    assert.equal(h.app.state().conversations[0].meta.lead_id, 501);
});

test('linked conversation offers an explicit new opportunity lead draft without changing the header open action', async t => {
    const h = harness(t, [{ ...conversation(1), meta: { lead_id: 501, leadAssistant: { leadId: 501, leadIds: [501] } } }]);
    let sent;
    h.app.setApi(async (requestPath, options) => {
        if (requestPath.endsWith('/lead-assistant/create-lead')) {
            sent = { requestPath, options, body: JSON.parse(options.body) };
            return { success: true, created: true, newOpportunity: true, lead: { id: 802 } };
        }
        return h.defaultApi(requestPath, options);
    });

    h.app.selectConversation(1);
    await h.flush();
    assert.equal(h.document.getElementById('omniCreateLead').textContent, 'Відкрити лід');
    await h.app.openLeadAssistantPanel('draft');
    assert.match(h.document.getElementById('omniLeadAssistantContent').textContent, /Створити лід для нової події/);

    h.document.querySelector('[data-ai-action="start-new-opportunity"]').click();
    await h.flush();
    assert.match(h.document.getElementById('omniLeadAssistantStatus').textContent, /Нова подія/);
    h.document.getElementById('omniLeadDraftEventDate').value = '2026-07-20';
    h.document.getElementById('omniLeadDraftChildrenCount').value = '14';
    await h.app.createLeadFromDraft();

    assert.equal(sent.requestPath, '/conversations/1/lead-assistant/create-lead');
    assert.equal(sent.body.newOpportunity, true);
    assert.equal(sent.body.draft.eventDate, '2026-07-20');
    assert.equal(sent.body.draft.childrenCount, 14);
    assert.equal(h.document.getElementById('omniCreateLead').textContent, 'Відкрити лід');
    assert.equal(h.app.state().conversations[0].meta.lead_id, 802);
    assert.deepEqual(Array.from(h.app.state().conversations[0].meta.leadIds), [501, 802]);
});

test('stale manual lead creation result is ignored after switching chats', async t => {
    const h = harness(t);
    const create = deferred();
    h.app.setApi((requestPath, options) => requestPath.endsWith('/lead-assistant/create-lead')
        ? create.promise
        : h.defaultApi(requestPath, options));
    h.app.selectConversation(1);
    await h.flush();
    await h.app.openLeadAssistantPanel('draft');
    const pending = h.app.createLeadFromDraft();
    h.app.selectConversation(2);
    create.resolve({ success: true, created: true, lead: { id: 777 } });
    await pending;
    assert.equal(h.app.state().currentConvId, 2);
    assert.equal(h.document.getElementById('omniCreateLead').textContent, 'Створити лід');
    assert.equal(h.app.state().conversations[1].meta.lead_id, undefined);
});

test('history failure exposes retry and does not display the previous customer history', async t => {
    const h = harness(t);
    h.app.selectConversation(1);
    await h.flush();
    h.app.renderMessages([message(1)]);
    h.app.setApi(requestPath => requestPath.includes('/messages?')
        ? Promise.resolve({ success: false, error: 'History offline' }) : h.defaultApi(requestPath));
    h.app.selectConversation(2);
    await h.flush();
    assert.equal(h.document.getElementById('omniMessages').textContent, '');
    assert.match(h.document.getElementById('omniHistoryControls').textContent, /History offline/);
    assert.ok(h.document.querySelector('[data-omni-history="retry"]'));
});

for (const channel of ['facebook', 'instagram']) {
  test(channel + ' profile refresh updates the list and open header while preserving the draft', async t => {
    const records = [{ ...conversation(1, channel), externalId: '456', customerName: 'Unknown' }];
    const h = harness(t, records);
    h.app.selectConversation(1);
    await h.flush();
    h.document.getElementById('omniInput').value = 'Keep this reply';
    assert.equal(h.document.getElementById('omniChatName').textContent,
      channel === 'facebook' ? 'Facebook' : 'Instagram');
    await h.app.openLeadAssistantPanel('draft');
    h.document.getElementById('omniLeadDraftClientName').value = 'Manual draft name';
    h.document.getElementById('omniLeadDraftInstagram').value = 'manual_handle';

    records[0] = { ...records[0], customerName: 'Fixture Person' };
    await h.app.loadConversations();
    await h.app.openLeadAssistantPanel('draft');

    assert.equal(h.document.getElementById('omniChatName').textContent, 'Fixture Person');
    assert.match(h.document.querySelector('.omni-conv-name').textContent, /Fixture Person/);
    assert.match(h.document.getElementById('omniChatAvatar').textContent, /FI/);
    assert.equal(h.document.getElementById('omniInput').value, 'Keep this reply');
    assert.equal(h.document.getElementById('omniLeadDraftClientName').value, 'Manual draft name');
    assert.equal(h.document.getElementById('omniLeadDraftInstagram').value, 'manual_handle');
  });
}

for (const channel of ['facebook', 'instagram']) {
  for (const customerName of [null, '', '  ', 'Unknown', ' uNkNoWn ']) {
    test(channel + ' missing name uses the same honest fallback in list, header and reload: ' + JSON.stringify(customerName), async t => {
      const record = { ...conversation(1, channel), externalId: '456', customerName };
      const h = harness(t, [record]);
      const expected = channel === 'facebook' ? 'Facebook' : 'Instagram';
      h.app.selectConversation(1); await h.flush();
      assert.equal(h.document.getElementById('omniChatName').textContent, expected);
      assert.equal(h.document.querySelector('.omni-conv-name').textContent, expected);
      await h.app.loadConversations();
      assert.equal(h.document.getElementById('omniChatName').textContent, expected);
      assert.equal(record.customerName, customerName, 'display fallback never changes persisted names');
      await h.app.openLeadAssistantPanel('draft');
      assert.equal(h.document.getElementById('omniLeadDraftClientName').value, '');
      assert.equal(h.document.getElementById('omniLeadDraftInstagram').value, '', 'scoped numeric ID is never an account tag');
      assert.equal((h.document.getElementById('omniLeadAssistantStatus').textContent.match(new RegExp(channel === 'facebook' ? 'Facebook' : 'Instagram', 'g')) || []).length, 1,
        'fallback labels do not repeat the channel');
    });
  }
}

test('Instagram verified handle is displayed and prefills the tag rather than a person name', async t => {
  const h = harness(t, [{ ...conversation(1, 'instagram'), externalId: '456', customerName: '@fixture_handle' }]);
  h.app.selectConversation(1); await h.flush();
  assert.equal(h.document.getElementById('omniChatName').textContent, '@fixture_handle');
  assert.equal(h.document.querySelector('.omni-conv-name').textContent, '@fixture_handle');
  await h.app.openLeadAssistantPanel('draft');
  assert.equal(h.document.getElementById('omniLeadDraftClientName').value, '');
  assert.equal(h.document.getElementById('omniLeadDraftInstagram').value, 'fixture_handle');
});

test('a real manual name stays literal and profile text is escaped in the list', async t => {
  const name = '<img src=x onerror=alert(1)>';
  const h = harness(t, [{ ...conversation(1, 'instagram'), customerName: name }]);
  h.app.selectConversation(1); await h.flush();
  assert.equal(h.document.querySelector('.omni-conv-name').textContent, name);
  assert.equal(h.document.querySelector('.omni-conv-name img'), null);
  assert.equal(h.document.getElementById('omniChatName').textContent, name);
});

test('the connection window names the real state and what each channel lacks', async t => {
    const h = harness(t);
    const base = { sendCapable: true, receiveCapable: true, missingFields: [], lastCheckedAt: new Date().toISOString(), requiredDirections: { send: true, receive: true } };
    h.app.setApi(async path => path === '/accounts' ? { success: true, accounts: [
        { ...base, channel: 'telegram', label: 'Telegram', connected: true, status: 'connected', statusLabel: 'Підключено' },
        { ...base, channel: 'facebook', label: 'Facebook', connected: true, receiveCapable: false, status: 'webhook_missing', statusLabel: 'Прийом не налаштовано', warning: 'Сторінку не підписано на застосунок.' },
        { ...base, channel: 'viber', label: 'Viber Bot API', connected: false, status: 'disconnected', statusLabel: 'Не підключено', disabledByUser: true,
            missingFields: [{ name: 'token', label: 'Токен бота', env: 'VIBER_TOKEN', blocks: 'channel' }] },
        { ...base, channel: 'binotel', label: 'Binotel', connected: true, sendCapable: false, status: 'history_only', statusLabel: 'Журнал дзвінків', requiredDirections: { send: false, receive: true } }
    ] } : { success: true });
    await h.app.loadOmniAccounts();
    const grid = h.window.document.getElementById('omniAccountsGrid');
    const card = channel => grid.querySelector('[data-account-action][data-channel="' + channel + '"]').closest('.omni-account-card');
    assert.match(card('telegram').querySelector('.omni-account-status').textContent, /^Підключено$/);
    assert.match(card('binotel').querySelector('.omni-account-status').textContent, /^Підключено$/);
    assert.match(card('facebook').querySelector('.omni-account-status').textContent, /Прийом не налаштовано/);
    assert.match(card('facebook').textContent, /Сторінку не підписано на застосунок/);
    assert.match(card('viber').querySelector('.omni-account-status').textContent, /Не підключено/);
    assert.equal(card('viber').querySelector('.omni-account-problems code').textContent, 'VIBER_TOKEN');
    assert.match(card('viber').textContent, /ключі з Railway не діють/);
    assert.equal(grid.querySelectorAll('[data-account-action="test"]').length, 1);
});

test('Viber receiving is switched on from the card and then rechecked', async t => {
    const h = harness(t);
    const viber = { channel: 'viber', label: 'Viber Bot API', connected: true, sendCapable: true, receiveCapable: false, missingFields: [],
        status: 'webhook_missing', statusLabel: 'Прийом не налаштовано', requiredDirections: { send: true, receive: true } };
    const calls = [];
    let setupResult = { success: false, error: 'Invalid URL' };
    h.app.setApi(async (path, options = {}) => {
        if (path === '/accounts') return { success: true, accounts: [viber] };
        if (options.method === 'POST') calls.push(path);
        if (path === '/setup/viber') return setupResult;
        if (path === '/accounts/viber/recheck') return { success: true, account: { ...viber, status: 'connected', receiveCapable: true } };
        return { success: true };
    });
    await h.app.loadOmniAccounts();
    const grid = h.document.getElementById('omniAccountsGrid');
    const button = () => grid.querySelector('[data-account-action="enable-receive"]');
    button().click();
    await h.flush(); await h.flush();
    assert.deepEqual(calls, ['/setup/viber'], 'a refused address is not rechecked');
    assert.match(h.document.body.textContent, /Viber не прийняв адресу CRM: Invalid URL/);
    assert.equal(button().disabled, false);
    setupResult = { success: true };
    button().click();
    await h.flush(); await h.flush(); await h.flush();
    assert.deepEqual(calls, ['/setup/viber', '/setup/viber', '/accounts/viber/recheck']);
    assert.equal(button(), null);
});

test('a failed connection list shows the server reason instead of an empty state', async t => {
    const h = harness(t);
    h.app.setApi(async path => path === '/accounts' ? { success: false, error: 'База тимчасово недоступна.' } : { success: true });
    await h.app.loadOmniAccounts();
    assert.match(h.window.document.getElementById('omniAccountsGrid').textContent, /Не вдалося завантажити стан каналів.*База тимчасово недоступна/);
});

test('a slow channel check neither blanks nor delays the conversation list', async t => {
    const h = harness(t, [conversation(1)]);
    const accounts = deferred();
    const list = deferred();
    h.app.setRecords([]);
    h.app.setApi(requestPath => {
        if (requestPath === '/accounts') return accounts.promise;
        if (requestPath.startsWith('/conversations?')) return list.promise;
        return h.defaultApi(requestPath);
    });
    const pending = h.app.reloadOmniForBusinessContext();
    const convList = h.document.getElementById('omniConvList');
    assert.match(convList.textContent, /Завантажуємо розмови/);
    list.resolve({ success: true, data: { conversations: [conversation(1)], total: 1 } });
    await h.flush();
    assert.equal(convList.querySelectorAll('.omni-conv-name').length, 1);
    accounts.resolve({ success: true, accounts: [] });
    await pending;
});

test('an empty conversation list is not reported as loading after the reply', async t => {
    const h = harness(t, []);
    await h.app.loadConversations();
    assert.doesNotMatch(h.document.getElementById('omniConvList').textContent, /Завантажуємо/);
});

test('the waiting-for-reply view asks the server and shares its number with the menu', async t => {
    const h = harness(t);
    const requests = [];
    const announced = [];
    h.window.addEventListener('omni:needs-reply', event => announced.push(event.detail.count));
    h.app.setApi(async path => {
        requests.push(path);
        if (path.startsWith('/stats')) return { success: true, data: { byStatus: { open: 9 }, needsReply: 2 } };
        return h.defaultApi(path);
    });
    await h.app.refreshOmniWorkspace();
    await h.flush();
    assert.equal(h.document.getElementById('omniNeedsReplyCount').textContent, '2');
    assert.ok(announced.length && announced.every(count => count === 2));

    requests.length = 0;
    h.document.querySelector('[data-omni-view-filter="reply"]').click();
    await h.flush();
    const list = requests.find(path => path.startsWith('/conversations?'));
    assert.match(list, /needsReply=true/);
    assert.doesNotMatch(list, /mine=true|status=/);
    assert.equal(h.document.querySelector('[data-omni-view-filter="reply"]').getAttribute('aria-pressed'), 'true');
    assert.equal(new URL(h.window.location.href).searchParams.get('view'), 'reply');
});
