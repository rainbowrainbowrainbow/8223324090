'use strict';

// Recognition rules of /checkin: when unsure, the page must not record anything.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, '..', 'checkin.html'), 'utf8');

function face(width = 200) {
    return { detection: { box: { x: 0, y: 0, width, height: width } }, alignedRect: {} };
}

// A made-up descriptor: `along` places it on axis 0, `across` on axis 1.
function print(along, across = 0) {
    const values = new Array(128).fill(0);
    values[0] = along;
    values[1] = across;
    return values;
}

const PEOPLE = [
    { staffId: 1, name: '<img src=x>Тест Один', descriptor: print(0) },
    { staffId: 2, name: 'Тест Два', descriptor: print(1) }
];

async function open({ people = PEOPLE, faces = [face()], seen = print(0), reply = () => ({ status: 200, body: { success: true } }) } = {}) {
    const dom = new JSDOM(html, { url: 'https://fixture.local/checkin', runScripts: 'outside-only' });
    const win = dom.window;
    const state = { faces, seen, frames: 0, described: 0, posts: [], stopped: 0, confirms: 0, confirmAnswer: false, open: true };
    win.API_BASE = '/api';
    win.console = { error() {}, log() {}, warn() {} };
    win.setInterval = () => 0;
    win.setTimeout = (fn, ms) => {
        const timer = setTimeout(fn, ms > 1000 ? ms : 1);
        if (ms > 1000) timer.unref();
        return timer;
    };
    win.clearTimeout = clearTimeout;
    win.requestAnimationFrame = fn => { if (state.open) fn(); };
    win.confirm = () => { state.confirms += 1; return state.confirmAnswer; };
    win.apiVerifyToken = async () => ({ id: 1, role: 'director' });
    win.hydrateActionPermissions = async () => ({ allowed: true });
    win.canAccessPage = () => true;
    win.getStoredAuthToken = () => 'fixture-token';
    win.getAuthHeaders = () => ({});
    const net = { loadFromUri: async () => {} };
    win.faceapi = {
        nets: { tinyFaceDetector: net, faceLandmark68TinyNet: net, faceRecognitionNet: net },
        TinyFaceDetectorOptions: function() {},
        detectAllFaces: () => ({ withFaceLandmarks: async () => { state.frames += 1; return state.faces; } }),
        extractFaces: async () => [{}],
        computeFaceDescriptor: async () => { state.described += 1; return new Float32Array(state.seen); },
        detectSingleFace: () => ({ withFaceLandmarks: () => ({ withFaceDescriptor: async () => {
            const shot = state.shots ? state.shots.shift() : state.seen;
            return shot && { descriptor: new Float32Array(shot) };
        } }) })
    };
    const video = win.document.getElementById('video');
    Object.defineProperties(video, {
        readyState: { value: 4 }, videoWidth: { value: 640 }, videoHeight: { value: 480 }, srcObject: { value: null, writable: true }
    });
    win.document.getElementById('overlay').getContext = () => ({ strokeRect() {} });
    Object.defineProperty(win.navigator, 'mediaDevices', { value: {
        getUserMedia: async () => ({ getTracks: () => [{ stop() { state.stopped += 1; } }] })
    } });
    win.fetch = async (url, options = {}) => {
        let result = { status: 200, body: [] };
        if (options.method === 'POST') {
            const call = { url: String(url), body: JSON.parse(options.body) };
            state.posts.push(call);
            result = reply(call);
        } else if (url.endsWith('/face-descriptors')) result.body = people;
        else if (url.endsWith('/staff')) result.body = people.map(p => ({ id: p.staffId, name: p.name, position: 'QA' }));
        return { ok: result.status < 300, status: result.status, json: async () => result.body };
    };
    win.eval(Array.from(win.document.querySelectorAll('script')).at(-1).textContent);
    const until = async check => {
        for (let i = 0; i < 2000 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 1));
        assert.ok(check(), 'the page did not reach the expected state');
    };
    return {
        win, state, until,
        frames: async count => { const goal = state.frames + count; await until(() => state.frames >= goal); },
        text: id => win.document.getElementById(id).textContent,
        close: () => { state.open = false; win.close(); }
    };
}

test('a known person is recorded once, after three agreeing frames, and the name is never parsed as HTML', async () => {
    const page = await open();
    try {
        await page.until(() => page.state.posts.length === 1);
        assert.equal(page.state.described, 3);
        assert.equal(page.state.posts[0].url, '/api/staff/checkin');
        assert.deepEqual(page.state.posts[0].body, { staffId: 1, method: 'face' });
        await page.frames(10);
        assert.equal(page.state.posts.length, 1);
        assert.match(page.text('resultArea'), /<img src=x>Тест Один/);
        assert.equal(page.win.document.querySelector('#resultArea img'), null);
    } finally { page.close(); }
});

