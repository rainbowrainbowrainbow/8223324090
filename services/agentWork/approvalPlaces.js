'use strict';

/**
 * Approvals a section asks for without an agent: a purchase a person has prepared. They wait in the same «Потребує моєї уваги», but the
 * «yes» is given on the page of that section, which checks more than this one can know (the age of a price, the budget, a second purchase).
 * A section adds one line here: the key of its action, the words of the button and the address of the thing.
 */
const PLACES = Object.freeze({
    'procurement.place_order': Object.freeze({ button: 'Відкрити закупівлю', url: id => `/warehouse#procurement/${encodeURIComponent(id)}` })
});

function placeOf(approval) {
    const place = Object.hasOwn(PLACES, approval.actionKey) ? PLACES[approval.actionKey] : null;
    return place && { button: place.button, url: place.url(approval.subject.id) };
}

module.exports = { PLACES, placeOf };
