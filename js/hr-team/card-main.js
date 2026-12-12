/**
 * js/hr-team/card-main.js — Staff card, «Профіль» tab: one photo control (preview, file
 * drop zone, upload button that appears once a file is chosen, «Прибрати фото»).
 *
 * Classic script extracted from js/hr-page.js (TEAM-036). It shares the
 * global scope with js/hr-page.js and the other js/hr-team/*.js files and must be
 * loaded after js/hr-page.js in the order listed in hr.html.
 */

function updateStaffPhotoPreview(urlOverride) {
    const preview = document.getElementById('editPhotoPreview');
    if (!preview) return;
    const rawUrl = urlOverride !== undefined
        ? urlOverride
        : document.getElementById('editPhotoUrl')?.value;
    const photoUrl = String(rawUrl || '').trim();
    const name = document.getElementById('editStaffHeaderName')?.textContent;
    const initials = renderPersonAvatar(null, name);
    preview.replaceChildren();
    preview.classList.toggle('has-photo', Boolean(photoUrl));
    syncStaffPhotoClearButton();
    if (!photoUrl) {
        preview.innerHTML = initials;
        return;
    }
    const img = document.createElement('img');
    img.src = photoUrl;
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.addEventListener('error', () => {
        if (img.parentNode !== preview) return;
        preview.classList.remove('has-photo');
        preview.replaceChildren();
        preview.innerHTML = initials;
    }, { once: true });
    preview.appendChild(img);
}

function syncStaffPhotoFileStatus() {
    const status = document.getElementById('editStaffPhotoStatus');
    const hasFile = Boolean(document.getElementById('editStaffPhotoFile')?.files?.length);
    if (status) status.textContent = hasFile ? 'Фото вибрано. Натисніть «Завантажити фото».' : '';
    const upload = document.getElementById('editStaffPhotoUpload');
    if (upload && upload.dataset.staffActionPending !== 'true') upload.hidden = !hasFile;
}

function syncStaffPhotoClearButton() {
    const clear = document.getElementById('editPhotoClear');
    if (clear) clear.hidden = !String(document.getElementById('editPhotoUrl')?.value || '').trim();
}

async function uploadStaffProfilePhoto(button) {
    const input = document.getElementById('editStaffPhotoFile');
    const status = document.getElementById('editStaffPhotoStatus');
    const url = document.getElementById('editPhotoUrl');
    const file = input?.files?.[0];
    const staffId = activeEditStaffId();
    const isCurrent = staffProfileSaveIsCurrent(staffId);
    if (!status || !staffId || !isCurrent()) return { success: false };
    if (!file) {
        status.textContent = 'Виберіть фото.';
        return { success: false };
    }
    return runStaffProfileAction(button, { isCurrent, loadingLabel: 'Завантаження…', successLabel: 'Завантажено' }, async () => {
        const previousUrl = url?.value;
        const payload = new FormData();
        status.textContent = 'Готуємо фото…';
        // Phone photos are decoded (EXIF orientation applied) and re-encoded as a small JPEG, so the
        // original size and format (HEIC, huge JPEG) do not matter. If the browser cannot decode the
        // file, the original goes to the server (up to 5 MB), which reports the real reason.
        let prepared = null;
        try {
            prepared = await window.AvatarImage?.prepare(file, { maxSide: 1024 });
        } catch (error) {
            if (file.size > 5 * 1024 * 1024) {
                status.textContent = error?.userMessage || 'Не вдалося прочитати це фото. Виберіть інше.';
                return { success: false };
            }
        }
        if (prepared?.blob) payload.append('photo', prepared.blob, 'staff-photo.jpg');
        else payload.append('photo', file);
        status.textContent = 'Завантажуємо фото…';
        // Photo uploads join the same write queue as other profile saves and get
        // the same conflict dialog on 409 (TEAM-002). The queue stores the new
        // revision and patches the list card (TEAM-005).
        const result = await performStaffProfileWrite(staffId, payload, { isCurrent, keys: ['photo_url'], label: 'Фото' });
        if (!isCurrent()) return { success: false, stale: true };
        if (result?.cancelled) {
            status.textContent = '';
            return result;
        }
        if (!result?.success || !result.data?.photo_url) {
            status.textContent = result?.error || 'Не вдалося завантажити фото. Спробуйте ще раз.';
            if (result?.field) setStaffProfileFieldError(result.field, result.error);
            return { success: false };
        }
        if (url && url.value === previousUrl) {
            url.value = result.data.photo_url;
            updateStaffPhotoPreview();
            markStaffProfileScopeFieldsClean('main', captureStaffProfileScopeFields('main', ['editPhotoUrl']));
        }
        if (input.files?.[0] === file) {
            input.value = '';
            input.dispatchEvent(new Event('change', { bubbles: true }));
            markStaffProfileScopesClean(['photoUpload']);
            syncStaffPhotoFileStatus();
            status.textContent = `Фото збережено о ${formatStaffProfileSavedTime()}.`;
        } else syncStaffPhotoFileStatus();
        return result;
    });
}

// TEAM-007: clearing the photo is an ordinary form change. Nothing is persisted
// until «Зберегти зміни»; the hint under the photo says so.
function clearStaffPhotoUrl() {
    const input = document.getElementById('editPhotoUrl');
    if (input) {
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    document.getElementById('editStaffPhotoFile')?.focus();
    updateStaffPhotoPreview('');
    updateStaffProfileDirtyIndicators();
}
