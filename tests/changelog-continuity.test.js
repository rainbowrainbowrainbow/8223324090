'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createCatalog, parseLegacyArchive } = require('../services/changelog-page');
const { TAG_PREFIX, releaseBody } = require('../services/release-changelog');
const { publishReleaseNotes } = require('../scripts/publish-release-notes');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const entry = {
    version: '0.90.1',
    sha: 'a'.repeat(40),
    label: 'Зміни <CRM>',
    notes: [{ title: 'Архів', text: 'Доступний <script>опис</script>.' }]
};
const branch = 'codex/eventgenix-production';
const release = {
    tag_name: TAG_PREFIX + entry.version, target_commitish: entry.sha, published_at: '2026-11-16T10:00:00Z',
    body: releaseBody(entry), html_url: 'https://example.test/releases/changelog'
};
const live = { version: entry.version, commitSha: entry.sha, sourceBranch: branch, deploymentMetadata: { complete: true } };

test('the login shell omits archived markup and retains historical notes in the archive source', () => {
    const index = read('index.html');
    const source = read('changelog-history.fragment');
    const archive = parseLegacyArchive(source);
    assert.match(index, /id="changelogEntries"[^>]*><\/div>/);
    assert.doesNotMatch(index, /<h4>v\d+\.\d+\./);
    const expected = new Set([...source.matchAll(/<h4>v(\d+\.\d+(?:\.\d+)?)(?=\s|<)/g)].map(match => match[1]));
    for (const version of ['0.83.85', '0.83.83', '0.83.80', '0.83.78', '0.83.76']) expected.delete(version);
    assert.deepEqual(new Set(archive.map(item => item.version)), expected);
    assert(archive.length > 2100);
    for (const version of ['0.83.87', '0.83.86', '0.83.84', '0.83.82', '0.83.81', '0.78.101', '0.78.98', '0.61.0', '0.60.0', '2.9']) {
        assert(archive.some(item => item.version === version), version);
    }
    for (const version of ['0.83.83', '0.83.80', '0.83.78', '0.83.76']) {
        assert(source.includes('<h4>v' + version + ' '), version);
        assert(!archive.some(item => item.version === version), version);
    }
});

