'use strict';

function splitFirstCallArg(line, callName) {
    const callIndex = line.indexOf(`${callName}(`);
    if (callIndex === -1) return null;

    const start = callIndex + callName.length + 1;
    let depth = 0;
    let quote = null;
    let escaped = false;

    for (let idx = start; idx < line.length; idx += 1) {
        const ch = line[idx];

        if (quote) {
            if (escaped) {
                escaped = false;
                continue;
            }
            if (ch === '\\') {
                escaped = true;
                continue;
            }
            if (ch === quote) quote = null;
            continue;
        }

        if (ch === '"' || ch === "'" || ch === '`') {
            quote = ch;
            continue;
        }
        if (ch === '[' || ch === '(' || ch === '{') {
            depth += 1;
            continue;
        }
        if (ch === ']' || ch === ')' || ch === '}') {
            depth -= 1;
            continue;
        }
        if (ch === ',' && depth === 0) {
            return {
                firstArg: line.slice(start, idx),
                rest: line.slice(idx + 1)
            };
        }
    }

    return null;
}

module.exports = { splitFirstCallArg };
