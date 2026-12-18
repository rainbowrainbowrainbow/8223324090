'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { create, measure } = require('../js/viewport-frame');

// A small phone: an event target per object, manual timers and a visualViewport the test can resize.
function createPhone({ height = 844, locked = true } = {}) {
    const target = () => {
        const handlers = {};
        return {
            addEventListener: (type, fn) => { (handlers[type] = handlers[type] || []).push(fn); },
            emit: type => (handlers[type] || []).forEach(fn => fn({ type }))
        };
    };
    const classes = new Set();
    const vars = {};
    const timers = new Map();
    const scrolls = [];
    let nextId = 1;
    const win = Object.assign(target(), {
        innerHeight: height,
        scrollX: 0,
        scrollY: 0,
        console,
        visualViewport: Object.assign(target(), { height, offsetTop: 0, scale: 1 }),
        setTimeout: (fn, ms) => { timers.set(nextId, { fn, ms }); return nextId++; },
        clearTimeout: id => timers.delete(id),
        requestAnimationFrame: fn => { timers.set(nextId, { fn, ms: 16 }); return nextId++; },
        // The browser drops the keyboard pan as soon as the document is scrolled.
        scrollTo(x, y) { scrolls.push(y); win.scrollY = y; win.visualViewport.offsetTop = 0; }
    });
    win.document = Object.assign(target(), {
        activeElement: null,
        documentElement: {
            classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) },
            style: {
                setProperty: (name, value) => { vars[name] = value; },
                removeProperty: name => { delete vars[name]; }
            },
            hasAttribute: name => locked && name === 'data-viewport-lock'
        }
    });
    return {
        win, vars, scrolls,
        covered: () => classes.has('eg-viewport-inset'),
        show(visible, offsetTop = 0) {
            Object.assign(win.visualViewport, { height: visible, offsetTop });
            win.visualViewport.emit('resize');
        },
        settle() {
            while (timers.size) {
                const [id, timer] = [...timers].sort((a, b) => a[1].ms - b[1].ms)[0];
                timers.delete(id);
                timer.fn();
            }
        }
    };
}

test('record start and stop: the visible area follows every resize and nothing stays behind', () => {
    const phone = createPhone();
    const frame = create(phone.win);
    assert.equal(phone.covered(), false);

    phone.show(500);
    assert.equal(phone.vars['--eg-visible-bottom'], '500px');

    // Record start: the keyboard closes while the system microphone bar takes 44px.
    let blurred = 0;
    phone.win.document.activeElement = { matches: () => true, blur: () => { blurred += 1; } };
    frame.captureStarting();
    assert.equal(blurred, 1);
    phone.show(800);
    assert.equal(phone.vars['--eg-visible-height'], '800px');

    // Record stop: the bar goes away.
    frame.captureEnded();
    phone.show(844);
    phone.settle();
    assert.equal(phone.covered(), false);
    assert.deepEqual(phone.vars, {});
});

test('a size change without any event is picked up by the settle passes after recording', () => {
    const phone = createPhone();
    const frame = create(phone.win);
    phone.show(500);
    frame.captureEnded();
    phone.win.visualViewport.height = 844;
    phone.settle();
    assert.equal(phone.covered(), false);
});

for (const [object, type] of [['window', 'focus'], ['window', 'pageshow'], ['window', 'resize'],
    ['window', 'orientationchange'], ['document', 'visibilitychange'], ['document', 'focusout']]) {
    test(`${type} measures again instead of trusting the last height`, () => {
        const phone = createPhone();
        create(phone.win);
        phone.show(500);
        phone.settle();
        phone.win.visualViewport.height = 844;
        (object === 'window' ? phone.win : phone.win.document).emit(type);
        assert.equal(phone.covered(), false);
    });
}

test('a locked page drops the pan the keyboard left behind', () => {
    const phone = createPhone();
    create(phone.win);
    phone.win.scrollY = 150;
    phone.show(844, 120);
    phone.settle();
    assert.equal(phone.win.scrollY, 0);
    assert.equal(phone.win.visualViewport.offsetTop, 0);
});

test('an ordinary page drops the pan but keeps the reading position', () => {
    const phone = createPhone({ locked: false });
    create(phone.win);
    phone.win.scrollY = 300;
    phone.show(500, 120);
    phone.settle();
    assert.deepEqual(phone.scrolls, [], 'an open keyboard never moves an ordinary page');
    phone.show(844, 120);
    phone.settle();
    assert.equal(phone.win.scrollY, 300);
    assert.equal(phone.win.visualViewport.offsetTop, 0);
});

test('a browser that keeps the pan is nudged once, not for ever', () => {
    const phone = createPhone({ locked: false });
    create(phone.win);
    phone.win.scrollTo = (x, y) => { phone.scrolls.push(y); };
    phone.show(844, 120);
    phone.settle();
    phone.show(844, 120);
    phone.settle();
    assert.equal(phone.scrolls.length, 2);
});

test('a desktop horizontal scrollbar is not a keyboard', () => {
    const phone = createPhone({ height: 800, locked: false });
    create(phone.win);
    // 794: the 6px scrollbar of css/base.css in desktop WebKit, measured in CI. 783: the Windows one.
    for (const height of [794, 783]) {
        phone.show(height);
        phone.settle();
        assert.equal(phone.covered(), false);
        assert.deepEqual(phone.vars, {});
    }
    phone.show(756);
    assert.equal(phone.covered(), true);
});

test('pinch zoom is not a keyboard', () => {
    const phone = createPhone();
    create(phone.win);
    Object.assign(phone.win.visualViewport, { scale: 2, height: 422, offsetTop: 200 });
    phone.win.visualViewport.emit('resize');
    phone.settle();
    assert.equal(phone.covered(), false);
    assert.deepEqual(phone.scrolls, []);
});

test('subscribers get every pass until they unsubscribe', () => {
    const phone = createPhone();
    const frame = create(phone.win);
    const seen = [];
    const off = frame.onChange(state => seen.push(state.height));
    phone.show(500);
    off();
    phone.show(600);
    assert.deepEqual(seen, [500]);
});

test('no visualViewport: the window height is used and nothing is covered', () => {
    assert.deepEqual(measure({ innerHeight: 700 }), { top: 0, bottom: 700, height: 700, covered: false, zoomed: false });
});
