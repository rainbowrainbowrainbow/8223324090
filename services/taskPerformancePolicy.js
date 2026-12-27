'use strict';

const {
    OWNER_ACCEPTANCE_ACTIONS,
    TASK_AUTOMATION_POLICY_VERSION,
    taskActiveWorkSql,
    taskCanonicalOverdueSql,
    taskCompletedSql,
    taskHumanCreatedSql,
    taskKpiEligibleSql,
    taskMachineSignalSql,
    taskOwnerAcceptedSql,
    taskParkScheduleDeadlineSql,
    taskProtectedKpiSignalSql,
    taskTerminalExclusionSql,
    taskKpiStatusSql,
    taskWorkloadDateSql
} = require('./taskAutomationPolicy');

const TASK_PERFORMANCE_POLICY_VERSION = `${TASK_AUTOMATION_POLICY_VERSION}:performance_v3`;

function taskKpiCompletionJoinSql(task = 't', completion = 'completion') {
    return `LEFT JOIN LATERAL (
        SELECT h.id, h.actor_user_id, h.new_value_json FROM task_action_history h
        WHERE h.task_id = ${task}.id AND h.action_type = 'task_completed'
          AND h.created_at = ${task}.completed_at AT TIME ZONE 'UTC'
        ORDER BY h.id DESC LIMIT 1
    ) ${completion} ON TRUE`;
}

function taskKpiPrimaryOwnerSql(task = 't', completion = 'completion') {
    return `CASE WHEN ${taskCompletedSql(task)} AND ${completion}.new_value_json ? 'ownerUserId'
        THEN CASE WHEN jsonb_typeof(${completion}.new_value_json->'ownerUserId') = 'number'
                  THEN (${completion}.new_value_json->>'ownerUserId')::numeric END
        ELSE ${task}.owner_user_id END`;
}

function taskKpiParticipantSql(userId, task = 't', primary = taskKpiPrimaryOwnerSql(task)) {
    return `(${userId} = ${primary} OR (${taskParkScheduleDeadlineSql(task)} AND EXISTS (
        SELECT 1 FROM task_co_assignees participant
        WHERE participant.task_id = ${task}.id AND participant.user_id = ${userId}
    )))`;
}

function taskKpiDaySql(column) {
    return `((${column} AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Kyiv')::date`;
}

function taskKpiPeriodSql(task, from, through) {
    return `(CASE WHEN ${taskParkScheduleDeadlineSql(task)}
        THEN ${taskKpiDaySql(`${task}.deadline`)} BETWEEN ${from} AND ${through}
        ELSE ${taskKpiDaySql(`${task}.created_at`)} BETWEEN ${from} AND ${through}
          OR ${taskKpiDaySql(`${task}.completed_at`)} BETWEEN ${from} AND ${through}
        END)`;
}

function parkScheduleOnTimeSql(task) {
    return `COALESCE((SELECT COALESCE(e.complete_at_deadline, park_schedule_filled(e))
                       FROM park_schedule_deadline_evidence e WHERE e.task_id=${task}.id
                         AND e.due_at=(${task}.deadline AT TIME ZONE 'UTC')
                         AND e.due_at<statement_timestamp()),
                       (${taskCompletedSql(task)} AND ${task}.completed_at <= ${task}.deadline))`;
}

function taskKpiMissedDeadlineSql(task, ordinaryOverdue) {
    return `(CASE WHEN ${taskParkScheduleDeadlineSql(task)}
        THEN ${task}.deadline < (statement_timestamp() AT TIME ZONE 'UTC') AND NOT ${parkScheduleOnTimeSql(task)}
        ELSE ${ordinaryOverdue} END)`;
}

function taskKpiCreditInPeriodSql(task, from, through) {
    // Legacy completed tasks without a completion timestamp stay in their creation period.
    const creditDay = `COALESCE(${taskKpiDaySql(`${task}.completed_at`)}, ${taskKpiDaySql(`${task}.created_at`)})`;
    return `(CASE WHEN ${taskParkScheduleDeadlineSql(task)}
        THEN ${taskKpiDaySql(`${task}.deadline`)} BETWEEN ${from} AND ${through}
          AND ${parkScheduleOnTimeSql(task)}
        ELSE ${taskCompletedSql(task)} AND ${creditDay} BETWEEN ${from} AND ${through}
        END)`;
}

module.exports = {
    taskKpiMissedDeadlineSql,
    taskKpiParticipantSql,
    taskKpiCreditInPeriodSql,
    taskKpiPeriodSql,
    TASK_PERFORMANCE_POLICY_VERSION,
    OWNER_ACCEPTANCE_ACTIONS,
    taskKpiEligibleSql,
    taskKpiStatusSql,
    taskKpiCompletionJoinSql,
    taskKpiPrimaryOwnerSql,
    taskKpiDaySql,
    taskKpiHumanCreatedSql: taskHumanCreatedSql,
    taskKpiMachineSignalSql: taskMachineSignalSql,
    taskKpiOwnerAcceptedSql: taskOwnerAcceptedSql,
    taskKpiProtectedSignalSql: taskProtectedKpiSignalSql,
    taskKpiTerminalExclusionSql: taskTerminalExclusionSql,
    taskKpiActiveWorkSql: taskActiveWorkSql,
    taskKpiCanonicalOverdueSql: taskCanonicalOverdueSql,
    taskKpiCompletedSql: taskCompletedSql,
    taskKpiWorkloadDateSql: taskWorkloadDateSql
};
