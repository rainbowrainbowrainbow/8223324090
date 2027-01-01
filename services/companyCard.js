'use strict';

/**
 * The company card: name, address, phone, site, mail, sign and Microsoft Clarity code of the
 * business this copy of the CRM belongs to. The only reader and writer of these settings.
 *
 * It is the record the auto catalogs already had. Until the whole card is saved (`full`), a record
 * changes only the auto catalogs and everything else keeps the first business's own wording.
 * The card is kept in memory: menus, pages and messages read it without waiting for the database.
 */
const FIRST = require('../config/firstCompanyTexts');
const { isSeparateCopy } = require('./separateCopy');
const { createLogger } = require('../utils/logger');

const log = createLogger('CompanyCard');
const COMPANY_KEY = 'catalog_company:event_genix';
const LOGO_KEY = 'company_logo:event_genix';
const CATALOG_LIMITS = Object.freeze({ name: 60, address: 90, phone: 40 });
const LIMITS = Object.freeze({ ...CATALOG_LIMITS, website: 120, email: 120, clarityId: 20 });
// What the act of completed work prints in a buyer's separate copy. The first business keeps its own wording.
const DOCUMENT_LIMITS = Object.freeze({ documentName: 120, documentCode: 10, documentIban: 29, documentAddress: 160 });
const MAX_LOGO_BYTES = 300 * 1024;
const REFRESH_MS = 60_000;
const LOGO_FIRST = 'first';
const LOGO_CUSTOM = 'custom';
const LOGO_NONE = 'none';

const FIRST_CARD = Object.freeze({ ...FIRST.CARD, logo: LOGO_FIRST, logoData: '' });
const UPSERT = 'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value';

const NO_DOCUMENTS = Object.freeze(Object.fromEntries(Object.keys(DOCUMENT_LIMITS).map(field => [field, ''])));

let state = { card: FIRST_CARD, documents: NO_DOCUMENTS, full: false, signature: '' };
let texts = companyTexts(FIRST_CARD);
let revision = 0;
let loadedAt = 0;
let source = null;
let refreshing = null;

