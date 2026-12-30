'use strict';

/** Breakages. A repair is the same task the location rounds and checklists create, so it is in the same list of repairs. */
const { taskUrl } = require('../../../js/task-links');
const { repairTaskSql } = require('../../repairs');
const { moduleOpen } = require('../people');
const { visibleTaskSql } = require('../taskAccess');
const params = require('./params');
const { createPersonTask, mayAssign } = require('./tasks');

const TASKS = Object.freeze({ page: '/tasks', actions: ['tasks.create'] });
// What somebody needs to read the answer, when that is less than what is needed to ask.
const READERS = Object.freeze({ page: '/tasks' });

const findOpen = {
    key: 'repairs.find_open', title: 'Шукати схожі заявки на ремонт', risk: 'ordinary', writes: false, requires: TASKS, reveals: READERS, businesses: null, audience: 'task',
    normalize: input => ({ subject: params.text(input.subject, 120, { required: true, name: 'що зламалося' }), place: params.text(input.place, 120, { name: 'місце' }) }),
    resource: () => ({ type: 'repairs', id: 'open' }),
    authorize: async ({ user, businessContext }) => moduleOpen(user, businessContext, 'tasks'),
    async execute({ db, people, businessContext, params: input }) {
        const like = value => params.stems(value).map(params.likeStem);
        const values = [businessContext, like(input.subject), input.place ? like(input.place) : null];
        // Only what everybody behind this work may see: the person who answers for it will read the titles.
        const visible = [people.owner, people.initiator, people.responsible].filter(Boolean).map(person => `AND ${visibleTaskSql(person, values, 't')}`).join(' ');
        const { rows } = await db.query(
            `SELECT t.id, t.title, t.date, COALESCE(NULLIF(owner.name, ''), owner.username) AS owner_name, t.created_at AT TIME ZONE 'UTC' AS created_at
               FROM tasks t LEFT JOIN users owner ON owner.id = t.owner_user_id
              WHERE ${repairTaskSql('t')} AND COALESCE(t.business_context, 'event_genix') = $1 AND COALESCE(t.status, 'todo') NOT IN ('done', 'archived', 'cancelled')
                AND LOWER(t.title || ' ' || COALESCE(t.description, '')) LIKE ANY ($2::text[])
                AND ($3::text[] IS NULL OR LOWER(t.title || ' ' || COALESCE(t.description, '')) LIKE ALL ($3)) ${visible}
              ORDER BY t.created_at DESC LIMIT 10`, values);
        return {
            summary: rows.length ? `Схожих відкритих заявок: ${rows.length}` : 'Схожих відкритих заявок немає',
            data: { items: rows.map(row => ({ taskId: row.id, title: row.title, ownerName: row.owner_name, date: row.date, createdAt: row.created_at })) },
            sources: rows.map(row => ({ type: 'task', id: String(row.id) }))
        };
    }
};

const PEOPLE_ROLE = 'maintenance';
const people = {
    key: 'repairs.people', title: 'Бачити, хто робить ремонт', risk: 'ordinary', writes: false, requires: TASKS, reveals: READERS, businesses: null, audience: 'task',
    normalize: () => ({}),
    resource: () => ({ type: 'people', id: PEOPLE_ROLE }),
    authorize: async ({ user, businessContext }) => moduleOpen(user, businessContext, 'tasks'),
    async execute({ db, people: { owner, initiator }, businessContext }) {
        // The profession only decides who is offered. Whether both people may give this person a task is asked in the same way as on the tasks page.
        const { rows } = await db.query(
            `SELECT DISTINCT account.id FROM users account LEFT JOIN business_memberships member ON member.user_id = account.id AND member.is_active IS TRUE
               LEFT JOIN businesses business ON business.id = member.business_id AND business.context_key = $1
              WHERE account.is_active IS NOT FALSE AND (account.role = $2 OR (business.id IS NOT NULL AND member.role = $2)) ORDER BY account.id LIMIT 50`, [businessContext, PEOPLE_ROLE]);
        const ids = rows.map(row => Number(row.id));
        const { getAssignableTaskOwners } = require('../../taskExecution');
        const lists = [];
        for (const actor of [owner, initiator]) lists.push(await getAssignableTaskOwners(ids, { pool: db, actor, businessScope: businessContext }));
        const items = lists[0].filter(one => lists[1].some(other => Number(other.id) === Number(one.id))).map(one => ({ userId: Number(one.id), name: one.label }));
        return { summary: `Ремонт можуть узяти: ${items.length}`, data: { items }, sources: items.map(item => ({ type: 'person', id: String(item.userId) })) };
    }
};

const create = {
    key: 'repairs.create', title: 'Створювати заявки на ремонт', risk: 'ordinary', writes: true, requires: TASKS, reveals: READERS, businesses: null, audience: 'task',
    normalize: input => ({
        subject: params.text(input.subject, 100, { required: true, name: 'що зламалося' }), place: params.text(input.place, 80, { required: true, name: 'місце' }),
        description: params.text(input.note, 2000, { name: 'опис' }), ownerUserId: params.id(input.ownerUserId, { required: true, name: 'виконавець' }),
        date: params.day(input.date, { required: true, name: 'строк' }), priority: params.priority(input.priority)
    }),
    resource: input => ({ type: 'person', id: String(input.ownerUserId) }),
    authorize: ({ db, user, businessContext, params: input }) => mayAssign(db, user, businessContext, input.ownerUserId),
    async execute(context) {
        const { subject, place } = context.params;
        const task = await createPersonTask({ ...context, params: { ...context.params, title: `Поломка · ${subject}: ${place}`.slice(0, 200) }, sourceType: 'checklist_repair' });
        return { summary: `Оформив ремонт №${task.id}`, data: { taskId: Number(task.id), ownerUserId: context.params.ownerUserId, url: taskUrl(task.id) }, sources: [{ type: 'task', id: String(task.id) }] };
    }
};

module.exports = [findOpen, people, create];
