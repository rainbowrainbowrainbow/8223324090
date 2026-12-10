'use strict';

/**
 * Builds the text of an automated chat system message from a rule template.
 *
 * Rule templates (db/migrations/098_chat_system_events.sql) reference fields
 * such as {label} that some event payloads do not carry. A plain interpolation
 * leaves the literal "{label}" in the team chat, so placeholders without a
 * value are dropped together with the " | " separator that introduced them.
 */
const SEPARATOR_PATTERN = /\s*[|·—-]\s*$/;

function formatChatSystemMessage(template, payload = {}, interpolate) {
    const source = String(template || '');
    const values = payload && typeof payload === 'object' ? payload : {};
    const filled = typeof interpolate === 'function'
        ? interpolate(source, values)
        : source.replace(/\{(\w+)\}/g, (_, key) => (values[key] !== undefined ? String(values[key]) : `{${key}}`));

    return filled
        .split('\n')
        .map(line => {
            let result = '';
            let rest = line;
            const placeholder = /\{(\w+)\}/;
            let match = rest.match(placeholder);
            while (match) {
                const before = rest.slice(0, match.index);
                result += before;
                result = result.replace(SEPARATOR_PATTERN, '');
                rest = rest.slice(match.index + match[0].length);
                if (!result.trim()) rest = rest.replace(/^\s*[|·—-]\s*/, '');
                match = rest.match(placeholder);
            }
            return (result + rest).replace(/[ \t]{2,}/g, ' ').trim();
        })
        .filter((line, index, lines) => line || (index > 0 && index < lines.length - 1))
        .join('\n')
        .trim();
}

module.exports = { formatChatSystemMessage };
