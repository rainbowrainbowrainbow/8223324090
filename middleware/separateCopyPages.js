'use strict';

// Addresses that differ in a buyer's separate copy (services/separateCopy.js). Everywhere else these
// requests pass through untouched. Mount before the changelog and before express.static of the repository root.
const QRCode = require('qrcode');
const { isSeparateCopy } = require('../services/separateCopy');

function separateCopyPages(req, res, next) {
    if (!isSeparateCopy() || (req.method !== 'GET' && req.method !== 'HEAD')) return next();

    // The sales site tells about the first business and belongs to the seller of the CRM.
    if (/^\/landing(?:\/|$)/i.test(req.path)) return res.redirect(302, '/');

    // The list of changes names the first company's parks and people.
    if (/^\/changelog(?:\/|$)/i.test(req.path)) return res.redirect(302, '/');
    // The page of the first owner's other business.
    if (/^\/maysternya-doli\/?$/i.test(req.path)) return res.redirect(302, '/');
    // Search engines must not index the buyer's CRM or follow the first company's address.
    if (/^\/robots\.txt$/i.test(req.path)) return res.type('text/plain').send('User-agent: *\nDisallow: /\n');
    if (/^\/sitemap\.xml$/i.test(req.path)) return res.status(404).type('text/plain').send('Not found');

    // The saved picture leads to the first company's CRM, so the copy draws its own address.
    if (req.path === '/images/install-qr.svg') {
        const host = req.get('host') || '';
        if (!/^[a-z0-9.-]+(?::\d{1,5})?$/i.test(host)) return res.status(400).end();
        return QRCode.toString(`${req.protocol}://${host}/install`, { type: 'svg', margin: 4, errorCorrectionLevel: 'M' })
            .then(svg => res.set('Cache-Control', 'no-store').type('svg').send(svg), next);
    }
    return next();
}

module.exports = { separateCopyPages };
