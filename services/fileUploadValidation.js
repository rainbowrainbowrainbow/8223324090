'use strict';

const rasterTypes = {
    'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif'
};

async function validRaster(bytes, mime) {
    const expected = rasterTypes[mime];
    if (!expected || !Buffer.isBuffer(bytes) || !bytes.length) return false;
    // Restrict decoding to the requested container. Never feed a disguised SVG to a renderer.
    const prefix = bytes.toString('latin1', 0, 12);
    if (expected === 'jpeg' && !prefix.startsWith('\xff\xd8\xff')) return false;
    if (expected === 'png' && !prefix.startsWith('\x89PNG\r\n\x1a\n')) return false;
    if (expected === 'gif' && !/^GIF8[79]a/.test(prefix)) return false;
    if (expected === 'webp' && !(prefix.startsWith('RIFF') && prefix.endsWith('WEBP'))) return false;
    try {
        const image = require('sharp')(bytes, { failOn: 'error' });
        const meta = await image.metadata();
        if (meta.format !== expected || !meta.width || !meta.height) return false;
        // Decode into a small probe. The uploaded bytes, EXIF and animation remain untouched.
        await image.resize(16, 16, { fit: 'inside', withoutEnlargement: true }).raw().toBuffer();
        return true;
    } catch {
        return false;
    }
}

function validPdf(bytes) {
    if (!Buffer.isBuffer(bytes) || !bytes.toString('latin1', 0, 8).startsWith('%PDF-')) return false;
    // Support traditional xref tables and cross-reference streams, including incremental saves.
    const tail = bytes.toString('latin1', Math.max(0, bytes.length - 2048));
    const end = /startxref\s+(\d+)\s+%%EOF[\s\0]*$/.exec(tail);
    if (!end) return false;
    const offset = Number(end[1]);
    return offset > 0 && offset < bytes.length && /^(?:xref\b|\d+\s+\d+\s+obj\b)/.test(bytes.toString('latin1', offset, offset + 64));
}

// Inspect only the container. Do not extract or inflate untrusted archives.
function validDocumentContainer(extension, bytes) {
    const ext = String(extension).toLowerCase().replace(/^\./, '');
    if (ext === 'pdf') return validPdf(bytes);
    if (!['docx', 'xlsx', 'pptx', 'zip'].includes(ext)) return true;
    if (!Buffer.isBuffer(bytes) || bytes.length < 22) return false;
    // Password-protected Office documents can be wrapped in a compound file.
    if (ext !== 'zip' && bytes.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1') {
        return bytes.includes(Buffer.from('EncryptedPackage', 'utf16le'));
    }
    // A terminal directory record is followed by at most 65535 bytes of ZIP comment.
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
        if (bytes.readUInt32LE(i) !== 0x06054b50 || i + 22 + bytes.readUInt16LE(i + 20) !== bytes.length) continue;
        const entries = bytes.readUInt16LE(i + 10);
        if (!entries) return ext === 'zip' && bytes.readUInt32LE(i + 12) === 0;
        const directory = bytes.readUInt32LE(i + 16);
        if (directory + 46 > i || bytes.readUInt32LE(directory) !== 0x02014b50) return false;
        if (ext === 'zip') return true;
        const names = bytes.subarray(directory, i);
        return names.includes('[Content_Types].xml') && names.includes({ docx: 'word/', xlsx: 'xl/', pptx: 'ppt/' }[ext]);
    }
    return false;
}

module.exports = { validRaster, validPdf, validDocumentContainer };
