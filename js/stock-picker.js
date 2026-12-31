/*
 * Choose one item of the warehouse by its name, code or place. Used by the forms of a price and of a need.
 * `mount(box, options)` → { value, set, search, focus, enable }. Spec: docs/specs/suppliers.md
 */
(function (root) {
    'use strict';
    let number = 0;

    function mount(box, { label = 'Товар складу', onPick = () => {} } = {}) {
        const id = 'stock-picker-' + (++number);
        const { esc, request } = root.Suppliers;
        let chosen = null;
        let typing = null;
        let asked = 0;
        box.innerHTML = `<label for="${id}"><span>${esc(label)}</span></label>
            <input type="search" id="${id}" autocomplete="off" placeholder="Назва, артикул або місце" aria-describedby="${id}-state">
            <p class="sup-sub" id="${id}-state" role="status"></p><ul class="sup-picks" aria-label="Знайдені товари"></ul>
            <div class="sup-picked" hidden><span></span><button type="button" class="sup-link" data-pick-change>Змінити</button></div>`;
        const input = box.querySelector('input');
        const state = box.querySelector('[role="status"]');
        const list = box.querySelector('ul');
        const picked = box.querySelector('.sup-picked');

        const describe = item => [root.Suppliers.amount(item.quantity, item.unit) + ' на складі', item.locationName, item.sku && 'артикул ' + item.sku].filter(Boolean).join(' · ');

        function render() {
            input.hidden = box.querySelector('label').hidden = Boolean(chosen);
            picked.hidden = !chosen;
            if (!chosen) return;
            state.textContent = '';
            list.replaceChildren();
            picked.querySelector('span').innerHTML = `<b>${esc(chosen.name)}</b><span class="sup-sub">${esc(chosen.quantity === undefined ? '' : describe(chosen))}</span>`;
        }

        async function find(text) {
            const mine = ++asked;
            if (text.length < 2) { list.replaceChildren(); state.textContent = ''; return; }
            state.textContent = 'Шукаємо…';
            const answer = await request('/warehouse?' + new URLSearchParams({ q: text }));
            if (mine !== asked || chosen) return;
            const items = answer.ok ? answer.data.items || [] : [];
            state.textContent = !answer.ok ? root.Suppliers.failureText(answer, 'Пошук не спрацював.') : !items.length ? 'Нічого не знайдено. Спробуйте іншу назву.'
                : items.length > 20 ? `Знайдено ${items.length}, показано перші 20. Уточніть назву.` : items.length > 1 ? 'Оберіть потрібний товар:' : '';
            list.innerHTML = items.slice(0, 20).map((item, index) => `<li><button type="button" data-pick="${index}"><b>${esc(item.name)}</b><span class="sup-sub">${esc(describe(item))}</span></button></li>`).join('');
            list.onclick = event => {
                const button = event.target.closest('[data-pick]');
                if (button) set(items[Number(button.dataset.pick)], true);
            };
        }

        function set(item, byPerson = false) {
            asked++;
            chosen = item || null;
            render();
            if (byPerson) {
                box.querySelector('[data-pick-change]').focus();
                onPick(chosen);
            }
        }

        input.addEventListener('input', () => {
            clearTimeout(typing);
            typing = setTimeout(() => { void find(input.value.trim()); }, 250);
        });
        input.addEventListener('keydown', event => { if (event.key === 'Enter') event.preventDefault(); });
        box.querySelector('[data-pick-change]').addEventListener('click', () => {
            set(null);
            onPick(null);
            input.focus();
            void find(input.value.trim());
        });
        return {
            value: () => chosen, set, focus: () => (chosen ? box.querySelector('[data-pick-change]') : input).focus(),
            search: text => { set(null); input.value = text; void find(text.trim()); },
            /** A need or a price keeps its item: only a new one may choose. */
            enable: on => { box.querySelector('[data-pick-change]').hidden = !on; }
        };
    }

    root.StockPicker = { mount };
}(window));