test('only published exact-release entries are visible, and pagination keeps the archive complete', async () => {
    let calls = 0;
    const fake = [
        release, { ...release, tag_name: TAG_PREFIX + '0.90.2', draft: true },
        { ...release, target_commitish: 'b'.repeat(40) }
    ];
    const catalog = createCatalog({ fetchImpl: async () => {
        calls += 1;
        return Response.json(fake);
    } });
    const [page, same] = await Promise.all([catalog(), catalog()]);
    assert.equal(calls, 1);
    assert.deepEqual(same, page);
    assert.match(page.html, /v0\.90\.1 — Зміни &lt;CRM&gt;/);
    assert.doesNotMatch(page.html, /<script>/);
    assert.equal((page.html.match(/<h4>/g) || []).length, 10);
    const older = await catalog({ after: page.next });
    assert(!older.html.includes('v' + page.next + ' —'));
    assert(older.next);
    assert.equal(calls, 1);
    const direct = await catalog({ version: '2.9', archive: true });
    assert.match(direct.html, /Нові функції/);
    assert.equal(direct.next, null);
    const archiveYear = await catalog({ year: '2026', archive: true });
    assert(archiveYear.years.includes('2026'));
    assert.match(archiveYear.html, /v0\.90\.1/);
    assert.match(await catalog({ format: 'markdown' }), /## v0\.90\.1/);
    assert.equal(await catalog({ after: '9.9.9' }), null);
});

test('a provider outage keeps the last known catalog and a cold outage keeps the legacy archive', async () => {
    let time = 0;
    let offline = false;
    const fetchImpl = async () => {
        if (offline) throw new Error('unavailable');
        return Response.json([release]);
    };
    const catalog = createCatalog({ fetchImpl, now: () => time });
    assert.match((await catalog()).html, /v0\.90\.1/);
    offline = true;
    time += 300001;
    assert.match((await catalog()).html, /v0\.90\.1/);
    const cold = createCatalog({ fetchImpl });
    assert.match((await cold()).html, /v0\.86\.55 — Бронювання, промокоди та звіти/);
    assert.match((await cold({ version: '0.83.84' })).html, /v0\.83\.84/);
});

test('cold production login, archive, year and Markdown include the shipped notes without waiting for GitHub', async () => {
    const running = { ...live, version: '0.86.56', releaseLabel: 'Актуальний журнал змін', testMode: false };
    const catalog = createCatalog({ live: running, fetchImpl: () => new Promise(() => {}) });
    const page = await catalog();
    assert.match(page.html, /^<section[^>]*><h4>v0\.86\.56 — Актуальний журнал змін/);
    assert.match(page.html, /v0\.86\.55 — Бронювання, промокоди та звіти.*Ctrl\+Z.*Завдаток за банкет.*v0\.86\.54/s);
    assert.equal((page.html.match(/<h4>/g) || []).length, 10);
    assert.equal((await catalog({ archive: true, year: '2026' })).html, page.html);
    assert.match(await catalog({ format: 'markdown' }), /## v0\.86\.56[\s\S]*## v0\.86\.55/);
    assert.match((await catalog({ after: '0.83.88' })).html, /^<section[^>]*><h4>v0\.83\.87/);
    assert.match((await catalog({ version: '0.86.55' })).html, /Попередній резерв кімнати/);
    const snapshot = require('../services/changelog-releases.json');
    assert.equal(new Set(snapshot.map(item => item.version)).size, snapshot.length);
    assert.equal(snapshot.find(item => item.version === '0.86.55').sha, '6b835ca5d961c78fb6c543349b7d4dd37bd92257');
    assert.ok(snapshot.length >= 256);
    for (const item of snapshot) {
        assert.match(item.sha, /^[a-f0-9]{40}$/);
        assert.ok(item.label && item.notes.every(note => note.title && note.text));
    }
});

test('a conflicting GitHub commit cannot replace a bundled version or duplicate it', async () => {
    const stored = require('../services/changelog-releases.json').find(item => item.version === '0.86.55');
    const wrong = { ...entry, version: stored.version };
    const other = { ...release, tag_name: TAG_PREFIX + wrong.version, body: releaseBody(wrong) };
    const catalog = createCatalog({ live: {}, fetchImpl: async () => Response.json([other, release]) });
    const page = await catalog();
    assert.match(page.html, /v0\.90\.1/);
    assert.equal((page.html.match(/<h4>v0\.86\.55/g) || []).length, 1);
    assert.match(page.html, /v0\.86\.55 — Бронювання/);
    assert.match((await catalog({ version: '0.86.56' })).html, /Актуальний журнал змін/);
    assert.equal(await catalog({ version: '0.86.57' }), null);
});

test('publication checks live identity, creates one receipt and refuses a conflicting tag', async () => {
    let current;
    let writes = 0;
    const tag = { object: { type: 'commit', sha: entry.sha } };
    const request = async (endpoint, payload) => {
        if (endpoint === '/releases') {
            writes += 1;
            assert.equal(payload.target_commitish, entry.sha);
            assert.equal(payload.draft, false);
            current = release;
            return current;
        }
        return endpoint.startsWith('/git/') ? (current ? tag : null) : current;
    };
    await assert.rejects(publishReleaseNotes({ entry, live: { ...live, commitSha: 'b'.repeat(40) }, sourceBranch: branch, request }), /exact verified/);
    assert.equal(writes, 0);
    await publishReleaseNotes({ entry, live, sourceBranch: branch, request });
    await publishReleaseNotes({ entry, live, sourceBranch: branch, request });
    assert.equal(writes, 1);
    await assert.rejects(publishReleaseNotes({ entry: { ...entry, label: 'Інший опис' }, live, sourceBranch: branch, request }), /different content/);
    assert.equal(writes, 1);
});

test('Wave 1 notes follow verified live metadata and retain the previous release', async () => {
    const running = { ...live, commitSha: 'f48df64d616837a667c7849f2931d27ba143749d', version: '0.86.57', releaseLabel: 'Афіша, файли, каталоги та знижки', testMode: false };
    const open = metadata => createCatalog({ live: metadata, fetchImpl: async () => Response.json([]) });
    const page = await open(running)();
    assert.match(page.html, /v0\.86\.57.*Знижки й промокоди.*v0\.86\.56.*v0\.86\.55/s);
    for (const override of [{ commitSha: 'b'.repeat(40) }, { testMode: true }, { sourceBranch: 'other' }, { deploymentMetadata: {} }]) {
        assert.equal(await open({ ...running, ...override })({ version: running.version }), null);
    }
});

test('the verified .57 archive keeps the expanded notes after a short publication and on later releases', async () => {
    const item = require('../services/changelog-releases.json').find(row => row.version === '0.86.57');
    assert.equal(item.sha, 'f48df64d616837a667c7849f2931d27ba143749d');
    const short = { ...item, notes: [{ title: 'Short', text: 'Short version' }] };
    const remote = { ...release, tag_name: TAG_PREFIX + item.version, target_commitish: item.sha, body: releaseBody(short) };
    const catalog = createCatalog({ live: { ...live, version: '0.86.58' }, fetchImpl: async () => Response.json([remote]) });
    const page = await catalog({ version: item.version, archive: true, year: '2026' });
    assert.match(page.html, /Арт-директор.*резюме/s);
    assert.match(page.html, /Імпорт звітів CSV/);
    assert.doesNotMatch(page.html, /Short version/);
    assert.match(await catalog({ format: 'markdown' }), /Імпорт звітів CSV/);
    const old = createCatalog({ live: { ...live, version: '0.86.56' }, fetchImpl: async () => Response.json([remote]) });
    await old();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await old({ version: item.version }), null);
});

const p1 = require('../services/changelog-releases.json').find(row => row.version === '0.86.58');
const p1Live = { ...live, version: p1.version, releaseLabel: p1.label, commitSha: p1.sha, testMode: false };
const nextLive = { ...live, version: '0.86.59', releaseLabel: 'Команда, клієнти, графік і закупівлі',
    commitSha: 'e00f915a517eaf850e5a9f5750ebabf4d4814f6c', testMode: false };
const nextNotes = require('../services/changelog-0.86.59.json');
const summaryFor = metadata => ({
    ...release, tag_name: TAG_PREFIX + metadata.version, target_commitish: metadata.commitSha,
    body: releaseBody({ version: metadata.version, label: metadata.releaseLabel, sha: metadata.commitSha,
        notes: [{ title: 'Short', text: 'Remote summary' }] })
});

test('the exact .58 archive survives a cold outage and retains all .57 items', async () => {
    assert.equal(p1.sha, 'baaaada90a4c5ede4b00757010ad2a5372052b90');
    assert.equal(p1.notes.length, 13);
    const list = createCatalog({ live: p1Live, fetchImpl: async () => { throw new Error('offline'); } });
    const page = await list();
    assert.match(page.html, /v0\.86\.58.*v0\.86\.57.*v0\.86\.56/s);
    assert.equal((await list({ version: nextLive.version })), null);
    assert.equal((await list({ version: '0.86.57' })).html.match(/<li>/g).length, 19);
    for (const note of p1.notes) assert.ok(page.html.includes(note.text), note.title);
});

test('verified .59 shows the complete .59 and .58 notes across refresh, archive, year and Markdown', async () => {
    const list = createCatalog({ live: nextLive, fetchImpl: async () =>
        Response.json([summaryFor(nextLive), summaryFor(p1Live)]) });
    assert.equal(nextNotes.length, 29);
    assert.match((await list()).html, /v0\.86\.59.*v0\.86\.58.*v0\.86\.57/s);
    await new Promise(resolve => setImmediate(resolve));
    const page = await list({ archive: true, year: '2026' });
    const markdown = await list({ format: 'markdown' });
    assert.doesNotMatch(page.html + markdown, /Remote summary/);
    for (const [version, notes] of [[nextLive.version, nextNotes], [p1.version, p1.notes]]) {
        const direct = await list({ archive: true, version });
        assert.equal(page.html.split('<h4>v' + version + ' ').length, 2);
        for (const { title, text } of notes) {
            for (const value of [title, text]) {
                assert.ok(page.html.includes(value) && direct.html.includes(value) && markdown.includes(value), value);
            }
        }
    }
});

test('the provider cannot reveal .59 early or override the identity of .58', async () => {
    for (const deployment of [p1Live, nextLive]) {
        for (const overrides of [{ testMode: true }, { deploymentMetadata: { complete: false } },
            { sourceBranch: 'preview' }, { commitSha: 'invalid' }, { releaseLabel: '' },
            { commitSha: deployment === p1Live ? live.commitSha : p1.sha }]) {
            const list = createCatalog({ live: { ...deployment, ...overrides },
                fetchImpl: async () => Response.json([summaryFor(p1Live), summaryFor(nextLive)]) });
            await list();
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(await list({ version: deployment.version }), null);
            assert.equal(await list({ version: nextLive.version }), null);
        }
    }
    const list = createCatalog({ live: p1Live, fetchImpl: async () => Response.json([summaryFor(nextLive)]) });
    await list();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(await list({ version: nextLive.version }), null);
});

const wave60Notes = require('../services/changelog-0.86.60.json');
const wave60 = {
    ...live, version: '0.86.60', releaseLabel: 'Склад, ціни, сертифікати й Помічник',
    testMode: false, commitSha: 'c'.repeat(40)
};

test('cold .60 includes the exact .59 archive and seven current entries without a provider', async () => {
    const archived = require('../services/changelog-releases.json').find(item => item.version === nextLive.version);
    assert.equal(archived.sha, nextLive.commitSha);
    assert.equal(archived.label, nextLive.releaseLabel);
    assert.equal(archived.year, '2026');
    assert.deepEqual(archived.notes, nextNotes);
    assert.equal(wave60Notes.length, 7);
    const list = createCatalog({ live: wave60, fetchImpl: async () => { throw new Error('offline'); } });
    const modal = await list();
    const archive = await list({ archive: true, year: '2026' });
    const markdown = await list({ format: 'markdown' });
    assert.match(modal.html, /v0\.86\.60.*v0\.86\.59.*v0\.86\.58.*v0\.86\.57/s);
    for (const [version, notes] of [[wave60.version, wave60Notes], [nextLive.version, nextNotes], [p1.version, p1.notes]]) {
        const direct = await list({ version });
        assert.equal(direct.html.match(/<li>/g).length, notes.length);
        assert.equal(archive.html.split('<h4>v' + version + ' ').length, 2);
        assert.equal(markdown.split('## v' + version + ' ').length, 2);
        for (const { title, text } of notes) {
            for (const value of [title, text]) {
                assert.ok([modal.html, archive.html, direct.html, markdown].every(view => view.includes(value)), value);
            }
        }
    }
});

test('short remote summaries cannot replace .60 or .59, or expose .60 before its deployment', async () => {
    const fetchImpl = async () => Response.json([summaryFor(wave60), summaryFor(nextLive), summaryFor(p1Live)]);
    const list = createCatalog({ live: wave60, fetchImpl });
    await list();
    await new Promise(resolve => setImmediate(resolve));
    const page = await list({ archive: true });
    assert.doesNotMatch(page.html, /Remote summary/);
    assert.equal((await list({ version: wave60.version })).html.match(/<li>/g).length, 7);
    assert.equal((await list({ version: nextLive.version })).html.match(/<li>/g).length, 29);
    for (const overrides of [nextLive, p1Live, { testMode: true }, { sourceBranch: 'preview' },
        { commitSha: nextLive.commitSha }, { commitSha: 'invalid' }, { releaseLabel: '' },
        { deploymentMetadata: { complete: false } }]) {
        const hidden = createCatalog({ live: { ...wave60, ...overrides }, fetchImpl });
        await hidden();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(await hidden({ version: wave60.version }), null);
    }
});
