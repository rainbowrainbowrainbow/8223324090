'use strict';

const {
    normalizeProfessionKey,
    normalizeRequestedProfessionKey,
    getPaidProfessionEligibility,
    parseJsonArray,
    resolveStaffProfessionAssignments,
    staffProfessionKeys
} = require('./professions');
const { tryLockAttendanceWriteTarget } = require('./attendanceWriteLock');
const { DEFAULT_TEMPLATE_REF, ensureDefaultShiftTemplate } = require('./professionShiftTemplates');

// Product guardrail: a physical HR shift may contain at most 12 paid segments.
// Raising this cap is a deliberate product decision, not a route-level override.
const MAX_HR_SHIFT_SEGMENTS_PER_DAY = 12;
const MINUTES_PER_DAY = 24 * 60;
const WORKING_DAY_STATUSES = new Set(['working', 'remote']);
const NON_WORKING_DAY_STATUSES = new Set(['dayoff', 'vacation', 'sick']);
const HR_SHIFT_BREAK_POLICY = 'segment_minutes_mvp';
const HR_SHIFT_OVERNIGHT_POLICY = 'single_overnight_segment_only';
const HR_SHIFT_PAID_ROLE_POLICY_VERSION = 'simultaneous-profession-pay-v1';
const HR_SHIFT_COMPENSATION_MODES = new Set(['unpaid', 'paid_hourly']);
const HR_SHIFT_WORK_MODES = new Set(['regular', 'freelance']);
const HR_SHIFT_PAID_ROLE_MESSAGES = Object.freeze({
    HR_SHIFT_PAID_ROLE_RATE_REQUIRED: 'Для оплачуваної додаткової професії потрібна явна погодинна ставка',
    HR_SHIFT_PAID_ROLE_DUPLICATE: 'Професія не може дублювати основну або іншу додаткову роль сегмента',
    HR_SHIFT_PAID_ROLE_LIMIT_EXCEEDED: 'В одному сегменті дозволена максимум одна оплачувана додаткова професія',
    HR_SHIFT_PAID_ROLE_POLICY_INVALID: 'Оплачувана додаткова професія не відповідає активній політиці оплати',
    HR_SHIFT_PAID_ROLE_NOT_ALLOWED: 'Оплачувана додаткова професія не має активного погодженого допуску'
});
const HR_SHIFT_PLAN_MESSAGES = Object.freeze({
    HR_SHIFT_SEGMENT_BREAK_EXCEEDS_DURATION: 'Перерва має бути коротшою за тривалість сегмента',
    HR_SHIFT_PLAN_AMBIGUOUS_POST_MIDNIGHT_SEGMENT: 'Нічний часовий блок без day offsets можна зберігати лише як єдиний блок дня'
});

function professionCardFromStaff(staff = null, options = {}) {
    if (!staff) return null;
    const allowedProfessionKeys = staffProfessionKeys(staff);
    if (options.requireActive !== false && staff.is_active === false) {
        return { ok: false, status: 400, error: 'Співробітник неактивний', staff, allowedProfessionKeys };
    }
    return {
        ok: true,
        staff,
        professionKeys: [],
        allowedProfessionKeys,
        invalidProfessionKeys: [],
        malformedProfessionKeys: []
    };
}

class HrShiftPlanError extends Error {
    constructor(code, message, details = {}, status = 400) {
        super(message);
        this.name = 'HrShiftPlanError';
        this.code = code;
        this.status = status;
        this.statusCode = status;
        this.details = details;
    }
}

function fail(code, message, details = {}, status = 400) {
    throw new HrShiftPlanError(code, message, details, status);
}

function isFrozenSubstitutionShift(error) {
    return error?.code === '23514' && (
        error.constraint === 'staff_substitution_cross_date_remainder_guard'
        || (!error.constraint && error.message === 'Shift has an agreed substitution; use its audited workflow')
    );
}

function mappedFreelanceScheduleError(error) {
    if ((['23503', '23001'].includes(error?.code) && error.constraint === 'hr_freelance_segment_terms_segment_id_fkey')
        || (error?.code === '23514' && error.constraint === 'hr_freelance_terms_profession_immutable')) {
        return new HrShiftPlanError('FREELANCE_EXPLICIT_CANCELLATION_REQUIRED',
            'Зміна має погоджену ставку. Натисніть «Скасувати фріланс-зміну» в картці зміни.', {}, 409);
    }
    if (error?.code === '23514' && error.constraint === 'hr_freelance_cancellation_after_start') {
        return new HrShiftPlanError('FREELANCE_CANCELLATION_AFTER_START',
            'Фріланс-блок уже почався або перетинається із зафіксованим часом роботи.', {}, 409);
    }
    if (error?.code === '23514' && error.constraint === 'hr_freelance_cancellation_confirmed') {
        return new HrShiftPlanError('FREELANCE_CANCELLATION_CONFIRMED',
            'Фактичний час виходу вже підтверджено. Скасування в графіку недоступне.', {}, 409);
    }
    return null;
}

function isHrShiftPlanError(error) {
    return error instanceof HrShiftPlanError || error?.name === 'HrShiftPlanError'
        || error?.code === 'FREELANCE_PLAN_IN_USE'
        || error?.code === 'FREELANCE_MONTHLY_REPLACEMENT_UNSUPPORTED'
        || error?.code === 'FREELANCE_REASSIGNMENT_REQUIRES_NEW_AGREEMENT'
        || Boolean(mappedFreelanceScheduleError(error))
        || isFrozenSubstitutionShift(error);
}

function hrShiftPlanErrorStatus(error) {
    return isFrozenSubstitutionShift(error) || mappedFreelanceScheduleError(error) ? 409 : error?.statusCode || error?.status || 400;
}

function hrShiftPlanErrorPayload(error, extra = {}) {
    error = mappedFreelanceScheduleError(error) || error;
    const frozenSubstitution = isFrozenSubstitutionShift(error);
    return {
        success: false,
        code: frozenSubstitution ? 'SUBSTITUTION_SOURCE_FROZEN' : error?.code || 'HR_SHIFT_PLAN_INVALID',
        error: frozenSubstitution
            ? 'Зміна має погоджену підміну. Перегляньте її в журналі «Підміни».'
            : error?.message || 'Некоректний денний план зміни',
        details: error?.details || undefined,
        ...extra
    };
}

function hasOwn(value, key) {
    return Object.prototype.hasOwnProperty.call(value || {}, key);
}

function firstDefined(...values) {
    return values.find(value => value !== undefined);
}

function normalizeDayStatus(value, fallback = 'working') {
    const raw = String(value ?? fallback ?? '').trim().toLowerCase();
    if (!raw) return fallback;
    if (raw === 'day_off') return 'dayoff';
    if (WORKING_DAY_STATUSES.has(raw) || NON_WORKING_DAY_STATUSES.has(raw)) return raw;
    return null;
}

function statusFromPayload(payload = {}, options = {}) {
    const explicitStatus = firstDefined(options.status, payload.status, payload.scheduleStatus, payload.schedule_status);
    if (explicitStatus !== undefined) return normalizeDayStatus(explicitStatus, null);
    const shiftType = String(firstDefined(options.shiftType, payload.shiftType, payload.shift_type, '') || '').trim().toLowerCase();
    return shiftType === 'remote' ? 'remote' : 'working';
}

function normalizeShiftTime(value) {
    if (value === null || value === undefined) return null;
    const raw = String(value).trim();
    const match = raw.match(/^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/);
    if (!match) return null;
    const hours = Number(match[1]);
    const seconds = match[3] === undefined ? 0 : Number(match[3]);
    if (!Number.isInteger(hours) || hours < 0 || hours > 23 || seconds !== 0) return null;
    return `${String(hours).padStart(2, '0')}:${match[2]}`;
}

function timeToMinutes(value) {
    const normalized = normalizeShiftTime(value);
    if (!normalized) return null;
    const [hours, minutes] = normalized.split(':').map(Number);
    return hours * 60 + minutes;
}

