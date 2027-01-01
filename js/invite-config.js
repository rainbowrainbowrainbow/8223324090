(function(root) {
    'use strict';

    // The server puts the company card into the page (services/companyPage.js).
    const company = root.CrmCompany || {};

    // A mobile agency comes to the guests: no room, no own address, nobody has to come earlier. docs/specs/agency-mode.md
    const agency = root.CrmOperatingProfile?.kind === 'agency';
    const offsiteRoom = 'у клієнта';

    const venueTips = Object.freeze({
        'holiday-party': Object.freeze([
            Object.freeze({ icon: '⏱', label: 'Коли приходити', value: 'Приходьте за 5-10 хвилин до початку події.' }),
            Object.freeze({ icon: '👟', label: 'Підготовка', value: 'Оберіть зручний одяг для активної програми.' }),
            Object.freeze({ icon: '💬', label: 'Уточнення', value: 'Якщо плани змінились, зв\'яжіться з нами заздалегідь.' })
        ]),
        'show-program': Object.freeze([
            Object.freeze({ icon: '⏱', label: 'Коли приходити', value: 'Приходьте за 5-10 хвилин до початку шоу.' }),
            Object.freeze({ icon: '🎭', label: 'Підготовка', value: 'Залиште дітям трохи простору біля зони програми.' }),
            Object.freeze({ icon: '📸', label: 'Фото', value: 'Якщо плануєте зйомку, підготуйте телефон або камеру заздалегідь.' })
        ]),
        'family-event': Object.freeze([
            Object.freeze({ icon: '⏱', label: 'Коли приходити', value: 'Приходьте трохи раніше, щоб діти спокійно адаптувалися до простору.' }),
            Object.freeze({ icon: '👟', label: 'Підготовка', value: 'Оберіть зручний одяг для дитячої активності.' }),
            Object.freeze({ icon: '💬', label: 'Уточнення', value: 'Якщо у гостей є особливі побажання, зв\'яжіться з нами заздалегідь.' })
        ]),
        workshop: Object.freeze([
            Object.freeze({ icon: '⏱', label: 'Коли приходити', value: 'Приходьте трохи раніше, щоб спокійно підготуватися.' }),
            Object.freeze({ icon: '🎨', label: 'Підготовка', value: 'Одяг має бути зручним для творчої роботи.' }),
            Object.freeze({ icon: '🧺', label: 'Після заняття', value: 'Залиште кілька хвилин після майстер-класу, щоб спокійно зібрати роботу.' })
        ]),
        'private-party': Object.freeze([
            Object.freeze({ icon: '⏱', label: 'Перед візитом', value: 'Перевірте час і кімнату перед приїздом.' }),
            Object.freeze({ icon: '🎭', label: 'Формат', value: 'Налаштуйтеся на камерну програму без зайвого поспіху.' }),
            Object.freeze({ icon: '💬', label: 'Уточнення', value: 'Якщо плани змінились, зв\'яжіться з нами заздалегідь.' })
        ]),
        quest: Object.freeze([
            Object.freeze({ icon: '⏱', label: 'Коли приходити', value: 'Приходьте за 5-10 хвилин для короткого інструктажу.' }),
            Object.freeze({ icon: '🧭', label: 'Підготовка', value: 'Зручний одяг допоможе активно проходити завдання.' }),
            Object.freeze({ icon: '💬', label: 'Уточнення', value: 'Якщо хтось запізнюється, повідомте нас заздалегідь.' })
        ])
    });

    const visitTips = agency
        ? Object.freeze(Object.fromEntries(Object.entries(venueTips).map(([card, tips]) => [card, Object.freeze(tips.filter(tip => tip.icon !== '⏱'))])))
        : venueTips;

    const config = Object.freeze({
        brandName: 'Event Genix',
        shareTitle: company.brand || 'Event Genix',
        shareFallbackText: 'Запрошуємо на подію!',
        /** The room as a guest may read it: the service place of an agency is not a room. */
        guestRoom(room) {
            const text = String(room || '').trim();
            return agency && text.toLowerCase() === offsiteRoom ? '' : text;
        },
        location: Object.freeze({
            title: 'Як нас знайти',
            rows: Object.freeze(agency ? [] : [
                Object.freeze({ icon: '📍', label: 'Адреса', value: company.guestAddress }),
                Object.freeze({ icon: '🚇', label: 'Орієнтир', value: company.landmark })
            ].filter(row => row.value)),
            mapIcon: '🗺',
            mapLabel: 'Відкрити на карті',
            mapUrl: agency ? '' : company.mapUrl || ''
        }),
        visit: Object.freeze({
            title: agency ? 'Перед святом' : 'Перед візитом',
            tips: visitTips
        }),
        contact: Object.freeze({
            title: 'Контакти',
            rows: Object.freeze((company.guestContacts?.length ? company.guestContacts : ['Зв\'яжіться з нами'])
                .map(value => Object.freeze({ icon: '📱', label: 'Контакт', value })))
        })
    });

    root.InviteConfig = config;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = config;
    }
})(typeof window !== 'undefined' ? window : globalThis);