function oneLine(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function fields(input, limits) {
    const result = {};
    for (const [field, limit] of Object.entries(limits)) {
        const value = input?.[field] ?? '';
        if (typeof value !== 'string') return null;
        result[field] = oneLine(value);
        if (result[field].length > limit) return null;
    }
    return result.name ? result : null;
}

/** Saved document details; anything unreadable counts as not filled in. */
function storedDocuments(stored) {
    return Object.freeze(Object.fromEntries(Object.entries(DOCUMENT_LIMITS).map(([field, limit]) => {
        const value = typeof stored?.[field] === 'string' ? oneLine(stored[field]) : '';
        return [field, value.length > limit ? '' : value];
    })));
}

/** Ukrainian IBAN with its check digits, so a slip of one digit never reaches a printed act. */
function validIban(value) {
    if (!/^UA\d{27}$/.test(value)) return false;
    const digits = `${value.slice(4)}3010${value.slice(2, 4)}`;
    return [...digits].reduce((rest, digit) => (rest * 10 + Number(digit)) % 97, 0) === 1;
}

/** An absent field keeps the saved value, as a page opened before the update does not send it. */
function documentsFromForm(input, current) {
    const result = {};
    for (const [field, limit] of Object.entries(DOCUMENT_LIMITS)) {
        const value = input[field] ?? current[field];
        if (typeof value !== 'string') throw cardError('Перевірте реквізити для документів.');
        result[field] = field === 'documentIban' ? value.replace(/\s+/g, '').toUpperCase() : oneLine(value);
        if (field === 'documentCode' && result[field] && !/^(\d{8}|\d{10})$/.test(result[field])) {
            throw cardError('Код має 8 цифр для ТОВ або 10 цифр для ФОП.');
        }
        if (field === 'documentIban' && result[field] && !validIban(result[field])) {
            throw cardError('Перевірте рахунок IBAN: UA і 27 цифр.');
        }
        if (result[field].length > limit) throw cardError('Назва для документів має бути до 120 символів, адреса до 160.');
    }
    return result;
}

function parse(raw) {
    try { return JSON.parse(raw); } catch { return null; }
}

/** «example.com» becomes an address a browser can open; null when it is not a site at all. */
function websiteUrl(value) {
    if (!value) return '';
    try {
        const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`);
        if (!['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.') || url.username) return null;
        return url.pathname === '/' && !url.search && !url.hash ? url.origin : url.href;
    } catch {
        return null;
    }
}

/** PNG and JPEG only: the banquet PDF cannot draw anything else. */
function logoImage(value) {
    const [, type, base64] = /^data:image\/(png|jpeg);base64,([a-z0-9+/]+={0,2})$/i.exec(value) || [];
    if (!base64) return null;
    const bytes = Buffer.from(base64, 'base64');
    const signature = type.toLowerCase() === 'png' ? '89504e470d0a1a0a' : 'ffd8ff';
    return bytes.length <= MAX_LOGO_BYTES && bytes.toString('hex', 0, signature.length / 2) === signature ? bytes : null;
}

/** Wording for one card. A group stays as the first business wrote it while its field is unchanged. */
function companyTexts(card) {
    const { name, address, phone, website, email } = card;
    const quoted = `«${name}»`;
    const byName = name === FIRST.CARD.name ? FIRST.NAME_TEXTS : {
        shortName: name,
        brand: name,
        brandOf: `компанії ${quoted}`,
        brandWithKind: `компанії ${quoted}`,
        legalName: quoted,
        venueName: name,
        nameIn: `у компанії ${quoted}`,
        nameOf: `компанії ${quoted}`,
        timelineName: 'Таймлайн',
        productsTitle: `Продукти ${quoted}`,
        productsSubtitle: 'Операційний продуктовий блок: послуги, кухня та каталоги.',
        postIn: `від ${quoted}`,
        postTo: `до ${quoted}`,
        postSign: name,
        marketerOf: `компанії ${quoted}, яка проводить дитячі свята`,
        hashtag: `#${name.replace(/[^\p{L}\p{N}_]/gu, '')}`,
        hashtagHint: `#${name.replace(/[^\p{L}\p{N}_]/gu, '')}`,
        departmentTo: '',
        // The seasonal pictures of certificates and catalog covers have the first business's sign drawn in.
        seasonArt: false,
        receiptBot: ''
    };
    const byAddress = address === FIRST.CARD.address ? FIRST.ADDRESS_TEXTS : {
        city: address,
        venueLine1: address,
        venueLine2: '',
        guestAddress: address,
        landmark: '',
        mapUrl: address ? `https://maps.google.com/?q=${encodeURIComponent(address)}` : ''
    };
    const byPhone = phone === FIRST.CARD.phone ? FIRST.PHONE_TEXTS : { venuePhone: phone, certificatePhone: phone };
    return Object.freeze({ name, address, phone, website, email, ...byName, ...byAddress, ...byPhone,
        // The first business's guests see «Зв'яжіться з нами»; a new phone or a site replaces it.
        guestContacts: Object.freeze(phone === FIRST.CARD.phone && !website ? [] : [phone, website].filter(Boolean))
    });
}

function fullCard(stored, logoData) {
    const card = fields(stored, LIMITS);
    if (!card) return null;
    let logo = stored.logo === LOGO_FIRST ? LOGO_FIRST : LOGO_NONE;
    if (stored.logo === LOGO_CUSTOM && logoImage(logoData)) logo = LOGO_CUSTOM;
    return Object.freeze({ ...card, logo, logoData: logo === LOGO_CUSTOM ? logoData : '' });
}

function apply(rows) {
    const values = new Map(rows.map(row => [row.key, row.value]));
    const signature = JSON.stringify([values.get(COMPANY_KEY) ?? null, values.get(LOGO_KEY) ?? null]);
    loadedAt = Date.now();
    if (signature === state.signature) return;
    const stored = parse(values.get(COMPANY_KEY) ?? 'null');
    const card = stored?.full === true ? fullCard(stored, String(values.get(LOGO_KEY) || '')) : null;
    if (stored?.full === true && !card) log.error('The saved company card is not readable');
    state = { card: card || FIRST_CARD, documents: card ? storedDocuments(stored) : NO_DOCUMENTS, full: Boolean(card), signature };
    texts = companyTexts(state.card);
    revision += 1;
}

async function loadCompanyCard(db) {
    const { rows } = await db.query('SELECT key, value FROM settings WHERE key = ANY($1)', [[COMPANY_KEY, LOGO_KEY]]);
    source = db;
    apply(rows);
    return state.card;
}

/** A restored backup or another server process changes the record too, so an old copy is re-read. */
function refreshCompanyCard() {
    if (!source || refreshing || Date.now() - loadedAt < REFRESH_MS) return;
    loadedAt = Date.now();
    refreshing = loadCompanyCard(source)
        .catch(err => log.warn(`Company card refresh failed: ${err.message}`))
        .finally(() => { refreshing = null; });
}

/** What the auto catalogs print. Reads the record itself, as before the whole card existed. */
async function readCatalogCompany(db) {
    const { rows } = await db.query('SELECT value FROM settings WHERE key = $1', [COMPANY_KEY]);
    const { name, address, phone } = FIRST.CARD;
    return (rows.length && fields(parse(rows[0].value), CATALOG_LIMITS)) || { name, address, phone };
}

/** The catalog panel edits three fields; the rest of a saved card stays. Null when they cannot be printed. */
async function saveCatalogCompany(db, input) {
    const company = fields(input, CATALOG_LIMITS);
    if (!company) return null;
    const { rows } = await db.query('SELECT value FROM settings WHERE key = $1', [COMPANY_KEY]);
    const stored = rows.length ? parse(rows[0].value) : null;
    const full = stored?.full === true;
    await db.query(UPSERT, [COMPANY_KEY, JSON.stringify(full ? { ...stored, ...company } : company)]);
    if (full) await loadCompanyCard(db);
    return company;
}

/** The card for the settings form. Before the first save it starts from what is printed today. */
async function readCompanyCardForm(db) {
    const card = await loadCompanyCard(db);
    const { logoData, ...form } = state.full ? card : { ...card, ...await readCatalogCompany(db) };
    return { ...form, ...(isSeparateCopy() ? state.documents : {}), logoData, saved: state.full };
}

function cardError(message) {
    return Object.assign(new Error(message), { statusCode: 400 });
}

/** `logo`: absent keeps the sign, an empty string removes it, a data address replaces it. */
async function saveCompanyCard(db, input) {
    const card = fields(input, LIMITS);
    if (!card) throw cardError('Вкажіть назву до 60 символів, адресу до 90, телефон до 40.');
    card.website = websiteUrl(card.website);
    if (card.website === null || card.website.length > LIMITS.website) throw cardError('Перевірте адресу сайту, наприклад example.com.');
    if (card.email && !/^[^\s@<>"'&?]+@[^\s@<>"'&?]+\.[^\s@<>"'&?]+$/.test(card.email)) throw cardError('Перевірте електронну пошту.');
    if (card.clarityId && !/^[a-z0-9]{6,20}$/i.test(card.clarityId)) throw cardError('Код Clarity складається лише з латинських літер і цифр.');

    await loadCompanyCard(db);
    let { logo } = state.card;
    const values = [];
    if (input.logo !== undefined) {
        if (input.logo && !(typeof input.logo === 'string' && logoImage(input.logo))) {
            throw cardError('Знак має бути картинкою PNG або JPG до 300 КБ.');
        }
        logo = input.logo ? LOGO_CUSTOM : LOGO_NONE;
        values.push(LOGO_KEY, input.logo || '');
    }
    const documents = isSeparateCopy() ? documentsFromForm(input, state.documents) : {};
    values.unshift(COMPANY_KEY, JSON.stringify({ ...card, ...documents, logo, full: true }));
    await db.query(values.length > 2 ? UPSERT.replace('($1, $2)', '($1, $2), ($3, $4)') : UPSERT, values);
    await loadCompanyCard(db);
    return readCompanyCardForm(db);
}

/** A prepared copy starts with its own name and nothing else. */
function newCompanyCardValue(name) {
    return JSON.stringify({ name: oneLine(name).slice(0, LIMITS.name).trim(), logo: LOGO_NONE, full: true });
}

module.exports = {
    COMPANY_KEY,
    LOGO_FIRST,
    LOGO_CUSTOM,
    companyCard: () => state.card,
    companyCardSaved: () => state.full,
    /** Read from the database: a printed act must carry the details saved a moment ago. */
    readCompanyDocuments: async db => {
        await loadCompanyCard(db);
        return state.documents;
    },
    companyLogoBytes: () => (state.card.logo === LOGO_CUSTOM ? logoImage(state.card.logoData) : null),
    companyRevision: () => revision,
    companyTexts: () => texts,
    loadCompanyCard,
    newCompanyCardValue,
    readCatalogCompany,
    readCompanyCardForm,
    refreshCompanyCard,
    saveCatalogCompany,
    saveCompanyCard
};
