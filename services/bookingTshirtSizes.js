'use strict';

function bookingTshirtSizes(extraData = {}) {
    const sizes = new Map();
    for (const source of [extraData?.tshirtSizes, extraData?.tshirt_sizes]) {
        if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
        for (const [size, quantity] of Object.entries(source)) {
            const count = typeof quantity === 'number' || typeof quantity === 'string'
                ? Number(quantity)
                : NaN;
            if (size.trim() && Number.isSafeInteger(count) && count > 0) {
                sizes.set(size.trim(), count);
            }
        }
    }
    return sizes;
}

module.exports = { bookingTshirtSizes };
