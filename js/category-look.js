/**
 * One category = one name, one colour, one icon (decision 38).
 *
 * The shared source for the pages and the server. The library of icons lives here and the
 * colours in css/category-look.css; product_categories stores only their names. A category
 * without a chosen look keeps the default of its key, an unknown key looks like «Інше».
 * Names, order and chosen looks come from GET /api/products/categories. The built-in list
 * stays in place when the request is refused or fails.
 */
(() => {
    'use strict';

    // Drawn on a 24×24 grid. "--category-cut" is the colour of the lines cut out of a solid shape.
    const ICONS = {
        map: '<path d="M3 6.6L8.3 4.2V17.4L3 19.8zM15.7 6.6L21 4.2V17.4L15.7 19.8z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M9.7 4.2L14.3 6.3V19.8L9.7 17.7z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M10.7 10.3l2.6 3.2M13.3 10.3l-2.6 3.2" stroke-width="1.5"/><path d="M5 15.5c.2-1.7.8-2.7 1.8-3.6M17.3 10.2c.9-.3 1.5-.9 2-2" style="stroke:var(--category-cut, var(--category-color))" stroke-width="1.3"/>',
        key: '<path d="M8 2.8a5.2 5.2 0 1 1 0 10.4A5.2 5.2 0 0 1 8 2.8z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><circle cx="7.8" cy="7.8" r="2" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><path d="M12 12l8.3 8.3" stroke-width="3"/><path d="M16.5 19.5l2.7-2.7" stroke-width="2.8" opacity=".5"/>',
        compass: '<path d="M12 2.7a9.3 9.3 0 1 0 0 18.6 9.3 9.3 0 0 0 0-18.6z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M16.5 7.5l-2.7 6.3-6.3 2.7 2.7-6.3z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><circle cx="12" cy="12" r="1.3" style="fill:var(--category-cut, var(--category-color))" stroke="none"/>',
        puzzle: '<path d="M4 8h4.2a2.9 2.9 0 1 1 5.3 0H17v3.7a2.9 2.9 0 1 1 0 5.4V20.5H4v-4a2.6 2.6 0 1 0 0-4.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/>',
        mask: '<path d="M12.5 4h8.5v6.5c0 3.5-2 6-5 6.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M3 6.5c3.5 1.3 7.5 1.3 11 0V13c0 4-2.3 7-5.5 7.8C5.3 20 3 17 3 13z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><circle cx="6.3" cy="11.3" r="1.2" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><circle cx="10.7" cy="11.3" r="1.2" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><path d="M6 15.2c1.5 1.6 3.5 1.6 5 0" style="stroke:var(--category-cut, var(--category-color))" stroke-width="1.7"/>',
        tent: '<path d="M12 5.5V2.5" stroke-width="1.8"/><path d="M12 5.5C10 9 6.5 11 2.8 12.3h18.4C17.5 11 14 9 12 5.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M4.5 13.8h3.7L7 20.8H4.5zM15.8 13.8h3.7v7H17z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M9.7 13.8h4.6l1.2 7h-7z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/>',
        popper: '<path d="M8 9.3L14.7 16 4 20z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M7.2 13.2l3.6 3.6M9 9l6 6" style="stroke:var(--category-cut, var(--category-color))" stroke-width="0"/><path d="M9.7 7.5c1.4-1.4 8.3 5.5 6.9 6.9-1.4 1.3-8.2-5.6-6.9-6.9z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M13 6.5c1.3-1 1.4-2.3.7-4M17.5 11c1-1.3 2.3-1.4 4-.7M16 8l2.7-2.7" stroke-width="2"/><circle cx="20.8" cy="3.3" r="1.4" fill="currentColor" stroke="none"/><circle cx="17.3" cy="2.8" r="1.1" fill="currentColor" stroke="none" opacity=".5"/><circle cx="21.3" cy="15" r="1.1" fill="currentColor" stroke="none" opacity=".5"/><circle cx="9" cy="3.8" r="1.1" fill="currentColor" stroke="none" opacity=".5"/>',
        wand: '<path d="M3.7 20.3l8.3-8.3" stroke-width="3.4"/><path d="M10.8 13.2l1.6-1.6" stroke-width="3.4" opacity=".5"/><path d="M16 1.2Q17.5 6.5 22.8 8Q17.5 9.5 16 14.8Q14.5 9.5 9.2 8Q14.5 6.5 16 1.2z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M6.3 3Q7.03 5.57 9.6 6.3Q7.03 7.03 6.3 9.6Q5.57 7.03 3 6.3Q5.57 5.57 6.3 3z" fill="currentColor" stroke="none" opacity=".55"/><path d="M18.7 15.2Q19.43 17.77 22 18.5Q19.43 19.23 18.7 21.8Q17.97 19.23 15.4 18.5Q17.97 17.77 18.7 15.2z" fill="currentColor" stroke="none" opacity=".55"/>',
        cake: '<path d="M12 7.5V10" stroke-width="2.2"/><path d="M12 1.6c1.5 1.7 2 2.5 2 3.4a2 2 0 0 1-4 0c0-.9.5-1.7 2-3.4z" fill="currentColor" stroke="none"/><path d="M6.5 11h11A2.5 2.5 0 0 1 20 13.5v2.3c-1.8 1.5-3 1.5-5 0-2 1.5-4 1.5-6 0-2 1.5-3.2 1.5-5 0v-2.3A2.5 2.5 0 0 1 6.5 11z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M4 18.7c1.7.8 3.3.7 5-.3 2 1.1 4 1.1 6 0 1.7 1 3.3 1.1 5 .3v2.3H4z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/>',
        balloons: '<path d="M15.8 13.5c.3 3-2.8 4-3.3 8M8 14c0 3 3 4 4.3 7.5" stroke-width="1.7" opacity=".5"/><path d="M16.2 3a4.6 5.3 0 0 1 4.6 5.3c0 2.8-2 5.1-4.6 5.1s-4.6-2.3-4.6-5.1A4.6 5.3 0 0 1 16.2 3z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M8 2.5c3 0 5.2 2.5 5.2 5.7 0 3-2.3 5.8-5.2 5.8S2.8 11.2 2.8 8.2C2.8 5 5 2.5 8 2.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M5.6 7.7A2.5 2.5 0 0 1 7.5 5.2" style="stroke:var(--category-cut, var(--category-color))" stroke-width="1.5"/>',
        arch: '<circle cx="4.5" cy="19" r="2.7" fill="currentColor" stroke="none"/><circle cx="4" cy="13.8" r="2.3" fill="currentColor" stroke="none" opacity=".5"/><circle cx="5.7" cy="9" r="2.8" fill="currentColor" stroke="none"/><circle cx="9.3" cy="5.3" r="2.3" fill="currentColor" stroke="none" opacity=".5"/><circle cx="14" cy="4.6" r="2.9" fill="currentColor" stroke="none"/><circle cx="18" cy="8" r="2.3" fill="currentColor" stroke="none" opacity=".5"/><circle cx="19.3" cy="12.8" r="2.7" fill="currentColor" stroke="none"/><circle cx="19.7" cy="18.5" r="2.8" fill="currentColor" stroke="none" opacity=".5"/><path d="M9 21h6" stroke-width="1.8" opacity=".5"/>',
        gift: '<path d="M4.5 13h15v8h-15z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M3.3 8.3h17.4v3.2H3.3z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M12 8v14" style="stroke:var(--category-cut, var(--category-color))" stroke-width="2"/><path d="M12 7.3C9.5 7.3 7 6.8 7 4.8c0-2.3 3.8-2.5 5 2.5 1.2-5 5-4.8 5-2.5 0 2-2.5 2.5-5 2.5z" stroke-width="2"/>',
        bunting: '<path d="M2 5.5c6 4 14 4 20 0" stroke-width="2"/><path d="M3.7 8l4 1.5-2.7 6zM16.3 9.5l4-1.5-1.3 7.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M9.7 10.3h4.6L12 17.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/>',
        crown: '<path d="M3 7.3l4.6 4L12 4.5l4.4 6.8 4.6-4-1.7 9.2H4.7z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M5 18.7h14v1.8H5z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><circle cx="12" cy="12.8" r="1.5" style="fill:var(--category-cut, var(--category-color))" stroke="none"/>',
        star: '<path d="M12 3.2L14.9 8.7L21.04 9.76L16.7 14.23L17.58 20.39L12 17.64L6.42 20.39L7.3 14.23L2.96 9.76L9.1 8.7z" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-width="2.4"/>',
        pinata: '<path d="M5.7 3l1.8 2.3h2.3v5h9.2V16h-.2v5h-3v-4.3H9.5V21h-3V10H3.5V6.8L5.5 5.3z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M6 9.7h4.2M6 12.8h14M6 16h14" style="stroke:var(--category-cut, var(--category-color))" stroke-width="1.3"/><circle cx="6.6" cy="7.2" r="0.8" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><path d="M20.7 10.5c1.2 1 1.3 2.7.8 4.5" stroke-width="2.2" opacity=".5"/>',
        palette: '<path d="M12 3a9 9 0 0 0 0 18c1.5 0 2.3-.9 2.3-2 0-1.3-1-1.6-1-2.8 0-1 .8-1.7 2-1.7h2.2c2 0 3.5-1.5 3.5-3.5C21 6.2 17 3 12 3z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><circle cx="7" cy="12.7" r="1.6" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><circle cx="8.9" cy="7.9" r="1.6" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><circle cx="13.8" cy="6.7" r="1.6" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><circle cx="17.5" cy="10" r="1.5" style="fill:var(--category-cut, var(--category-color))" stroke="none"/>',
        brush: '<path d="M20.5 3.5c-4 1.3-8 5-9.8 8.3l2.5 2.5C16.5 12.5 19.7 8 20.5 3.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M8.8 13.2c2.5 0 3.3 2.2 2.5 4.2-1 2.6-4.5 3.6-8 2.6 1.7-.8 1.6-2 2-3.6.5-2 1.8-3.2 3.5-3.2z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/>',
        flower: '<circle cx="12" cy="6.3" r="4.3" fill="currentColor" stroke="none" opacity=".5"/><circle cx="17.42" cy="10.24" r="4.3" fill="currentColor" stroke="none" opacity=".5"/><circle cx="15.35" cy="16.61" r="4.3" fill="currentColor" stroke="none" opacity=".5"/><circle cx="8.65" cy="16.61" r="4.3" fill="currentColor" stroke="none" opacity=".5"/><circle cx="6.58" cy="10.24" r="4.3" fill="currentColor" stroke="none" opacity=".5"/><circle cx="12" cy="12" r="3.7" fill="currentColor" stroke="none"/>',
        book: '<path d="M11.2 6.3C9 4.7 6.3 4.3 3 4.3v13.9c3.3 0 6 .3 8.2 1.8z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M12.8 6.3C15 4.7 17.7 4.3 21 4.3v13.9c-3.3 0-6 .3-8.2 1.8z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/>',
        cap: '<path d="M6.5 12.5l5.5 2.7 5.5-2.7v4.3c-3 2.6-8 2.6-11 0z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M12 4.5L22 9.3 12 14 2 9.3z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M20.8 10v6.5" stroke-width="1.8"/>',
        scissors: '<path d="M8 8.3L20.5 19M8 15.7L20.5 5" stroke-width="2.6"/><path d="M5.5 3.8a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6zM5.5 14.6a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6z" stroke-width="2.2" opacity=".5"/>',
        pizza: '<path d="M3 6.5c5.5-4 12.5-4 18 0l-1.3 2.6c-4.7-3-10.7-3-15.4 0z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M5.4 10.7c4-2.3 9.2-2.3 13.2 0L12 21.3z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><circle cx="10" cy="12.6" r="1.3" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><circle cx="14.3" cy="12.9" r="1.2" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><circle cx="12" cy="16.7" r="1.1" style="fill:var(--category-cut, var(--category-color))" stroke="none"/>',
        cupcake: '<circle cx="12" cy="3.3" r="1.7" fill="currentColor" stroke="none"/><path d="M5.3 11.7A3.6 3.6 0 0 1 7 6.3a5.3 5.3 0 0 1 10 0 3.6 3.6 0 0 1 1.7 5.4z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M5 13.5h14l-1.8 7.7H6.8z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M9.7 14.5l.6 6M14.3 14.5l-.6 6" style="stroke:var(--category-cut, var(--category-color))" stroke-width="1.5"/>',
        candy: '<path d="M7 11L2.8 7.3v9.4L7 13zM17 11l4.2-3.7v9.4L17 13z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M12 6.3a5.7 5.7 0 1 0 0 11.4 5.7 5.7 0 0 0 0-11.4z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M9.3 13.8c0-3 1.5-4.5 4.5-4.5" style="stroke:var(--category-cut, var(--category-color))" stroke-width="1.7"/>',
        cutlery: '<path d="M7 11.5V21" stroke-width="2.6"/><path d="M4.3 3v5.5a2.7 2.7 0 0 0 5.4 0V3z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M6.1 2v5M7.9 2v5" style="stroke:var(--category-cut, var(--category-color))" stroke-width="1"/><path d="M16.5 3c2.3 1 3 5.5 2.5 10h-2.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M16.5 13v8" stroke-width="2.6"/>',
        drink: '<path d="M13 7l1.5-4.5H18" stroke-width="2"/><path d="M5 7h14l-.5 4h-13z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M5.7 12.5h12.6l-1.2 8.7H6.9z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/>',
        icecream: '<path d="M8 12.8h8L12 21.7z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M12 2.5a5.5 5.5 0 0 1 5.5 5.5c0 1.3-.4 2.3-1 3.2h-9c-.6-.9-1-1.9-1-3.2A5.5 5.5 0 0 1 12 2.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/>',
        ball: '<path d="M12 2.7a9.3 9.3 0 1 0 0 18.6 9.3 9.3 0 0 0 0-18.6z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M12 7.6l4.2 3-1.6 4.9H9.4l-1.6-4.9zM12 7.6V2.5M16.2 10.6l5-1.6M14.6 15.5l3 4.3M9.4 15.5l-3 4.3M7.8 10.6L2.8 9" style="stroke:var(--category-cut, var(--category-color))" stroke-width="1.6"/>',
        gamepad: '<path d="M7.5 7h9c3 0 5 4.5 5 8.5 0 3-2.7 3.5-4.3 1.5l-1.2-1.5H8L6.8 17c-1.6 2-4.3 1.5-4.3-1.5 0-4 2-8.5 5-8.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M8.3 9.3v3.8M6.4 11.2h3.8" style="stroke:var(--category-cut, var(--category-color))" stroke-width="1.7"/><circle cx="15" cy="12.5" r="1.1" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><circle cx="17.3" cy="10" r="1.1" style="fill:var(--category-cut, var(--category-color))" stroke="none"/>',
        rocket: '<path d="M8.5 11.5L4 13l2.5 2.5zM12.5 15.5L11 20l-2.5-2.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M20.8 3.2c.5 5.3-2.3 9.8-7.3 13.3L7.5 10.5C11 5.5 15.5 2.7 20.8 3.2z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><circle cx="15" cy="9" r="1.9" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><path d="M6.3 17.7L3.5 20.5" stroke-width="2.4" opacity=".5"/>',
        dice: '<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><circle cx="8" cy="8" r="1.7" fill="currentColor" stroke="none"/><circle cx="16" cy="8" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="8" cy="16" r="1.7" fill="currentColor" stroke="none"/><circle cx="16" cy="16" r="1.7" fill="currentColor" stroke="none"/>',
        snowflake: '<path d="M12 2.5v19M3.8 7.2l16.4 9.6M3.8 16.8l16.4-9.6" stroke-width="2.2"/><path d="M9 3.8l3 2.9 3-2.9M9 20.2l3-2.9 3 2.9" stroke-width="2" opacity=".5"/>',
        bubbles: '<path d="M9 7.3a7 7 0 1 0 0 14 7 7 0 0 0 0-14z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M5.2 14A3.8 3.8 0 0 1 9 10.5" stroke-width="1.9"/><circle cx="18.3" cy="5.7" r="3.6" fill="currentColor" stroke="none"/><circle cx="20" cy="15.7" r="2" fill="currentColor" stroke="none"/><circle cx="11.8" cy="3.6" r="1.6" fill="currentColor" stroke="none" opacity=".5"/>',
        heart: '<path d="M12 20.5C6 16.5 3 13 3 9a4.8 4.8 0 0 1 9-2.3A4.8 4.8 0 0 1 21 9c0 4-3 7.5-9 11.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/>',
        camera: '<path d="M8.7 6L10 3.8h4L15.3 6z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M4.5 7h15A1.8 1.8 0 0 1 21.3 8.8v9.4a1.8 1.8 0 0 1-1.8 1.8h-15a1.8 1.8 0 0 1-1.8-1.8V8.8A1.8 1.8 0 0 1 4.5 7z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><circle cx="12" cy="13.5" r="4.3" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><circle cx="12" cy="13.5" r="2.3" fill="currentColor" stroke="none"/><circle cx="18.3" cy="9.8" r="1" style="fill:var(--category-cut, var(--category-color))" stroke="none"/>',
        video: '<path d="M4.5 6.5h8.8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H4.5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M17.2 10.5l4.3-2.5v8l-4.3-2.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><circle cx="6.5" cy="10" r="1.3" style="fill:var(--category-cut, var(--category-color))" stroke="none"/>',
        music: '<path d="M9.3 17.5V5.5l10.5-2.3v12" stroke-width="2.2"/><path d="M9.3 9.3l10.5-2.3" stroke-width="2.6" opacity=".5"/><circle cx="6.6" cy="17.7" r="3.3" fill="currentColor" stroke="none"/><circle cx="17.1" cy="15.5" r="3.3" fill="currentColor" stroke="none"/>',
        microphone: '<path d="M12 2.8a3.5 3.5 0 0 1 3.5 3.5V11a3.5 3.5 0 0 1-7 0V6.3A3.5 3.5 0 0 1 12 2.8z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M5.3 11a6.7 6.7 0 0 0 13.4 0" stroke-width="2.2" opacity=".5"/><path d="M12 18v3.2M8.5 21.2h7" stroke-width="2.2"/>',
        disco: '<path d="M12 1.5V5" stroke-width="1.8"/><path d="M12 5.3a8 8 0 1 0 0 16 8 8 0 0 0 0-16z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M4 13.3h16M5.5 9h13M5.5 17.6h13M12 5c-3.7 4.5-3.7 12 0 16.6M12 5c3.7 4.5 3.7 12 0 16.6" style="stroke:var(--category-cut, var(--category-color))" stroke-width="1.2"/>',
        truck: '<path d="M2.7 6h10.8v10H2.7z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M15 9.5h3.3l3 3.3V16H15z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><circle cx="7" cy="18" r="2.7" fill="currentColor" stroke="none"/><circle cx="7" cy="18" r="1" style="fill:var(--category-cut, var(--category-color))" stroke="none"/><circle cx="17.5" cy="18" r="2.7" fill="currentColor" stroke="none"/><circle cx="17.5" cy="18" r="1" style="fill:var(--category-cut, var(--category-color))" stroke="none"/>',
        home: '<path d="M5.5 11h13v9.8h-13z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><path d="M12 3.3l9 7.7H3z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/><path d="M10.7 15h2.6v5.8h-2.6z" fill="currentColor" stroke="currentColor" stroke-width="1.4"/>',
        dots: '<path d="M7 3.5h10A3.5 3.5 0 0 1 20.5 7v10a3.5 3.5 0 0 1-3.5 3.5H7A3.5 3.5 0 0 1 3.5 17V7A3.5 3.5 0 0 1 7 3.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4" opacity=".5"/><circle cx="7.7" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="16.3" cy="12" r="1.7" fill="currentColor" stroke="none"/>'
    };
    const ICON_GROUPS = [
        ['Розваги', [['map', 'Карта'], ['key', 'Ключ'], ['compass', 'Компас'], ['puzzle', 'Пазл'], ['mask', 'Маска'], ['tent', 'Шатро'], ['popper', 'Хлопавка'], ['wand', 'Чарівна паличка']]],
        ['Свято', [['cake', 'Торт'], ['balloons', 'Кульки'], ['arch', 'Арка з кульок'], ['gift', 'Подарунок'], ['bunting', 'Гірлянда'], ['crown', 'Корона'], ['star', 'Зірка'], ['pinata', 'Піньята']]],
        ['Творчість і навчання', [['palette', 'Палітра'], ['brush', 'Пензель'], ['flower', 'Квітка'], ['book', 'Книга'], ['cap', 'Випускний'], ['scissors', 'Ножиці']]],
        ['Їжа', [['pizza', 'Піца'], ['cupcake', 'Капкейк'], ['candy', 'Цукерка'], ['cutlery', 'Кухня'], ['drink', 'Напій'], ['icecream', 'Морозиво']]],
        ['Активні ігри', [['ball', 'М’яч'], ['gamepad', 'Ігри'], ['rocket', 'Ракета'], ['dice', 'Кубик'], ['snowflake', 'Сніжинка'], ['bubbles', 'Бульбашки'], ['heart', 'Серце']]],
        ['Медіа та послуги', [['camera', 'Камера'], ['video', 'Відео'], ['music', 'Музика'], ['microphone', 'Мікрофон'], ['disco', 'Дискокуля'], ['truck', 'Доставка'], ['home', 'Кімната'], ['dots', 'Інше']]]
    ].map(([name, icons]) => ({ name, icons: icons.map(([key, label]) => ({ key, name: label })) }));
    // Each colour is a "--category-<key>" pair, light and dark, in css/category-look.css.
    const COLORS = [
        ['violet', 'Фіолетовий'],
        ['blue', 'Синій'],
        ['cyan', 'Блакитний'],
        ['mint', 'М’ятний'],
        ['green', 'Зелений'],
        ['yellow', 'Жовтий'],
        ['orange', 'Помаранчевий'],
        ['red', 'Червоний'],
        ['pink', 'Рожевий'],
        ['lilac', 'Бузковий'],
        ['gray', 'Сірий']
    ].map(([key, name]) => ({ key, name }));
    const COLOR_KEYS = new Set(COLORS.map(color => color.key));
    const FALLBACK_KEY = 'custom';
    const DEFAULT_LOOKS = {
        quest: { icon: 'map', color: 'violet' },
        animation: { icon: 'popper', color: 'blue' },
        show: { icon: 'wand', color: 'orange' },
        photo: { icon: 'camera', color: 'cyan' },
        masterclass: { icon: 'palette', color: 'green' },
        pinata: { icon: 'pinata', color: 'pink' },
        custom: { icon: 'dots', color: 'gray' },
        greeting: { icon: 'cake', color: 'lilac' }
    };
    const BUILT_IN = [
        ['quest', 'Квести'],
        ['animation', 'Анімація'],
        ['show', 'Шоу'],
        ['photo', 'Фото'],
        ['masterclass', 'Майстер-класи'],
        ['pinata', 'Піньяти'],
        ['custom', 'Інше']
    ].map(([key, name]) => ({ key, name }));

    const hasIcon = name => typeof name === 'string' && Object.hasOwn(ICONS, name);
    const hasColor = name => COLOR_KEYS.has(name);
    const defaultLook = key => DEFAULT_LOOKS[Object.hasOwn(DEFAULT_LOOKS, key) ? key : FALLBACK_KEY];
    // A name this version does not know falls back to the default, never to an empty chip.
    const resolveLook = (key, chosen) => {
        const base = defaultLook(key);
        return {
            icon: hasIcon(chosen?.icon) ? chosen.icon : base.icon,
            color: hasColor(chosen?.color) ? chosen.color : base.color
        };
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = Object.freeze({
            CATEGORY_ICONS: Object.freeze(Object.keys(ICONS)),
            CATEGORY_COLORS: Object.freeze([...COLOR_KEYS])
        });
    }
    if (typeof window === 'undefined') return;

    // business → { names: the active categories in order, looks: the chosen look of every category }
    const listsByBusiness = new Map();
    const requests = new Map();
    const business = () => window.TimelineBusinessContext?.current?.()?.key || 'event_genix';

    const lookOf = key => resolveLook(key, listsByBusiness.get(business())?.looks.get(key));
    const iconOf = look => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[look.icon]}</svg>`;
    const colorClass = color => `category-look--${color}`;
    const attribute = key => String(key ?? '').replace(/[&<>"]/g, char => `&#${char.charCodeAt(0)};`);

    const icon = key => iconOf(lookOf(key));
    const drawing = name => iconOf({ icon: name });
    const className = key => colorClass(lookOf(key).color);
    const chip = key => `<span class="category-chip ${className(key)}" data-category-look="${attribute(key)}" aria-hidden="true">${icon(key)}</span>`;
    // A chip of a look that is not saved yet, for the settings and their preview.
    const chipOf = (key, chosen) => {
        const look = resolveLook(key, chosen);
        return `<span class="category-chip ${colorClass(look.color)}" aria-hidden="true">${iconOf(look)}</span>`;
    };
    const list = () => listsByBusiness.get(business())?.names || BUILT_IN;

    // Marks the element with its category, so a look that arrives later repaints it.
    function apply(element, key) {
        element.dataset.categoryLook = String(key ?? '');
        [...element.classList].filter(name => name.startsWith('category-look--')).forEach(name => element.classList.remove(name));
        element.classList.add(className(key));
        if (element.classList.contains('category-chip')) element.innerHTML = icon(key);
    }

    function refresh() {
        document.querySelectorAll('[data-category-look]').forEach(element => apply(element, element.dataset.categoryLook));
    }

    // Resolves to true when the list arrived. A refusal is normal: not every role reads products.
    async function load() {
        const key = business();
        if (!requests.has(key)) requests.set(key, fetchList(key));
        return requests.get(key);
    }

    async function fetchList(key) {
        if (typeof apiFetchWithAuthRetry !== 'function') return false;
        try {
            const response = await apiFetchWithAuthRetry(
                `/api/products/categories?businessContext=${encodeURIComponent(key)}`,
                { headers: getAuthHeaders(false) }
            );
            if (!response?.ok) return false;
            const categories = (await response.json())?.categories;
            if (!Array.isArray(categories) || !categories.length) return false;
            listsByBusiness.set(key, {
                names: categories
                    .filter(category => category.isActive !== false)
                    .map(category => ({ key: String(category.key), name: String(category.name) })),
                // Old bookings still show a switched-off category, so its look is kept too.
                looks: new Map(categories.map(category => [String(category.key), { icon: category.icon, color: category.color }]))
            });
            refresh();
            return true;
        } catch (error) {
            console.warn('[CategoryLook] Built-in category names stay:', error.message);
            return false;
        }
    }

    window.CategoryLook = Object.freeze({
        drawing,
        icon, chip, chipOf, className, colorClass, apply, resolveLook, list, load,
        iconGroups: ICON_GROUPS,
        colors: COLORS
    });
})();
