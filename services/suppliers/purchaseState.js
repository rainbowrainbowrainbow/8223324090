'use strict';

/** What a purchase is now, in one word and in Ukrainian: from its own row and from the last request for its approval. */
const STATES = Object.freeze({
    free: 'Без погодження', draft: 'Чернетка', waiting: 'Чекає погодження', approved: 'Погоджено', rejected: 'Відхилено', changed: 'Потрібне нове погодження',
    expired: 'Строк погодження минув', ordered: 'Замовлено', partial: 'Отримано частину', delivered: 'Отримано', cancelled: 'Скасовано'
});

/** `hash` is of the present facts of the purchase; a list of purchases does not count it and trusts the saved request. */
function stateOf(list, last, { hash = last?.factsHash, received = false } = {}) {
    if (list.status === 'cancelled') return 'cancelled';
    if (!list.requires_approval) return 'free';
    if (list.status === 'delivered') return 'delivered';
    if (list.ordered_at) return received ? 'partial' : 'ordered';
    if (!last) return 'draft';
    if (last.state === 'rejected') return last.factsHash === hash ? 'rejected' : 'draft';
    if (last.late || last.state === 'expired') return 'expired';
    if (last.state === 'open' || last.state === 'approved') return last.factsHash === hash ? (last.state === 'open' ? 'waiting' : 'approved') : 'changed';
    return 'changed';
}

module.exports = { STATES, stateOf };
