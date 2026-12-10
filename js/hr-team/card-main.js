/**
 * js/hr-team/card-main.js — Staff profile card, "Основне" tab: profile photo preview and upload.
 *
 * Classic script extracted verbatim from js/hr-page.js (TEAM-036). It shares the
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
    if (status) status.textContent = document.getElementById('editStaffPhotoFile')?.files?.length
        ? 'Фото вибрано. Натисніть «Завантажити фото».' : '';
}

async function uploadStaffProfilePhoto(button) {
    const input = document.getElementById('editStaffPhotoFile');
    const status = document.getElementById('editStaffPhotoStatus');
    const url = document.getElementById('editPhotoUrl');
    const file = input?.files?.[0];
    const staffId = activeEditStaffId();
    const isCurrent = staffProfileSaveIsCurrent(staffId);
    if (!status || !staffId || !isCurrent()) return { success: false };
    if (!file || file.size > 5 * 1024 * 1024) {
        status.textContent = 'Виберіть фото до 5 МБ.';
        return { success: false };
    }
    return runStaffProfileAction(button, { isCurrent, loadingLabel: 'Завантаження…', successLabel: 'Завантажено' }, async () => {
        const previousUrl = url?.value;
        const payload = new FormData();
        payload.append('photo', file);
        let result;
        try {
            result = await hrFetch(`/staff/${staffId}`, {
                method: 'PUT',
                headers: staffProfileRevision == null ? {} : { 'X-Staff-Profile-Revision': String(staffProfileRevision) },
                body: payload
            });
        } catch {
            result = { success: false };
        }
        if (!isCurrent()) return { success: false, stale: true };
        if (!result?.success || !result.data?.photo_url) {
            status.textContent = result?.error || 'Не вдалося завантажити фото. Спробуйте ще раз.';
            return { success: false };
        }
        staffProfileRevision = result.data.profile_revision ?? staffProfileRevision;
        mergeFreshStaffProfile(result.data);
        filterAndRenderTeam();
        if (url && url.value === previousUrl) {
            url.value = result.data.photo_url;
            updateStaffPhotoPreview();
            markStaffProfileScopeFieldsClean('main', captureStaffProfileScopeFields('main', ['editPhotoUrl']));
        }
        if (input.files?.[0] === file) {
            input.value = '';
            markStaffProfileScopesClean(['photoUpload']);
            status.textContent = 'Фото профілю збережено.';
        } else syncStaffPhotoFileStatus();
        return result;
    });
}

function clearStaffPhotoUrl() {
    const input = document.getElementById('editPhotoUrl');
    if (input) {
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
    }
    updateStaffPhotoPreview('');
    const button = decorateStaffProfileActionButton(document.querySelector('#staffEditModal .hr-staff-photo-actions .btn-secondary'));
    if (button) {
        setStaffProfileActionState(button, 'success', 'Очищено');
        scheduleStaffProfileActionReset(button);
    }
}
