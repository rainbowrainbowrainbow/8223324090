'use strict';

const taskKpiNow = '2026-11-15T10:00:00.000Z';
module.exports = { taskKpiNow };

// The isolated runner preloads this for the app only. The browser uses Playwright's fixed clock.
if (module.parent?.id === 'internal/preload') {
    const realDate = Date;
    const now = realDate.parse(taskKpiNow);
    global.Date = new Proxy(realDate, {
        apply: () => new realDate(now).toString(),
        construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [now], newTarget),
        get: (target, property, receiver) => property === 'now' ? () => now : Reflect.get(target, property, receiver)
    });
}
