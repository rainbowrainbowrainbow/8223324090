'use strict';

const path = require('node:path');
const { validRaster, validPdf } = require('./fileUploadValidation');
const { crc32 } = require('node:zlib');

const formats = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.pdf': 'application/pdf'
};

function validPng(data) {
    if (data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return false;
    let hasImage = false;
    for (let offset = 8; offset + 12 <= data.length;) {
        const size = data.readUInt32BE(offset);
        const end = offset + 8 + size;
        if (end + 4 > data.length || crc32(data.subarray(offset + 4, end)) !== data.readUInt32BE(end)) return false;
        const type = data.toString('latin1', offset + 4, offset + 8);
        if (offset === 8 && (type !== 'IHDR' || size !== 13 || !data.readUInt32BE(16) || !data.readUInt32BE(20))) return false;
        if (type === 'IDAT' && size) hasImage = true;
        if (type === 'IEND') return hasImage && size === 0;
        offset = end + 4;
    }
    return false;
}

// Probe the original file. Never transcode or alter the stored bytes.
async function matchesDesignFormat(mime, data) {
    if (mime === 'application/pdf') return validPdf(data);
    if (mime === 'image/svg+xml') {
        if (!/<svg(?:\s|\/?>)/.test(data.toString('utf8'))) return false;
        try {
            const metadata = await require('sharp')(data).metadata();
            return metadata.format === 'svg';
        } catch {
            return false;
        }
    }
    if (mime === 'image/png' && !validPng(data)) return false;
    return validRaster(data, mime);
}

function designMime(filename) {
    return formats[path.extname(filename).toLowerCase()];
}

module.exports = { designMime, matchesDesignFormat };
