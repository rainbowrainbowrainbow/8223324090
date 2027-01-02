'use strict';

// Presentation only. The booking endpoint owns prices, eligibility and reservation.
window.BookingPriceControls = (() => {
    const el = id => document.getElementById(id);
    let generation = 0;
    let rate = 700;
    let lastKey = '';
    let quote = null;
    let offer = null;
    let previousHost = null;
    let partyBooking = null;
    let unseenKitchen = 0;
    let pending = 0;

    function reset() {
        generation++;
        lastKey = '';
        pending++;
        previousHost = partyBooking = null;
        unseenKitchen = 0;
        if (el('bookingPartyMove')) { el('bookingPartyMove').hidden = true; el('bookingPartyMove').open = false; }
        quote = offer = null;
        if (el('bookingPromoCode')) { el('bookingPromoCode').value = ''; delete el('bookingPromoCode').dataset.removed; }
        if (el('bookingPromoMessage')) el('bookingPromoMessage').textContent = '';
        el('extraHostPrograms')?.replaceChildren();
        el('bookingPromoProgram')?.replaceChildren();
        if (el('extraHostToggle')) el('extraHostToggle').checked = false;
        el('extraHostAnimatorSection')?.classList.add('hidden');
    }

    async function loadRate() {
        const current = generation;
        try {
            const response = await fetch(API_BASE + '/bookings/extra-host-rate', { headers: getTimelineAuthHeaders(false) });
            if (!response.ok) return;
            const result = await response.json();
            if (generation !== current || !(result.hourlyRate > 0)) return;
            rate = result.hourlyRate;
            if (el('extraHostRate')) el('extraHostRate').textContent = rate;
            if (el('extraHostToggle')?.checked) renderBookingPackageSummary();
        } catch { /* A stale rate is rejected at save. */ }
    }

    function participation(programs) {
        const list = el('extraHostPrograms');
        const api = window.BookingActivitySchedule;
        if (!list || !api || !el('extraHostToggle')?.checked || !programs.length) {
            return { parts: [], amount: 0, minutes: 0, selected: [] };
        }
        const rows = getSelectedActivityScheduleRows(programs);
        const key = JSON.stringify(rows.map(row => [row.program.id, row.time, row.duration]));
        if (key !== lastKey || !list.children.length) {
            const before = new Map([...list.querySelectorAll('input')].map(node => [node.value, node.checked]));
            list.replaceChildren();
            rows.forEach((row, index) => {
                const label = document.createElement('label');
                label.className = 'toggle-label';
                const box = document.createElement('input');
                box.type = 'checkbox';
                box.value = String(row.program.id);
                box.checked = before.get(box.value) ?? (index === 0);
                label.append(box, document.createTextNode(' ' + (row.program.name || row.program.code) + ' · ' + selectedActivityScheduleLabel(row)));
                list.append(label);
            });
            lastKey = key;
        }
        list.hidden = rows.length <= 1;
        const selected = rows.flatMap((row, index) => rows.length === 1 || list.children[index].querySelector('input').checked
            ? [{ ...row, activityIndex: index }] : []);
        const appliedRate = previousHost?.hourlyRate && previousHost.minutes === selected[0]?.duration
            && previousHost.name === el('extraHostAnimatorSelect')?.value ? previousHost.hourlyRate : rate;
        if (el('extraHostRate')) el('extraHostRate').textContent = appliedRate;
        return { ...api.hostParticipation(selected, appliedRate), selected, hourlyRate: appliedRate };
    }

    function hostLinks(booking, line) {
        const plan = participation(getSelectedActivityPrograms());
        return plan.selected.map((row, index) => ({
            date: booking.date, time: row.time || booking.time, lineId: line.id, lineName: line.name,
            programId: 'anim_extra', programCode: '+Вед', programName: 'Додатковий ведучий',
            activityIndex: row.activityIndex, label: '+Вед(' + row.duration + ')', category: 'animation',
            duration: row.duration, price: plan.parts.find(p => p.index === index)?.price || 0,
            hourlyRate: plan.hourlyRate, hosts: 1, room: booking.room, createdBy: booking.createdBy, status: booking.status
        }));
    }

    function message(text, state = '') {
        const line = el('bookingPromoMessage');
        if (!line) return;
        line.textContent = text;
        line.dataset.state = state;
    }
    function updateOffer(programs, total, host, customerId, excluded) {
        const field = el('bookingPromoBox');
        if (!field) return 0;
        const select = el('bookingPromoProgram');
        const choices = programs.filter(p => p.id !== 'custom' && !p.isCustom && bookingActivityPriceValue(p) > 0);
        const eligible = typeof canAccess === 'function' && canAccess('promos.apply') && choices.length > 0
            && !BookingDrawerState.banquetEditContext && !['existing', 'existing_group'].includes(BookingDrawerState.banquetCreationMode)
            && isParkTimelineBookingMode() && total > 0;
        field.hidden = !eligible;
        if (!eligible) {
            if (offer) { pending++; quote = offer = null; message(''); }
            return 0;
        }
        const multiple = programs.length > 1;
        el('bookingPromoProgramLabel').hidden = !multiple;
        if (multiple && (select.options.length !== choices.length
            || choices.some((p, i) => select.options[i]?.value !== String(p.id)))) {
            const previous = select.value;
            select.replaceChildren(...choices.map(p => new Option(p.name || p.code, String(p.id))));
            if (choices.some(p => String(p.id) === previous)) select.value = previous;
        }
        const program = multiple ? choices.find(p => String(p.id) === select.value) || choices[0] : choices[0];
        const activityIndex = programs.indexOf(program);
        const eligiblePrice = multiple ? bookingActivityPriceValue(program) : Math.max(0, total - host.amount - excluded);
        const hostIndex = host.selected?.findIndex(row => row.activityIndex === activityIndex);
        const fee = host.parts?.find(part => part.index === hostIndex)?.price || 0;
        const candidate = {
            code: el('bookingPromoCode').value.trim().toUpperCase(),
            customerId: customerId || null, bookingId: AppState.editingBookingId || null,
            originalPrice: multiple ? eligiblePrice + fee + (activityIndex === 0 ? excluded : 0) : total + unseenKitchen,
            eligiblePrice,
            category: program.category === 'masterclass' ? 'workshop' : 'party'
        };
        const key = JSON.stringify([candidate, program.id, activityIndex, total]);
        if (key !== offer?.key) {
            pending++;
            quote = null;
            offer = { key, candidate, activityIndex };
            message(candidate.code ? 'Натисніть «Перевірити», щоб побачити нову ціну.'
                : candidate.customerId ? 'Залиште поле порожнім, щоб перевірити знижку лояльності.' : '');
        }
        return quote?.discountAmount || 0;
    }
    async function check() {
        renderBookingPackageSummary();
        if (!offer) return;
        const current = ++pending;
        message('Перевіряємо умови…');
        try {
            // The code belongs to the company of the booking, not to the main company of the person.
            const response = await fetch(timelineApiUrl(API_BASE + '/loyalty/promos/quote'), {
                method: 'POST', headers: getTimelineAuthHeaders(), body: JSON.stringify(offer.candidate)
            });
            const data = await response.json();
            if (current !== pending) return;
            if (!response.ok || data.success === false || data.error || data.finalPrice == null || !Number.isFinite(Number(data.finalPrice))) {
                quote = null;
                message(data.error || 'Промокод не підходить. Змініть або приберіть його.', 'error');
            } else {
                quote = data;
                message((data.reason || 'Знижка') + (data.discountAmount ? ' · −' + formatPrice(data.discountAmount) : ''), 'applied');
            }
        } catch {
            if (current !== pending) return;
            quote = null;
            message('Не вдалося перевірити код. Повторіть спробу.', 'error');
        }
        renderBookingPackageSummary();
    }
    async function restore(booking) {
        // The server counts a discount from the whole booking, also when its kitchen is not on the screen.
        unseenKitchen = getBookingFormData().kitchenEnabled ? 0 : BookingFormParts.storedKitchenTotal(booking);
        if (booking.extraData?.partyId && !BookingDrawerState.banquetEditContext && el('bookingPartyMove')) {
            partyBooking = booking;
            el('bookingPartyMove').hidden = false;
            el('bookingPartyDate').value = booking.date;
            el('bookingPartyTime').value = booking.time.slice(0, 5);
        }
        const host = booking.extraData?.extraHost;
        const promotion = booking.extraData?.promotion;
        if (promotion && el('bookingPromoCode')) el('bookingPromoCode').value = promotion.code || '';
        if (host?.lineId && el('extraHostToggle')) {
            previousHost = host;
            el('extraHostToggle').checked = true;
            el('extraHostAnimatorSection').classList.remove('hidden');
            await populateExtraHostAnimatorSelect({ selectedName: host.name, selectedLineId: host.lineId,
                selectedCandidate: { id: host.lineId, name: host.name }, excludeBookingIds: bookingEditConflictExcludeIds() });
        }
        if (promotion) await check();
    }
    function attach(booking) {
        const selected = el('extraHostAnimatorSelect')?.value;
        if (el('extraHostToggle')?.checked) {
            const candidate = selectedAnimatorLineCandidate('extraHostAnimatorSelect', selected);
            if (!candidate || !participation(getSelectedActivityPrograms()).parts.length) {
                throw new Error('Оберіть ведучого та хоча б одну програму для нього.');
            }
            booking.extraHost = { lineId: candidate.id, name: candidate.name };
        } else if (previousHost) booking.extraHost = null;
        if (offer) {
            if (offer.candidate.code && !quote) throw new Error('Перевірте або приберіть промокод перед збереженням.');
            if (quote || AppState.editingBookingId && !offer.candidate.code && el('bookingPromoCode')?.dataset.removed) {
                booking.promoCode = offer.candidate.code;
                if (offer.activityIndex) booking.promoActivityIndex = offer.activityIndex;
                // Without the sums of the booking the form counted from the catalogue: the server keeps the agreed price.
                if (quote && !(typeof bookingAgreedSumHidden === 'function' && bookingAgreedSumHidden())) booking.promoExpectedPrice = Number(quote.finalPrice);
            }
        }
    }
    async function moveParty() {
        const booking = partyBooking;
        if (!booking) return;
        const date = el('bookingPartyDate').value;
        const time = el('bookingPartyTime').value;
        const button = el('bookingPartyScope');
        if (!date || !time || (date === booking.date && time === booking.time.slice(0, 5))) {
            return showNotification('Укажіть нову дату або час.', 'warning');
        }
        button.disabled = true;
        try {
            const scope = await chooseLeadBookingAction('Перенести на ' + date.split('-').reverse().join('.') + ' о ' + time
                + '? Інші незбережені зміни у формі не буде застосовано.', [
                ['one', 'Тільки цю програму'], ['all', 'Усе свято разом із ведучими']
            ]);
            if (!scope || partyBooking !== booking) return;
            const result = await apiUpdateLinkedBookingsAtomic(booking.id, {
                main: { date, time }, historyAction: 'shift',
                ...(scope === 'all' ? { partyId: booking.extraData.partyId } : {})
            });
            if (!result?.success) return showNotification(result?.error || 'Не вдалося перенести бронювання.', 'error');
            invalidateBookingTimelineDateCache(booking.date, { lines: false });
            invalidateBookingTimelineDateCache(date, { lines: false });
            if (partyBooking === booking) await closeBookingPanel(true);
            await renderTimeline();
            showNotification(scope === 'all' ? 'Усі програми перенесено.' : 'Програму перенесено.', 'success');
        } finally { button.disabled = false; }
    }

    document.addEventListener('DOMContentLoaded', () => {
        el('bookingPartyScope')?.addEventListener('click', moveParty);
        el('extraHostPrograms')?.addEventListener('change', () => renderBookingPackageSummary());
        el('extraHostToggle')?.addEventListener('change', () => {
            if (el('extraHostToggle').checked) loadRate();
            renderBookingPackageSummary();
        });
        el('bookingPromoProgram')?.addEventListener('change', () => renderBookingPackageSummary());
        el('bookingPromoCheck')?.addEventListener('click', check);
        el('bookingPromoCode')?.addEventListener('input', e => {
            e.target.dataset.removed = e.target.value ? '' : 'yes';
            renderBookingPackageSummary();
        });
        el('bookingPromoCode')?.addEventListener('keydown', e => {
            if (e.key === 'Enter') { e.preventDefault(); check(); }
        });
    });
    return { reset, restore, participation, hostLinks, updateOffer, attach };
})();