test('a stranger, a lookalike of two people, several people and a distant face are never recorded', async () => {
    const twins = [{ ...PEOPLE[0], descriptor: print(0) }, { ...PEOPLE[1], descriptor: print(0.5) }];
    for (const [name, options] of Object.entries({
        stranger: { seen: print(0, 0.55) },
        between: { people: twins, seen: print(0.23) },
        crowd: { faces: [face(), face()] },
        distant: { faces: [face(60)] }
    })) {
        const page = await open(options);
        try {
            await page.frames(8);
            assert.equal(page.state.posts.length, 0, name);
            if (name === 'crowd' || name === 'distant') assert.equal(page.state.described, 0, `${name}: no face print is made`);
        } finally { page.close(); }
    }
});

test('alternating people never add up to a confirmation', async () => {
    const page = await open();
    const describe = page.win.faceapi.computeFaceDescriptor;
    page.win.faceapi.computeFaceDescriptor = async () => {
        page.state.seen = print(page.state.described % 2);
        return describe();
    };
    try {
        await page.frames(12);
        assert.equal(page.state.posts.length, 0);
    } finally { page.close(); }
});

test('one failed departure does not stop recognition for the next person', async () => {
    const page = await open({ faces: [], reply: call => call.body.staffId === 1
        ? { status: 404, body: { code: 'STAFF_CHECKIN_REQUIRED' } }
        : { status: 200, body: { success: true } } });
    try {
        await page.frames(1);
        page.win.toggleMode();
        assert.match(page.text('modeLabel'), /Вихід/);
        page.state.faces = [face()];
        await page.until(() => /немає відмітки про прихід/.test(page.text('statusMsg')));
        page.state.seen = print(1);
        await page.until(() => page.state.posts.length === 2);
        assert.deepEqual(page.state.posts.map(post => [post.url, post.body.staffId]),
            [['/api/staff/checkout', 1], ['/api/staff/checkout', 2]]);
    } finally { page.close(); }
});

test('a 403 stops recognition, and retry stops the old camera stream', async () => {
    const page = await open({ reply: () => ({ status: 403, body: { code: 'staff_not_migrated' } }) });
    try {
        await page.until(() => /Немає доступу до відмітки/.test(page.text('statusMsg')));
        const frames = page.state.frames;
        await new Promise(resolve => setTimeout(resolve, 30));
        assert.equal(page.state.frames, frames);
        await page.win.retryCheckinInitialization();
        assert.equal(page.state.stopped, 1);
    } finally { page.close(); }
});

test('enrolment pauses marks, averages three shots and refuses unclear, foreign or unconfirmed faces', async () => {
    const page = await open({ people: [PEOPLE[0], { ...PEOPLE[1], descriptor: print(5) }], faces: [] });
    const register = async (staffId, shots) => {
        await page.win.showRegister();
        page.win.document.getElementById('staffSelect').value = String(staffId);
        page.state.shots = shots;
        await page.win.registerFace();
    };
    try {
        await page.frames(1);
        await register(2, [print(3), print(3), print(3)]);
        assert.equal(page.state.confirms, 1, 'replacing a stored face asks first');
        assert.equal(page.state.posts.length, 0);

        page.state.confirmAnswer = true;
        await register(2, [print(3), print(4), print(3)]);
        assert.match(page.text('statusMsg'), /Не вдалося чітко зняти/);
        await register(2, [print(0), print(0), print(0)]);
        assert.match(page.text('statusMsg'), /схоже на зареєстроване/);
        assert.equal(page.state.posts.length, 0);

        page.state.faces = [face()];
        await page.frames(8);
        assert.equal(page.state.posts.length, 0, 'no marks while the panel is open');

        await register(2, [print(3), print(3.3), print(3.3)]);
        assert.equal(page.state.posts[0].url, '/api/staff/2/face-descriptor');
        assert.ok(Math.abs(page.state.posts[0].body.descriptor[0] - 3.2) < 1e-6);
        assert.equal(page.state.posts[0].body.descriptor.length, 128);

        page.state.seen = print(3.2);
        page.win.eval('knownDescriptors = [{ staffId: 2, name: "Тест Два", descriptor: new Array(128).fill(0).fill(3.2, 0, 1) }]');
        await page.frames(8);
        assert.equal(page.state.posts.length, 1, 'enrolment alone is not an arrival');
    } finally { page.close(); }
});

test('the face page loads a pinned library and no session recording', () => {
    assert.match(html, /face-api\.js@0\.22\.2\/dist\/face-api\.min\.js" integrity="sha384-[^"]+" crossorigin="anonymous"/);
    assert.doesNotMatch(html, /clarity/i);
});
