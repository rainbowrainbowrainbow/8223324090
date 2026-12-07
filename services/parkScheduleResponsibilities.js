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

function isStaffInParkScheduleResponsibility(staff, responsibility) {
    return staffProfessionKeys(staff).some(profession => responsibility.professions.includes(profession))
        || isMiddleCashier(staff, responsibility);
}

function isMiddleCashier(staff, responsibility) {
    return Boolean(responsibility.receptionPosition) && staff.role_type === 'reception'
        && String(staff.position || '').trim().toLowerCase() === responsibility.receptionPosition;
}

module.exports = { PARK_SCHEDULE_RESPONSIBILITIES, parkScheduleResponsibility,
    isStaffInParkScheduleResponsibility, isMiddleCashier };