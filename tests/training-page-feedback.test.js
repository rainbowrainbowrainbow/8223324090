'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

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

test('a lost quiz response resends one frozen attempt while reopening the test starts another', async t => {
    const { window } = new JSDOM('<div id="quizModalOverlay"><div id="quizModal"></div></div>', {
        url: 'https://example.invalid/training', runScripts: 'outside-only'
    });
    t.after(() => window.close());
    let now = 1000;
    window.Date.now = () => now;
    const attempts = [];
    window.console.error = () => {};
    window.handleAuthError = () => false;
    window.apiFetchWithAuthRetry = async (url, options) => {
        if (url.endsWith('/submit')) {
            attempts.push(JSON.parse(options.body));
            if (attempts.length === 1) throw new Error('lost connection after server commit');
            if (attempts.length === 2) return { ok: true, json: async () => { throw new Error('truncated reply'); } };
            return { ok: true, json: async () => ({ passed: false, score: 0, correct: 0, total: 1, passingScore: 70 }) };
        }
        return { ok: true, json: async () => ({ id: 7, questions: [{ question: 'Test?', options: ['A', 'B'] }] }) };
    };
    window.eval(source.replace('void initializeTrainingPage();', 'window.testStartQuiz = startQuiz;'));
    const send = async () => {
        window.document.getElementById('quizNext').click();
        await new Promise(resolve => setImmediate(resolve));
    };
    const take = async () => {
        await window.testStartQuiz(1);
        window.document.querySelector('.quiz-option').click();
        now += 7000;
        await send();
    };
    await take();
    now += 31000;
    await send();
    now += 9000;
    await send();
    assert.equal(attempts.length, 3);
    assert.ok(attempts[0].attemptId);
    assert.equal(attempts[0].timeSpent, 7);
    assert.deepEqual(attempts[1], attempts[0]);
    assert.deepEqual(attempts[2], attempts[0]);
    assert.match(window.document.getElementById('quizModal').textContent, /Час: 7 сек/);
    await take();
    assert.notEqual(attempts[3].attemptId, attempts[0].attemptId);
    assert.deepEqual(attempts[3].answers, attempts[0].answers);
});

test('an older article response or error cannot replace the currently selected materials', async t => {
    const { window } = new JSDOM('<div id="articlesGrid"></div>', {
        url: 'https://example.invalid/training', runScripts: 'outside-only'
    });
    t.after(() => window.close());
    window.console.error = () => {};
    window.eval(source.replace('void initializeTrainingPage();',
        'window.readMaterials = role => { currentRole = role; return loadArticles(); };'));
    const response = title => ({
        ok: true, json: async () => ({ articles: [{ id: 1, title, role: 'all', difficulty: 'beginner' }] })
    });
    for (const late of [response('Older'), { ok: false, status: 500 }]) {
        const first = Promise.withResolvers();
        window.apiFetchWithAuthRetry = async url => url.includes('role=animator') ? first.promise : response('Latest');
        const pending = window.readMaterials('animator');
        await window.readMaterials('manager');
        first.resolve(late);
        await pending;
        assert.equal(window.document.querySelector('.article-title')?.textContent, 'Latest');
    }
});
