const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const profileAvatarStorage = require('../services/profileAvatarStorage');

const PNG_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('avatar-bytes')]);
const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg-bytes-padding')]);
const GIF_BYTES = Buffer.from('GIF89a-gif-bytes-padding');
const WEBP_BYTES = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);
const HEIC_BYTES = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.from('padding-bytes')]);

function file(overrides = {}) {
    const buffer = overrides.buffer || PNG_BYTES;
    return {
        originalname: 'avatar.png',
        mimetype: 'image/png',
        size: buffer.length,
        buffer,
        ...overrides
    };
}

function listen(app) {
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
        });
    });
}

function close(server) {
    return new Promise((resolve, reject) => {
        server.close(err => (err ? reject(err) : resolve()));
    });
}

async function request(baseUrl, routePath) {
    const response = await fetch(`${baseUrl}${routePath}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    return {
        status: response.status,
        body: bytes,
        headers: response.headers
    };
}

describe('profile avatar storage and file policy', () => {
    const tempDirs = [];
    const servers = [];

    afterEach(async () => {
        await Promise.all(servers.splice(0).map(({ server }) => close(server)));
        await Promise.all(tempDirs.map(dir => fsp.rm(dir, { recursive: true, force: true })));
        tempDirs.length = 0;
    });

    it('stores profile avatars in Postgres when a query client is provided', async () => {
        const queries = [];
        const upload = file();
        const query = {
            query: async (text, params) => {
                queries.push({ text: String(text), params });
                return { rows: [], rowCount: 1 };
            }
        };

        const stored = await profileAvatarStorage.uploadProfileAvatarWithFallback(upload, {
            username: 'Sergey',
            query
        });

        assert.equal(stored.provider, 'postgres');
        assert.equal(stored.bucket, 'profile_avatar_blobs');
        assert.match(stored.key, /^users\/sergey\/.+-avatar\.png$/);
        assert.match(stored.publicUrl, /^\/uploads\/profile-avatars\/users\/sergey\/.+-avatar\.png$/);
        assert.equal(stored.contentType, 'image/png');
        assert.equal(stored.checksum, profileAvatarStorage.checksumSha256(upload.buffer));
        assert.match(queries[0].text, /INSERT INTO profile_avatar_blobs/);
        assert.equal(queries[0].params[0], 'Sergey');
        assert.equal(queries[0].params[1], stored.key);
        assert.equal(queries[0].params[2], 'avatar.png');
        assert.equal(queries[0].params[3], 'image/png');
        assert.equal(queries[0].params[4], upload.buffer.length);
        assert.deepEqual(queries[0].params[5], upload.buffer);
        assert.equal(queries[0].params[6], stored.checksum);
    });

    it('keeps local fallback for legacy or dev-only avatar writes', async () => {
        const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'event-genix-profile-avatar-'));
        tempDirs.push(tempDir);

        const stored = await profileAvatarStorage.uploadProfileAvatarWithFallback(file({
            originalname: 'me.webp',
            mimetype: 'image/webp',
            buffer: WEBP_BYTES
        }), {
            username: 'Sergey',
            localDir: tempDir
        });

        assert.equal(stored.provider, 'local');
        assert.equal(stored.contentType, 'image/webp');
        assert.match(stored.publicUrl, /^\/uploads\/profile-avatars\/.+-sergey-me\.webp$/);
        assert.equal(fs.existsSync(stored.path), true);
    });

    it('serves Postgres-backed avatar blobs under the legacy public upload path', async () => {
        const storageKey = 'users/sergey/1700000000000-avatar.png';
        const blob = Buffer.from('avatar-db-bytes');
        const app = express();
        app.get('/uploads/profile-avatars/*', profileAvatarStorage.buildProfileAvatarBlobFallbackHandler({
            query: async (text, params) => {
                assert.match(String(text), /FROM profile_avatar_blobs/);
                assert.equal(params[0], storageKey);
                return {
                    rows: [{
                        id: 1,
                        username: 'Sergey',
                        storage_key: storageKey,
                        original_name: 'avatar.png',
                        content_type: 'image/png',
                        file_size: blob.length,
                        data: blob,
                        checksum_sha256: 'sum'
                    }],
                    rowCount: 1
                };
            }
        }));
        app.get('/uploads/profile-avatars/*', (req, res) => res.status(404).send('fallback'));

        const started = await listen(app);
        servers.push(started);

        const res = await request(started.baseUrl, profileAvatarStorage.publicProfileAvatarUrl(storageKey));
        assert.equal(res.status, 200);
        assert.deepEqual(res.body, blob);
        assert.equal(res.headers.get('content-type'), 'image/png');
        assert.equal(res.headers.get('content-length'), String(blob.length));
        assert.match(String(res.headers.get('content-disposition') || ''), /^inline;/);
        assert.match(String(res.headers.get('cache-control') || ''), /max-age=300/);
    });

    it('falls through to legacy static handling when no Postgres avatar blob exists', async () => {
        const app = express();
        app.get('/uploads/profile-avatars/*', profileAvatarStorage.buildProfileAvatarBlobFallbackHandler({
            query: async () => ({ rows: [], rowCount: 0 })
        }));
        app.get('/uploads/profile-avatars/*', (req, res) => res.status(204).set('x-avatar-fallback', 'legacy').end());

        const started = await listen(app);
        servers.push(started);

        const res = await request(started.baseUrl, '/uploads/profile-avatars/legacy-avatar.png');
        assert.equal(res.status, 204);
        assert.equal(res.headers.get('x-avatar-fallback'), 'legacy');
    });

    it('rejects SVG, non-image bytes and oversize avatars', () => {
        assert.throws(
            () => profileAvatarStorage.validateProfileAvatarFile(file({ originalname: 'bad.svg', mimetype: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>') })),
            /JPG|PNG|WebP|GIF|Підтрим/
        );
        assert.throws(
            () => profileAvatarStorage.validateProfileAvatarFile(file({ originalname: 'avatar.jpg', mimetype: 'image/jpeg', buffer: Buffer.from('%PDF-1.7 not an image at all') })),
            /JPG|PNG|WebP|GIF|Підтрим/
        );
        assert.throws(
            () => profileAvatarStorage.validateProfileAvatarFile(file({ size: profileAvatarStorage.MAX_AVATAR_BYTES + 1 })),
            err => err.statusCode === 413 && /5/.test(err.message)
        );
        assert.throws(() => profileAvatarStorage.validateProfileAvatarFile(file({ buffer: Buffer.alloc(0), size: 0 })), /Порожній/);
    });

    // iOS / browser name and MIME combinations from the mobile audit (REPORT.md section P1).
    const IOS_TABLE = [
        ['IMG_1234.JPG', 'image/jpeg', JPEG_BYTES, 'jpg', 'image/jpeg'],
        ['IMG_1234.HEIC', 'image/jpeg', JPEG_BYTES, 'jpg', 'image/jpeg'],
        ['IMG_1234.HEIC', 'image/heic', JPEG_BYTES, 'jpg', 'image/jpeg'],
        ['IMG_1234.HEIC', '', JPEG_BYTES, 'jpg', 'image/jpeg'],
        ['image', 'image/jpeg', JPEG_BYTES, 'jpg', 'image/jpeg'],
        ['image.jpg', 'image/pjpeg', JPEG_BYTES, 'jpg', 'image/jpeg'],
        ['IMG.JPG', 'image/jpg', JPEG_BYTES, 'jpg', 'image/jpeg'],
        ['photo.png', 'image/jpeg', PNG_BYTES, 'png', 'image/png'],
        ['avatar', '', WEBP_BYTES, 'webp', 'image/webp'],
        ['anim.jpeg', 'application/octet-stream', GIF_BYTES, 'gif', 'image/gif']
    ];
    for (const [originalname, mimetype, buffer, ext, contentType] of IOS_TABLE) {
        it(`accepts valid image bytes sent as ${originalname || '(no name)'} / ${mimetype || '(empty mime)'}`, () => {
            const result = profileAvatarStorage.validateProfileAvatarFile(file({ originalname, mimetype, buffer }));
            assert.deepEqual(result, { ext, contentType });
        });
    }

    it('rejects non-image bytes even with an image name and MIME', () => {
        for (const [originalname, mimetype] of [['IMG_1.jpg', 'image/jpeg'], ['IMG_1.HEIC', 'image/heic'], ['x.png', 'image/png']]) {
            assert.throws(
                () => profileAvatarStorage.validateProfileAvatarFile(file({ originalname, mimetype, buffer: Buffer.from('plain text pretending to be a photo') })),
                err => err.statusCode === 400 && /JPG|PNG|WebP|GIF/.test(err.message)
            );
        }
    });

    it('gives a clear message for real HEIC bytes', () => {
        assert.throws(
            () => profileAvatarStorage.validateProfileAvatarFile(file({ originalname: 'IMG_1.HEIC', mimetype: 'image/heic', buffer: HEIC_BYTES })),
            err => err.statusCode === 400 && /HEIC/.test(err.message)
        );
    });

    it('derives the stored extension from the bytes, not from the file name', async () => {
        const queries = [];
        const stored = await profileAvatarStorage.uploadProfileAvatarWithFallback(file({ originalname: 'IMG_1234.HEIC', mimetype: 'image/jpeg', buffer: JPEG_BYTES }), {
            username: 'zhenya',
            query: { query: async (text, params) => { queries.push(params); return { rows: [], rowCount: 1 }; } }
        });
        assert.match(stored.key, /-IMG_1234\.jpg$/);
        assert.equal(stored.contentType, 'image/jpeg');
        assert.equal(queries[0][2], 'IMG_1234.jpg');
        assert.equal(queries[0][3], 'image/jpeg');
    });
});
