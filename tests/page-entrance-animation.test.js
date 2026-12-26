'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'layout.css'), 'utf8');

test('no page entrance grows wider than the window', () => {
    const entrances = [...css.matchAll(/data-page-group="(\w+)"\] \.main-content \{\s*animation: (\w+) [\d.]+s var\((--[\w-]+)\)/g)];
    assert.ok(entrances.some(([, group]) => group === 'system'));
    for (const [, group, name, easing] of entrances) {
        assert.notEqual(easing, '--ease-bounce', `${group}: this easing runs past the end value`);
        const frames = css.match(new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`))[1];
        for (const [, scale] of frames.matchAll(/scale\(([\d.]+)\)/g)) assert.ok(Number(scale) <= 1, `${group}: scale ${scale}`);
    }
});