function minutesToTime(value) {
    const minutes = ((Number(value) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    const hours = Math.floor(minutes / 60);
    return `${String(hours).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function durationAcrossMidnight(shiftStart, shiftEnd) {
    const startMinutes = timeToMinutes(shiftStart);
    const rawEndMinutes = timeToMinutes(shiftEnd);
    if (startMinutes === null || rawEndMinutes === null) return null;
    const endMinutes = rawEndMinutes <= startMinutes ? rawEndMinutes + MINUTES_PER_DAY : rawEndMinutes;
    return endMinutes - startMinutes;
}

function normalizeBreakMinutes(value, segmentIndex) {
    if (value === undefined || value === null || value === '') return 0;
    const minutes = Number(value);
    if (!Number.isInteger(minutes) || minutes < 0) {
        fail('HR_SHIFT_SEGMENT_INVALID_BREAK', 'Перерва сегмента має бути цілим невід’ємним числом хвилин', {
            segmentIndex,
            breakMinutes: value
        });
    }
    return minutes;
}

function normalizeSegmentId(value) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
    const raw = String(value).trim();
    return /^\d+$/.test(raw) ? raw : null;
}

function normalizeSegmentNote(value) {
    if (value === undefined || value === null) return null;
    const normalized = String(value).replace(/\u0000/g, '').trim();
    return normalized || null;
}

function normalizeAdditionalProfessionKeys(value, professionKey, segmentIndex, options = {}) {
    const rawItems = parseJsonArray(value, null);
    if (!Array.isArray(rawItems)) {
        fail('HR_SHIFT_SEGMENT_INVALID_ADDITIONAL_PROFESSIONS', 'additionalProfessionKeys має бути масивом або коректним списком ключів професій', {
            segmentIndex
        });
    }
    const seen = new Set();
    const keys = [];
    for (const rawItem of rawItems) {
        const key = options.strictProfessionKeys === false
            ? normalizeProfessionKey(rawItem)
            : normalizeRequestedProfessionKey(rawItem);
        if (!key) {
            fail('HR_SHIFT_SEGMENT_INVALID_ADDITIONAL_PROFESSION', 'Додаткова професія сегмента має некоректний ключ', {
                segmentIndex,
                professionKey: rawItem
            });
        }
        if (key === professionKey) {
            fail('HR_SHIFT_SEGMENT_DUPLICATE_ROLE', 'Додаткова професія не може дублювати основну професію сегмента', {
                segmentIndex,
                professionKey: key
            });
        }
        if (seen.has(key)) continue;
        seen.add(key);
        keys.push(key);
    }
    return keys.sort((a, b) => a.localeCompare(b, 'en'));
}

function normalizeCompensationMode(value, segmentIndex, professionKey) {
    const mode = String(value ?? 'unpaid').trim().toLowerCase();
    if (!HR_SHIFT_COMPENSATION_MODES.has(mode)) {
        fail(
            'HR_SHIFT_PAID_ROLE_POLICY_INVALID',
            HR_SHIFT_PAID_ROLE_MESSAGES.HR_SHIFT_PAID_ROLE_POLICY_INVALID,
            { segmentIndex, professionKey, compensationMode: value }
        );
    }
    return mode;
}

function normalizePayMultiplier(value, compensationMode, segmentIndex, professionKey) {
    if (compensationMode === 'unpaid') {
        if (value !== undefined && value !== null && value !== '') {
            fail(
                'HR_SHIFT_PAID_ROLE_POLICY_INVALID',
                HR_SHIFT_PAID_ROLE_MESSAGES.HR_SHIFT_PAID_ROLE_POLICY_INVALID,
                { segmentIndex, professionKey, compensationMode, payMultiplier: value }
            );
        }
        return null;
    }
    const multiplier = Number(value);
    if (!Number.isFinite(multiplier) || multiplier <= 0) {
        fail(
            'HR_SHIFT_PAID_ROLE_POLICY_INVALID',
            HR_SHIFT_PAID_ROLE_MESSAGES.HR_SHIFT_PAID_ROLE_POLICY_INVALID,
            { segmentIndex, professionKey, compensationMode, payMultiplier: value }
        );
    }
    return multiplier;
}

function normalizePolicyVersion(value, compensationMode, segmentIndex, professionKey) {
    const policyVersion = value === undefined || value === null ? '' : String(value).trim();
    if (compensationMode === 'unpaid') {
        if (policyVersion) {
            fail(
                'HR_SHIFT_PAID_ROLE_POLICY_INVALID',
                HR_SHIFT_PAID_ROLE_MESSAGES.HR_SHIFT_PAID_ROLE_POLICY_INVALID,
                { segmentIndex, professionKey, compensationMode, policyVersion }
            );
        }
        return null;
    }
    if (policyVersion.length > 64) {
        fail(
            'HR_SHIFT_PAID_ROLE_POLICY_INVALID',
            HR_SHIFT_PAID_ROLE_MESSAGES.HR_SHIFT_PAID_ROLE_POLICY_INVALID,
            { segmentIndex, professionKey, compensationMode, policyVersion: policyVersion || null }
        );
    }
    return policyVersion || null;
}

function normalizeAdditionalRole(rawRole, professionKey, segmentIndex, options = {}) {
    if (!rawRole || typeof rawRole !== 'object' || Array.isArray(rawRole)) {
        fail(
            'HR_SHIFT_SEGMENT_INVALID_ADDITIONAL_PROFESSION',
            'additionalRoles має містити об’єкти додаткових професій',
            { segmentIndex }
        );
    }
    const rawProfessionKey = firstDefined(rawRole.professionKey, rawRole.profession_key);
    const roleProfessionKey = options.strictProfessionKeys === false
        ? normalizeProfessionKey(rawProfessionKey)
        : normalizeRequestedProfessionKey(rawProfessionKey);
    if (!roleProfessionKey) {
        fail(
            'HR_SHIFT_SEGMENT_INVALID_ADDITIONAL_PROFESSION',
            'Додаткова професія сегмента має некоректний ключ',
            { segmentIndex, professionKey: rawProfessionKey }
        );
    }
    const compensationMode = normalizeCompensationMode(
        firstDefined(rawRole.compensationMode, rawRole.compensation_mode, 'unpaid'),
        segmentIndex,
        roleProfessionKey
    );
    if (roleProfessionKey === professionKey) {
        fail(
            compensationMode === 'paid_hourly'
                ? 'HR_SHIFT_PAID_ROLE_DUPLICATE'
                : 'HR_SHIFT_SEGMENT_DUPLICATE_ROLE',
            compensationMode === 'paid_hourly'
                ? HR_SHIFT_PAID_ROLE_MESSAGES.HR_SHIFT_PAID_ROLE_DUPLICATE
                : 'Додаткова професія не може дублювати основну професію сегмента',
            { segmentIndex, professionKey: roleProfessionKey }
        );
    }
    const payMultiplier = normalizePayMultiplier(
        firstDefined(rawRole.payMultiplier, rawRole.pay_multiplier),
        compensationMode,
        segmentIndex,
        roleProfessionKey
    );
    const policyVersion = normalizePolicyVersion(
        firstDefined(rawRole.policyVersion, rawRole.policy_version),
        compensationMode,
        segmentIndex,
        roleProfessionKey
    );
    return {
        professionKey: roleProfessionKey,
        compensationMode,
        payMultiplier,
        policyVersion
    };
}

function normalizeAdditionalRoles(segment = {}, professionKey, segmentIndex, options = {}) {
    const hasAdditionalRoles = hasOwn(segment, 'additionalRoles') || hasOwn(segment, 'additional_roles');
    const hasAdditionalProfessionKeys = hasOwn(segment, 'additionalProfessionKeys')
        || hasOwn(segment, 'additional_profession_keys');
    const hasPaidAdditionalProfessionKeys = hasOwn(segment, 'paidAdditionalProfessionKeys')
        || hasOwn(segment, 'paid_additional_profession_keys');
    const rawAdditionalRoles = firstDefined(segment.additionalRoles, segment.additional_roles, []);
    const parsedAdditionalRoles = parseJsonArray(rawAdditionalRoles, null);
    if (!Array.isArray(parsedAdditionalRoles)) {
        fail(
            'HR_SHIFT_SEGMENT_INVALID_ADDITIONAL_PROFESSIONS',
            'additionalRoles має бути масивом',
            { segmentIndex }
        );
    }
    const rolesByProfession = new Map();
    for (const rawRole of parsedAdditionalRoles) {
        const role = normalizeAdditionalRole(rawRole, professionKey, segmentIndex, options);
        if (rolesByProfession.has(role.professionKey)) {
            fail(
                'HR_SHIFT_PAID_ROLE_DUPLICATE',
                HR_SHIFT_PAID_ROLE_MESSAGES.HR_SHIFT_PAID_ROLE_DUPLICATE,
                { segmentIndex, professionKey: role.professionKey }
            );
        }
        rolesByProfession.set(role.professionKey, role);
    }

    const legacyKeys = normalizeAdditionalProfessionKeys(
        firstDefined(segment.additionalProfessionKeys, segment.additional_profession_keys, []),
        professionKey,
        segmentIndex,
        options
    );
    const paidCompatibilityKeys = normalizeAdditionalProfessionKeys(
        firstDefined(segment.paidAdditionalProfessionKeys, segment.paid_additional_profession_keys, []),
        professionKey,
        segmentIndex,
        options
    );
    const legacyKeySet = new Set(legacyKeys);
    const paidKeysOutsideLegacy = paidCompatibilityKeys
        .filter(key => !legacyKeySet.has(key));
    if (paidKeysOutsideLegacy.length) {
        fail(
            'HR_SHIFT_PAID_ROLE_COMPATIBILITY_SUBSET_INVALID',
            'paidAdditionalProfessionKeys має бути підмножиною additionalProfessionKeys',
            {
                segmentIndex,
                paidAdditionalProfessionKeys: paidCompatibilityKeys,
                additionalProfessionKeys: legacyKeys,
                invalidProfessionKeys: paidKeysOutsideLegacy
            }
        );
    }

    const canonicalRoleKeys = [...rolesByProfession.keys()]
        .sort((left, right) => left.localeCompare(right, 'en'));
    const canonicalPaidKeys = [...rolesByProfession.values()]
        .filter(role => role.compensationMode === 'paid_hourly')
        .map(role => role.professionKey)
        .sort((left, right) => left.localeCompare(right, 'en'));
    if (options.validateCompatibilityFields !== false
        && hasAdditionalRoles && hasAdditionalProfessionKeys
        && JSON.stringify(canonicalRoleKeys) !== JSON.stringify(legacyKeys)) {
        fail(
            'HR_SHIFT_ADDITIONAL_ROLE_COMPATIBILITY_CONFLICT',
            'additionalRoles конфліктує з additionalProfessionKeys',
            {
                segmentIndex,
                canonicalProfessionKeys: canonicalRoleKeys,
                additionalProfessionKeys: legacyKeys
            }
        );
    }
    if (options.validateCompatibilityFields !== false
        && hasAdditionalRoles && hasPaidAdditionalProfessionKeys
        && JSON.stringify(canonicalPaidKeys) !== JSON.stringify(paidCompatibilityKeys)) {
        fail(
            'HR_SHIFT_ADDITIONAL_ROLE_COMPATIBILITY_CONFLICT',
            'additionalRoles конфліктує з paidAdditionalProfessionKeys',
            {
                segmentIndex,
                canonicalPaidProfessionKeys: canonicalPaidKeys,
                paidAdditionalProfessionKeys: paidCompatibilityKeys
            }
        );
    }

    if (!hasAdditionalRoles || options.validateCompatibilityFields === false) {
        const paidCompatibilitySet = new Set(paidCompatibilityKeys);
        for (const legacyKey of legacyKeys) {
            if (rolesByProfession.has(legacyKey)) continue;
            const isPaid = paidCompatibilitySet.has(legacyKey);
            rolesByProfession.set(legacyKey, {
                professionKey: legacyKey,
                compensationMode: isPaid ? 'paid_hourly' : 'unpaid',
                payMultiplier: isPaid ? 1 : null,
                policyVersion: null
            });
        }
    }

    const roles = [...rolesByProfession.values()]
        .sort((left, right) => left.professionKey.localeCompare(right.professionKey, 'en'));
    const paidRoles = roles.filter(role => role.compensationMode === 'paid_hourly');
    if (paidRoles.length > 1) {
        fail(
            'HR_SHIFT_PAID_ROLE_LIMIT_EXCEEDED',
            HR_SHIFT_PAID_ROLE_MESSAGES.HR_SHIFT_PAID_ROLE_LIMIT_EXCEEDED,
            {
                segmentIndex,
                professionKeys: paidRoles.map(role => role.professionKey)
            }
        );
    }
    return roles;
}

function normalizeSegment(segment = {}, segmentIndex = 0, options = {}) {
    if (!segment || typeof segment !== 'object' || Array.isArray(segment)) {
        fail('HR_SHIFT_SEGMENT_INVALID_SHAPE', 'Кожен елемент segments має бути об’єктом', {
            segmentIndex
        });
    }
    const rawProfessionKey = firstDefined(
        segment.professionKey,
        segment.profession_key,
        segment.roleType,
        segment.role_type
    );
    const professionKey = options.strictProfessionKeys === false
        ? normalizeProfessionKey(rawProfessionKey)
        : normalizeRequestedProfessionKey(rawProfessionKey);
    if (!professionKey) {
        fail('HR_SHIFT_SEGMENT_PROFESSION_REQUIRED', 'Кожен сегмент повинен мати основну професію', { segmentIndex });
    }

    const shiftStart = normalizeShiftTime(firstDefined(
        segment.shiftStart,
        segment.shift_start,
        segment.plannedStart,
        segment.planned_start,
        segment.startTime,
        segment.start_time
    ));
    const shiftEnd = normalizeShiftTime(firstDefined(
        segment.shiftEnd,
        segment.shift_end,
        segment.plannedEnd,
        segment.planned_end,
        segment.endTime,
        segment.end_time
    ));
    if (!shiftStart || !shiftEnd) {
        fail('HR_SHIFT_SEGMENT_INVALID_TIME', 'Сегмент повинен мати коректні shiftStart та shiftEnd у форматі HH:mm', {
            segmentIndex
        });
    }
    if (shiftStart === shiftEnd) {
        fail('HR_SHIFT_SEGMENT_ZERO_LENGTH', 'Початок і завершення сегмента не можуть бути однаковими', {
            segmentIndex,
            shiftStart,
            shiftEnd
        });
    }

    // Legacy segments start on shift_date and infer the end date from the clock times.
    const startDayOffset = segment.startDayOffset ?? segment.start_day_offset ?? undefined;
    const endDayOffset = segment.endDayOffset ?? segment.end_day_offset ?? undefined;
    const hasDayOffsets = startDayOffset !== undefined || endDayOffset !== undefined;
    if (hasDayOffsets && (![0, 1].includes(startDayOffset) || ![0, 1].includes(endDayOffset))) {
        fail('HR_SHIFT_SEGMENT_INVALID_DAY_OFFSETS', 'Оберіть день початку та завершення часового блоку.', { segmentIndex });
    }
    const rawStartMinutes = timeToMinutes(shiftStart);
    const startMinutes = rawStartMinutes + (startDayOffset ?? 0) * MINUTES_PER_DAY;
    const rawEndMinutes = timeToMinutes(shiftEnd);
    const endMinutes = rawEndMinutes + (endDayOffset ?? Number(rawEndMinutes < rawStartMinutes)) * MINUTES_PER_DAY;
    const durationMinutes = endMinutes - startMinutes;
    if (durationMinutes <= 0 || durationMinutes >= MINUTES_PER_DAY) {
        fail('HR_SHIFT_SEGMENT_INVALID_DAY_OFFSETS', 'Часовий блок має завершуватися після початку й тривати менше доби.', { segmentIndex });
    }
    const breakMinutes = normalizeBreakMinutes(firstDefined(segment.breakMinutes, segment.break_minutes), segmentIndex);
    if (breakMinutes >= durationMinutes) {
        fail('HR_SHIFT_SEGMENT_BREAK_EXCEEDS_DURATION', HR_SHIFT_PLAN_MESSAGES.HR_SHIFT_SEGMENT_BREAK_EXCEEDS_DURATION, {
            segmentIndex,
            breakMinutes,
            durationMinutes,
            policy: HR_SHIFT_BREAK_POLICY
        });
    }

    const additionalRoles = normalizeAdditionalRoles(
        segment,
        professionKey,
        segmentIndex,
        options
    );
    const additionalProfessionKeys = additionalRoles.map(role => role.professionKey);
    const paidAdditionalProfessionKeys = additionalRoles
        .filter(role => role.compensationMode === 'paid_hourly')
        .map(role => role.professionKey);

    // Preserve omission until persistence so older editors cannot reset a freelance block.
    const hasWorkMode = hasOwn(segment, 'workMode') || hasOwn(segment, 'work_mode');
    const workMode = firstDefined(segment.workMode, segment.work_mode);
    if (hasWorkMode && !HR_SHIFT_WORK_MODES.has(workMode)) {
        fail('HR_SHIFT_SEGMENT_INVALID_WORK_MODE', 'Невідомий формат виходу', { segmentIndex });
    }
    if (workMode === 'freelance' && paidAdditionalProfessionKeys.length) {
        fail('HR_SHIFT_FREELANCE_PAID_ROLE_UNSUPPORTED',
            'Фріланс-блок не підтримує додаткові оплачувані ролі', { segmentIndex });
    }

    // Optional link to the profession shift template the block was picked from
    // (migration 475). Omitted keeps the stored link while the times are unchanged;
    // an explicit null clears it, so a hand-edited block is paid hourly again.
    const hasTemplateField = hasOwn(segment, 'shiftTemplateId') || hasOwn(segment, 'shift_template_id');
    let shiftTemplateId;
    if (hasTemplateField) {
        const rawTemplateId = hasOwn(segment, 'shiftTemplateId') ? segment.shiftTemplateId : segment.shift_template_id;
        if (rawTemplateId === null || rawTemplateId === undefined || rawTemplateId === '') {
            shiftTemplateId = null;
        } else if (rawTemplateId === DEFAULT_TEMPLATE_REF) {
            // Picked from a built-in template that has no row yet; the save turns it into a row id.
            shiftTemplateId = DEFAULT_TEMPLATE_REF;
        } else {
            shiftTemplateId = Number(rawTemplateId);
            if (!Number.isInteger(shiftTemplateId) || shiftTemplateId <= 0) {
                fail('HR_SHIFT_SEGMENT_TEMPLATE_INVALID', 'Некоректний шаблон зміни у сегменті', { segmentIndex });
            }
        }
    }

    return {
        id: normalizeSegmentId(segment.id),
        ...(hasWorkMode ? { workMode } : {}),
        ...(hasTemplateField ? { shiftTemplateId } : {}),
        professionKey,
        shiftStart,
        shiftEnd,
        ...(hasDayOffsets ? { startDayOffset, endDayOffset } : {}),
        breakMinutes,
        note: normalizeSegmentNote(firstDefined(segment.note, segment.notes)),
        additionalRoles,
        additionalProfessionKeys,
        paidAdditionalProfessionKeys,
        sortOrder: segmentIndex,
        startMinutes,
        endMinutes,
        durationMinutes,
        plannedMinutes: durationMinutes - breakMinutes,
        inputIndex: segmentIndex
    };
}

function sortSegmentsChronologically(segments = []) {
    return [...segments]
        .sort((a, b) => a.startMinutes - b.startMinutes
            || a.endMinutes - b.endMinutes
            || String(a.professionKey).localeCompare(String(b.professionKey), 'en')
            || a.inputIndex - b.inputIndex)
        .map((segment, sortOrder) => ({ ...segment, sortOrder }));
}

function findOverlappingSegments(segments = []) {
    const sorted = sortSegmentsChronologically(segments);
    if (sorted.length < 2) return null;
    let active = sorted[0];
    for (let index = 1; index < sorted.length; index += 1) {
        const current = sorted[index];
        if (current.startMinutes < active.endMinutes) {
            return { first: active, second: current };
        }
        if (current.endMinutes > active.endMinutes) active = current;
    }
    return null;
}

function calculatePlannedMinutes(segments = []) {
    return segments.reduce((total, segment) => total + Number(segment.plannedMinutes || 0), 0);
}

function calculateSegmentEnvelope(segments = []) {
    if (!segments.length) return null;
    const sorted = sortSegmentsChronologically(segments);
    const startMinutes = sorted[0].startMinutes;
    const endMinutes = sorted.reduce((latest, segment) => Math.max(latest, segment.endMinutes), sorted[0].endMinutes);
    const spanMinutes = endMinutes - startMinutes;
    const occupiedMinutes = sorted.reduce((total, segment) => total + segment.durationMinutes, 0);
    return {
        shiftStart: minutesToTime(startMinutes),
        shiftEnd: minutesToTime(endMinutes),
        startMinutes,
        endMinutes,
        spanMinutes,
        gapMinutes: Math.max(0, spanMinutes - occupiedMinutes),
        breakMinutes: sorted.reduce((total, segment) => total + segment.breakMinutes, 0),
        plannedMinutes: calculatePlannedMinutes(sorted)
    };
}

function aggregateProfessionKeys(segments = [], primaryProfessionKey = '') {
    const result = [];
    const seen = new Set();
    const add = value => {
        const key = normalizeProfessionKey(value);
        if (!key || seen.has(key)) return;
        seen.add(key);
        result.push(key);
    };
    add(primaryProfessionKey);
    for (const segment of segments) {
        add(segment.professionKey);
        for (const additionalKey of segment.additionalProfessionKeys || []) add(additionalKey);
    }
    return result;
}

function legacySegmentFromPayload(payload = {}, options = {}) {
    return {
        professionKey: firstDefined(
            payload.primaryProfessionKey,
            payload.primary_profession_key,
            payload.professionKey,
            payload.profession_key,
            payload.roleType,
            payload.role_type,
            options.defaultProfessionKey
        ),
        shiftStart: firstDefined(
            payload.shiftStart,
            payload.shift_start,
            payload.plannedStart,
            payload.planned_start,
            options.defaultShiftStart
        ),
        shiftEnd: firstDefined(
            payload.shiftEnd,
            payload.shift_end,
            payload.plannedEnd,
            payload.planned_end,
            options.defaultShiftEnd
        ),
        breakMinutes: firstDefined(payload.breakMinutes, payload.break_minutes, options.defaultBreakMinutes, 0),
        note: null,
        additionalProfessionKeys: []
    };
}

function normalizeHrShiftDayPlan(payload = {}, options = {}) {
    const input = payload && typeof payload === 'object' ? payload : {};
    const status = statusFromPayload(input, options);
    if (!status) {
        fail('HR_SHIFT_PLAN_INVALID_STATUS', 'Невідомий статус денного плану', {
            status: firstDefined(options.status, input.status, input.scheduleStatus, input.schedule_status)
        });
    }

    const hasSegmentsField = hasOwn(input, 'segments');
    if (NON_WORKING_DAY_STATUSES.has(status)) {
        if (hasSegmentsField && !Array.isArray(input.segments)) {
            fail('HR_SHIFT_PLAN_SEGMENTS_MUST_BE_ARRAY', 'segments має бути масивом');
        }
        if (Array.isArray(input.segments) && input.segments.length > 0) {
            fail('HR_SHIFT_PLAN_NON_WORKING_HAS_SEGMENTS', 'Для dayoff, vacation або sick сегменти повинні бути порожніми', {
                status
            });
        }
        return {
            status,
            primaryProfessionKey: null,
            segments: [],
            professionKeys: [],
            plannedStart: null,
            plannedEnd: null,
            breakMinutes: 0,
            plannedMinutes: 0,
            spanMinutes: 0,
            gapMinutes: 0,
            source: hasSegmentsField ? 'segments' : 'legacy'
        };
    }

    let rawSegments;
    let source;
    if (hasSegmentsField) {
        if (!Array.isArray(input.segments)) {
            fail('HR_SHIFT_PLAN_SEGMENTS_MUST_BE_ARRAY', 'segments має бути масивом');
        }
        rawSegments = input.segments;
        source = 'segments';
    } else {
        rawSegments = [legacySegmentFromPayload(input, options)];
        source = 'legacy';
    }

    if (rawSegments.length === 0) {
        fail('HR_SHIFT_PLAN_SEGMENTS_REQUIRED', 'Для working або remote потрібен хоча б один сегмент', { status });
    }
    if (rawSegments.length > MAX_HR_SHIFT_SEGMENTS_PER_DAY) {
        fail('HR_SHIFT_PLAN_TOO_MANY_SEGMENTS', `Максимум ${MAX_HR_SHIFT_SEGMENTS_PER_DAY} сегментів на день`, {
            count: rawSegments.length,
            maximum: MAX_HR_SHIFT_SEGMENTS_PER_DAY
        });
    }

    const professionOptions = {
        strictProfessionKeys: options.strictProfessionKeys !== false,
        validateCompatibilityFields: options.validateCompatibilityFields !== false
            && options.strictProfessionKeys !== false
    };
    const normalizedSegments = rawSegments.map((segment, index) =>
        normalizeSegment(segment, index, professionOptions));
    const overnightSegments = normalizedSegments.filter(segment => segment.endMinutes > MINUTES_PER_DAY);
    if (normalizedSegments.length > 1 && overnightSegments.length > 0
        && normalizedSegments.some(segment => segment.startDayOffset === undefined)) {
        fail(
            'HR_SHIFT_PLAN_AMBIGUOUS_POST_MIDNIGHT_SEGMENT',
            HR_SHIFT_PLAN_MESSAGES.HR_SHIFT_PLAN_AMBIGUOUS_POST_MIDNIGHT_SEGMENT,
            {
                policy: HR_SHIFT_OVERNIGHT_POLICY,
                overnightSegmentIndexes: overnightSegments.map(segment => segment.inputIndex),
                segmentCount: normalizedSegments.length
            }
        );
    }
    const segments = sortSegmentsChronologically(normalizedSegments);
    if (segments.some(segment => segment.startDayOffset !== undefined)
        && (segments[0].startMinutes >= MINUTES_PER_DAY
            || segments.at(-1).endMinutes - segments[0].startMinutes >= MINUTES_PER_DAY)) {
        fail('HR_SHIFT_PLAN_INVALID_DAY_OFFSETS', 'План має починатися в день зміни й охоплювати менше доби.');
    }
    const overlap = findOverlappingSegments(segments);
    if (overlap) {
        fail('HR_SHIFT_PLAN_SEGMENTS_OVERLAP', 'Оплачувані сегменти не можуть перетинатися', {
            firstSegment: {
                index: overlap.first.inputIndex,
                shiftStart: overlap.first.shiftStart,
                shiftEnd: overlap.first.shiftEnd
            },
            secondSegment: {
                index: overlap.second.inputIndex,
                shiftStart: overlap.second.shiftStart,
                shiftEnd: overlap.second.shiftEnd
            }
        });
    }

    const rawPrimaryProfessionKey = firstDefined(
        input.primaryProfessionKey,
        input.primary_profession_key,
        input.professionKey,
        input.profession_key,
        input.roleType,
        input.role_type,
        hasSegmentsField ? undefined : options.defaultProfessionKey
    );
    const primaryProfessionKey = options.strictProfessionKeys === false
        ? normalizeProfessionKey(rawPrimaryProfessionKey)
        : normalizeRequestedProfessionKey(rawPrimaryProfessionKey);
    if (!primaryProfessionKey) {
        fail('HR_SHIFT_PLAN_PRIMARY_PROFESSION_REQUIRED', 'Потрібна primaryProfessionKey дня');
    }
    if (!segments.some(segment => segment.professionKey === primaryProfessionKey)) {
        fail('HR_SHIFT_PLAN_PRIMARY_PROFESSION_NOT_IN_SEGMENTS', 'primaryProfessionKey має бути основною професією хоча б одного сегмента', {
            primaryProfessionKey
        });
    }

    const envelope = calculateSegmentEnvelope(segments);
    if (envelope.spanMinutes >= MINUTES_PER_DAY) {
        fail('HR_SHIFT_PLAN_ENVELOPE_TOO_LONG', 'Денний envelope має бути коротшим за 24 години', {
            spanMinutes: envelope.spanMinutes
        });
    }

    const professionKeys = aggregateProfessionKeys(segments, primaryProfessionKey);
    if (options.allowedProfessionKeys !== undefined) {
        const allowedSet = new Set((options.allowedProfessionKeys || []).map(normalizeProfessionKey).filter(Boolean));
        const invalidProfessionKeys = professionKeys.filter(key => !allowedSet.has(key));
        if (invalidProfessionKeys.length) {
            fail('HR_SHIFT_PLAN_PROFESSION_NOT_ON_STAFF_CARD', 'У HR-картці працівника відсутні професії денного плану', {
                invalidProfessionKeys,
                allowedProfessionKeys: [...allowedSet]
            });
        }
    }

    return {
        status,
        primaryProfessionKey,
        segments,
        professionKeys,
        plannedStart: envelope.shiftStart,
        plannedEnd: envelope.shiftEnd,
        breakMinutes: envelope.breakMinutes,
        plannedMinutes: envelope.plannedMinutes,
        spanMinutes: envelope.spanMinutes,
        gapMinutes: envelope.gapMinutes,
        source
    };
}

async function validateHrShiftDayPlanProfessions(db, staffId, plan, options = {}) {
    const result = await resolveStaffProfessionAssignments(db, staffId, plan?.professionKeys || [], {
        ...options,
        forShare: options.forShare !== false
    });
    if (!result.ok) {
        fail('HR_SHIFT_PLAN_PROFESSION_NOT_ON_STAFF_CARD', result.error, {
            staffId: Number(staffId) || staffId,
            invalidProfessionKeys: result.invalidProfessionKeys || [],
            allowedProfessionKeys: result.allowedProfessionKeys || []
        }, result.status || 400);
    }
    return result;
}

function normalizeShiftDate(value) {
    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) return null;
        return `${String(value.getFullYear()).padStart(4, '0')}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
    }
    const match = String(value || '').trim().match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : null;
}

function paidAdditionalRoles(plan = null) {
    return (plan?.segments || []).flatMap((segment, segmentIndex) =>
        (segment.additionalRoles || [])
            .filter(role => role.compensationMode === 'paid_hourly')
            .map(role => ({ ...role, segmentIndex })));
}

function paidRoleAuditRows(plan = null) {
    return (plan?.segments || []).flatMap((segment, segmentIndex) =>
        (segment.additionalRoles || segment.additional_roles || [])
            .filter(role => (role.compensationMode || role.compensation_mode) === 'paid_hourly')
            .map(role => ({
                segmentId: segment.id ?? segment.segmentId ?? segment.segment_id ?? null,
                segmentIndex,
                shiftStart: segment.shiftStart || segment.planned_start || null,
                shiftEnd: segment.shiftEnd || segment.planned_end || null,
                professionKey: normalizeProfessionKey(role.professionKey || role.profession_key),
                compensationMode: 'paid_hourly',
                payMultiplier: Number(role.payMultiplier ?? role.pay_multiplier),
                policyVersion: role.policyVersion || role.policy_version || null
            }))
            .filter(role => role.professionKey));
}

function paidRoleAuditKey(role = {}) {
    return `${String(role.segmentId ?? `index:${role.segmentIndex}`)}:${role.professionKey}`;
}

async function recordPaidRoleAuditEvents(client, input = {}) {
    assertDbClient(client);
    const before = new Map(paidRoleAuditRows(input.beforePlan).map(role => [paidRoleAuditKey(role), role]));
    const after = new Map(paidRoleAuditRows(input.afterPlan).map(role => [paidRoleAuditKey(role), role]));
    const events = [];
    for (const [key, role] of before) {
        const next = after.get(key);
        if (!next || rolePersistenceSignature([role]) !== rolePersistenceSignature([next])) {
            events.push({ action: 'paid_role_removed', role });
        }
    }
    for (const [key, role] of after) {
        const previous = before.get(key);
        if (!previous || rolePersistenceSignature([previous]) !== rolePersistenceSignature([role])) {
            events.push({ action: 'paid_role_assigned', role });
        }
    }
    for (const event of events) {
        await client.query(
            `INSERT INTO hr_audit_log (action, staff_id, performed_by, details, ip_address)
             VALUES ($1, $2, $3, $4::jsonb, $5)`,
            [
                event.action,
                Number(input.staffId) || null,
                input.actor || null,
                JSON.stringify({
                    eventVersion: 1,
                    source: input.source || 'hr_shift_segments',
                    shiftId: Number(input.shiftId) || null,
                    shiftDate: normalizeShiftDate(input.shiftDate),
                    segmentId: event.role.segmentId,
                    segmentIndex: event.role.segmentIndex,
                    shiftStart: event.role.shiftStart,
                    shiftEnd: event.role.shiftEnd,
                    professionKey: event.role.professionKey,
                    compensationMode: event.role.compensationMode,
                    payMultiplier: event.role.payMultiplier,
                    policyVersion: event.role.policyVersion,
                    countsAsPhysicalTime: false
                }),
                input.ipAddress || input.ip || null
            ]
        );
    }
    return events;
}

function normalizeCompensationPolicyRow(row = {}) {
    return {
        policyVersion: String(row.policy_version || row.policyVersion || '').trim(),
        compensationMode: String(row.compensation_mode || row.compensationMode || '').trim(),
        payMultiplier: Number(row.pay_multiplier ?? row.payMultiplier),
        effectiveFrom: normalizeShiftDate(row.effective_from ?? row.effectiveFrom),
        status: String(row.status || '').trim()
    };
}

async function loadPaidRoleValidationContext(db, staffIds = []) {
    assertDbClient(db);
    const ids = [...new Set((staffIds || [])
        .map(Number)
        .filter(id => Number.isInteger(id) && id > 0))]
        .sort((left, right) => left - right);
    const policyResult = await db.query(
        `SELECT policy_version, compensation_mode, pay_multiplier, effective_from, status
         FROM hr_compensation_policies
         WHERE status = 'active'
         ORDER BY effective_from DESC, policy_version
         FOR SHARE`
    );
    const context = {
        policies: (policyResult.rows || []).map(normalizeCompensationPolicyRow),
        assignments: new Map(),
        approvedAssignments: new Set(),
        professionRates: new Map()
    };
    if (!ids.length) return context;

    const assignmentResult = await db.query(
        `SELECT sra.staff_id, sra.profession_key, sra.status, sra.admission_status,
                s.is_active AS staff_is_active, COALESCE(s.rate_unit, 'hour') AS rate_unit
         FROM staff_role_assignments sra
         JOIN staff s ON s.id = sra.staff_id
         WHERE sra.staff_id = ANY($1::int[])
         ORDER BY sra.staff_id, sra.profession_key
         FOR SHARE OF sra, s`,
        [ids]
    );
    for (const row of assignmentResult.rows || []) {
        context.assignments.set(`${Number(row.staff_id)}:${normalizeProfessionKey(row.profession_key)}`, row);
        if (String(row.status || '') !== 'active' || String(row.admission_status || '') !== 'approved') continue;
        const professionKey = normalizeProfessionKey(row.profession_key);
        if (!professionKey) continue;
        context.approvedAssignments.add(`${Number(row.staff_id)}:${professionKey}`);
    }

    const rateResult = await db.query(
        `SELECT staff_id, profession_key, hourly_rate
         FROM staff_profession_rates
         WHERE staff_id = ANY($1::int[])
           AND hourly_rate > 0
         ORDER BY staff_id, profession_key
         FOR SHARE`,
        [ids]
    );
    for (const row of rateResult.rows || []) {
        const professionKey = normalizeProfessionKey(row.profession_key);
        const rate = Number(row.hourly_rate);
        if (!professionKey || !Number.isFinite(rate) || rate <= 0) continue;
        context.professionRates.set(`${Number(row.staff_id)}:${professionKey}`, rate);
    }
    context.payrollConditions = await require('./hrPayrollConditions').loadPayrollConditionContext(
        db, ids, { from: '1900-01-01', to: '2200-12-31' });
    return context;
}

function activePaidRolePolicy(context, shiftDate) {
    const date = normalizeShiftDate(shiftDate);
    if (!date) return null;
    return (context?.policies || [])
        .filter(policy => policy.status === 'active'
            && policy.compensationMode === 'paid_hourly'
            && policy.effectiveFrom
            && policy.effectiveFrom <= date)
        .sort((left, right) => (
            right.effectiveFrom.localeCompare(left.effectiveFrom)
            || right.policyVersion.localeCompare(left.policyVersion)
        ))[0] || null;
}

function validatePaidAdditionalRoles(plan, staffId, shiftDate, context) {
    const paidRoles = paidAdditionalRoles(plan);
    if (!paidRoles.length) return;
    const normalizedStaffId = Number(staffId);
    const normalizedDate = normalizeShiftDate(shiftDate);
    const policy = activePaidRolePolicy(context, normalizedDate);
    if (!policy) {
        fail(
            'HR_SHIFT_PAID_ROLE_POLICY_INVALID',
            HR_SHIFT_PAID_ROLE_MESSAGES.HR_SHIFT_PAID_ROLE_POLICY_INVALID,
            {
                staffId: normalizedStaffId,
                shiftDate: normalizedDate,
                requestedPolicyVersions: [...new Set(paidRoles.map(role => role.policyVersion))]
            }
        );
    }

    for (const role of paidRoles) {
        if ((role.policyVersion && role.policyVersion !== policy.policyVersion)
            || role.compensationMode !== policy.compensationMode
            || (role.payMultiplier !== policy.payMultiplier
                && !(policy.payMultiplier === 1 && role.payMultiplier === 0.5))) {
            fail(
                'HR_SHIFT_PAID_ROLE_POLICY_INVALID',
                HR_SHIFT_PAID_ROLE_MESSAGES.HR_SHIFT_PAID_ROLE_POLICY_INVALID,
                {
                    staffId: normalizedStaffId,
                    shiftDate: normalizedDate,
                    segmentIndex: role.segmentIndex,
                    professionKey: role.professionKey,
                    requestedPolicyVersion: role.policyVersion,
                    activePolicyVersion: policy.policyVersion,
                    requestedPayMultiplier: role.payMultiplier,
                    activePayMultiplier: policy.payMultiplier
                }
            );
        }
        role.policyVersion = policy.policyVersion;
        const persistedRole = plan?.segments?.[role.segmentIndex]?.additionalRoles
            ?.find(candidate => candidate.professionKey === role.professionKey);
        if (persistedRole) persistedRole.policyVersion = policy.policyVersion;
        const key = `${normalizedStaffId}:${role.professionKey}`;
        if (context?.payrollConditions) {
            const { resolvePayrollConditions, payrollRateBlocker, assertAdditionalAdmission } = require('./hrPayrollConditions');
            assertAdditionalAdmission(context.payrollConditions, normalizedStaffId, role.professionKey);
            const conditions = resolvePayrollConditions(context.payrollConditions, normalizedStaffId,
                role.professionKey, normalizedDate, 'additional');
            if (role.payMultiplier === 0.5 && conditions.rateUnit !== 'hour') {
                fail('HR_SHIFT_PAID_ROLE_POLICY_INVALID', 'Частка 50% доступна лише для погодинної ставки.',
                    { professionKey: role.professionKey, segmentIndex: role.segmentIndex });
            }
            const blocker = payrollRateBlocker(conditions);
            if (blocker) fail('HR_SHIFT_PAID_ROLE_RATE_REQUIRED', blocker.message,
                { professionKey: role.professionKey, blocker: blocker.code });
            continue;
        }
        if (context?.assignments) {
            const assignment = context.assignments.get(key);
            const eligibility = getPaidProfessionEligibility({
                hasPaidAssignment: Boolean(assignment),
                isActive: assignment?.staff_is_active !== false,
                assignmentStatus: assignment?.status,
                admissionStatus: assignment?.admission_status,
                rateUnit: 'hour', // Legacy explicit profession rates are hourly independently of the base wage.
                explicitRate: context.professionRates.get(key),
                rateSource: 'staff_profession_rates.hourly_rate'
            });
            if (!eligibility.available) {
                fail(eligibility.code, eligibility.reason, {
                    staffId: normalizedStaffId, shiftDate: normalizedDate,
                    segmentIndex: role.segmentIndex, professionKey: role.professionKey,
                    blocker: eligibility.blocker
                });
            }
        }
        if (!context?.approvedAssignments?.has(key)) {
            fail(
                'HR_SHIFT_PAID_ROLE_NOT_ALLOWED',
                HR_SHIFT_PAID_ROLE_MESSAGES.HR_SHIFT_PAID_ROLE_NOT_ALLOWED,
                {
                    staffId: normalizedStaffId,
                    shiftDate: normalizedDate,
                    segmentIndex: role.segmentIndex,
                    professionKey: role.professionKey
                }
            );
        }
        if (!context?.professionRates?.has(key)) {
            fail(
                'HR_SHIFT_PAID_ROLE_RATE_REQUIRED',
                HR_SHIFT_PAID_ROLE_MESSAGES.HR_SHIFT_PAID_ROLE_RATE_REQUIRED,
                {
                    staffId: normalizedStaffId,
                    shiftDate: normalizedDate,
                    segmentIndex: role.segmentIndex,
                    professionKey: role.professionKey
                }
            );
        }
    }
}

function shiftSelector(input = {}) {
    const hrShiftId = Number(firstDefined(input.hrShiftId, input.hr_shift_id, input.shiftId, input.shift_id));
    if (Number.isInteger(hrShiftId) && hrShiftId > 0) return { hrShiftId };
    const staffId = Number(firstDefined(input.staffId, input.staff_id));
    const shiftDate = normalizeShiftDate(firstDefined(input.shiftDate, input.shift_date, input.date));
    if (!Number.isInteger(staffId) || staffId <= 0 || !shiftDate) {
        fail('HR_SHIFT_PLAN_SELECTOR_REQUIRED', 'Потрібні hrShiftId або коректні staffId і shiftDate');
    }
    return { staffId, shiftDate };
}

const HR_SHIFT_PLAN_UPDATED_AT_SQL = `to_char(
    COALESCE(updated_at, created_at) AT TIME ZONE 'UTC',
    'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
)`;

function hrShiftPlanUpdatedAt(shift = {}) {
    const value = shift.plan_updated_at_token ?? shift.planUpdatedAt ?? shift.plan_updated_at;
    if (value !== undefined && value !== null && String(value).trim()) return String(value).trim();
    if (shift.updated_at instanceof Date && !Number.isNaN(shift.updated_at.getTime())) {
        return shift.updated_at.toISOString();
    }
    return shift.updated_at ? String(shift.updated_at).trim() : null;
}

// Compatibility policy: version-aware single-save routes require expectedUpdatedAt
// only when replacing an existing explicit segments[] plan. Legacy payloads without
// segments remain supported; bulk/copy callers must rely on their fresh ordered locks.
function assertExpectedHrShiftPlanUpdatedAt(currentShift, input = {}, options = {}) {
    if (options.ignoreExpectedUpdatedAt === true) return;
    const payload = input.payload && typeof input.payload === 'object' ? input.payload : input;
    const expectedValue = firstDefined(
        input.expectedUpdatedAt,
        input.expected_updated_at,
        payload.expectedUpdatedAt,
        payload.expected_updated_at
    );
    const hasExpectedValue = expectedValue !== undefined
        && expectedValue !== null
        && String(expectedValue).trim() !== '';
    if (!currentShift) {
        if (hasExpectedValue) {
            fail(
                'HR_SHIFT_PLAN_STALE',
                'План зміни вже видалено або перенесено іншим менеджером. Оновіть дані перед повторним збереженням',
                {
                    hrShiftId: Number(firstDefined(input.hrShiftId, input.hr_shift_id)) || null,
                    staffId: Number(firstDefined(input.staffId, input.staff_id)) || null,
                    shiftDate: normalizeShiftDate(firstDefined(input.shiftDate, input.shift_date, input.date)),
                    expectedUpdatedAt: String(expectedValue).trim(),
                    currentUpdatedAt: null
                },
                409
            );
        }
        return;
    }
    const currentUpdatedAt = hrShiftPlanUpdatedAt(currentShift);
    const requiresToken = options.requireExpectedUpdatedAt === true
        && (hasOwn(payload, 'segments') || hasOwn(payload, 'cancelFreelanceSegmentIds'));

    if (!hasExpectedValue) {
        if (requiresToken) {
            fail(
                'HR_SHIFT_PLAN_VERSION_REQUIRED',
                'План зміни потрібно оновити перед збереженням',
                {
                    hrShiftId: Number(currentShift.id),
                    staffId: Number(currentShift.staff_id),
                    shiftDate: normalizeShiftDate(currentShift.shift_date),
                    currentUpdatedAt
                },
                409
            );
        }
        return;
    }

    const expectedUpdatedAt = String(expectedValue).trim();
    if (!currentUpdatedAt || expectedUpdatedAt !== currentUpdatedAt) {
        fail(
            'HR_SHIFT_PLAN_STALE',
            'План зміни вже оновив інший менеджер. Оновіть дані перед повторним збереженням',
            {
                hrShiftId: Number(currentShift.id),
                staffId: Number(currentShift.staff_id),
                shiftDate: normalizeShiftDate(currentShift.shift_date),
                expectedUpdatedAt,
                currentUpdatedAt
            },
            409
        );
    }
}

async function loadHrShiftParent(db, selector, options = {}) {
    const lockSql = options.forUpdate ? ' FOR UPDATE' : '';
    if (selector.hrShiftId) {
        const result = await db.query(
            `SELECT *, ${HR_SHIFT_PLAN_UPDATED_AT_SQL} AS plan_updated_at_token
             FROM hr_shifts WHERE id = $1${lockSql}`,
            [selector.hrShiftId]
        );
        return result.rows[0] || null;
    }
    const result = await db.query(
        `SELECT *, ${HR_SHIFT_PLAN_UPDATED_AT_SQL} AS plan_updated_at_token
         FROM hr_shifts WHERE staff_id = $1 AND shift_date = $2${lockSql}`,
        [selector.staffId, selector.shiftDate]
    );
    return result.rows[0] || null;
}

async function loadHrShiftSegments(db, hrShiftId) {
    const result = await db.query(
        `SELECT hss.*,
                COALESCE(
                    ARRAY_AGG(hssr.profession_key ORDER BY hssr.profession_key)
                        FILTER (WHERE hssr.profession_key IS NOT NULL),
                    ARRAY[]::varchar[]
                ) AS additional_profession_keys,
                COALESCE(
                    JSONB_AGG(
                        JSONB_BUILD_OBJECT(
                            'professionKey', hssr.profession_key,
                            'compensationMode', hssr.compensation_mode,
                            'payMultiplier', hssr.pay_multiplier,
                            'policyVersion', hssr.policy_version
                        )
                        ORDER BY hssr.profession_key
                    ) FILTER (WHERE hssr.profession_key IS NOT NULL),
                    '[]'::jsonb
                ) AS additional_roles
         FROM hr_shift_segments hss
         LEFT JOIN hr_shift_segment_roles hssr ON hssr.segment_id = hss.id
         WHERE hss.hr_shift_id = $1
         GROUP BY hss.id
         ORDER BY hss.sort_order, hss.id`,
        [hrShiftId]
    );
    return result.rows;
}

async function loadHrShiftSnapshots(db, whereSql, params) {
    const result = await db.query(
        `SELECT to_jsonb(hs) AS shift_row,
                to_char(
                    COALESCE(hs.updated_at, hs.created_at) AT TIME ZONE 'UTC',
                    'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
                ) AS plan_updated_at_token,
                hss.id AS segment_id,
                hss.profession_key,
                hss.work_mode,
                hss.planned_start,
                hss.planned_end,
                hss.start_day_offset,
                hss.end_day_offset,
                hss.break_minutes,
                hss.notes,
                hss.sort_order,
                ARRAY(
                    SELECT hssr.profession_key
                    FROM hr_shift_segment_roles hssr
                    WHERE hssr.segment_id = hss.id
                    ORDER BY hssr.profession_key
                )::varchar[] AS additional_profession_keys,
                COALESCE(
                    (
                        SELECT JSONB_AGG(
                            JSONB_BUILD_OBJECT(
                                'professionKey', hssr.profession_key,
                                'compensationMode', hssr.compensation_mode,
                                'payMultiplier', hssr.pay_multiplier,
                                'policyVersion', hssr.policy_version
                            )
                            ORDER BY hssr.profession_key
                        )
                        FROM hr_shift_segment_roles hssr
                        WHERE hssr.segment_id = hss.id
                    ),
                    '[]'::jsonb
                ) AS additional_roles
         FROM hr_shifts hs
         LEFT JOIN hr_shift_segments hss ON hss.hr_shift_id = hs.id
         WHERE ${whereSql}
         ORDER BY hs.id, hss.sort_order, hss.id`,
        params
    );
    const snapshotsById = new Map();
    for (const row of result.rows) {
        const shift = {
            ...row.shift_row,
            plan_updated_at_token: row.plan_updated_at_token
        };
        const shiftId = Number(shift?.id);
        if (!Number.isInteger(shiftId)) continue;
        if (!snapshotsById.has(shiftId)) snapshotsById.set(shiftId, { shift, segmentRows: [] });
        if (row.segment_id) {
            snapshotsById.get(shiftId).segmentRows.push({
                id: row.segment_id,
                profession_key: row.profession_key,
                work_mode: row.work_mode,
                planned_start: row.planned_start,
                planned_end: row.planned_end,
                start_day_offset: row.start_day_offset,
                end_day_offset: row.end_day_offset,
                break_minutes: row.break_minutes,
                notes: row.notes,
                sort_order: row.sort_order,
                additional_profession_keys: row.additional_profession_keys || [],
                additional_roles: row.additional_roles || []
            });
        }
    }
    return [...snapshotsById.values()];
}

function hydrateHrShiftSnapshot(shift, rows = []) {
    const payload = rows.length
        ? {
            primaryProfessionKey: shift.profession_key,
            segments: rows.map(segmentPayloadFromRow)
        }
        : {
            professionKey: shift.profession_key,
            shiftStart: shift.planned_start,
            shiftEnd: shift.planned_end,
            breakMinutes: shift.break_minutes
        };
    return {
        shift,
        plan: normalizeHrShiftDayPlan(payload, {
            status: planStatusFromShift(shift),
            defaultProfessionKey: shift.profession_key,
            defaultShiftStart: shift.planned_start,
            defaultShiftEnd: shift.planned_end,
            defaultBreakMinutes: shift.break_minutes,
            strictProfessionKeys: false
        })
    };
}

async function hydrateHrShiftDayPlans(db, shifts = []) {
    const parents = Array.isArray(shifts) ? shifts.filter(shift => shift?.id) : [];
    if (!parents.length) return [];
    const shiftIds = [...new Set(parents.map(shift => Number(shift.id)).filter(Number.isInteger))];
    const snapshots = await loadHrShiftSnapshots(db, 'hs.id = ANY($1::bigint[])', [shiftIds]);
    const snapshotById = new Map(snapshots.map(snapshot => [Number(snapshot.shift.id), snapshot]));
    return parents.map(originalShift => {
        const snapshot = snapshotById.get(Number(originalShift.id));
        if (!snapshot) return null;
        return hydrateHrShiftSnapshot(
            { ...originalShift, ...snapshot.shift },
            snapshot.segmentRows
        );
    }).filter(Boolean);
}

async function loadHrShiftDayPlansForStaffDates(db, entries = []) {
    const unique = new Map();
    for (const entry of Array.isArray(entries) ? entries : []) {
        const staffId = Number(entry?.staffId ?? entry?.staff_id);
        const shiftDate = normalizeShiftDate(entry?.shiftDate ?? entry?.shift_date ?? entry?.date);
        if (!Number.isInteger(staffId) || staffId <= 0 || !shiftDate) continue;
        unique.set(`${staffId}:${shiftDate}`, { staffId, shiftDate });
    }
    const pairs = [...unique.values()].sort((left, right) => (
        left.staffId - right.staffId || left.shiftDate.localeCompare(right.shiftDate)
    ));
    if (!pairs.length) return new Map();
    const snapshots = await loadHrShiftSnapshots(
        db,
        `(hs.staff_id, hs.shift_date) IN (
            SELECT pair.staff_id, pair.shift_date
            FROM UNNEST($1::int[], $2::date[]) AS pair(staff_id, shift_date)
        )`,
        [pairs.map(pair => pair.staffId), pairs.map(pair => pair.shiftDate)]
    );
    return new Map(snapshots.map(snapshot => {
        const hydrated = hydrateHrShiftSnapshot(snapshot.shift, snapshot.segmentRows);
        return [`${Number(snapshot.shift.staff_id)}:${normalizeShiftDate(snapshot.shift.shift_date)}`, hydrated];
    }));
}

function planStatusFromShift(shift = {}) {
    return String(shift.shift_type || '').toLowerCase() === 'remote' ? 'remote' : 'working';
}

function segmentPayloadFromRow(row = {}) {
    const payload = {
        id: row.id,
        professionKey: row.profession_key,
        workMode: row.work_mode || 'regular',
        shiftStart: row.planned_start,
        shiftEnd: row.planned_end,
        ...(row.start_day_offset != null ? {
            startDayOffset: row.start_day_offset, endDayOffset: row.end_day_offset
        } : {}),
        breakMinutes: row.break_minutes,
        note: row.notes,
        shiftTemplateId: row.shift_template_id == null ? null : Number(row.shift_template_id),
        additionalProfessionKeys: row.additional_profession_keys || []
    };
    if (hasOwn(row, 'additional_roles') || hasOwn(row, 'additionalRoles')) {
        payload.additionalRoles = row.additional_roles || row.additionalRoles || [];
    }
    return payload;
}

function rolePersistenceSignature(roles = []) {
    return JSON.stringify((roles || []).map(role => ({
        professionKey: role.professionKey,
        compensationMode: role.compensationMode,
        payMultiplier: role.payMultiplier,
        policyVersion: role.policyVersion
    })));
}

async function assertNoAdjacentFreelanceOverlap(client, staffId, shiftDate, segments, existingRows) {
    if (!segments.length) return;
    const storedModes = new Map(existingRows.map(row => [String(row.id), row.work_mode]));
    const proposed = segments.map(segment => ({
        ...segment,
        workMode: segment.workMode ?? storedModes.get(String(segment.id)) ?? 'regular'
    }));
    const reachesPreviousPlan = proposed.some(segment => segment.startMinutes < MINUTES_PER_DAY);
    const reachesNextPlan = proposed.some(segment => segment.endMinutes > MINUTES_PER_DAY);
    const { rows } = await client.query(
        `SELECT neighbor.work_date::text AS work_date, neighbor.day_delta,
                COALESCE(block.planned_start::text, shift.planned_start::text, mirror.shift_start::text) AS shift_start,
                COALESCE(block.planned_end::text, shift.planned_end::text, mirror.shift_end::text) AS shift_end,
                block.start_day_offset, block.end_day_offset, block.work_mode
         FROM (SELECT $2::date + day_delta AS work_date, day_delta
               FROM (VALUES (-1), (1)) AS days(day_delta)
               WHERE (day_delta = -1 AND $4::boolean) OR (day_delta = 1 AND $5::boolean)) neighbor
         LEFT JOIN hr_shifts shift ON shift.staff_id = $1 AND shift.shift_date = neighbor.work_date
         LEFT JOIN hr_shift_segments block ON block.hr_shift_id = shift.id
         LEFT JOIN staff_schedule mirror ON shift.id IS NULL AND mirror.staff_id = $1
              AND mirror.date = neighbor.work_date::text AND mirror.status IN ('working', 'remote')
         WHERE (shift.id IS NOT NULL OR mirror.id IS NOT NULL)
           AND ($3::boolean OR block.work_mode = 'freelance')
         ORDER BY neighbor.day_delta, block.sort_order, block.id`,
        [staffId, shiftDate, proposed.some(segment => segment.workMode === 'freelance'),
            reachesPreviousPlan, reachesNextPlan]
    );
    for (const row of rows) {
        const start = timeToMinutes(row.shift_start);
        const end = timeToMinutes(row.shift_end);
        if (start === null || end === null || start === end) continue;
        const from = start + (row.day_delta + (row.start_day_offset ?? 0)) * MINUTES_PER_DAY;
        const to = end + (row.day_delta + (row.end_day_offset ?? Number(end < start))) * MINUTES_PER_DAY;
        const overlap = proposed.find(segment => (segment.workMode === 'freelance' || row.work_mode === 'freelance')
            && segment.startMinutes < to && from < segment.endMinutes);
        if (!overlap) continue;
        fail('HR_SHIFT_PLAN_ADJACENT_DATE_OVERLAP',
            `Блок перетинається зі зміною за ${row.work_date} (${minutesToTime(start)}–${minutesToTime(end)}).`,
            { staffId, shiftDate, conflictDate: row.work_date, segmentIndex: overlap.inputIndex }, 409);
    }
}

async function loadHrShiftDayPlan(db, input = {}, options = {}) {
    const selector = shiftSelector(input);
    if (options.forUpdate === true) {
        const lockedShift = await loadHrShiftParent(db, selector, { forUpdate: true });
        if (!lockedShift) return null;
        const segmentRows = await loadHrShiftSegments(db, lockedShift.id);
        return hydrateHrShiftSnapshot(lockedShift, segmentRows);
    }
    const whereSql = selector.hrShiftId
        ? 'hs.id = $1'
        : 'hs.staff_id = $1 AND hs.shift_date = $2';
    const params = selector.hrShiftId
        ? [selector.hrShiftId]
        : [selector.staffId, selector.shiftDate];
    const snapshots = await loadHrShiftSnapshots(db, whereSql, params);
    const snapshot = snapshots[0];
    return snapshot ? hydrateHrShiftSnapshot(snapshot.shift, snapshot.segmentRows) : null;
}

function assertDbClient(client) {
    if (!client || typeof client.query !== 'function') {
        fail('HR_SHIFT_PLAN_DB_CLIENT_REQUIRED', 'Потрібен PostgreSQL client усередині відкритої транзакції', {}, 500);
    }
}

/**
 * A segment may point at a profession shift template only when the template
 * belongs to the segment's own profession and is active. A template that was
 * deactivated later stays valid for a segment that already carries it. The link
 * survives only while the block still has the template's own start and end.
 */
async function assertSegmentShiftTemplates(client, segments, existingRows = []) {
    for (const segment of segments) {
        if (segment.shiftTemplateId !== DEFAULT_TEMPLATE_REF) continue;
        segment.shiftTemplateId = await ensureDefaultShiftTemplate(
            client, segment.professionKey, segment.shiftStart, segment.shiftEnd
        );
    }
    const requested = segments.filter(segment => segment.shiftTemplateId != null);
    if (!requested.length) return;
    const ids = [...new Set(requested.map(segment => segment.shiftTemplateId))];
    const found = await client.query(
        'SELECT id, profession_key, is_active, start_time, end_time FROM profession_shift_templates WHERE id = ANY($1::bigint[])',
        [ids]
    );
    const byId = new Map(found.rows.map(row => [Number(row.id), row]));
    const alreadyLinked = new Set(existingRows
        .filter(row => row.shift_template_id != null)
        .map(row => Number(row.shift_template_id)));
    for (const segment of requested) {
        const template = byId.get(segment.shiftTemplateId);
        if (!template) {
            fail('HR_SHIFT_SEGMENT_TEMPLATE_NOT_FOUND', 'Шаблон зміни не знайдено', {
                segmentIndex: segment.inputIndex, shiftTemplateId: segment.shiftTemplateId
            });
        }
        if (normalizeProfessionKey(template.profession_key) !== segment.professionKey) {
            fail('HR_SHIFT_SEGMENT_TEMPLATE_PROFESSION_MISMATCH', 'Шаблон зміни належить іншій професії', {
                segmentIndex: segment.inputIndex, shiftTemplateId: segment.shiftTemplateId,
                professionKey: segment.professionKey
            });
        }
        if (template.is_active === false && !alreadyLinked.has(segment.shiftTemplateId)) {
            fail('HR_SHIFT_SEGMENT_TEMPLATE_INACTIVE', 'Шаблон зміни вимкнено', {
                segmentIndex: segment.inputIndex, shiftTemplateId: segment.shiftTemplateId
            });
        }
        // Hand-edited times are no longer the template shift: drop the link so the block is paid hourly.
        if (normalizeShiftTime(template.start_time) !== segment.shiftStart
            || normalizeShiftTime(template.end_time) !== segment.shiftEnd) {
            segment.shiftTemplateId = null;
        }
    }
}

async function replaceHrShiftSegments(client, hrShiftId, plan, options = {}) {
    assertDbClient(client);
    const normalizedPlan = normalizeHrShiftDayPlan({
        primaryProfessionKey: plan?.primaryProfessionKey,
        segments: plan?.segments || []
    }, { status: plan?.status || 'working' });
    let expectedStaffId = Number(options.professionCard?.staff?.id);
    if (!Number.isInteger(expectedStaffId) || expectedStaffId <= 0) {
        const observed = await client.query('SELECT id, staff_id FROM hr_shifts WHERE id = $1', [hrShiftId]);
        if (!observed.rows.length) {
            fail('HR_SHIFT_NOT_FOUND', 'HR-зміну не знайдено', { hrShiftId }, 404);
        }
        expectedStaffId = Number(observed.rows[0].staff_id);
    }
    let professionValidation;
    if (options.professionCard?.staff) {
        const allowedProfessionKeys = options.professionCard.allowedProfessionKeys || [];
        const allowedSet = new Set(allowedProfessionKeys);
        const invalidProfessionKeys = normalizedPlan.professionKeys
            .filter(professionKey => !allowedSet.has(professionKey));
        professionValidation = {
            ok: invalidProfessionKeys.length === 0,
            invalidProfessionKeys,
            allowedProfessionKeys,
            error: invalidProfessionKeys.length
                ? 'У HR-картці працівника відсутні професії денного плану'
                : null
        };
    } else {
        professionValidation = await resolveStaffProfessionAssignments(
            client,
            expectedStaffId,
            normalizedPlan.professionKeys,
            {
                requireActive: options.requireActiveStaff !== false,
                forShare: true
            }
        );
    }
    if (!professionValidation.ok) {
        fail('HR_SHIFT_PLAN_PROFESSION_NOT_ON_STAFF_CARD', professionValidation.error, {
            staffId: expectedStaffId,
            invalidProfessionKeys: professionValidation.invalidProfessionKeys || [],
            allowedProfessionKeys: professionValidation.allowedProfessionKeys || []
        }, professionValidation.status || 400);
    }
    const locked = await client.query('SELECT * FROM hr_shifts WHERE id = $1 FOR UPDATE', [hrShiftId]);
    if (!locked.rows.length) {
        fail('HR_SHIFT_NOT_FOUND', 'HR-зміну не знайдено', { hrShiftId }, 404);
    }

    if (Number(locked.rows[0].staff_id) !== expectedStaffId) {
        fail('HR_SHIFT_PLAN_CONCURRENT_OWNER_CHANGE', 'Працівник HR-зміни змінився під час збереження; повторіть запит', {
            hrShiftId,
            expectedStaffId,
            actualStaffId: Number(locked.rows[0].staff_id)
        }, 409);
    }

    if (paidAdditionalRoles(normalizedPlan).length) {
        const paidRoleValidationContext = options.paidRoleValidationContext
            || await loadPaidRoleValidationContext(client, [expectedStaffId]);
        validatePaidAdditionalRoles(
            normalizedPlan,
            expectedStaffId,
            locked.rows[0].shift_date,
            paidRoleValidationContext
        );
    }

    const existingRows = await loadHrShiftSegments(client, hrShiftId);
    if (existingRows.some(row => row.end_day_offset === 1)
        && normalizedPlan.segments.some(segment => segment.startDayOffset === undefined)) {
        fail('HR_SHIFT_PLAN_AMBIGUOUS_POST_MIDNIGHT_SEGMENT',
            'Для зміни нічного плану вкажіть день для кожного часового блоку.', {}, 409);
    }
    if (existingRows.some(row => row.work_mode === 'freelance')
        || normalizedPlan.segments.some(segment => segment.workMode === 'freelance')) {
        const { assertFreelancePlanEditable } = require('./hrFreelanceWork');
        await assertFreelancePlanEditable(client, {
            staffId: expectedStaffId, date: normalizeShiftDate(locked.rows[0].shift_date),
            before: existingRows.map(segmentPayloadFromRow), after: normalizedPlan.segments
        });
    }
    await assertSegmentShiftTemplates(client, normalizedPlan.segments, existingRows);
    // Schedule writers hold the staff row lock across validation and persistence.
    await assertNoAdjacentFreelanceOverlap(client, expectedStaffId, normalizeShiftDate(locked.rows[0].shift_date),
        normalizedPlan.segments, existingRows);
    const actor = options.actor || null;
    const parent = await client.query(
        `UPDATE hr_shifts SET
            planned_start = $1,
            planned_end = $2,
            break_minutes = $3,
            profession_key = $4,
            updated_at = NOW()
         WHERE id = $5
         RETURNING *, ${HR_SHIFT_PLAN_UPDATED_AT_SQL} AS plan_updated_at_token`,
        [
            normalizedPlan.plannedStart,
            normalizedPlan.plannedEnd,
            normalizedPlan.breakMinutes,
            normalizedPlan.primaryProfessionKey,
            hrShiftId
        ]
    );

    if (normalizedPlan.segments.some(segment => segment.workMode === 'freelance')) {
        const { assertFreelanceDoesNotReplaceMonthlyWork } = require('./hrFreelanceWork');
        await assertFreelanceDoesNotReplaceMonthlyWork(
            client, expectedStaffId, normalizeShiftDate(locked.rows[0].shift_date),
            normalizedPlan.segments, existingRows
        );
    }
    const beforePlan = {
        segments: existingRows.map(segmentPayloadFromRow)
    };
    const existingById = new Map(existingRows.map(row => [String(row.id), row]));
    const existingBySortOrder = new Map(existingRows.map(row => [Number(row.sort_order || 0), row]));
    const requestedIds = new Set(normalizedPlan.segments.filter(segment => segment.id != null).map(segment => String(segment.id)));
    const retainedIds = new Set();
    const persistedSegments = [];
    const roleResetIds = [];
    const roleInsertPairs = [];
    for (const segment of normalizedPlan.segments) {
        const requestedId = segment.id === null || segment.id === undefined ? null : String(segment.id);
        let existing = requestedId
            ? existingById.get(requestedId)
            : existingBySortOrder.get(segment.sortOrder);
        if (existing && (retainedIds.has(String(existing.id)) || !requestedId && requestedIds.has(String(existing.id)))) existing = null;
        if (requestedId && !existing) {
            fail('HR_SHIFT_SEGMENT_ID_NOT_ON_PARENT', 'Сегмент не належить поточній HR-зміні', {
                hrShiftId: Number(hrShiftId),
                segmentId: requestedId
            }, 409);
        }
        const workMode = segment.workMode ?? existing?.work_mode ?? 'regular';
        if (existing?.work_mode === 'freelance' && !requestedId && segment.workMode === undefined) {
            fail('HR_SHIFT_FREELANCE_BLOCK_ID_REQUIRED',
                'Щоб змінити фріланс-блок, оновіть графік і відкрийте його повторно',
                { hrShiftId: Number(hrShiftId), segmentId: existing.id }, 409);
        }
        if (workMode === 'freelance' && segment.paidAdditionalProfessionKeys.length) {
            fail('HR_SHIFT_FREELANCE_PAID_ROLE_UNSUPPORTED',
                'Фріланс-блок не підтримує додаткові оплачувані ролі', { segmentIndex: segment.inputIndex });
        }
        let segmentId;
        if (existing) {
            segmentId = existing.id;
            retainedIds.add(String(segmentId));
            const planChanged = normalizeProfessionKey(existing.profession_key) !== segment.professionKey
                || normalizeShiftTime(existing.planned_start) !== segment.shiftStart
                || normalizeShiftTime(existing.planned_end) !== segment.shiftEnd;
            const existingTemplateId = existing.shift_template_id == null ? null : Number(existing.shift_template_id);
            const nextTemplateId = segment.shiftTemplateId !== undefined
                ? segment.shiftTemplateId
                : (planChanged ? null : existingTemplateId);
            segment.shiftTemplateId = nextTemplateId;
            const fieldsChanged = normalizeProfessionKey(existing.profession_key) !== segment.professionKey
                || existingTemplateId !== nextTemplateId
                || (existing.work_mode || 'regular') !== workMode
                || normalizeShiftTime(existing.planned_start) !== segment.shiftStart
                || normalizeShiftTime(existing.planned_end) !== segment.shiftEnd
                || (existing.start_day_offset ?? null) !== (segment.startDayOffset ?? null)
                || (existing.end_day_offset ?? null) !== (segment.endDayOffset ?? null)
                || Number(existing.break_minutes || 0) !== segment.breakMinutes
                || normalizeSegmentNote(existing.notes) !== segment.note
                || Number(existing.sort_order || 0) !== segment.sortOrder;
            if (fieldsChanged) {
                await client.query(
                    `UPDATE hr_shift_segments SET
                        profession_key = $1,
                        planned_start = $2,
                        planned_end = $3,
                        break_minutes = $4,
                        notes = $5,
                        sort_order = $6,
                        updated_by = $7,
                        updated_at = NOW(),
                        work_mode = $10, start_day_offset = $11, end_day_offset = $12,
                        shift_template_id = $13
                     WHERE id = $8 AND hr_shift_id = $9`,
                    [
                        segment.professionKey,
                        segment.shiftStart,
                        segment.shiftEnd,
                        segment.breakMinutes,
                        segment.note,
                        segment.sortOrder,
                        actor,
                        segmentId,
                        hrShiftId,
                        workMode,
                        segment.startDayOffset ?? null,
                        segment.endDayOffset ?? null,
                        nextTemplateId
                    ]
                );
            }
            const existingRoles = normalizeAdditionalRoles({
                additionalRoles: existing.additional_roles || [],
                additionalProfessionKeys: existing.additional_profession_keys || []
            }, segment.professionKey, segment.sortOrder, {
                strictProfessionKeys: false,
                validateCompatibilityFields: false
            });
            if (rolePersistenceSignature(existingRoles) !== rolePersistenceSignature(segment.additionalRoles)) {
                roleResetIds.push(segmentId);
                for (const role of segment.additionalRoles) {
                    roleInsertPairs.push({ segmentId, ...role });
                }
            }
        } else {
            const inserted = await client.query(
                `INSERT INTO hr_shift_segments (
                    hr_shift_id, profession_key, planned_start, planned_end,
                    break_minutes, notes, sort_order, created_by, updated_by, work_mode, start_day_offset, end_day_offset,
                    shift_template_id
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10, $11, $12)
                 RETURNING *`,
                [
                    hrShiftId,
                    segment.professionKey,
                    segment.shiftStart,
                    segment.shiftEnd,
                    segment.breakMinutes,
                    segment.note,
                    segment.sortOrder,
                    actor,
                    workMode,
                    segment.startDayOffset ?? null,
                    segment.endDayOffset ?? null,
                    segment.shiftTemplateId ?? null
                ]
            );
            segmentId = inserted.rows[0].id;
            for (const role of segment.additionalRoles) {
                roleInsertPairs.push({ segmentId, ...role });
            }
        }
        if (workMode === 'freelance' && existing?.work_mode !== 'freelance') {
            const { insertDefaultFreelanceTerms } = require('./hrFreelanceWork');
            await insertDefaultFreelanceTerms(client, {
                segmentId,
                staffId: expectedStaffId,
                professionKey: segment.professionKey,
                date: locked.rows[0].shift_date,
                actor
            });
        }
        persistedSegments.push({ ...segment, id: segmentId, workMode, shiftTemplateId: segment.shiftTemplateId ?? null });
    }

    const removedIds = existingRows
        .map(row => row.id)
        .filter(id => !retainedIds.has(String(id)));
    if (removedIds.length) {
        if (normalizedPlan.segments.some(segment => segment.workMode === undefined)
            && existingRows.some(row => row.work_mode === 'freelance' && removedIds.includes(row.id))) {
            fail('HR_SHIFT_FREELANCE_EXPLICIT_PLAN_REQUIRED',
                'Для видалення фріланс-блоку потрібен актуальний редактор графіка',
                { hrShiftId: Number(hrShiftId) }, 409);
        }
        await client.query(
            'DELETE FROM hr_shift_segments WHERE hr_shift_id = $1 AND id = ANY($2::bigint[])',
            [hrShiftId, removedIds]
        );
    }
    if (roleResetIds.length) {
        await client.query(
            'DELETE FROM hr_shift_segment_roles WHERE segment_id = ANY($1::bigint[])',
            [roleResetIds]
        );
    }
    if (roleInsertPairs.length) {
        await client.query(
            `INSERT INTO hr_shift_segment_roles (
                segment_id, profession_key, compensation_mode, pay_multiplier, policy_version
             )
             SELECT
                roles.segment_id,
                roles.profession_key,
                roles.compensation_mode,
                roles.pay_multiplier,
                roles.policy_version
             FROM UNNEST(
                $1::bigint[],
                $2::varchar[],
                $3::varchar[],
                $4::numeric[],
                $5::varchar[]
             ) AS roles(
                segment_id,
                profession_key,
                compensation_mode,
                pay_multiplier,
                policy_version
             )`,
            [
                roleInsertPairs.map(pair => pair.segmentId),
                roleInsertPairs.map(pair => pair.professionKey),
                roleInsertPairs.map(pair => pair.compensationMode),
                roleInsertPairs.map(pair => pair.payMultiplier),
                roleInsertPairs.map(pair => pair.policyVersion)
            ]
        );
    }

    const persistedPlan = { ...normalizedPlan, segments: persistedSegments };
    await recordPaidRoleAuditEvents(client, {
        staffId: expectedStaffId,
        shiftId: hrShiftId,
        shiftDate: locked.rows[0].shift_date,
        beforePlan,
        afterPlan: persistedPlan,
        actor,
        ipAddress: options.ipAddress,
        source: options.auditSource || 'hr_shift_segments.replace'
    });
    return {
        shift: parent.rows[0],
        plan: persistedPlan
    };
}

function normalizeDayNote(payload = {}, currentShift = null, options = {}) {
    if (options.preserveReplacementNotes !== false && currentShift?.original_staff_id) {
        return currentShift.notes || null;
    }
    if (hasOwn(payload, 'notes') || hasOwn(payload, 'note')) {
        return normalizeSegmentNote(firstDefined(payload.notes, payload.note));
    }
    return currentShift?.notes || null;
}

function effectiveShiftType(status, payload = {}, currentShift = null) {
    if (status === 'remote') return 'remote';
    const requested = String(firstDefined(payload.shiftType, payload.shift_type, '') || '').trim();
    if (requested) return requested.toLowerCase() === 'remote' ? 'regular' : requested;
    return String(currentShift?.shift_type || '').toLowerCase() === 'remote'
        ? 'regular'
        : (currentShift?.shift_type || 'regular');
}

const LEGACY_TIME_FIELDS = Object.freeze([
    'shiftStart',
    'shift_start',
    'plannedStart',
    'planned_start',
    'shiftEnd',
    'shift_end',
    'plannedEnd',
    'planned_end',
    'breakMinutes',
    'break_minutes'
]);

const LEGACY_PROFESSION_FIELDS = Object.freeze([
    'primaryProfessionKey',
    'primary_profession_key',
    'professionKey',
    'profession_key',
    'roleType',
    'role_type'
]);

function hasLegacyTimeFields(payload = {}) {
    return LEGACY_TIME_FIELDS.some(field => hasOwn(payload, field));
}

function hasLegacyProfessionFields(payload = {}) {
    return LEGACY_PROFESSION_FIELDS.some(field => hasOwn(payload, field));
}

async function preserveExistingSegmentsForMetadataUpdate(client, payload, currentShift, status) {
    if (!currentShift || hasOwn(payload, 'segments')) {
        return payload;
    }

    const rows = await loadHrShiftSegments(client, currentShift.id);
    const hasNonLegacySegmentData = rows.length > 1 || rows.some(row =>
        Boolean(normalizeSegmentNote(row.notes))
        || parseJsonArray(row.additional_profession_keys, []).length > 0
    );
    const hasLegacyPlanFields = hasLegacyTimeFields(payload) || hasLegacyProfessionFields(payload);
    if ((hasLegacyPlanFields || !WORKING_DAY_STATUSES.has(status))
        && rows.some(row => row.work_mode === 'freelance')) {
        fail('HR_SHIFT_FREELANCE_EXPLICIT_PLAN_REQUIRED',
            'Для зміни фріланс-блоку використайте редактор блоків графіка',
            { hrShiftId: currentShift.id }, 409);
    }
    if (rows.length > 1) {
        fail(
            'HR_SHIFT_SEGMENTS_REQUIRED',
            'План із кількома сегментами можна змінювати лише через payload segments',
            {
                hrShiftId: currentShift.id,
                staffId: Number(currentShift.staff_id),
                shiftDate: normalizeShiftDate(currentShift.shift_date)
            },
            409
        );
    }
    if (!WORKING_DAY_STATUSES.has(status)) return payload;
    if (!hasNonLegacySegmentData && rows.length <= 1
        && hasLegacyPlanFields) return payload;

    return {
        ...payload,
        primaryProfessionKey: firstDefined(
            payload.primaryProfessionKey,
            payload.primary_profession_key,
            payload.professionKey,
            payload.profession_key,
            payload.roleType,
            payload.role_type,
            currentShift.profession_key
        ),
        segments: rows.length
            ? rows.map(segmentPayloadFromRow)
            : [legacySegmentFromPayload({}, {
                defaultProfessionKey: currentShift.profession_key,
                defaultShiftStart: currentShift.planned_start,
                defaultShiftEnd: currentShift.planned_end,
                defaultBreakMinutes: currentShift.break_minutes
            })]
    };
}

async function cancelFreelanceSegments(client, ids, currentShift, staffId, shiftDate, plan, actor) {
    if (ids === undefined) return;
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_HR_SHIFT_SEGMENTS_PER_DAY
        || ids.some(id => !['number', 'string'].includes(typeof id) || !/^[1-9]\d{0,18}$/.test(String(id))
            || BigInt(id) > 9223372036854775807n)
        || new Set(ids.map(String)).size !== ids.length) {
        fail('FREELANCE_CANCELLATION_INVALID', 'Вкажіть фріланс-блоки для скасування.');
    }
    const before = currentShift ? await loadHrShiftSegments(client, currentShift.id) : [];
    const activeFreelance = new Set(before.filter(segment => segment.work_mode === 'freelance').map(segment => String(segment.id)));
    const cancelled = new Set(ids.map(String));
    const retained = new Set(plan.segments.map(segment => String(segment.id)));
    if (ids.some(id => !activeFreelance.has(String(id)) || retained.has(String(id)))) {
        fail('FREELANCE_CANCELLATION_STALE', 'Фріланс-блок змінився або вже скасований. Оновіть графік.', {}, 409);
    }
    if (before.some(segment => !cancelled.has(String(segment.id)) && !retained.has(String(segment.id)))) {
        fail('FREELANCE_CANCELLATION_KEEP_OTHER_BLOCKS', 'Збережіть решту блоків дня під час скасування фрілансу.', {}, 409);
    }
    await client.query(
        `UPDATE hr_shift_segments
         SET cancelled_shift_id = hr_shift_id, cancelled_staff_id = $1, cancelled_shift_date = $2::date,
             cancelled_at = clock_timestamp(), cancelled_by = $3, hr_shift_id = NULL
         WHERE hr_shift_id = $4 AND id = ANY($5::bigint[])`,
        [staffId, shiftDate, actor || 'system', currentShift.id, ids]
    );
}

