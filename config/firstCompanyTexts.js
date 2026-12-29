'use strict';

/**
 * The first business's own details and the exact wording its pages, prints and messages had before
 * the company card. It spells its name, address and phone in several ways, so the wording cannot
 * be composed from the card. services/companyCard.js uses each group only while the card field it
 * is made of is unchanged. Do not read this file from anywhere else.
 */
const CARD = Object.freeze({
    name: 'Парк Закревського',
    address: 'вул. Закревського 61/2, Київ',
    phone: '0800 75 35 53',
    website: '',
    email: 'nattussi@gmail.com',
    clarityId: 'w841e2emn0'
});

const NAME_TEXTS = Object.freeze({
    shortName: 'Парк',
    brand: 'Парк Закревського Періоду',
    brandOf: 'Парку Закревського Періоду',
    brandWithKind: 'розважального парку "Парк Закревського Періоду"',
    legalName: '«Парк Розваг» / «Парк Закревського Періоду»',
    venueName: 'Розважальний центр "Парк Закревського Періоду"',
    nameIn: 'в Парку Закревського',
    nameOf: 'Парку Закревського',
    timelineName: 'Таймлайн ПАРК',
    productsTitle: 'Продукти Парку Закревського',
    productsSubtitle: 'Операційний продуктовий блок: послуги, кухня та каталоги парку.',
    postIn: 'в Парку Закревського',
    postTo: 'в Парк Закревського',
    postSign: 'Парк Закревського періоду',
    marketerOf: 'дитячого розважального парку "Парк Закревського періоду"',
    hashtag: '#ПаркЗакревського',
    hashtagHint: '#парк_закревського',
    departmentTo: ' у Парк',
    seasonArt: true,
    receiptBot: 'EGen_Park_Report_bot'
});

const ADDRESS_TEXTS = Object.freeze({
    city: 'Київ',
    venueLine1: 'м.Київ вул. Закревського 61/2',
    venueLine2: 'ТРЦ "Закревський", 3й поверх',
    guestAddress: 'вул. Закревського 61/2, 3 поверх',
    landmark: 'м. Лісова / м. Чернігівська',
    mapUrl: 'https://maps.google.com/?q=вул.+Закревського+61/2+Київ'
});

const PHONE_TEXTS = Object.freeze({
    venuePhone: '0 800 753 553',
    certificatePhone: '+38 (0800) 75-35-53'
});

module.exports = { CARD, NAME_TEXTS, ADDRESS_TEXTS, PHONE_TEXTS };
