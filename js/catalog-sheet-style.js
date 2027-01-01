/* Draws one A4 page of an auto catalog from the sheet that the server built.
   A page is always 794 x 1123 px; the screen scales it as a whole. */
(function () {
    'use strict';

    const WIDTH = 794;
    const HEIGHT = 1123;
    const HEAD = 128;
    const FOOT = 48;
    const BODY = HEIGHT - HEAD - FOOT - 9;
    const BLOCK_TITLE = 66;

    // The facets of the park's ball: a color and the points in a 1000 x 1000 box.
    const BALL = [
        ['#1bbbec', '333,42 408,21 482,13 411,79'], ['#1c3c5b', '429,78 499,13 593,21 681,47'],
        ['#1c3c5b', '400,87 151,280 179,136 204,113 256,78 317,48'], ['#1575b8', '430,89 702,56 734,72 749,81 738,256'],
        ['#7bb23d', '760,88 835,146 906,231 750,259'], ['#1575b8', '160,286 410,95 544,349'],
        ['#1bbbec', '426,100 733,267 530,299'], ['#1bbbec', '166,147 140,278 36,352 95,231 131,182'],
        ['#016a32', '535,308 912,241 936,283 604,438'], ['#e72779', '148,292 497,417 282,582'],
        ['#b4cd28', '630,438 939,294 958,334 977,403'], ['#88225c', '35,367 137,295 262,566'],
        ['#1c3c5b', '194,300 552,365 590,436'], ['#bf2458', '29,379 267,586 51,683 26,606 15,529 16,455'],
        ['#016a32', '613,450 979,418 986,504 839,687'], ['#1575b8', '424,493 512,425 573,445'],
        ['#bf2458', '592,452 501,677 393,516'], ['#b4cd28', '603,456 831,695 537,618'],
        ['#88225c', '295,585 382,523 474,653'], ['#7bb23d', '985,523 967,628 929,724 847,695'],
        ['#e72779', '259,625 281,594 477,665'], ['#e72779', '261,601 122,804 86,753 55,693'],
        ['#f69c12', '516,677 534,629 783,692'], ['#88225c', '487,679 199,878 131,814 251,636'],
        ['#c0252f', '501,684 450,928 333,955 265,924 208,887'], ['#ec5822', '819,700 464,921 511,695'],
        ['#f69c12', '470,930 833,701 781,894 764,907 702,941 627,968'], ['#c0252f', '922,737 870,814 795,885 843,709'],
        ['#f69c12', '355,962 448,940 439,980'], ['#ec5822', '600,974 527,984 451,982 460,940']
    ].map(([color, points]) => ({ color, points, pairs: points.split(' ').map(pair => pair.split(',').map(Number)) }));

    /* colors: panes without a photo; deep: prices; lit: facets that keep their color in the small ball;
       view: the part of the ball on the cover; facets: where the cover photos go. */
    const LOOKS = {
        programs: { title: 'Програми', colors: ['#1575b8', '#1bbbec', '#1c3c5b', '#1575b8'], deep: '#125f97',
            lit: [0, 1, 3, 5, 6, 7, 15], view: [-40, -40, 800, 880], facets: [5, 3, 6, 8] },
        pinata: { title: 'Піньяти', colors: ['#e72779', '#bf2458', '#88225c', '#e72779'], deep: '#b81d55',
            lit: [9, 13, 16, 20, 21], view: [-60, 170, 760, 836], facets: [] },
        costumes: { title: 'Костюми', colors: ['#88225c', '#1c3c5b', '#5b1a4a', '#88225c'], deep: '#701a4b',
            lit: [2, 11, 12, 18, 23], view: [-20, 20, 860, 946], facets: [2, 13, 23, 3] },
        cakes: { title: 'Торти', colors: ['#ec5822', '#f69c12', '#c0252f', '#ec5822'], deep: '#b93d10',
            lit: [22, 24, 25, 26, 27, 28, 29], view: [170, 240, 730, 803], facets: [25, 26, 24, 23] },
        menu: { title: 'Меню', colors: ['#016a32', '#7bb23d', '#b4cd28', '#016a32'], deep: '#016a32',
            lit: [4, 8, 10, 14, 17, 19], view: [330, 20, 720, 792], facets: [14, 8, 17, 4] }
    };

    const EVENT_CARDS = '/images/event-cards/event-card-';
    const WINGS = { quest: 'quest', show: 'show-program', masterclass: 'workshop', photo: 'holiday-party', animation: 'private-party' };
    const COVER_CARDS = ['quest', 'show-program', 'workshop', 'holiday-party'];

    const GALLERY_GRID = { 1: [1, 1], 2: [2, 1], 4: [2, 2], 6: [3, 2], 9: [3, 3] };
    const BLOCK_GRID = { 1: [1, 1], 2: [2, 1], 3: [3, 1], 4: [2, 2], 6: [3, 2] };

    // A pane without a photo is a fan of four to six triangles around one point.
    const FANS = [
        [[58, 42], [[0, 0], [66, 0], [100, 34], [100, 100], [34, 100], [0, 58]]],
        [[38, 60], [[0, 0], [100, 0], [100, 62], [70, 100], [0, 100]]],
        [[64, 64], [[0, 0], [48, 0], [100, 0], [100, 100], [22, 100], [0, 44]]],
        [[34, 34], [[0, 0], [100, 0], [100, 74], [56, 100], [0, 100]]]
    ];

    let clipId = 0;

    const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,
        char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

    function pale(color) {
        return '#' + [1, 3, 5].map(at => Math.round(255 - (255 - parseInt(color.slice(at, at + 2), 16)) * .15)
            .toString(16).padStart(2, '0')).join('');
    }

    function imageAttributes(url) {
        const upload = /^\/uploads\/catalog-images\/items\/([a-zA-Z0-9_.-]+\.(?:png|jpe?g|webp))$/.exec(url);
        return upload
            ? `src="/uploads/catalog-images/cards/768/${upload[1]}" data-original="${escapeHtml(url)}"`
            : `src="${escapeHtml(url)}"`;
    }

    // Stock kitchen photos carry a pale border of about 13% on every side.
    const isFramed = url => /^\/images\/kitchen-menu\/products\/.+\.jpg$/.test(url);

    /* Uploaded pictures are either cut-outs or ordinary photos. They start as cut-outs on a fan;
       watchPictures() lets an opaque photo fill the pane. */
    function pictureHtml(url) {
        const uploaded = url.startsWith('/uploads/');
        const name = uploaded ? 'cs-cut' : isFramed(url) ? 'cs-photo cs-framed' : 'cs-photo';
        return `<img class="${name}" ${imageAttributes(url)}${uploaded ? ' data-measure' : ''} alt="">`;
    }

    function ballHtml(look, { view = [0, 0, 1000, 1000], pictures = [], cover = false } = {}) {
        let clips = '';
        const facets = BALL.map(({ color, points, pairs }, index) => {
            const picture = pictures[look.facets.indexOf(index)];
            const plain = fill => `<polygon points="${points}" fill="${fill}"/>`;
            if (!picture) return plain(cover || look.lit.includes(index) ? color : pale(color));
            const xs = pairs.map(pair => pair[0]);
            const ys = pairs.map(pair => pair[1]);
            const width = Math.max(...xs) - Math.min(...xs);
            const height = Math.max(...ys) - Math.min(...ys);
            const size = Math.max(width, height) * (isFramed(picture) ? 1.4 : 1);
            const id = `csFacet${++clipId}`;
            clips += `<clipPath id="${id}"><polygon points="${points}"/></clipPath>`;
            return `${plain(color)}<image href="${escapeHtml(picture)}" x="${Math.min(...xs) + (width - size) / 2}"
                y="${Math.min(...ys) + (height - size) / 2}" width="${size}" height="${size}"
                preserveAspectRatio="xMidYMid slice" clip-path="url(#${id})"/>`;
        }).join('');
        return `<svg class="cs-ball" viewBox="${view.join(' ')}" aria-hidden="true"><defs>${clips}</defs>${facets}</svg>`;
    }

    function fanHtml(index, colors) {
        const [center, corners] = FANS[index % FANS.length];
        return `<svg class="cs-fan" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${corners.map((corner, at) =>
            `<polygon points="${center} ${corner} ${corners[(at + 1) % corners.length]}" fill="${colors[(index + at) % colors.length]}"/>`).join('')}</svg>`;
    }

    // «від 50 ₴/напій» is set as a small «від», a large number and a small unit.
    function priceHtml(item) {
        const parts = /^(від\s)?([\d\s,]+)\s(₴.*)$/.exec(item.priceLabel || '');
        if (!parts) return item.priceLabel ? `<b class="cs-price cs-price-text">${escapeHtml(item.priceLabel)}</b>` : '';
        return `<b class="cs-price">${parts[1] ? '<i>від</i>' : ''}${escapeHtml(parts[2])}<s>${escapeHtml(parts[3])}</s></b>`;
    }

    const awayHtml = item => (item.absent ? '<em class="cs-away">тимчасово немає</em>' : '');

    // The neighbours of a band share slanted edges, and the next band slants the other way.
    function bandHtml(look, items, columns, height, row) {
        const slant = Math.min(24, 60 / columns);
        const edge = at => {
            if (at === 0 || at === columns) return [at * WIDTH / columns, at * WIDTH / columns];
            const turn = (row + at) % 2 ? slant : -slant;
            return [at * WIDTH / columns + turn, at * WIDTH / columns - turn];
        };
        const panes = Array.from({ length: columns }, (_, at) => {
            const item = items[at];
            const before = at ? 4 : 0;
            const after = at < columns - 1 ? 4 : 0;
            const [leftTop, leftBottom] = edge(at).map(x => x + before);
            const [rightTop, rightBottom] = edge(at + 1).map(x => x - after);
            const left = Math.min(leftTop, leftBottom);
            const width = Math.max(rightTop, rightBottom) - left;
            const clip = [[leftTop, 0], [rightTop, 0], [rightBottom, 100], [leftBottom, 100]]
                .map(([x, y]) => `${x - left}px ${y}%`).join(',');
            const corner = `<u class="${(row + at) % 2 ? 'cs-top' : 'cs-bottom'}" style="--cs-corner:${look.colors[(row + at) % 3]}"></u>`;
            return `<div class="cs-pane" style="left:${left}px;width:${width}px;clip-path:polygon(${clip})">${fanHtml(row * 3 + at, look.colors)}${
                item?.image ? pictureHtml(item.image) + corner : item?.description ? `<p>${escapeHtml(item.description)}</p>` : ''}</div>`;
        }).join('');
        return `<div class="cs-band cs-band-${columns}" style="height:${height}px">${panes}</div>`;
    }

    // The digits, the unit and the details share a line only when they fit the column.
    function detailsNeedLine(item, columns) {
        const [number, unit = ''] = (item.priceLabel || '').split('₴');
        const details = item.meta.join(' · ').length * 8;
        return details > 0 && number.length * 23 + unit.length * 11 + 20 + details > (columns === 3 ? 205 : 320);
    }

    function captionHtml(item, columns) {
        if (!item) return '<div></div>';
        const meta = item.meta.join(' · ');
        const own = detailsNeedLine(item, columns) ? ' class="cs-own"' : '';
        const long = item.name.length > (columns === 3 ? 38 : 48) ? ' class="cs-long"' : '';
        return `<div><h4${long}>${escapeHtml(item.name)}</h4><div class="cs-line">${priceHtml(item)}${
            meta ? `<span${own}>${escapeHtml(meta)}</span>` : ''}</div>${awayHtml(item)}</div>`;
    }

    function gridHtml(look, items, [columns, rows], height, firstRow = 0) {
        const short = items.every(item => item.name.length < (columns === 3 ? 19 : 28));
        const caption = (short ? 98 : columns === 3 ? 122 : 126) + (items.some(item => detailsNeedLine(item, columns)) ? 12 : 0);
        const band = Math.floor(height / rows) - caption;
        return Array.from({ length: rows }, (_, row) => {
            const part = items.slice(row * columns, (row + 1) * columns);
            return `${bandHtml(look, part, columns, band, row + firstRow)}<div class="cs-captions cs-captions-${columns}${short ? ' cs-short' : ''}" style="height:${caption}px">${
                Array.from({ length: columns }, (_cell, at) => captionHtml(part[at], columns)).join('')}</div>`;
        }).join('');
    }

    // One or two items of a small section: the photo and the words stand side by side.
    function sideHtml(look, items, height, firstRow) {
        return `<div class="cs-side cs-side-${items.length}" style="height:${height - 12}px">${items.map((item, at) => `<div>
            <div class="cs-pane">${fanHtml(firstRow + at, look.colors)}${item.image ? pictureHtml(item.image) : ''}</div>
            <div class="cs-words"><h4>${escapeHtml(item.name)}</h4>${priceHtml(item)}<span>${
                escapeHtml([...item.meta, item.image ? '' : item.description].filter(Boolean).join(' · '))}</span>${awayHtml(item)}</div></div>`).join('')}</div>`;
    }

    function headHtml(look, title, options) {
        const size = title.length > 22 ? 'cs-head-long' : title.length > 15 ? 'cs-head-middle' : '';
        return `<header class="cs-head ${size}"><h3>${escapeHtml(title)}</h3>${
            options.art ? ballHtml(look) : `<div class="cs-mark">${fanHtml(0, look.colors)}</div>`}</header>`;
    }

    function coverHtml(type, look, sheet, options) {
        const own = sheet.pictures || [];
        const pictures = type === 'programs' ? COVER_CARDS.map(name => `${EVENT_CARDS}${name}.png`) : own;
        const words = sheet.title.split(' ');
        const head = `<header class="cs-cover${words.length > 1 || sheet.title.length > 9 ? ' cs-cover-long' : ''}">
            <h2>${escapeHtml(sheet.title)}</h2><p>${escapeHtml(sheet.subtitle)}</p></header>`;
        if (!options.art) {
            const items = Array.from({ length: 6 }, (_, at) => (at % 2 ? null : { image: pictures[at / 2] }));
            return `${head}<div class="cs-big">${[0, 1, 2].map(row => bandHtml(look, items.slice(row * 2, row * 2 + 2), 2, 262, row)).join('')}</div>`;
        }
        const top = type === 'pinata' ? own.slice(0, 3).map((url, at) =>
            `<img class="cs-on cs-on-${at}" ${imageAttributes(url)} data-measure alt="">`).join('')
            : type === 'costumes' ? '<img class="cs-host" src="/images/mr-zak-winter.png" alt="">' : '';
        return `${head}<div class="cs-big">${ballHtml(look, { view: look.view, pictures, cover: true })}${top}</div>`;
    }

    function blocksHtml(look, sheet) {
        const grids = sheet.blocks.map(block => BLOCK_GRID[block.slots] || BLOCK_GRID[6]);
        const rows = grids.reduce((sum, grid) => sum + grid[1], 0);
        const unit = (HEIGHT - FOOT - BLOCK_TITLE * sheet.blocks.length - 6) / rows;
        let row = 0;
        return sheet.blocks.map((block, index) => {
            const height = unit * grids[index][1];
            const body = block.slots <= 2 && block.items.length <= 2 && height < 360
                ? sideHtml(look, block.items, height, row) : gridHtml(look, block.items, grids[index], height, row);
            row += grids[index][1];
            return `<h3 class="cs-block">${escapeHtml(block.title)}</h3>${body}`;
        }).join('');
    }

    function pricesHtml(look, sheet) {
        const gap = 10;
        const count = sheet.blocks.reduce((sum, block) => sum + block.items.length, 0);
        const row = Math.min(84, (HEIGHT - HEAD - FOOT - gap * (sheet.blocks.length - 1)) / count);
        return sheet.blocks.map((block, index) => {
            const height = Math.round(row * block.items.length);
            const [top, bottom] = index % 2 ? [190, 236] : [236, 190];
            const wing = WINGS[block.categoryKey];
            const tall = height > 170;
            return `<section class="cs-prices" style="height:${height}px">
                <div class="cs-wing" style="clip-path:polygon(0 0,${top}px 0,${bottom}px 100%,0 100%)">${tall
                    ? fanHtml(index + 1, look.colors.filter(color => color !== look.deep)) + (wing ? `<img class="cs-photo" src="${EVENT_CARDS}${wing}.png" alt="">` : '') : ''}
                    <h4 class="${tall ? '' : 'cs-whole'}${block.title.length > 24 ? ' cs-long' : ''}">${escapeHtml(block.title)}</h4></div>
                <div class="cs-rows">${block.items.map(item => `<div class="cs-row"><span class="cs-name${item.name.length > 36 ? ' cs-long' : ''}"><span>${
                    escapeHtml(item.name)}</span><small>${escapeHtml(item.meta.join(' · '))}</small></span>${awayHtml(item)}${priceHtml(item)}</div>`).join('')}</div></section>`;
        }).join('');
    }

    // Two columns of equal height. A section may continue in the second one, with at least two rows on each side.
    function denseHtml(sheet) {
        const heading = 48;
        const headingRows = 1.4;
        const size = block => block.items.length + headingRows;
        const half = sheet.blocks.reduce((sum, block) => sum + size(block), 0) / 2;
        const columns = [[], []];
        let used = 0;
        sheet.blocks.forEach(block => {
            const room = Math.round(half - used - headingRows / 2);
            used += size(block);
            if (used <= half + .7) { columns[0].push(block); return; }
            const cut = Math.min(room, block.items.length - 2);
            if (cut < 2 || columns[1].length) { columns[1].push(block); return; }
            columns[0].push({ ...block, items: block.items.slice(0, cut) });
            columns[1].push({ ...block, more: true, items: block.items.slice(cut) });
        });
        const row = Math.min(52, ...columns.filter(column => column.length).map(column =>
            (BODY - heading * column.length) / column.reduce((sum, block) => sum + block.items.length, 0)));
        return `<div class="cs-dense" style="--cs-row:${row.toFixed(1)}px">${columns.map(column => `<div>${column.map(block =>
            `<h4${block.title.length > 20 ? ' class="cs-long"' : ''}><span>${escapeHtml(block.title)}${block.more ? ' <small>далі</small>' : ''}</span></h4>${block.items.map(item =>
                `<div class="cs-row"><span class="cs-name">${escapeHtml(item.name)} <small>${escapeHtml(item.meta.join(' · '))}</small></span>${
                    awayHtml(item)}${priceHtml(item)}</div>`).join('')}`).join('')}</div>`).join('')}</div>`;
    }

    const shortDate = date => (/^\d{4}-\d{2}-\d{2}/.test(date || '') ? date.slice(0, 10).split('-').reverse().join('.') : '');

    function footHtml(look, sheet, options) {
        const date = shortDate(sheet.priceDate || options.priceDate);
        const version = options.client ? '' : sheet.version ? `версія ${sheet.version}` : 'ще без номера версії';
        const right = [version, date && `ціни на ${date}`].filter(Boolean).join(' · ');
        if (sheet.kind !== 'cover') {
            return `<footer class="cs-foot"><span>${look.title} · стор. ${escapeHtml(sheet.no)}</span><span>${right}</span></footer>`;
        }
        const company = sheet.company || {};
        return `<footer class="cs-foot cs-foot-cover"><strong>${escapeHtml(company.name)}</strong><span>${right}</span>
            <span>${escapeHtml([company.address, company.phone].filter(Boolean).join(' · '))}</span></footer>`;
    }

    /* options: art - the company may use the park's ball; client - a copy without version numbers;
       priceDate - the date for pages that have no version yet. */
    function draw(type, sheet, options = {}) {
        const look = LOOKS[type];
        const rows = sheet.blocks.reduce((sum, block) => sum + block.items.length, 0);
        const body = {
            cover: () => coverHtml(type, look, sheet, options),
            gallery: () => headHtml(look, sheet.title, options)
                + gridHtml(look, sheet.blocks[0].items, GALLERY_GRID[sheet.blocks[0].slots] || GALLERY_GRID[9], BODY),
            blocks: () => blocksHtml(look, sheet),
            prices: () => headHtml(look, sheet.title, options) + pricesHtml(look, sheet),
            // A few rows without photos would leave half of a dense page empty.
            dense: () => headHtml(look, sheet.title, options) + (rows <= 17 && sheet.blocks.length <= 4 ? pricesHtml(look, sheet) : denseHtml(sheet))
        }[sheet.kind]();
        return `<section class="cs-page" style="--cs-deep:${look.deep}" data-sheet="${escapeHtml(sheet.no)}"
            aria-label="Сторінка ${escapeHtml(sheet.no)}">${body}${footHtml(look, sheet, options)}</section>`;
    }

    function isOpaque(image) {
        const canvas = image.ownerDocument.createElement('canvas');
        canvas.width = canvas.height = 8;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context.drawImage(image, 0, 0, 8, 8);
        const { data } = context.getImageData(0, 0, 8, 8);
        return [0, 7, 56, 63].filter(pixel => data[pixel * 4 + 3] > 200).length >= 3;
    }

    // A missing thumbnail falls back to the original, a missing original to the colored pane.
    function watchPictures(root) {
        root.addEventListener('error', event => {
            const image = event.target;
            if (image?.tagName !== 'IMG' || !image.closest('.cs-page')) return;
            const original = image.dataset.original;
            if (!original) {
                image.parentElement.querySelector('u')?.remove();
                image.remove();
                return;
            }
            delete image.dataset.original;
            image.src = original;
        }, true);
        root.addEventListener('load', event => {
            const image = event.target;
            if (image?.tagName !== 'IMG' || !('measure' in image.dataset)) return;
            try {
                if (isOpaque(image)) image.classList.add('cs-opaque');
            } catch { /* The picture stays a cut-out, which shows it whole. */ }
        }, true);
    }

    window.CatalogSheets = { draw, watchPictures };
})();
