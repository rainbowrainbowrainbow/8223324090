// Reads the multipart body chat-page.js builds for an upload. Same get() as FormData.
function parseMultipart(body, contentType) {
    const boundary = /boundary=(.+)$/.exec(contentType || '');
    if (!boundary) throw new Error('No multipart boundary in: ' + contentType);
    const raw = Buffer.from(body).toString('latin1');
    const parts = raw.split('--' + boundary[1]);
    if (parts.shift() !== '' || parts.pop() !== '--\r\n') throw new Error('Broken multipart body');
    const fields = new Map();
    for (const part of parts) {
        const split = part.indexOf('\r\n\r\n');
        const head = Buffer.from(part.slice(0, split), 'latin1').toString('utf8');
        const bytes = Buffer.from(part.slice(split + 4, -2), 'latin1');
        const name = /[; ]name="([^"]*)"/.exec(head)[1];
        const filename = /filename="([^"]*)"/.exec(head);
        const type = /Content-Type: (.+)/i.exec(head);
        fields.set(name, filename ? { name: filename[1], type: type && type[1].trim(), bytes } : bytes.toString('utf8'));
    }
    return { get: (name) => (fields.has(name) ? fields.get(name) : null), names: () => [...fields.keys()] };
}

module.exports = { parseMultipart };
