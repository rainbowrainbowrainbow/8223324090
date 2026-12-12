'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { computeSquareCrop, looksLikeImage, prepare, MESSAGES } = require('../js/avatar-image');

test('landscape photos are cut to the centred square and scaled to 512', () => {
    assert.deepEqual(computeSquareCrop(4032, 3024), { sx: 504, sy: 0, side: 3024, outSide: 512 });
});

test('portrait photos are cut to the centred square', () => {
    assert.deepEqual(computeSquareCrop(3024, 4032), { sx: 0, sy: 504, side: 3024, outSide: 512 });
});

test('small images are never upscaled', () => {
    assert.deepEqual(computeSquareCrop(300, 200), { sx: 50, sy: 0, side: 200, outSide: 200 });
    assert.deepEqual(computeSquareCrop(512, 512), { sx: 0, sy: 0, side: 512, outSide: 512 });
});

test('a custom maximum side is honoured', () => {
    assert.equal(computeSquareCrop(4000, 4000, 1024).outSide, 1024);
});

test('invalid dimensions are rejected', () => {
    assert.equal(computeSquareCrop(0, 100), null);
    assert.equal(computeSquareCrop(NaN, 100), null);
});

test('image detection tolerates empty MIME types sent by iOS', () => {
    assert.equal(looksLikeImage({ type: 'image/jpeg', name: 'a.heic' }), true);
    assert.equal(looksLikeImage({ type: '', name: 'IMG_1234.HEIC' }), true);
    assert.equal(looksLikeImage({ type: 'image/heic', name: 'x' }), true);
    assert.equal(looksLikeImage({ type: 'application/pdf', name: 'a.jpg' }), false);
    assert.equal(looksLikeImage({ type: '', name: 'notes.txt' }), false);
});

test('non-image files fail with a Ukrainian message', async () => {
    await assert.rejects(() => prepare({ type: 'text/plain', name: 'a.txt' }), error => {
        assert.equal(error.code, 'notImage');
        assert.equal(error.userMessage, MESSAGES.notImage);
        return /[А-Яа-яІіЇїЄє]/.test(error.userMessage);
    });
});
