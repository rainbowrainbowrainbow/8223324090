'use strict';

/**
 * Company data in HTML pages. A page marks a place as `<!-- company:NAME -->`; the server fills it
 * when the page is served (middleware/versionedHtml.js), so browser code holds no company data.
 */
const { companyCard, companyTexts, LOGO_CUSTOM } = require('./companyCard');
const { isSeparateCopy } = require('./separateCopy');

// Options and examples that only the first business needs. A buyer's separate copy leaves them out.
const FIRST_ONLY = /<!-- company:first-only -->([\s\S]*?)<!-- company:first-only-end -->/g;
// The opposite: fields that only a buyer's separate copy has.
const COPY_ONLY = /<!-- company:copy-only -->([\s\S]*?)<!-- company:copy-only-end -->/g;
const PLACE = /<!-- company:([a-z-]+) -->/g;

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

// Masking comes first: Clarity must never record the text of the CRM (tests/clarity-masking.test.js).
function analytics(id) {
    if (!id) return '';
    return `<script type="text/javascript">(function(d){var m=function(e){if(e&&!e.hasAttribute("data-clarity-mask"))e.setAttribute("data-clarity-mask","True")};m(d.documentElement);if(d.body)m(d.body);else d.addEventListener("DOMContentLoaded",function(){m(d.body)})})(document);(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script","${id}");</script>`;
}

function companyPageData(withLogo) {
    const card = companyCard();
    const company = { ...companyTexts(), logo: card.logo };
    if (isSeparateCopy()) company.separateCopy = true;
    // Only pages that print the sign carry it.
    if (withLogo && card.logo === LOGO_CUSTOM) company.logoSrc = card.logoData;
    return company;
}

function data(withLogo) {
    const json = JSON.stringify(companyPageData(withLogo)).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');
    return `<script>window.CrmCompany=${json};</script>`;
}

function mailLink(query = '') {
    const { email, phone, website } = companyTexts();
    if (!email) return escapeHtml(phone || website);
    return `<a href="mailto:${escapeHtml(email)}${query}">${escapeHtml(email)}</a>`;
}

function contactSentence(prefix) {
    const contact = mailLink();
    return contact ? `${prefix} надсилайте на ${contact}.` : `${prefix} надсилайте компанії ${escapeHtml(companyTexts().legalName)}.`;
}

const cashierName = first => (isSeparateCopy() ? escapeHtml(companyTexts().shortName) : first);

const PLACES = {
    analytics: () => analytics(companyCard().clarityId),
    data: () => data(false),
    'data-logo': () => data(true),
    name: () => escapeHtml(companyTexts().name),
    'legal-name': () => escapeHtml(companyTexts().legalName),
    'products-title': () => escapeHtml(companyTexts().productsTitle),
    hashtag: () => escapeHtml(companyTexts().hashtag),
    'hashtag-hint': () => escapeHtml(companyTexts().hashtagHint),
    'department-to': () => escapeHtml(companyTexts().departmentTo),
    'privacy-contact': () => contactSentence('Питання щодо конфіденційності та запити стосовно даних'),
    'terms-contact': () => contactSentence('Запитання щодо цих умов'),
    'deletion-contact': () => {
        const contact = mailLink('?subject=Запит%20на%20видалення%20даних%20EventGenix');
        const { email, legalName } = companyTexts();
        if (email) return `Надішліть лист на ${contact} із темою «Запит на видалення даних EventGenix».`;
        return `Надішліть запит «Видалення даних EventGenix» компанії ${escapeHtml(legalName)}${contact ? `: ${contact}` : ''}.`;
    },
    // The install page is public and has no company data, so it gets only this mark.
    'copy-mark': () => (isSeparateCopy() ? ' data-separate-copy' : ''),
    'animator-example': () => (isSeparateCopy() ? 'Ім’я' : 'Женя'),
    'animators-example': () => (isSeparateCopy() ? 'Ім’я&#10;Ім’я&#10;...' : 'Женя&#10;Анлі&#10;Маша&#10;...'),
    // The cash desk: the first business's short names, or the short name of the buyer.
    'cashier-name': () => cashierName('ПАРК'),
    'cashier-name-small': () => cashierName('парк'),
    'cashier-names': () => cashierName('ПАРК і ДАР'),
    'cashier-test-names': () => cashierName('PARK / ДАР'),
    'receipt-bot': () => {
        const { receiptBot } = companyTexts();
        return receiptBot ? `<a class="rpt-bot-link" href="https://t.me/${receiptBot}" target="_blank">@${receiptBot} — надсилай чеки боту!</a>` : '';
    }
};

function renderCompanyPlaces(html) {
    return String(html)
        .replace(FIRST_ONLY, (_block, content) => (isSeparateCopy() ? '' : content))
        .replace(COPY_ONLY, (_block, content) => (isSeparateCopy() ? content : ''))
        .replace(PLACE, (_marker, place) => {
            if (!Object.hasOwn(PLACES, place)) throw new Error(`Unknown company place: ${place}`);
            return PLACES[place]();
        });
}

module.exports = { companyPageData, renderCompanyPlaces };
