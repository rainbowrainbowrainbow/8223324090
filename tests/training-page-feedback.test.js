'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'training-page.js'), 'utf8');

function between(start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from, `markers not found: ${start}`);
    return source.slice(from, to);
}

test('mark-read reports success only after the server accepted it', () => {
    const handler = between("modal.querySelector('.btn-mark-read')", "modal.querySelector('.btn-take-test')");
    assert.match(handler, /await trainingJson\([^\n]+mark-read/);
    assert.match(handler, /showNotification\('Не вдалося позначити матеріал/);
});

test('quiz submit never renders a score from a failed response and offers a retry', () => {
    const submit = between('async function submitQuiz', 'async function loadProgress');
    assert.match(submit, /await trainingJson\([^\n]+\/submit/);
    assert.match(submit, /sendButton\.disabled = true/);
    assert.match(submit, /Надіслати ще раз/);
});
