'use strict';

// «Поділитися» into the chat: the worker keeps what the phone sent, js/chat-share-target.js turns it into
// chat outbox entries. Real clicks: tests/browser/chat-share-browser-smoke.js.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const share = require('../js/chat-share-target');
const { CHAT_UPLOAD_TYPES, MAX_CHAT_UPLOAD_BYTES, validateChatUploadFile } = require('../services/chatUploadStorage');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const ORIGIN = 'https://event-genix.test';
const manifest = JSON.parse(read('chat-manifest.json'));

function startWorker({ failPut = () => false } = {}) {
    const stores = new Map();
    const network = [];
    const listeners = {};
    const pathOf = (request) => new URL(typeof request === 'string' ? request : request.url, ORIGIN).pathname;
    const caches = {
        async open(name) {
            if (!stores.has(name)) stores.set(name, new Map());
            const store = stores.get(name);
            return {
                async put(request, response) {
                    if (failPut(pathOf(request))) throw new Error('QuotaExceededError');
                    store.set(pathOf(request), response);
                },
                async match(request) { return store.get(pathOf(request)); },
                async delete(request) { return store.delete(pathOf(request)); },
                async keys() { return [...store.keys()].map((key) => ({ url: ORIGIN + key })); },
                async add() {},
                async addAll() {}
            };
        },
        async keys() { return [...stores.keys()]; },
        async match() { return undefined; },
        async delete(name) { return stores.delete(name); }
    };
    const context = {
        URL, URLSearchParams, Headers, Request, setTimeout, clearTimeout, caches,
        // The browser resolves the address against the worker; Node wants it absolute.
        Response: Object.assign(function (...args) { return new Response(...args); }, {
            redirect: (url, status) => Response.redirect(new URL(url, ORIGIN), status)
        }),
        console: { log() {}, warn() {}, error() {} },
        fetch: async (request) => { network.push(request.url || request); return new Response('ok'); },
        indexedDB: { deleteDatabase() { const r = {}; setImmediate(() => r.onsuccess && r.onsuccess()); return r; } },
        self: {
            location: { origin: ORIGIN },
            addEventListener(type, handler) { (listeners[type] ||= []).push(handler); },
            skipWaiting() {}, registration: {},
            clients: { claim: async () => {}, matchAll: async () => [] }
        }
    };
    vm.createContext(context);
    vm.runInContext(read('sw.js'), context, { filename: 'sw.js' });
    const fire = async (type, event) => {
        const pending = [];
        let answer;
        for (const listener of listeners[type]) {
            listener({ ...event, waitUntil: (p) => pending.push(p), respondWith: (p) => { answer = p; } });
        }
        await Promise.all(pending);
        return answer;
    };
    return {
        network,
        signedIn: (id) => { stores.set('genix-chat-share', new Map([['/__chat-share/account', new Response(JSON.stringify({ id }))]])); },
        kept: () => stores.get('genix-chat-share') || new Map(),
        activate: () => fire('activate', {}),
        clearPrivate: () => fire('message', { data: { type: 'CLEAR_PRIVATE_CACHES' } }),
        async share(fields, files = []) {
            const form = new FormData();
            Object.entries(fields).forEach(([name, value]) => form.append(name, value));
            files.forEach((file) => form.append('files', file));
            return fire('fetch', { request: new Request(`${ORIGIN}/chat-share`, { method: 'POST', body: form }) });
        }
    };
}

const metaOf = async (worker) => {
    const key = [...worker.kept().keys()].find((one) => one.endsWith('/meta'));
    return key ? worker.kept().get(key).clone().json() : null;
};

describe('chat manifest share target', () => {
    it('posts files to the address the worker answers, inside the app scope', () => {
        const target = manifest.share_target;
        assert.equal(target.action, read('sw.js').match(/const CHAT_SHARE_PATH = '([^']+)'/)[1]);
        assert.deepEqual([target.method, target.enctype], ['POST', 'multipart/form-data']);
        assert.deepEqual(target.params.files.map(({ name }) => name), ['files']);
    });
});

