/* Client-side preparation of profile photos (MOB-06): decode with EXIF orientation applied,
 * cut the centred square (avatars are shown as circles), scale down to at most 512 px and
 * re-encode as JPEG. The result is small, so the original size does not matter, and the server
 * always receives a plain JPEG whatever the phone camera produced (HEIC, huge JPEG, rotated).
 * Geometry helpers are pure and unit-tested in tests/avatar-image.test.js. */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.AvatarImage = Object.freeze(api);
}(typeof window !== 'undefined' ? window : globalThis, function (root) {
    'use strict';

    const DEFAULT_MAX_SIDE = 512;
    const DEFAULT_QUALITY = 0.85;
    // Sane ceiling for the re-encoded blob: a 512 px JPEG is normally 30-120 KB.
    const MAX_RESULT_BYTES = 1024 * 1024;
    const QUALITY_STEPS = [0.85, 0.7, 0.55];

    const MESSAGES = Object.freeze({
        notImage: 'Це не схоже на зображення. Виберіть фото у форматі JPG, PNG, WebP або GIF.',
        undecodable: 'Браузер не зміг прочитати це фото (можливо, формат HEIC/HEIF). Виберіть інше фото або зробіть новий знімок.',
        tooLargeResult: 'Фото не вдалося достатньо стиснути. Виберіть інше фото.',
        encodeFailed: 'Не вдалося підготувати фото до завантаження. Спробуйте інше фото.'
    });

    function prepareError(code) {
        const error = new Error(MESSAGES[code] || MESSAGES.encodeFailed);
        error.code = code;
        error.userMessage = error.message;
        return error;
    }

    // Centred square source rectangle and the (never upscaled) output side.
    function computeSquareCrop(width, height, maxSide = DEFAULT_MAX_SIDE) {
        const w = Math.floor(Number(width));
        const h = Math.floor(Number(height));
        if (!(w > 0) || !(h > 0)) return null;
        const side = Math.min(w, h);
        return {
            sx: Math.floor((w - side) / 2),
            sy: Math.floor((h - side) / 2),
            side,
            outSide: Math.max(1, Math.min(side, Math.floor(maxSide)))
        };
    }

    function looksLikeImage(file) {
        const type = String(file?.type || '').toLowerCase();
        if (type.startsWith('image/')) return true;
        // iOS and some browsers send an empty MIME type; trust the name then.
        return !type && /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(String(file?.name || ''));
    }

    async function decode(file) {
        if (typeof root.createImageBitmap === 'function') {
            try {
                const bitmap = await root.createImageBitmap(file, { imageOrientation: 'from-image' });
                return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close?.() };
            } catch (error) { /* fall through to <img>, which also honours EXIF orientation */ }
        }
        const url = root.URL.createObjectURL(file);
        try {
            const image = new root.Image();
            image.decoding = 'async';
            image.src = url;
            await image.decode();
            return { source: image, width: image.naturalWidth, height: image.naturalHeight, release: () => root.URL.revokeObjectURL(url) };
        } catch (error) {
            root.URL.revokeObjectURL(url);
            throw prepareError('undecodable');
        }
    }

    function canvasToBlob(canvas, quality) {
        return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    }

    async function prepare(file, options = {}) {
        if (!file || !looksLikeImage(file)) throw prepareError('notImage');
        const decoded = await decode(file);
        try {
            const crop = computeSquareCrop(decoded.width, decoded.height, options.maxSide || DEFAULT_MAX_SIDE);
            if (!crop) throw prepareError('undecodable');
            const canvas = root.document.createElement('canvas');
            canvas.width = crop.outSide;
            canvas.height = crop.outSide;
            const context = canvas.getContext('2d');
            // JPEG has no alpha: transparent PNG/WebP areas become white instead of black.
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, crop.outSide, crop.outSide);
            context.imageSmoothingQuality = 'high';
            context.drawImage(decoded.source, crop.sx, crop.sy, crop.side, crop.side, 0, 0, crop.outSide, crop.outSide);
            const maxBytes = options.maxBytes || MAX_RESULT_BYTES;
            for (const step of QUALITY_STEPS) {
                const quality = Math.min(step, options.quality || DEFAULT_QUALITY);
                const blob = await canvasToBlob(canvas, quality);
                if (!blob) throw prepareError('encodeFailed');
                if (blob.size <= maxBytes) return { blob, width: crop.outSide, height: crop.outSide, quality };
            }
            throw prepareError('tooLargeResult');
        } finally {
            decoded.release();
        }
    }

    return { prepare, computeSquareCrop, looksLikeImage, MESSAGES, MAX_RESULT_BYTES };
}));
