/**
 * Park timeline on a computer: fits the text of the booking cards to their real width.
 *
 * Presentation only. A card always keeps the width of its time; this pass picks the
 * font size, swaps a long name for its code and shows the name of a short card in
 * the free space beside it. css/timeline-board.css draws the result.
 */
(() => {
    'use strict';

    const CAPTION_FREE_WIDTH = 96;
    const FLAG_CAPTION_FREE_WIDTH = 84;
    const GREETING_CAPTION_FREE_WIDTH = 60;
    const CAPTION_GAP = 7;
    // Icon row, two name lines and the room, with the inner spacing.
    const FULL_CARD_HEIGHT = 48;
    const NAME_LINE = 1.12;
    const CARD_SIDE_SPACE = 16;
    const CHIP_SPACE = 26;
    const WIDE_SIZES = [13.5, 12.3, 11.6];
    const NARROW_SIZES = [13, 12, 11];
    const TILE_SIZES = [11, 10, 9];
    const TILE_SIDE_SPACE = 3;
    const CODE_GAP = 4;
    const canvas = document.createElement('canvas').getContext?.('2d');

    const isDay = () => document.body.classList.contains('timeline-board-day');
    const isRooms = () => document.body.classList.contains('timeline-view-rooms');

    function textWidth(text, size, weight, family) {
        if (!canvas) return text.length * size * 0.6;
        canvas.font = `${weight} ${size}px ${family}`;
        return canvas.measureText(text).width;
    }

    // Lines the text needs without breaking a word, Infinity when a word is wider than the card.
    function lineCount(text, width, size, family) {
        const space = textWidth(' ', size, 700, family);
        let lines = 1;
        let used = 0;
        for (const word of text.split(/\s+/).filter(Boolean)) {
            const wordWidth = textWidth(word, size, 700, family);
            if (wordWidth > width) return Infinity;
            if (used && used + space + wordWidth > width) { lines += 1; used = wordWidth; }
            else used += (used ? space : 0) + wordWidth;
        }
        return lines;
    }

    // The largest size at which the text fits, 0 when it never does.
    function fittingSize(text, width, sizes, maxLines, family) {
        return sizes.find(size => lineCount(text, width, size, family) <= maxLines) || 0;
    }

    function codeTokens(block) {
        return [...block.querySelectorAll('.timeline-phone-booking-code > span:not(.timeline-booking-code-prefix)')]
            .map(token => token.textContent.trim());
    }

    // The number keeps off the edges of the tile; in the narrowest tile the smallest size may use
    // all the width, so the number is not lost. The page draws digits of equal width and the canvas
    // does not, so every digit counts as an 8.
    function tileNumberSize(block, width, family) {
        const smallest = TILE_SIZES.at(-1);
        return TILE_SIZES.find(size => codeTokens(block).every(token =>
            textWidth(token.replace(/\d/g, '8'), size, 700, family) <= width - (size === smallest ? 0 : TILE_SIDE_SPACE)));
    }

    function cardLook(block, { width, height }, family, maxLines) {
        const title = block.querySelector('.timeline-phone-booking-title')?.textContent.trim() || '';
        const time = block.querySelector('.timeline-booking-time')?.textContent.trim() || '';
        const start = time.match(/\d{1,2}:\d{2}/)?.[0] || '';
        // The start no longer fits beside the icon, so everything stands one under another.
        const narrow = textWidth(start, 12.5, 600, family) + CHIP_SPACE > width - CARD_SIDE_SPACE;
        const inner = Math.max(0, width - (narrow ? 8 : CARD_SIDE_SPACE));
        const nameSize = fittingSize(title, inner, narrow ? NARROW_SIZES : WIDE_SIZES, narrow ? 1 : maxLines, family);
        const code = codeTokens(block);
        const oneLineSize = NARROW_SIZES.find(size => code.reduce((sum, token) =>
            sum + textWidth(token, size, 700, family), CODE_GAP * (code.length - 1)) <= inner);
        const codeSize = oneLineSize || NARROW_SIZES.at(-1);
        return {
            narrow,
            code: !nameSize,
            codeWrap: narrow && !nameSize && !oneLineSize,
            size: nameSize || codeSize,
            noRoom: FULL_CARD_HEIGHT + (nameSize ? lineCount(title, inner, nameSize, family) : 1) * (nameSize || codeSize) * NAME_LINE > height,
            startOnly: textWidth(time, 12.5, 600, family) + CHIP_SPACE > inner
        };
    }

    function applyCard(block, look) {
        block.classList.toggle('booking-block--narrow', look.narrow);
        block.classList.toggle('booking-block--code', look.code);
        block.classList.toggle('booking-block--code-wrap', look.codeWrap);
        block.classList.toggle('booking-block--start-only', look.startOnly || look.narrow);
        block.classList.toggle('booking-block--no-room', look.noRoom);
        block.style.setProperty('--tb-title-size', `${look.size}px`);
    }

    // Pixels between the right edge of the item and the next thing that stands at its height.
    function freeWidth(item, items, gridRight) {
        let edge = gridRight;
        for (const other of items) {
            if (other === item || other.rect.top >= item.rect.bottom || other.rect.bottom <= item.rect.top) continue;
            if (other.rect.right <= item.rect.right) continue;
            edge = Math.min(edge, Math.max(other.rect.left, item.rect.right));
        }
        return Math.floor(edge - item.rect.right);
    }

    function layout(grid) {
        if (!isDay()) return;
        const elements = [...grid.querySelectorAll('.booking-block, .afisha-flag, .timeline-room-service-marker')];
        if (!elements.length) return;
        const family = getComputedStyle(grid).fontFamily || 'sans-serif';
        const maxLines = isRooms() ? 1 : 2;
        const gridRight = grid.getBoundingClientRect().right;
        // All reads first, all writes after: one layout pass for the whole row.
        const items = elements.map(el => ({ el, rect: el.getBoundingClientRect() })).filter(item => item.rect.width > 0);
        const writes = items.map(item => {
            const { el, rect } = item;
            if (el.classList.contains('booking-block--tile')) {
                const free = freeWidth(item, items, gridRight);
                const size = tileNumberSize(el, rect.width, family);
                return () => {
                    el.classList.toggle('booking-block--icon-only', !size);
                    el.style.setProperty('--tb-title-size', `${size || TILE_SIZES.at(-1)}px`);
                    el.classList.toggle('booking-block--captioned', free >= CAPTION_FREE_WIDTH);
                    el.style.setProperty('--tb-caption-width', `${Math.max(0, free - CAPTION_GAP * 2)}px`);
                };
            }
            if (el.classList.contains('afisha-type-birthday')) {
                const free = freeWidth(item, items, gridRight);
                const runSize = Math.max(9, Math.min(13, (rect.width - 3) / 1.45));
                return () => {
                    el.classList.toggle('afisha-birthday--captioned', free >= GREETING_CAPTION_FREE_WIDTH);
                    el.style.setProperty('--tb-run-size', `${runSize.toFixed(1)}px`);
                };
            }
            if (el.classList.contains('afisha-flag')) {
                const free = freeWidth(item, items, gridRight);
                const range = textWidth(el.dataset.timeRange || '', 12.5, 600, family);
                const start = textWidth(el.dataset.startTime || '', 12.5, 600, family);
                const title = el.querySelector('.afisha-flag-title');
                return () => {
                    el.classList.toggle('afisha-flag--captioned', free >= FLAG_CAPTION_FREE_WIDTH);
                    el.classList.toggle('afisha-flag--start-only', range + 20 > rect.width);
                    el.classList.toggle('afisha-flag--time-beside', start + 4 > rect.width);
                    if (title) title.dataset.startTime = el.dataset.startTime || '';
                    el.style.setProperty('--tb-caption-width', `${Math.max(0, free - CAPTION_GAP * 2)}px`);
                };
            }
            if (!el.querySelector(':scope > .timeline-phone-booking-summary')) return () => {};
            const look = cardLook(el, rect, family, maxLines);
            return () => applyCard(el, look);
        });
        writes.forEach(write => write());
    }

    function layoutAll() {
        document.querySelectorAll('#timelineLines .line-grid').forEach(layout);
    }

    // Widths measured with the fallback font are wrong once the real one arrives.
    document.fonts?.ready?.then(layoutAll);

    // Shortcuts live outside the time axis. Read the existing accessible name and
    // route activation through the original control, including its focus return.
    function syncShortcuts(scope) {
        dismissHint();
        if (!document.body.classList.contains('timeline-mode-park')) return;
        const section = scope.closest('.day-section') || scope;
        section.querySelector(':scope > .timeline-shortcuts')?.remove();
        const cards = [...scope.querySelectorAll('[data-short-time]:not(.status-hidden)')]
            .sort((a, b) => a.dataset.shortTime.localeCompare(b.dataset.shortTime));
        if (!cards.length) return;
        const row = document.createElement('div');
        row.className = 'timeline-shortcuts';
        row.setAttribute('role', 'group');
        row.setAttribute('aria-label', 'Короткі події');
        const heading = document.createElement('strong');
        heading.textContent = 'Короткі події';
        row.appendChild(heading);
        for (const card of cards) {
            const button = document.createElement('button');
            button.type = 'button';
            const { shortTime, shortCode, shortRoom } = card.dataset;
            const label = card.getAttribute('aria-label');
            button.title = label;
            button.setAttribute('aria-label', label);
            const time = document.createElement('b');
            time.textContent = shortTime;
            const text = document.createElement('span');
            text.textContent = [shortCode, shortRoom].filter(Boolean).join(' · ');
            button.append(time, text);
            button.addEventListener('click', () => {
                card.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
                card.focus({ preventScroll: true });
                card.click();
            });
            row.appendChild(button);
        }
        if (section === scope) {
            const scroll = scope.closest('#timelineScroll');
            if (scroll) row.style.maxWidth = `${scroll.clientWidth}px`;
            scope.prepend(row);
        } else {
            section.querySelector('.day-section-header').after(row);
        }
    }

    // A focus hint contains only the label already shown to assistive technology.
    // It cannot intercept pointer gestures or survive a rerender of its owner.
    const hint = document.createElement('span');
    hint.className = 'timeline-short-hint';
    hint.setAttribute('aria-hidden', 'true');
    function dismissHint() { hint.remove(); }
    document.addEventListener('focusin', event => {
        const target = event.target.closest('body.timeline-mode-park :is([data-short-time], .timeline-shortcuts button, .mini-line-grid .afisha-type-birthday)');
        if (!target) return;
        hint.textContent = target.getAttribute('aria-label');
        document.body.appendChild(hint);
        const rect = target.getBoundingClientRect();
        const width = hint.offsetWidth;
        const height = hint.offsetHeight;
        const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.left));
        const options = [[left, rect.bottom + 8], [rect.left - width - 8, rect.top],
            [rect.right + 8, rect.top], [left, rect.top - height - 8], [left, 8]];
        const obstacles = [...document.querySelectorAll('#timelineLines :is(.booking-block, .mini-booking-block, .afisha-flag, .timeline-booking-caption)')]
            .map(el => el.getBoundingClientRect()).filter(box => box.width && box.height);
        const position = options.find(([x, y]) => x >= 8 && x + width <= window.innerWidth - 8
            && y >= 8 && y + height <= window.innerHeight - 8
            && !obstacles.some(box => x < box.right && x + width > box.left && y < box.bottom && y + height > box.top));
        if (!position) return dismissHint();
        hint.style.left = `${position[0]}px`;
        hint.style.top = `${position[1]}px`;
    });
    document.addEventListener('focusout', dismissHint);
    document.addEventListener('click', dismissHint, true);
    document.addEventListener('keydown', event => { if (event.key === 'Escape') dismissHint(); });
    document.addEventListener('scroll', dismissHint, true);
    window.addEventListener('resize', dismissHint);
    window.TimelineCards = Object.freeze({ layout, layoutAll, syncShortcuts });
})();