async function saveHrShiftDayPlan(client, input = {}, options = {}) {
    assertDbClient(client);
    const payload = input.payload && typeof input.payload === 'object' ? input.payload : input;
    const selector = shiftSelector(input);
    const observedShift = await loadHrShiftParent(client, selector);
    if (selector.hrShiftId && !observedShift) {
        fail('HR_SHIFT_NOT_FOUND', 'HR-зміну не знайдено', { hrShiftId: selector.hrShiftId }, 404);
    }
    const guardedShiftDate = normalizeShiftDate(
        observedShift?.shift_date ?? firstDefined(input.shiftDate, input.shift_date, input.date) ?? selector.shiftDate
    );
    if (guardedShiftDate && options.dayLockVerifiedDate !== guardedShiftDate) {
        // Lazy: scheduleDayLock requires this module when it throws.
        const { assertScheduleDayWritable } = require('./scheduleDayLock');
        await assertScheduleDayWritable(client, { date: guardedShiftDate, user: options.dayLockUser || null });
    }
    const expectedStaffId = Number(
        observedShift?.staff_id
        ?? firstDefined(input.staffId, input.staff_id)
        ?? selector.staffId
    );
    const provisionalStatus = statusFromPayload(payload, {
        status: firstDefined(
            payload.status,
            payload.scheduleStatus,
            payload.schedule_status,
            input.status,
            options.status
        ),
        shiftType: firstDefined(
            payload.shiftType,
            payload.shift_type,
            input.shiftType,
            input.shift_type,
            observedShift?.shift_type
        )
    });
    if (!provisionalStatus) fail('HR_SHIFT_PLAN_INVALID_STATUS', 'Невідомий статус денного плану');
    const lockedProfessionCard = options.professionCard
        ? professionCardFromStaff(options.professionCard.staff || options.professionCard, {
            requireActive: WORKING_DAY_STATUSES.has(provisionalStatus)
                && options.requireActiveStaff !== false
        })
        : await resolveStaffProfessionAssignments(client, expectedStaffId, [], {
            requireActive: WORKING_DAY_STATUSES.has(provisionalStatus)
                && options.requireActiveStaff !== false,
            forShare: true
        });
    if (lockedProfessionCard?.staff && Number(lockedProfessionCard.staff.id) !== expectedStaffId) {
        fail('HR_SHIFT_PLAN_PROFESSION_CARD_MISMATCH', 'HR-картка не відповідає працівнику зміни', {
            expectedStaffId,
            cardStaffId: Number(lockedProfessionCard.staff.id)
        }, 409);
    }
    if (!lockedProfessionCard.ok) {
        fail('HR_SHIFT_PLAN_STAFF_INVALID', lockedProfessionCard.error, {
            staffId: expectedStaffId
        }, lockedProfessionCard.status || 400);
    }

    if (payload.cancelFreelanceSegmentIds !== undefined && !await tryLockAttendanceWriteTarget(client, {
        staffId: expectedStaffId, date: normalizeShiftDate(observedShift?.shift_date ?? selector.shiftDate)
    })) {
        fail('FREELANCE_CANCELLATION_ATTENDANCE_BUSY', 'Табель цього працівника зараз оновлюється. Повторіть скасування.', {}, 409);
    }

    const currentShift = await loadHrShiftParent(client, selector, { forUpdate: true });
    if (selector.hrShiftId && !currentShift) {
        fail('HR_SHIFT_NOT_FOUND', 'HR-зміну не знайдено', { hrShiftId: selector.hrShiftId }, 404);
    }

    if (currentShift && Number(currentShift.staff_id) !== expectedStaffId) {
        fail('HR_SHIFT_PLAN_CONCURRENT_OWNER_CHANGE', 'Працівник HR-зміни змінився під час збереження; повторіть запит', {
            hrShiftId: currentShift.id,
            expectedStaffId,
            actualStaffId: Number(currentShift.staff_id)
        }, 409);
    }

    const requestedStaffIdValue = firstDefined(input.staffId, input.staff_id);
    const requestedStaffId = requestedStaffIdValue === undefined ? null : Number(requestedStaffIdValue);
    const requestedShiftDateValue = firstDefined(input.shiftDate, input.shift_date, input.date);
    const requestedShiftDate = requestedShiftDateValue === undefined ? null : normalizeShiftDate(requestedShiftDateValue);
    if (currentShift && requestedStaffIdValue !== undefined
        && (!Number.isInteger(requestedStaffId) || requestedStaffId !== Number(currentShift.staff_id))) {
        fail('HR_SHIFT_PLAN_SELECTOR_MISMATCH', 'staffId не відповідає заблокованій HR-зміні', {
            hrShiftId: currentShift.id
        });
    }
    if (currentShift && requestedShiftDateValue !== undefined
        && (!requestedShiftDate || requestedShiftDate !== normalizeShiftDate(currentShift.shift_date))) {
        fail('HR_SHIFT_PLAN_SELECTOR_MISMATCH', 'shiftDate не відповідає заблокованій HR-зміні', {
            hrShiftId: currentShift.id
        });
    }

    assertExpectedHrShiftPlanUpdatedAt(currentShift, input, options);

    const staffId = expectedStaffId;
    const shiftDate = normalizeShiftDate(currentShift?.shift_date ?? requestedShiftDate ?? selector.shiftDate);
    const status = statusFromPayload(payload, {
        status: firstDefined(
            payload.status,
            payload.scheduleStatus,
            payload.schedule_status,
            input.status,
            options.status
        ),
        shiftType: firstDefined(
            payload.shiftType,
            payload.shift_type,
            input.shiftType,
            input.shift_type,
            currentShift?.shift_type
        )
    });
    if (!status) fail('HR_SHIFT_PLAN_INVALID_STATUS', 'Невідомий статус денного плану');

    let professionCard = lockedProfessionCard;
    if (WORKING_DAY_STATUSES.has(status) && !professionCard) {
        professionCard = await resolveStaffProfessionAssignments(client, staffId, [], {
            requireActive: options.requireActiveStaff !== false,
            forShare: true
        });
        if (!professionCard.ok) {
            fail('HR_SHIFT_PLAN_STAFF_INVALID', professionCard.error, { staffId }, professionCard.status || 400);
        }
    }

    const planPayload = await preserveExistingSegmentsForMetadataUpdate(
        client,
        payload,
        currentShift,
        status
    );
    const plan = normalizeHrShiftDayPlan(planPayload, {
        status,
        defaultProfessionKey: currentShift?.profession_key || professionCard?.allowedProfessionKeys?.[0] || null,
        defaultShiftStart: currentShift?.planned_start || null,
        defaultShiftEnd: currentShift?.planned_end || null,
        defaultBreakMinutes: currentShift?.break_minutes ?? 0,
        allowedProfessionKeys: professionCard?.allowedProfessionKeys
    });

    const actor = firstDefined(options.actor, input.actor, null);
    await cancelFreelanceSegments(client, payload.cancelFreelanceSegmentIds, currentShift, staffId, shiftDate, plan, actor);

    if (NON_WORKING_DAY_STATUSES.has(plan.status)) {
        if (currentShift) {
            const beforePlan = await loadHrShiftDayPlan(client, { hrShiftId: currentShift.id });
            if (beforePlan?.plan.segments.some(segment => segment.workMode === 'freelance')) {
                const { assertFreelancePlanEditable } = require('./hrFreelanceWork');
                await assertFreelancePlanEditable(client, { staffId, date: shiftDate, before: beforePlan.plan.segments, after: [] });
            }
            await recordPaidRoleAuditEvents(client, {
                staffId,
                shiftId: currentShift.id,
                shiftDate,
                beforePlan: beforePlan?.plan,
                afterPlan: { segments: [] },
                actor: firstDefined(options.actor, input.actor, null),
                ipAddress: options.ipAddress,
                source: options.auditSource || 'hr_shift_segments.non_working'
            });
            await client.query('DELETE FROM hr_shifts WHERE id = $1', [currentShift.id]);
        }
        return { shift: null, plan, deletedShift: currentShift || null };
    }

    const dayNote = normalizeDayNote(planPayload, currentShift, options);
    const shiftType = effectiveShiftType(plan.status, planPayload, currentShift);
    let parent;
    if (currentShift) {
        const updated = await client.query(
            `UPDATE hr_shifts SET
                shift_type = $1,
                notes = $2,
                updated_at = NOW()
             WHERE id = $3
             RETURNING *`,
            [shiftType, dayNote, currentShift.id]
        );
        parent = updated.rows[0];
    } else {
        const inserted = await client.query(
            `INSERT INTO hr_shifts (
                staff_id, shift_date, planned_start, planned_end, shift_type,
                break_minutes, notes, created_by, profession_key
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (staff_id, shift_date) DO UPDATE SET
                planned_start = EXCLUDED.planned_start,
                planned_end = EXCLUDED.planned_end,
                shift_type = EXCLUDED.shift_type,
                break_minutes = EXCLUDED.break_minutes,
                notes = CASE
                    WHEN hr_shifts.original_staff_id IS NULL THEN EXCLUDED.notes
                    ELSE hr_shifts.notes
                END,
                profession_key = EXCLUDED.profession_key,
                updated_at = NOW()
             RETURNING *`,
            [
                staffId,
                shiftDate,
                plan.plannedStart,
                plan.plannedEnd,
                shiftType,
                plan.breakMinutes,
                dayNote,
                actor,
                plan.primaryProfessionKey
            ]
        );
        parent = inserted.rows[0];
    }

    return replaceHrShiftSegments(client, parent.id, plan, {
        actor,
        ipAddress: options.ipAddress,
        auditSource: options.auditSource,
        requireActiveStaff: options.requireActiveStaff,
        professionCard,
        paidRoleValidationContext: options.paidRoleValidationContext
    });
}

