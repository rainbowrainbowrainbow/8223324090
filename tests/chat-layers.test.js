// Escape and Back close the panel opened last, and Back with nothing open leaves the page as usual.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const ChatLayers = require('../js/chat-layers.js');

// A browser tab: entry 0 is the page before the chat, entry 1 is the chat itself.
function fakeWindow(state = null) {
    const entries = [{ page: 'before', state: null }, { page: 'chat', state }];
    const listeners = {};
    let index = 1;
    const win = {
        location: { href: 'https://event-genix.test/chat' },
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        history: {
            get state() { return entries[index].state; },
            pushState(next) { entries.splice(++index, Infinity, { page: 'chat', state: next }); },
            back() { pending.push(() => { index -= 1; emit('popstate'); }); }
        }
    };
    const pending = [];
    const emit = (type) => (listeners[type] || []).forEach((fn) => fn({}));
    return {
        win, emit, entries,
        page: () => entries[index].page,
        index: () => index,
        // history.back() answers later, not inside the call
        settle() { while (pending.length) pending.shift()(); },
        pressBack() { win.history.back(); this.settle(); }
    };
}

function setup(names, state) {
    const tab = fakeWindow(state);
    const open = new Set();
    const closed = [];
    const layers = names.map((name) => ({
        name, isOpen: () => open.has(name), close() { closed.push(name); open.delete(name); }
    }));
    const stack = ChatLayers.create({ window: tab.win, layers });
    return { tab, open, closed, stack, show(name) { open.add(name); stack.sync(); }, hide(name) { open.delete(name); stack.sync(); tab.settle(); } };
}

describe('chat layers', () => {
    it('closes the layer opened last, one at a time, whatever the order in the list', () => {
        const s = setup(['search', 'panel', 'menu']);
        s.show('menu');
        s.show('search');
        assert.equal(s.stack.closeTop(), true);
        assert.deepEqual(s.closed, ['search']);
        s.stack.closeTop();
        assert.deepEqual(s.closed, ['search', 'menu']);
        assert.equal(s.stack.closeTop(), false);
    });

    it('Back closes layers one by one and only then leaves the page', () => {
        const s = setup(['search', 'panel']);
        s.show('panel');
        s.show('search');
        s.tab.pressBack();
        assert.deepEqual(s.closed, ['search']);
        assert.equal(s.tab.page(), 'chat');
        s.tab.pressBack();
        assert.deepEqual(s.closed, ['search', 'panel']);
        assert.equal(s.tab.page(), 'chat');
        s.tab.pressBack();
        assert.equal(s.tab.page(), 'before');
    });

    it('leaves no spare entry behind when a layer is closed with its own button', () => {
        const s = setup(['panel']);
        for (let i = 0; i < 3; i++) {
            s.show('panel');
            assert.equal(s.tab.index(), 2);
            s.hide('panel');
            assert.equal(s.tab.index(), 1);
        }
        s.tab.pressBack();
        assert.equal(s.tab.page(), 'before');
    });

    it('a layer opened while the spare entry is being removed still gets its own', () => {
        const s = setup(['panel', 'menu']);
        s.show('panel');
        s.open.delete('panel');
        s.stack.sync();
        s.show('menu');
        s.tab.settle();
        assert.equal(s.tab.index(), 2);
        s.tab.pressBack();
        assert.deepEqual(s.closed, ['menu']);
        assert.equal(s.tab.page(), 'chat');
    });

    it('a layer that refuses to close does not trap the person', () => {
        const tab = fakeWindow();
        const stack = ChatLayers.create({ window: tab.win, layers: [{ name: 'stubborn', isOpen: () => true, close() {} }] });
        stack.sync();
        tab.pressBack();
        stack.sync();
        assert.equal(tab.page(), 'chat');
        tab.pressBack();
        assert.equal(tab.page(), 'before');
    });

    it('a reload with the spare entry drops it', () => {
        const s = setup(['panel'], { chatLayer: true });
        s.stack.sync();
        s.tab.settle();
        assert.equal(s.tab.index(), 0);
    });

    it('does not touch history while the page is being left, and recovers when it stays', () => {
        const s = setup(['panel']);
        s.show('panel');
        s.tab.emit('beforeunload');
        s.hide('panel');
        assert.equal(s.tab.index(), 2, 'no history.back() that would cancel the move');
        s.tab.emit('pointerdown');
        s.tab.settle();
        assert.equal(s.tab.index(), 1);
    });

    it('keeps the state other code stored in the history entry', () => {
        const s = setup(['panel'], { mine: 1 });
        s.show('panel');
        assert.deepEqual(s.tab.win.history.state, { mine: 1, chatLayer: true });
    });
});
