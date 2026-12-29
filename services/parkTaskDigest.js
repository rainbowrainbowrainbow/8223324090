'use strict';

const { DEFAULT_TASK_BUSINESS_CONTEXT } = require('./taskBusinessScope');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');

const escapeText = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function loadParkTaskDigest(pool, date, { detailed = false } = {}) {
    // A group recipient has no owner/observer privileges. Never default missing
    // scope, visibility or mode to the more permissive personal UI assumptions.
    const { rows } = await pool.query(
        `SELECT id, title, status, priority, assigned_to, category, business_context, visibility, task_mode
           FROM tasks
          WHERE date = $1 AND business_context = $2
            AND visibility = 'team' AND task_mode = 'work'
            AND status IN ('todo', 'in_progress', 'overdue')
            AND workflow_state IN ('inbox', 'todo', 'in_progress', 'waiting', 'scheduled')
            AND archived_at IS NULL AND completed_at IS NULL
          ORDER BY priority DESC, created_at, id`,
        [date, DEFAULT_TASK_BUSINESS_CONTEXT]
    );
    // Recheck the audience before building externally visible text. Older personal
    // tasks may have acquired the work/team defaults during migration.
    const tasks = rows.filter(row => row.business_context === DEFAULT_TASK_BUSINESS_CONTEXT
        && row.visibility === 'team' && row.task_mode === 'work'
        && !['personal', 'private', 'me_only'].includes(String(row.category || '').trim().toLowerCase()));
    const [year, month, day] = date.split('-');
    const heading = detailed
        ? `🤖 <b>Помічник — Задачі на сьогодні</b>\n📅 ${date} | Задач: <b>${tasks.length}</b>`
        : `📝 <b>ЗАДАЧІ НА ${day}.${month}.${year}</b>`;
    const lines = tasks.map((task, index) => {
        const status = task.status === 'in_progress' ? '🔄' : task.status === 'overdue' ? '⏰' : '⬜';
        const title = escapeText(task.title);
        if (!detailed) return `${status} ${title}`;
        const priority = { high: '🔴', normal: '⚪', low: '🔵' }[task.priority] || '';
        const owner = task.assigned_to ? ' → ' + escapeText(task.assigned_to) : '';
        return `${index === tasks.length - 1 ? '└' : '├'} ${status}${priority} #${task.id} ${title}${owner}`;
    });
    return { count: tasks.length, text: heading + '\n\n' + lines.join('\n') };
}

async function sendParkTaskDigest(digest, { getConfiguredChatId, sendTelegramMessage }) {
    if (!digest.count) return 'not_required';
    try {
        const chatId = await getConfiguredChatId();
        if (!chatId) return 'no_chat';
        const result = await sendTelegramMessage(chatId, digest.text, { company: DEFAULT_BUSINESS_CONTEXT, silent: false });
        return result?.ok === true ? 'sent' : 'failed';
    } catch {
        return 'failed';
    }
}

module.exports = { loadParkTaskDigest, sendParkTaskDigest };
