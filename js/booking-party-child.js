'use strict';

// "Чиє свято?" in the booking form. The answer is stored next to the booking, after the
// booking is saved, so the booking request and its checks stay as they are.
window.BookingPartyChild = (() => {
    const API = '/api/customers/birthday-calls/party';
    let state = null;
    // Children chosen in the call queue; used once, for the family it was opened for.
    let handoff = null;

    async function request(method, query = '', body = null) {
        let url = `${API}${query}`;
        url = window.TimelineBusinessContext?.appendApiContext?.(url) || url;
        const response = await apiFetchWithAuthRetry(url, {
            method, headers: getAuthHeaders(Boolean(body)), ...(body ? { body: JSON.stringify(body) } : {})
        });
        return response?.ok ? response.json() : null;
    }

    const isChosen = child => child.childIds.some(id => state.childIds.has(id));

    function render(card) {
        card.querySelector('.booking-party-child')?.remove();
        if (!state?.children?.length) return;
        const section = document.createElement('div');
        section.className = 'booking-selected-customer__section booking-party-child';
        section.innerHTML = `
            <span class="booking-selected-customer__section-label" id="bookingPartyChildLabel">Чиє свято?</span>
            <div class="booking-party-child__choices" role="group" aria-labelledby="bookingPartyChildLabel">
                ${state.children.map((child, index) => `<button type="button" class="booking-party-child__choice" data-party-child="${index}" aria-pressed="${isChosen(child)}">${escapeHtml(child.name)}</button>`).join('')}
                <button type="button" class="booking-party-child__choice" data-party-child="none" aria-pressed="${state.notBirthday}">Не день народження</button>
            </div>`;
        section.addEventListener('click', event => {
            const value = event.target.closest('[data-party-child]')?.dataset.partyChild;
            if (value === undefined) return;
            if (value === 'none') {
                state.notBirthday = !state.notBirthday;
                state.childIds.clear();
            } else {
                const child = state.children[Number(value)];
                const chosen = isChosen(child);
                child.childIds.forEach(id => (chosen ? state.childIds.delete(id) : state.childIds.add(id)));
                state.notBirthday = false;
            }
            state.changed = true;
            if (window.BookingForm) BookingForm._dirty = true;
            render(card);
            card.querySelector(`[data-party-child="${value}"]`)?.focus();
        });
        card.append(section);
    }

    /** The customer card is drawn several times for one family; the choice must survive that. */
    async function mount(card, customerId) {
        const id = Number(customerId) || 0;
        const bookingId = AppState.editingBookingId || '';
        if (!id || (window.TimelineBusinessContext?.current?.().key || 'event_genix') !== 'event_genix') return reset();
        if (state?.customerId === id && state.bookingId === bookingId) return render(card);
        const current = state = { customerId: id, bookingId, children: null, childIds: new Set(), notBirthday: false, changed: false };
        const data = await request('GET', `?customerId=${id}&bookingId=${encodeURIComponent(bookingId)}`).catch(() => null);
        if (state !== current) return;
        if (!data?.enabled) return;
        current.children = data.children;
        if (data.choice) {
            current.childIds = new Set(data.choice.childIds);
            current.notBirthday = data.choice.notBirthday;
        }
        if (handoff?.customerId === id && !bookingId) {
            const known = new Set(data.children.flatMap(child => child.childIds));
            handoff.childIds.filter(childId => known.has(childId)).forEach(childId => current.childIds.add(childId));
            current.changed = current.childIds.size > 0;
        }
        handoff = null;
        render(card);
    }

    function reset() {
        state = null;
    }

    /** Taken before saving: the form is closed by the time the booking has its number. */
    function answer(customerId) {
        if (!state?.changed || state.customerId !== Number(customerId)) return null;
        return { childIds: [...state.childIds], notBirthday: state.notBirthday };
    }

    async function save(bookingId, partyFor) {
        if (!bookingId || !partyFor) return;
        const saved = await request('PUT', '', { bookingId, partyFor }).catch(() => null);
        if (!saved) showNotification('Бронювання збережено, але «Чиє свято?» не записалося. Відкрийте бронювання й виберіть ще раз.', 'warning');
    }

    /** "Створити бронювання" in the call queue: /?date=…&bookFor=<family>&partyFor=<children>. */
    async function openFromUrl() {
        const url = new URL(window.location.href);
        const customerId = Number(url.searchParams.get('bookFor'));
        if (!Number.isInteger(customerId) || customerId <= 0) return false;
        const childIds = (url.searchParams.get('partyFor') || '').split(',').map(Number).filter(id => Number.isInteger(id) && id > 0);
        url.searchParams.delete('bookFor');
        url.searchParams.delete('partyFor');
        history.replaceState(null, '', url.pathname + url.search + url.hash);
        const opened = await openTimelineCreateBookingFromToolbar({});
        if (!opened) return false;
        handoff = { customerId, childIds };
        const customerToggle = document.getElementById('customerDataToggle');
        if (customerToggle) customerToggle.checked = true;
        document.getElementById('customerDataSection')?.classList.remove('hidden');
        await applyBookingCustomerHandoffIdToForm(customerId, { loaded: 'Родину додано з черги дзвінків.' });
        return true;
    }

    return { mount, reset, answer, save, openFromUrl };
})();
