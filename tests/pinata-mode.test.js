const test = require('node:test');
const assert = require('node:assert/strict');

const {
    CLIENT_PINATA_FILLER_NUMBER,
    CLIENT_PINATA_FILLER_LABEL,
    normalizePinataFields,
    buildPinataServices,
    isClientPinataFiller,
    isClientOwnedPinataFiller
} = require('../services/pinataMode');

test('client pinata normalizes as service and clears park filler', () => {
    const result = normalizePinataFields({
        pinataMode: 'client',
        pinataFiller: '1M',
        pinataNumber: 'P-014',
        pinataFillerNumber: 'F-008',
        clientPinataServicePrice: '500',
        clientPinataServiceNote: 'client brings own pinata'
    });

    assert.equal(result.error, undefined);
    assert.equal(result.pinataMode, 'client');
    assert.equal(result.pinataNumber, 'P-014');
    assert.equal(result.pinataFillerNumber, 'F-008');
    assert.equal(result.pinataFiller, null);
    assert.equal(result.clientPinataServicePrice, 500);
    assert.equal(result.clientPinataServiceNote, 'client brings own pinata');
});

test('park pinata keeps filler and clears client service fields', () => {
    const result = normalizePinataFields({
        pinataMode: 'park',
        pinataFiller: '2XL',
        pinataNumber: 'P-021',
        pinataFillerNumber: 'F-002',
        clientPinataServicePrice: '300',
        clientPinataServiceNote: 'stale client note'
    });

    assert.equal(result.error, undefined);
    assert.equal(result.pinataMode, 'park');
    assert.equal(result.pinataNumber, 'P-021');
    assert.equal(result.pinataFillerNumber, 'F-002');
    assert.equal(result.pinataFiller, '2XL');
    assert.equal(result.clientPinataServicePrice, null);
    assert.equal(result.clientPinataServiceNote, null);
});

test('park pinata supports client-owned filler without client pinata service', () => {
    assert.equal(isClientOwnedPinataFiller(CLIENT_PINATA_FILLER_NUMBER), true);
    assert.equal(isClientOwnedPinataFiller(CLIENT_PINATA_FILLER_LABEL), true);
    assert.equal(isClientPinataFiller(CLIENT_PINATA_FILLER_NUMBER), false);

    const result = normalizePinataFields({
        pinataMode: 'park',
        pinataFiller: CLIENT_PINATA_FILLER_NUMBER,
        pinataFillerNumber: 'F-002',
        pinataNumber: 'P-021',
        clientPinataServicePrice: '300'
    });

    assert.equal(result.error, undefined);
    assert.equal(result.pinataMode, 'park');
    assert.equal(result.pinataNumber, 'P-021');
    assert.equal(result.pinataFillerNumber, CLIENT_PINATA_FILLER_NUMBER);
    assert.equal(result.pinataFiller, null);
    assert.equal(result.clientPinataServicePrice, null);
    assert.deepEqual(buildPinataServices(result), []);
});

test('legacy exact client filler token infers client service', () => {
    assert.equal(isClientPinataFiller('Клієнта'), true);

    const result = normalizePinataFields({
        pinataFiller: 'Клієнта',
        category: 'pinata'
    });

    assert.equal(result.pinataMode, 'client');
    assert.equal(result.pinataFiller, null);
});

test('pinata_own product infers client service', () => {
    const result = normalizePinataFields({
        programId: 'pinata_own',
        category: 'custom',
        clientPinataServicePrice: 300
    });

    assert.equal(result.pinataMode, 'client');
    assert.equal(result.clientPinataServicePrice, 300);
});

test('none mode clears all pinata-specific fields', () => {
    const result = normalizePinataFields({
        pinataMode: 'none',
        pinataNumber: 'P-999',
        pinataFillerNumber: 'F-999',
        pinataFiller: '1L',
        clientPinataServicePrice: 200,
        clientPinataServiceNote: 'stale'
    });

    assert.equal(result.pinataMode, 'none');
    assert.equal(result.pinataNumber, null);
    assert.equal(result.pinataFillerNumber, null);
    assert.equal(result.pinataFiller, null);
    assert.equal(result.clientPinataServicePrice, null);
    assert.equal(result.clientPinataServiceNote, null);
});

test('negative client service price is rejected', () => {
    const result = normalizePinataFields({
        pinataMode: 'client',
        clientPinataServicePrice: -1
    });

    assert.match(result.error, /non-negative/);
});

test('service breakdown is emitted only for client pinata mode', () => {
    const client = buildPinataServices({
        pinataMode: 'client',
        clientPinataServicePrice: 450,
        clientPinataServiceNote: 'own pinata'
    });
    const park = buildPinataServices({ pinataMode: 'park', pinataFiller: '1M' });

    assert.deepEqual(client, [{
        type: 'client_pinata_service',
        label: 'Клієнтська піньята',
        price: 450,
        note: 'own pinata'
    }]);
    assert.deepEqual(park, []);
});

test('the server calls a pinata what the booking form calls one', () => {
    const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'js', 'booking.js'), 'utf8');
    const start = source.indexOf('function isPinataProgram(');
    const inForm = new Function(source.slice(start, source.indexOf('\n}\n', start) + 2) + '; return isPinataProgram;')();
    for (const product of [{ category: 'pinata' }, { id: 'pinata_own' }, { id: 'my_pinata' }, { name: 'Майстер-клас «Розпис піньяти»' }, { code: 'ПІН+' },
        { label: 'PINATA(15)' }, { name: 'Квест', category: 'quest', id: 'q1' }, {}]) {
        assert.equal(require('../services/pinataMode').isPinataInForm(product), inForm(product), JSON.stringify(product));
    }
});