module.exports = {
    HrShiftPlanError,
    HR_SHIFT_BREAK_POLICY,
    HR_SHIFT_COMPENSATION_MODES,
    HR_SHIFT_OVERNIGHT_POLICY,
    HR_SHIFT_PAID_ROLE_MESSAGES,
    HR_SHIFT_PAID_ROLE_POLICY_VERSION,
    HR_SHIFT_PLAN_MESSAGES,
    MAX_HR_SHIFT_SEGMENTS_PER_DAY,
    WORKING_DAY_STATUSES,
    NON_WORKING_DAY_STATUSES,
    aggregateProfessionKeys,
    calculatePlannedMinutes,
    calculateSegmentEnvelope,
    durationAcrossMidnight,
    findOverlappingSegments,
    hrShiftPlanErrorPayload,
    hrShiftPlanUpdatedAt,
    hydrateHrShiftDayPlans,
    isHrShiftPlanError,
    hrShiftPlanErrorStatus,
    loadHrShiftDayPlan,
    loadHrShiftDayPlansForStaffDates,
    loadPaidRoleValidationContext,
    normalizeDayStatus,
    normalizeHrShiftDayPlan,
    recordPaidRoleAuditEvents,
    normalizeShiftTime,
    paidAdditionalRoles,
    professionCardFromStaff,
    replaceHrShiftSegments,
    saveHrShiftDayPlan,
    sortSegmentsChronologically,
    timeToMinutes,
    validatePaidAdditionalRoles,
    validateHrShiftDayPlanProfessions
};
