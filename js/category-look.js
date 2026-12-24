/**
 * One category = one name, one colour, one icon (decision 38).
 *
 * The shared frontend source: names and order come from GET /api/products/categories,
 * icons live here and colours in css/category-look.css, both by the category key.
 * The built-in list stays in place when the request is refused or fails.
 */
(() => {
    'use strict';

    // Drawn on a 24×24 grid. "--category-cut" is the colour of the lines cut out of a solid shape.
    const ICONS = {
        quest: '<path d="M3 6.6L8.3 4.2V17.4L3 19.8zM15.7 6.6L21 4.2V17.4L15.7 19.8z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M9.7 4.2L14.3 6.3V19.8L9.7 17.7z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M10.7 10.3l2.6 3.2M13.3 10.3l-2.6 3.2" stroke-width="1.5"/><path d="M5 15.5c.2-1.7.8-2.7 1.8-3.6M17.3 10.2c.9-.3 1.5-.9 2-2" style="stroke:var(--category-cut, var(--category-color))" stroke-width="1.3"/>',
        animation: '<path d="M8 9.3L14.7 16 4 20z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M7.2 13.2l3.6 3.6M9 9l6 6" style="stroke:var(--category-cut, var(--category-color))" stroke-width="0"/><path d="M9.7 7.5c1.4-1.4 8.3 5.5 6.9 6.9-1.4 1.3-8.2-5.6-6.9-6.9z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M13 6.5c1.3-1 1.4-2.3.7-4M17.5 11c1-1.3 2.3-1.4 4-.7M16 8l2.7-2.7" stroke-width="2"/><circle cx="20.8" cy="3.3" r="1.4" fill="currentColor" stroke="none"/><circle cx="17.3" cy="2.8" r="1.1" fill="currentColor" stroke="none" opacity=".5"/><circle cx="21.3" cy="15" r="1.1" fill="currentColor" stroke="none" opacity=".5"/><circle cx="9" cy="3.8" r="1.1" fill="currentColor" stroke="none" opacity=".5"/>',
        show: '<path d="M3.7 20.3l8.3-8.3" stroke-width="3.4"/><path d="M10.8 13.2l1.6-1.6" stroke-width="3.4" opacity=".5"/><path d="M16 1.2Q17.5 6.5 22.8 8Q17.5 9.5 16 14.8Q14.5 9.5 9.2 8Q14.5 6.5 16 1.2z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M6.3 3Q7.03 5.57 9.6 6.3Q7.03 7.03 6.3 9.6Q5.57 7.03 3 6.3Q5.57 5.57 6.3 3z" fill="currentColor" stroke="none" opacity=".55"/><path d="M18.7 15.2Q19.43 17.77 22 18.5Q19.43 19.23 18.7 21.8Q17.97 19.23 15.4 18.5Q17.97 17.77 18.7 15.2z" fill="currentColor" stroke="none" opacity=".55"/>',
        photo: '<path d="M8.7 6L10 3.8h4L15.3 6z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M4.5 7h15A1.8 1.8 0 0 1 21.3 8.8v9.4a1.8 1.8 0 0 1-1.8 1.8h-15a1.8 1.8 0 0 1-1.8-1.8V8.8A1.8 1.8 0 0 1 4.5 7z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><circle cx="12" cy="13.5" r="4.3" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><circle cx="12" cy="13.5" r="2.3" fill="currentColor" stroke="none"/><circle cx="18.3" cy="9.8" r="1" style="fill:var(--category-cut, var(--category-color))" stroke="none"/>',
        masterclass: '<path d="M12 3a9 9 0 0 0 0 18c1.5 0 2.3-.9 2.3-2 0-1.3-1-1.6-1-2.8 0-1 .8-1.7 2-1.7h2.2c2 0 3.5-1.5 3.5-3.5C21 6.2 17 3 12 3z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><circle cx="7" cy="12.7" r="1.6" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><circle cx="8.9" cy="7.9" r="1.6" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><circle cx="13.8" cy="6.7" r="1.6" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><circle cx="17.5" cy="10" r="1.5" style="fill:var(--category-cut, var(--category-color))" stroke="none"/>',
        pinata: '<path d="M5.7 3l1.8 2.3h2.3v5h9.2V16h-.2v5h-3v-4.3H9.5V21h-3V10H3.5V6.8L5.5 5.3z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M6 9.7h4.2M6 12.8h14M6 16h14" style="stroke:var(--category-cut, var(--category-color))" stroke-width="1.3"/><circle cx="6.6" cy="7.2" r="0.8" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><path d="M20.7 10.5c1.2 1 1.3 2.7.8 4.5" stroke-width="2.2" opacity=".5"/>',
        custom: '<path d="M7 3.5h10A3.5 3.5 0 0 1 20.5 7v10a3.5 3.5 0 0 1-3.5 3.5H7A3.5 3.5 0 0 1 3.5 17V7A3.5 3.5 0 0 1 7 3.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><circle cx="7.7" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="16.3" cy="12" r="1.7" fill="currentColor" stroke="none"/>',
        greeting: '<path d="M12 7.5V10" stroke-width="2.2"/><path d="M12 1.6c1.5 1.7 2 2.5 2 3.4a2 2 0 0 1-4 0c0-.9.5-1.7 2-3.4z" fill="currentColor" stroke="none"/><path d="M6.5 11h11A2.5 2.5 0 0 1 20 13.5v2.3c-1.8 1.5-3 1.5-5 0-2 1.5-4 1.5-6 0-2 1.5-3.2 1.5-5 0v-2.3A2.5 2.5 0 0 1 6.5 11z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M4 18.7c1.7.8 3.3.7 5-.3 2 1.1 4 1.1 6 0 1.7 1 3.3 1.1 5 .3v2.3H4z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/>'
    };
    const FALLBACK_KEY = 'custom';
    const BUILT_IN = [
        ['quest', 'Квести'],
        ['animation', 'Анімація'],
        ['show', 'Шоу'],
        ['photo', 'Фото'],
        ['masterclass', 'Майстер-класи'],
        ['pinata', 'Піньяти'],
        ['custom', 'Інше']
    ].map(([key, name]) => ({ key, name }));

    const listsByBusiness = new Map();
    const requests = new Map();
    const business = () => window.TimelineBusinessContext?.current?.()?.key || 'event_genix';

    // A category without its own icon looks like «Інше».
    const lookKey = key => (Object.hasOwn(ICONS, key) ? key : FALLBACK_KEY);
    const icon = key => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[lookKey(key)]}</svg>`;
    const className = key => `category-look--${lookKey(key)}`;
    const chip = key => `<span class="category-chip ${className(key)}" aria-hidden="true">${icon(key)}</span>`;
    const list = () => listsByBusiness.get(business()) || BUILT_IN;

    // Resolves to true when the names changed. A refusal is normal: not every role reads products.
    async function load() {
        const key = business();
        if (!requests.has(key)) requests.set(key, fetchList(key));
        return requests.get(key);
    }

    async function fetchList(key) {
        if (typeof apiFetchWithAuthRetry !== 'function') return false;
        try {
            const response = await apiFetchWithAuthRetry(
                `/api/products/categories?businessContext=${encodeURIComponent(key)}`,
                { headers: getAuthHeaders(false) }
            );
            if (!response?.ok) return false;
            const categories = (await response.json())?.categories;
            if (!Array.isArray(categories) || !categories.length) return false;
            listsByBusiness.set(key, categories
                .filter(category => category.isActive !== false)
                .map(category => ({ key: String(category.key), name: String(category.name) })));
            return true;
        } catch (error) {
            console.warn('[CategoryLook] Built-in category names stay:', error.message);
            return false;
        }
    }

    window.CategoryLook = Object.freeze({ icon, chip, className, list, load });
})();
