'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('automatic message moderation is gone from Guardian, manual tools stay', () => {
    const source = read('services/guardian.js');
    for (const removed of [
        'preCheckMessage', 'processMessage', 'quickToxicityCheck', 'llmProfanityCheck', 'detectRussianLanguage',
        'trackSpam', 'analyzeConflict', 'aiConflictCheck', 'maskSensitiveInMessage', 'detectAndMaskSensitive',
        'censorToxicMessage', 'censorContent', 'muteUser', 'isUserMuted', 'buildGuardianBlockedResponse',
        'canSeeBlockedWordDetails'
    ]) {
        assert.doesNotMatch(source, new RegExp(`function ${removed}\\b`), `${removed} must stay deleted`);
    }
    // Manual director tools and reports keep working.
    for (const kept of ['handleGuardianCommand', 'cmdMute', 'cmdUnmute', 'clearMuteCache', 'runDailyReports', 'checkEscalation']) {
        assert.match(source, new RegExp(`function ${kept}\\b`), `${kept} must stay`);
    }
    assert.match(source, /module\.exports = \{[\s\S]*handleGuardianCommand/);
});

test('no route or scheduler calls a removed auto-moderation entry point', () => {
    for (const file of ['routes/chat.js', 'routes/guardian.js', 'server.js', 'services/chat-bot.js']) {
        assert.doesNotMatch(read(file), /guardian\.(preCheckMessage|processMessage|muteUser|isUserMuted)/, file);
    }
});

test('manual block and manual delete stay wired in the chat route', () => {
    const route = read('routes/chat.js');
    assert.match(route, /respondIfChatBlocked/);
    assert.match(route, /chat_muted/);
    assert.match(route, /router\.delete\('\/messages\/:id'/);
});
