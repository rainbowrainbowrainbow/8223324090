'use strict';

// Every place that sends something out names the company it comes from (services/outgoingCompany.js).
// A new sender without `company`, or a new direct call of the Telegram API, fails here.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const FOLDERS = ['server.js', 'routes', 'services', 'middleware', 'db', 'utils', 'config'];

// Files that talk to the Telegram API without the common senders.
// `guarded` calls the common check itself; the others cannot reach a group of another company.
const DIRECT = {
    'services/telegram.js': 'guarded',
    'services/omni-attachments.js': 'guarded',
    'services/backup.js': 'the backup of the whole CRM, sent by Park to the group chosen by Park',
    'services/guardian.js': 'one owner from the environment, about the chat of Park',
    'services/guardianDelivery.js': 'one owner from the environment, about the chat of Park',
    'services/report-bot.js': 'the separate report bot answers in the chat where it was asked',
    'services/secretSantaTelegram.js': 'the separate bot of the game answers its players in personal chats',
    'services/locationConsoleTelegramPolling.js': 'the separate console bot answers in the chat bound to the location',
    'services/omni-inbox.js': 'reads files only',
    'services/omni-accounts.js': 'guarded'
};
// These receive a sender that already names the company, or use a separate bot (see DIRECT).
const RECEIVES_SENDER = {
    'services/animator-telegram-approval.js': 'services/animator-telegram-approval.js',
    'services/locationConsoleTelegram.js': 'services/locationConsoleTelegramWebhook.js',
    'services/locationConsoleTelegramCrmAccess.js': 'services/locationConsoleTelegramWebhook.js',
    'services/locationConsoleTelegramLibrary.js': 'services/locationConsoleTelegramWebhook.js',
    'services/report-bot.js': null,
    'services/secretSantaTelegram.js': null
};

function files(entry) {
    const full = path.join(ROOT, entry);
    if (!fs.existsSync(full)) return [];
    if (fs.statSync(full).isFile()) return entry.endsWith('.js') ? [entry] : [];
    return fs.readdirSync(full).flatMap(name => files(`${entry}/${name}`));
}

// The text of a call, from its bracket to the matching one. Strings, templates and comments are skipped.
function callText(source, start) {
    const open = [];
    for (let i = start; i < source.length; i++) {
        const char = source[i];
        const inside = open.at(-1);
        if (inside === '\'' || inside === '"' || inside === '`') {
            if (char === '\\') i++;
            else if (char === inside) open.pop();
            else if (inside === '`' && char === '$' && source[i + 1] === '{') { open.push('{'); i++; }
        } else if (char === '/' && source[i + 1] === '/') i = source.indexOf('\n', i);
        else if ('\'"`([{'.includes(char)) open.push(char);
        else if (')]}'.includes(char)) {
            open.pop();
            if (!open.length) return source.slice(start, i + 1);
        }
    }
    throw new Error('Unclosed call');
}

const SENDERS = 'sendTelegramMessage|sendTelegramPhoto|sendTelegramAudio|editTelegramMessage';

function sendingCalls(source) {
    // Other names of the senders in the same file: const sendMessage = options.sendTelegramMessage || sendTelegramMessage
    const aliases = [...source.matchAll(new RegExp(`const (\\w+) = [^;\\n]*\\b(?:${SENDERS})\\b[^;(\\n]*;`, 'g'))].map(match => match[1]);
    const names = [SENDERS, ...aliases].join('|');
    const calls = [];
    for (const match of source.matchAll(new RegExp(`\\b(${names})\\(|\\(\\s*'(?:send[A-Z]\\w*|copyMessage|forwardMessage|editMessage(?:Text|Caption|Media))'\\s*,`, 'g'))) {
        const before = source.slice(Math.max(0, match.index - 9), match.index);
        if (before.endsWith('function ')) continue;
        const start = source.indexOf('(', match.index);
        const text = callText(source, start);
        // The senders pass their own options, with the company inside, to telegramRequest.
        calls.push({ line: source.slice(0, match.index).split('\n').length, text });
    }
    return calls;
}