describe('the worker receives a share', () => {
    it('keeps photos and text on the device and opens the chat, without the network', async () => {
        const worker = startWorker();
        const response = await worker.share({ text: 'Привіт' }, [
            new File(['one'], 'a.jpg', { type: 'image/jpeg' }), new File(['two!'], 'b.png', { type: 'image/png' })
        ]);
        assert.equal(response.status, 303);
        assert.equal(new URL(response.headers.get('location')).pathname, '/chat');
        assert.deepEqual(worker.network, []);
        const meta = await metaOf(worker);
        assert.equal(meta.text, 'Привіт');
        assert.deepEqual(meta.files.map(({ name, size }) => [name, size]), [['a.jpg', 3], ['b.png', 4]]);
        assert.equal(worker.kept().size, 3);
    });

    it('writes down whose phone it was at that moment, if anybody was signed in', async () => {
        const worker = startWorker();
        await worker.share({ text: 'Привіт' });
        assert.equal((await metaOf(worker)).owner, undefined);
        worker.signedIn('906');
        await worker.share({ text: 'Привіт' });
        assert.equal((await metaOf(worker)).owner, '906');
    });

    it('names a too big file but does not copy it', async () => {
        const worker = startWorker();
        await worker.share({}, [new File([new Uint8Array(MAX_CHAT_UPLOAD_BYTES + 1)], 'big.jpg', { type: 'image/jpeg' })]);
        assert.equal((await metaOf(worker)).files[0].size, MAX_CHAT_UPLOAD_BYTES + 1);
        assert.equal(worker.kept().size, 1);
    });

    it('leaves nothing behind and says so when the phone has no room', async () => {
        const worker = startWorker({ failPut: (key) => key.endsWith('/1') });
        const response = await worker.share({}, [
            new File(['one'], 'a.jpg', { type: 'image/jpeg' }), new File(['two'], 'b.jpg', { type: 'image/jpeg' })
        ]);
        assert.match(response.headers.get('location'), /share=failed/);
        assert.equal(worker.kept().size, 0);
    });

    it('survives a new release and the sign-in screen', async () => {
        const worker = startWorker();
        await worker.share({ text: 'Привіт' });
        await worker.activate();
        await worker.clearPrivate();
        assert.equal((await metaOf(worker)).text, 'Привіт');
    });
});

describe('what goes to the chat', () => {
    it('gives every accepted file a name and type the server takes', () => {
        const cases = [
            [{ name: 'IMG_1.JPG', type: 'image/jpeg' }, 'IMG_1.JPG'],
            [{ name: '1000012345', type: 'image/jpeg' }, '1000012345.jpg'],
            [{ name: 'photo.heic', type: 'image/jpeg' }, 'photo.heic.jpg'],
            [{ name: 'Кошторис.pdf', type: '' }, 'Кошторис.pdf'],
            [{ name: 'a.jpg', type: 'application/octet-stream' }, 'a.jpg'],
            [{ name: '', type: 'video/mp4' }, 'Файл.mp4']
        ];
        for (const [file, name] of cases) {
            const accepted = share.acceptedFile(file);
            assert.equal(accepted.name, name);
            assert.doesNotThrow(() => validateChatUploadFile({ originalname: accepted.name, mimetype: accepted.type }), name);
        }
        for (const file of [{ name: 'a.heic', type: 'image/heic' }, { name: 'a.mov', type: 'video/quicktime' }, { name: 'a.svg', type: 'image/svg+xml' }, { name: 'constructor', type: '' }]) {
            assert.equal(share.acceptedFile(file), null, file.name);
        }
    });

    it('knows every type of the server', () => {
        for (const [ext, { mimes }] of Object.entries(CHAT_UPLOAD_TYPES)) {
            for (const type of mimes) assert.ok(share.acceptedFile({ name: `a.${ext}`, type }), `${ext} ${type}`);
        }
    });

    it('makes one text without repeating the link or the title', () => {
        assert.equal(share.sharedText({ title: 'Стаття', text: 'Дивись https://a.ua', url: 'https://a.ua' }), 'Дивись https://a.ua');
        assert.equal(share.sharedText({ title: 'Стаття', files: [] }), 'Стаття');
        assert.equal(share.sharedText({ title: 'IMG_1', files: [{}] }), '');
    });

    it('uses the same message keys every time, so a repeated share makes no second copy', () => {
        const meta = { target: { channelId: 7, caption: 'Підпис' } };
        const files = [0, 2].map((index) => ({ index, file: new File(['x'], `${index}.jpg`, { type: 'image/jpeg' }) }));
        const keys = () => share.outboxEntries('m1-abc', meta, files).map((entry) => entry.clientMessageId);
        assert.deepEqual(keys(), ['share-m1-abc-0', 'share-m1-abc-2']);
        assert.deepEqual(keys(), keys());
        const [first, second] = share.outboxEntries('m1-abc', meta, files);
        assert.deepEqual([first.fields, second.fields], [{ caption: 'Підпис' }, {}]);
        assert.ok(first.createdAt < second.createdAt);
        const [text] = share.outboxEntries('m1-abc', meta, []);
        assert.deepEqual([text.kind, text.body.content, text.path], ['message', 'Підпис', '/channels/7/messages']);
    });
});
