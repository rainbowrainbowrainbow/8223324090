const PINATA_MODES = new Set(['none', 'park', 'client']);
const CLIENT_PINATA_FILLER_NUMBER = 'client_filler';
const CLIENT_PINATA_FILLER_LABEL = 'Свій наповнювач клієнта';
const CLIENT_OWN_FILLER_VALUES = new Set([
    CLIENT_PINATA_FILLER_NUMBER,
    CLIENT_PINATA_FILLER_LABEL.toLowerCase(),
    'наповнювач клієнта',
    'свій наповнювач'
]);
const CLIENT_PINATA_FILLERS = new Set([
    'client',
    'own',
    'own pinata',
    'customer',
    'customer pinata',
    'клієнт',
    'клієнта',
    'клієнтська',
    'своя',
    'власна'
]);

function cleanString(value, maxLength = 500) {
    if (value === undefined || value === null) return null;
    const text = String(value).trim();
    if (!text) return null;
    return text.slice(0, maxLength);
}

function normalizeMode(value) {
    const mode = cleanString(value, 20)?.toLowerCase();
    return PINATA_MODES.has(mode) ? mode : null;
}

function isClientPinataFiller(value) {
    const normalized = cleanString(value, 80)?.toLowerCase();
    return !!normalized && CLIENT_PINATA_FILLERS.has(normalized);
}

function isClientOwnedPinataFiller(value) {
    const normalized = cleanString(value, 80)?.toLowerCase();
    return !!normalized && CLIENT_OWN_FILLER_VALUES.has(normalized);
}

// What the booking form calls a pinata: isPinataProgram in js/booking.js. It offers the choice «client's own» and a price by
// hand for these programmes, also for a workshop that only has a pinata in its name.
function isPinataInForm(product = {}) {
    if (String(product.category || '').trim().toLowerCase() === 'pinata') return true;
    if (String(product.id || '').toLowerCase().includes('pinata')) return true;
    const text = [product.code, product.label, product.name].filter(Boolean).join(' ').toLocaleLowerCase('uk-UA');
    return text.includes('pinata') || text.includes('пін');
}

// Match the operational model numbers used by PinataNumbers in js/ui.js.
function normalizePinataNumber(value) {
    const number = String(value ?? '').replace(/\s+/g, ' ').trim()
        .replace(/^(?:№|#)\s*/u, '')
        .replace(/^P\s+(\d+)$/i, 'P-$1')
        .trim();
    const legacy = number.match(/^P-(\d{1,3})$/i);
    const id = legacy ? Number(legacy[1]) : 0;
    return id >= 1 && id <= 36 ? String(500 + id) : number;
}

function pinataNumberFromBooking(booking, extra) {
    return normalizePinataNumber(booking.pinataNumber ?? booking.pinata_number)
        || normalizePinataNumber(extra.pinataNumber ?? extra.pinata_number)
        || [booking.label, booking.programName ?? booking.program_name, booking.programCode ?? booking.program_code]
            .map(value => {
                const text = String(value ?? '');
                const match = text.match(/(?:№|#)\s*((?:P[-\s]?)?\d{1,4})/iu)
                    || text.match(/\b(P[-\s]?\d{1,4})\b/iu);
                return normalizePinataNumber(match?.[1]);
            }).find(Boolean)
        || '';
}

function normalizeServicePrice(value) {
    if (value === undefined || value === null || value === '') return { value: null };
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount < 0) {
        return { error: 'clientPinataServicePrice must be a non-negative number' };
    }
    return { value: Math.round(amount * 100) / 100 };
}

function inferPinataMode(payload = {}, filler, clientOwnedFiller = false) {
    const explicit = normalizeMode(payload.pinataMode ?? payload.pinata_mode);
    if (explicit) return explicit;

    if (isClientPinataFiller(filler)) return 'client';

    const programId = cleanString(payload.programId ?? payload.program_id, 120);
    const category = cleanString(payload.category, 80);
    if (programId === 'pinata_own') return 'client';
    if (category === 'pinata' || programId === 'pinata' || programId === 'pinata_custom') return 'park';
    if (filler || clientOwnedFiller) return 'park';
    return 'none';
}

function normalizePinataFields(payload = {}) {
    const rawFiller = cleanString(payload.pinataFiller ?? payload.pinata_filler, 80);
    const pinataNumber = cleanString(payload.pinataNumber ?? payload.pinata_number, 80);
    const rawFillerNumber = cleanString(payload.pinataFillerNumber ?? payload.pinata_filler_number, 80);
    const clientOwnedFiller = isClientOwnedPinataFiller(rawFiller) || isClientOwnedPinataFiller(rawFillerNumber);
    const pinataFillerNumber = clientOwnedFiller ? CLIENT_PINATA_FILLER_NUMBER : rawFillerNumber;
    const mode = inferPinataMode(payload, rawFiller, clientOwnedFiller);
    const priceResult = normalizeServicePrice(payload.clientPinataServicePrice ?? payload.client_pinata_service_price);
    if (priceResult.error) return { error: priceResult.error };

    if (mode === 'client') {
        return {
            pinataMode: 'client',
            pinataNumber,
            pinataFillerNumber,
            pinataFiller: null,
            clientPinataServicePrice: priceResult.value,
            clientPinataServiceNote: cleanString(payload.clientPinataServiceNote ?? payload.client_pinata_service_note, 1000)
        };
    }

    if (mode === 'park') {
        return {
            pinataMode: 'park',
            pinataNumber,
            pinataFillerNumber,
            pinataFiller: (clientOwnedFiller || isClientPinataFiller(rawFiller)) ? null : rawFiller,
            clientPinataServicePrice: null,
            clientPinataServiceNote: null
        };
    }

    return {
        pinataMode: 'none',
        pinataNumber: null,
        pinataFillerNumber: null,
        pinataFiller: null,
        clientPinataServicePrice: null,
        clientPinataServiceNote: null
    };
}

function buildPinataServices(pinataFields) {
    if (!pinataFields || pinataFields.pinataMode !== 'client') return [];
    return [{
        type: 'client_pinata_service',
        label: 'Клієнтська піньята',
        price: pinataFields.clientPinataServicePrice ?? 0,
        note: pinataFields.clientPinataServiceNote || null
    }];
}

module.exports = {
    isPinataInForm,
    CLIENT_PINATA_FILLER_NUMBER,
    CLIENT_PINATA_FILLER_LABEL,
    normalizePinataFields,
    normalizePinataNumber,
    pinataNumberFromBooking,
    buildPinataServices,
    isClientPinataFiller,
    isClientOwnedPinataFiller
};
