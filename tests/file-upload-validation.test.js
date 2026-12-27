'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validRaster, validDocumentContainer } = require('../services/fileUploadValidation');

test('upload validation reads actual raster contents and preserves orientation metadata', async () => {
    const sharp = require('sharp');
    const source = sharp({ create: { width: 50, height: 30, channels: 3, background: 'red' } });
    for (const type of ['jpeg', 'png', 'webp', 'gif']) {
        const bytes = await source.clone().withMetadata({ orientation: 6 }).toFormat(type).toBuffer();
        const original = Buffer.from(bytes);
        assert.equal(await validRaster(bytes, 'image/' + type), true, type);
        assert.equal(await validRaster(bytes.subarray(0, 14), 'image/' + type), false, type);
        assert.equal(await validRaster(bytes, type === 'png' ? 'image/jpeg' : 'image/png'), false);
        assert.ok(bytes.equals(original));
        if (type === 'jpeg') assert.equal((await sharp(bytes).metadata()).orientation, 6);
    }
});

test('document containers distinguish a workbook, its archive and a renamed or incomplete file', async () => {
    const { Workbook } = require('exceljs');
    const book = new Workbook();
    book.addWorksheet('Test').addRow(['Тестова таблиця']);
    const bytes = Buffer.from(await book.xlsx.writeBuffer());
    assert.equal(validDocumentContainer('.XLSX', bytes), true);
    assert.equal(validDocumentContainer('zip', bytes), true);
    assert.equal(validDocumentContainer('docx', bytes), false);
    assert.equal(validDocumentContainer('pptx', bytes), false);
    assert.equal(validDocumentContainer('xlsx', bytes.subarray(0, bytes.length - 2)), false);
    for (const extension of ['pdf', 'docx', 'xlsx', 'pptx', 'zip']) {
        assert.equal(validDocumentContainer(extension, Buffer.from('broken')), false, extension);
    }
    // Module-specific allowlists remain separate.
    assert.equal(validDocumentContainer('txt', Buffer.from('hello')), true);
});