const all = FOLDERS.flatMap(files).map(file => ({ file, source: fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n') }));

test('every sender names the company of the message', () => {
    const missing = [];
    let checked = 0;
    for (const { file, source } of all) {
        if (file === 'services/telegram.js' || Object.hasOwn(RECEIVES_SENDER, file)) continue;
        for (const { line, text } of sendingCalls(source)) {
            checked++;
            if (!/\bcompany\b/.test(text)) missing.push(`${file}:${line}`);
        }
    }
    assert.ok(checked > 50, `only ${checked} calls found: the search is broken`);
    assert.deepEqual(missing, [], 'Name the company of the message: { company: ... }, see services/outgoingCompany.js');
    for (const supplier of Object.values(RECEIVES_SENDER).filter(Boolean)) {
        assert.match(all.find(item => item.file === supplier).source, /company: DEFAULT_BUSINESS_CONTEXT/, supplier);
    }
});

test('the common senders ask the check before anything is sent', () => {
    const { source } = all.find(item => item.file === 'services/telegram.js');
    for (const name of ['telegramRequest', 'sendTelegramPhoto', 'sendTelegramAudio']) {
        const body = source.slice(source.indexOf(`async function ${name}(`));
        const check = body.indexOf('refuseOtherCompany(');
        assert.ok(check > 0 && check < body.indexOf('api.telegram.org'), name);
    }
    for (const { line, text } of sendingCalls(source)) {
        assert.match(text, /\bcompany\b|\boptions\b/, `services/telegram.js:${line}`);
    }
});

// Files that may mark a message as a standard notice: its text is written by the CRM, not by a person or an own rule.
const STANDARD_NOTICES = ['routes/bookings.js', 'routes/leads.js', 'routes/tasks.js', 'services/bookingAutomation.js', 'services/eventBus.js',
    'services/graduationOpsAutomation.js', 'services/outgoingCompany.js', 'services/scheduler.js', 'services/taskEngine.js', 'services/telegram.js'];

test('the exception for standard notices stays short', () => {
    const { STANDARD_NOTICE_PAIRS } = require('../services/outgoingCompany');
    assert.deepEqual(STANDARD_NOTICE_PAIRS, ['dar', 'maysternya_doli', 'crm'].map(company => ({ company, groupOf: 'event_genix' })),
        'A new company is not added here');
    const marked = all.filter(({ source }) => /\bstandardNotice\b/.test(source)).map(({ file }) => file).sort();
    assert.deepEqual(marked, STANDARD_NOTICES, 'Only a notice written by the CRM itself is a standard one');
    const automation = all.find(item => item.file === 'services/bookingAutomation.js').source;
    for (const name of ['executeTelegramGroup', 'executeNotifyContractor']) {
        const start = automation.indexOf(`async function ${name}(`);
        assert.ok(start > 0 && !automation.slice(start, automation.indexOf('\n}\n', start)).includes('standardNotice'), name);
    }
});

test('no new direct call of the Telegram API', () => {
    const direct = all.filter(({ source }) => source.includes('api.telegram.org')).map(({ file }) => file).sort();
    assert.deepEqual(direct, Object.keys(DIRECT).sort(), 'Use the senders of services/telegram.js, or the check of services/outgoingCompany.js');
    for (const [file, reason] of Object.entries(DIRECT)) {
        if (reason === 'guarded') assert.match(all.find(item => item.file === file).source, /await [\w.()'/]*refuseOtherCompany\(/, file);
    }
});

test('the search notices a sender without a company', () => {
    const source = "const say = deps.send || sendTelegramMessage;\nsay(chat, 'a (b');\nrequest('sendPhoto', { chat_id });\nsendTelegramMessage(chat, `x ${f(1)}`, { company });";
    assert.deepEqual(sendingCalls(source).map(call => /\bcompany\b/.test(call.text)), [false, false, true]);
});
