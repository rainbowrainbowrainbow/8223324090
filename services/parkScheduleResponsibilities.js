'use strict';

const { staffProfessionKeys } = require('./professions');

const PARK_SCHEDULE_RESPONSIBILITIES = Object.freeze({
    senior_manager: Object.freeze({
        label: 'менеджери',
        professions: Object.freeze(['manager', 'senior_manager'])
    }),
    senior_instructor: Object.freeze({
        label: 'батутисти',
        professions: Object.freeze(['trampoline_instructor', 'senior_instructor', 'instructor', 'senior_trampoline'])
    }),
    art_director: Object.freeze({
        label: 'аніматори',
        professions: Object.freeze(['animator', 'host'])
    }),
    admin: Object.freeze({
        label: 'мийка, господарочки, офіціанти, бар, середня каса, гардероб і технічний директор',
        professions: Object.freeze([
            'dishwasher', 'dishwash', 'cleaner', 'cleaning', 'waiter', 'barista', 'bartender',
            'wardrobe', 'maintenance', 'technical_director', 'tech_director'
        ]),
        receptionPosition: 'середня каса'
    }),
    head_chef: Object.freeze({
        label: 'кухня і піца',
        professions: Object.freeze(['cook', 'head_chef', 'head_cook', 'pizzaiolo'])
    })
});

function parkScheduleResponsibility(profession) {
    return Object.hasOwn(PARK_SCHEDULE_RESPONSIBILITIES, profession)
        ? PARK_SCHEDULE_RESPONSIBILITIES[profession]
        : null;
}

// Several active profiles give the union of their responsibilities (AC-02).
// The map says only which professions; whether the account may edit them comes from the registry.
function combineParkScheduleResponsibilities(professions = []) {
    const owners = [...new Set(professions.map(value => String(value || '')))]
        .filter(value => parkScheduleResponsibility(value)).sort();
    if (!owners.length) return null;
    const entries = owners.map(parkScheduleResponsibility);
    return {
        owners,
        label: entries.map(entry => entry.label).join('; '),
        professions: [...new Set(entries.flatMap(entry => entry.professions))],
        receptionPosition: entries.find(entry => entry.receptionPosition)?.receptionPosition || null
    };
}

function isStaffInParkScheduleResponsibility(staff, responsibility) {
    return staffProfessionKeys(staff).some(profession => responsibility.professions.includes(profession))
        || isMiddleCashier(staff, responsibility);
}

function isMiddleCashier(staff, responsibility) {
    return Boolean(responsibility.receptionPosition) && staff.role_type === 'reception'
        && String(staff.position || '').trim().toLowerCase() === responsibility.receptionPosition;
}

module.exports = { PARK_SCHEDULE_RESPONSIBILITIES, parkScheduleResponsibility, combineParkScheduleResponsibilities,
    isStaffInParkScheduleResponsibility, isMiddleCashier };