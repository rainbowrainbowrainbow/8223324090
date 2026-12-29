(function () {
    'use strict';

    var _state = {
        chatAi: null,
        guardian: null,
        integrations: null,
        modelOptions: null,
        defaultModels: null,
        providerDiagnostics: null,
        canManageSettings: false,
        loaded: false
    };

    var FALLBACK_MODEL_OPTIONS = {
        auto: [{ value: '', label: 'Автоматично' }],
        openrouter: [
            { value: 'openai/gpt-5.4-mini', label: 'OpenAI GPT-5.4 mini' },
            { value: 'openai/gpt-5.5', label: 'OpenAI GPT-5.5' },
            { value: 'openai/gpt-5.4-nano', label: 'OpenAI GPT-5.4 nano' },
            { value: 'anthropic/claude-haiku-4.5', label: 'Claude Haiku 4.5' },
            { value: 'google/gemini-flash-1.5', label: 'Gemini Flash 1.5' }
        ]
    };

    function $(id) {
        return document.getElementById(id);
    }

    function _authToken() {
        return localStorage.getItem('pzp_token') || localStorage.getItem('authToken') || '';
    }

    function _headers() {
        // The shared headers carry the selected business as well.
        if (typeof window.getAuthHeaders === 'function') return window.getAuthHeaders();
        var token = _authToken();
        return Object.assign(
            { 'Content-Type': 'application/json' },
            token ? { Authorization: 'Bearer ' + token } : {}
        );
    }

    function _isAuthenticationError(err) {
        return err && err.status === 401;
    }

    function _isAuthorizationError(err) {
        return err && err.status === 403;
    }

    function _storedUser() {
        try {
            var raw = localStorage.getItem('pzp_current_user');
            return raw ? JSON.parse(raw) : null;
        } catch (e) {
            return null;
        }
    }

    function _canManageSettings() {
        var user = window.AppState?.currentUser || _storedUser();
        if (user && typeof window.resolveCapability === 'function') {
            return window.resolveCapability(user, 'manage_settings', { type: 'action' }).allowed === true;
        }
        return _state.canManageSettings === true ? true : null;
    }

    function _setControlsDisabled(disabled) {
        document.querySelectorAll('.chat-settings-grid input, .chat-settings-grid select, .chat-settings-grid button')
            .forEach(function (control) { control.disabled = disabled; });
    }

    function _showSettingsAccessDenied() {
        var message = 'Недостатньо прав для керування налаштуваннями чату';
        _state.canManageSettings = false;
        _setControlsDisabled(true);
        _setLoadFailedStatus(message);
        var alert = $('chatSettingsAlert');
        if (alert) {
            clearTimeout(alert._hideTimer);
            alert.hidden = false;
            alert.textContent = message;
            alert.className = 'chat-settings-alert chat-settings-alert--error';
        }
        _revealShell();
    }

    function _handleRequestAccessError(err) {
        if (_isAuthenticationError(err)) return true;
        if (_isAuthorizationError(err)) {
            _showSettingsAccessDenied();
            return true;
        }
        return false;
    }

    function _guardManageSettings() {
        if (_canManageSettings() !== true) {
            _showSettingsAccessDenied();
            return false;
        }
        // Until the saved values are on the page, the form holds defaults that must not overwrite them.
        if (!_state.loaded) {
            _notify('Налаштування ще не завантажені, зберігати нічого', 'warning');
            return false;
        }
        return true;
    }

    function _handleAuthRequired() {
        if (typeof handleAuthError === 'function') {
            handleAuthError({ status: 401 });
            return;
        }
        window.location.href = '/';
    }

    async function _request(method, path, body) {
        var resp = await fetch(path, {
            method: method,
            headers: _headers(),
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        var data = null;
        try { data = await resp.json(); } catch (e) { data = {}; }
        if (!resp.ok) {
            var err = new Error(data.error || data.message || 'Request failed');
            err.status = resp.status;
            err.data = data;
            if (resp.status === 401 && typeof handleAuthError === 'function') {
                handleAuthError(resp);
            }
            throw err;
        }
        return data;
    }

    function _notify(message, type) {
        var alert = $('chatSettingsAlert');
        if (alert) {
            alert.hidden = false;
            alert.textContent = message;
            alert.className = 'chat-settings-alert chat-settings-alert--' + (type || 'info');
            clearTimeout(alert._hideTimer);
            alert._hideTimer = setTimeout(function () { alert.hidden = true; }, 4500);
        }
        if (typeof showNotification === 'function') showNotification(message, type || 'info');
    }

    /** Unlike _notify, stays on the page until the next attempt: the form is locked and needs a way out. */
    function _showLoadFailed() {
        var alert = $('chatSettingsAlert');
        if (!alert) return;
        clearTimeout(alert._hideTimer);
        alert.hidden = false;
        alert.className = 'chat-settings-alert chat-settings-alert--error';
        alert.setAttribute('role', 'alert');
        alert.textContent = 'Не вдалося завантажити налаштування чату. Змінювати їх поки не можна. ';
        var retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'chat-settings-secondary';
        retry.id = 'chatSettingsRetryBtn';
        retry.textContent = 'Спробувати знову';
        retry.addEventListener('click', function () {
            retry.disabled = true;
            _load();
        });
        alert.appendChild(retry);
    }

    function _setStatus(el, config) {
        if (!el || !config) return;
        var label = 'Невідомо';
        var tone = 'neutral';
        if (config.status === 'ok') {
            label = (config.provider || 'Сервіс') + ' · ' + (config.model || 'типова модель');
            tone = 'ok';
        } else if (config.status === 'disabled') {
            label = 'Вимкнено';
            tone = 'muted';
        } else if (config.status === 'missing_key') {
            label = 'Немає shared key';
            tone = 'warning';
        } else if (config.status === 'error') {
            label = config.message || 'Помилка';
            tone = 'warning';
        }
        el.textContent = label;
        el.dataset.tone = tone;
    }

    function _setLoadFailedStatus(message) {
        var config = { status: 'error', message: message || 'Помилка завантаження' };
        _setStatus($('chatAiStatus'), config);
        _setStatus($('guardianAiStatus'), config);
    }

    function _fillCheckbox(id, value) {
        var el = $(id);
        if (el) el.checked = value !== false;
    }

    function _fillValue(id, value) {
        var el = $(id);
        if (el) el.value = value || '';
    }

    function _providerFor(id, fallback) {
        var value = $(id)?.value || fallback || 'openrouter';
        if (value === 'openai' || value === 'anthropic') return 'openrouter';
        return value || 'openrouter';
    }

    function _modelOptions(provider) {
        var options = _state.modelOptions || FALLBACK_MODEL_OPTIONS;
        return options[provider] || options.auto || FALLBACK_MODEL_OPTIONS.auto;
    }

    function _defaultModel(provider) {
        var defaults = _state.defaultModels || {};
        if (provider === 'auto') return '';
        return defaults[provider] || (_modelOptions(provider).find(function (item) { return item.value; }) || {}).value || '';
    }

    function _fillModelSelect(id, provider, value) {
        var el = $(id);
        if (!el) return;
        var normalizedProvider = provider || 'openrouter';
        if (normalizedProvider === 'openai' || normalizedProvider === 'anthropic') normalizedProvider = 'openrouter';
        var options = _modelOptions(normalizedProvider);
        var selected = value || _defaultModel(normalizedProvider);
        el.innerHTML = options.map(function (item) {
            var optionValue = item.value || '';
            var label = item.label || optionValue || 'Автоматично';
            var desc = item.description ? ' title="' + _escapeAttr(item.description) + '"' : '';
            return '<option value="' + _escapeAttr(optionValue) + '"' + desc + '>' + _escapeHtml(label) + '</option>';
        }).join('');
        if (!options.some(function (item) { return (item.value || '') === selected; })) selected = _defaultModel(normalizedProvider);
        el.value = selected || '';
    }

    function _syncModelSelect(providerId, modelId, preferredModel) {
        _fillModelSelect(modelId, _providerFor(providerId), preferredModel);
    }

    function _escapeHtml(value) {
        return String(value || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function _escapeAttr(value) {
        return _escapeHtml(value).replace(/'/g, '&#39;');
    }

    function _surfaceLabel(id) {
        var labels = {
            crm_assistant_rail: 'Помічник CRM',
            chat_ai: 'Помічник у чаті',
            guardian_ai: 'Модерація чату',
            chat_translate: 'Переклад у чаті',
            agent_tracker_summary: 'Підсумки задач',
            catalog_trend_analysis: 'Аналіз каталогу',
            program_icon_prompt: 'Опис іконок програм',
            program_icon_image: 'Іконки програм',
            sound_tts: 'Озвучення',
            sound_music: 'Музика',
            warehouse_photo_intake: 'Фото на складі',
            omni_lead_assistant: 'Помічник для заявок'
        };
        return labels[id] || id || 'Функція';
    }

    function _statusLabel(status) {
        var labels = {
            ok: 'Готово',
            ready: 'Готово',
            disabled: 'Вимкнено',
            missing_key: 'Немає ключа',
            missing_callback: 'Немає зворотного виклику',
            legacy_direct_exception: 'Пряме підключення'
        };
        return labels[status] || status || 'Невідомо';
    }

    function _statusTone(status) {
        if (status === 'ok' || status === 'ready') return 'ok';
        if (status === 'disabled') return 'muted';
        if (status === 'legacy_direct_exception') return 'warning';
        if (String(status || '').indexOf('missing') !== -1) return 'warning';
        return 'neutral';
    }

    function _renderProviderDiagnostics(diagnostics) {
        var el = $('aiProviderDiagnostics');
        if (!el) return;
        var surfaces = Array.isArray(diagnostics?.surfaces) ? diagnostics.surfaces : [];
        if (!surfaces.length) {
            el.innerHTML = '<div class="ai-provider-empty">Дані про підключення ще не завантажені.</div>';
            return;
        }
        var policy = diagnostics.policy || {};
        var policyHtml = '<div class="ai-provider-policy">'
            + '<strong>Маршрути</strong>'
            + (policy.sharedTextRails ? '<span>Текст: ' + _escapeHtml(policy.sharedTextRails) + '</span>' : '')
            + (policy.mediaGeneration ? '<span>Медіа: ' + _escapeHtml(policy.mediaGeneration) + '</span>' : '')
            + (policy.crmAssistantRail ? '<span>Помічник: ' + _escapeHtml(policy.crmAssistantRail) + '</span>' : '')
            + '</div>';
        var cards = surfaces.map(function (surface) {
            var tone = _statusTone(surface.status);
            var details = [
                surface.provider ? 'Сервіс: ' + surface.provider : '',
                surface.model ? 'Модель: ' + surface.model : '',
                surface.keyEnv ? 'Ключ: ' + surface.keyEnv : '',
                surface.migration ? 'Далі: ' + surface.migration : ''
            ].filter(Boolean);
            return '<div class="ai-provider-card" data-tone="' + _escapeAttr(tone) + '">'
                + '<div class="ai-provider-card-head">'
                + '<strong>' + _escapeHtml(_surfaceLabel(surface.id)) + '</strong>'
                + '<span class="ai-provider-status" data-tone="' + _escapeAttr(tone) + '">' + _escapeHtml(_statusLabel(surface.status)) + '</span>'
                + '</div>'
                + '<div class="ai-provider-meta">' + details.map(function (item) {
                    return '<span>' + _escapeHtml(item) + '</span>';
                }).join('') + '</div>'
                + '</div>';
        }).join('');
        el.innerHTML = policyHtml + cards;
    }

    function _render(data) {
        _state.chatAi = data.chatAi || {};
        _state.guardian = data.guardian || {};
        _state.integrations = data.integrations || {};
        _state.modelOptions = data.modelOptions || FALLBACK_MODEL_OPTIONS;
        _state.defaultModels = data.defaultModels || {};
        _state.providerDiagnostics = data.providerDiagnostics || null;

        _fillCheckbox('chatAiEnabled', _state.chatAi.enabled);
        _fillValue('chatAiProvider', _state.chatAi.requestedProvider || _state.chatAi.provider || 'auto');
        _fillModelSelect('chatAiModel', _providerFor('chatAiProvider'), _state.chatAi.model || '');
        if ($('chatAiKeySource')) $('chatAiKeySource').textContent = _state.chatAi.keySource || data.keySource || 'crm_ai_default';
        _setStatus($('chatAiStatus'), _state.chatAi);

        _fillCheckbox('chatIntegrationChannels', _state.integrations.channels);
        _fillCheckbox('chatIntegrationSummary', _state.integrations.summary);
        _fillCheckbox('chatIntegrationGuardian', _state.integrations.guardian);
        _fillCheckbox('chatIntegrationNotifications', _state.integrations.notifications);

        _fillCheckbox('guardianEnabled', _state.guardian.enabled);
        _fillCheckbox('guardianDigestEnabled', _state.guardian.digestEnabled);
        _fillCheckbox('guardianSecurityLogEnabled', _state.guardian.securityLogEnabled);
        _fillCheckbox('guardianAnalyticsEnabled', _state.guardian.analyticsEnabled);
        _fillValue('guardianProvider', _state.guardian.provider || 'auto');
        _fillModelSelect('guardianModel', _providerFor('guardianProvider'), _state.guardian.model || _state.guardian.ai?.model || '');
        _setStatus($('guardianAiStatus'), _state.guardian.ai || {});
        _renderProviderDiagnostics(_state.providerDiagnostics);
    }

    async function _load() {
        if (!_authToken()) {
            _handleAuthRequired();
            return;
        }
        if (_canManageSettings() === false) {
            _showSettingsAccessDenied();
            return;
        }
        _state.loaded = false;
        _setControlsDisabled(true);
        try {
            var data = await _request('GET', '/api/settings/chat');
            _state.canManageSettings = true;
            _render(data);
            _state.loaded = true;
            _setControlsDisabled(false);
            if ($('chatSettingsRetryBtn')) $('chatSettingsAlert').hidden = true;
            _revealShell();
            await _loadMentionLadder();
        } catch (err) {
            if (_handleRequestAccessError(err)) return;
            console.error('[ChatSettings] load failed', err);
            _setLoadFailedStatus('Не завантажено');
            _revealShell();
            _showLoadFailed();
        }
    }

    async function _saveChatAi() {
        if (!_guardManageSettings()) return;
        try {
            var data = await _request('PUT', '/api/settings/chat/ai', {
                enabled: $('chatAiEnabled')?.checked !== false,
                provider: $('chatAiProvider')?.value || 'auto',
                model: $('chatAiModel')?.value || ''
            });
            _state.chatAi = data;
            _setStatus($('chatAiStatus'), data);
            _notify('Налаштування помічника збережено', 'success');
        } catch (err) {
            if (_handleRequestAccessError(err)) return;
            console.error('[ChatSettings] save AI failed', err);
            _notify('Не вдалося зберегти налаштування помічника', 'error');
        }
    }

    async function _testChatAi() {
        if (!_guardManageSettings()) return;
        var btn = $('chatAiTestBtn');
        if (btn) btn.disabled = true;
        try {
            var result = await _request('POST', '/api/settings/chat/ai/test', { live: true });
            _setStatus($('chatAiStatus'), result);
            _notify(result.message || 'Підключення працює', 'success');
        } catch (err) {
            if (_handleRequestAccessError(err)) return;
            var result = err.data || {};
            _setStatus($('chatAiStatus'), result);
            _notify(result.message || 'Підключення не пройшло перевірку', 'warning');
        } finally {
            if (btn) btn.disabled = _canManageSettings() !== true;
        }
    }

    async function _saveIntegrations() {
        if (!_guardManageSettings()) return;
        try {
            _state.integrations = await _request('PUT', '/api/settings/chat/integrations', {
                channels: $('chatIntegrationChannels')?.checked !== false,
                summary: $('chatIntegrationSummary')?.checked !== false,
                guardian: $('chatIntegrationGuardian')?.checked !== false,
                notifications: $('chatIntegrationNotifications')?.checked !== false
            });
            _notify('Функції чату збережено', 'success');
        } catch (err) {
            if (_handleRequestAccessError(err)) return;
            console.error('[ChatSettings] save integrations failed', err);
            _notify('Не вдалося зберегти функції чату', 'error');
        }
    }

    function _fillMinutes(id, minutes) {
        var el = $(id);
        if (!el) return;
        var value = String(minutes);
        // A value saved by another version of the page is shown as it is, not replaced by the first option.
        if (!Array.from(el.options).some(function (option) { return option.value === value; })) {
            el.add(new Option('Через ' + value + ' хв', value));
        }
        el.value = value;
    }

    async function _loadMentionLadder() {
        // Defaults must not look like the saved values, so saving waits until they are loaded.
        var btn = $('chatMentionSaveBtn');
        if (btn) btn.disabled = true;
        try {
            var ladder = await _request('GET', '/api/settings/chat-mention-ladder');
            _fillMinutes('chatMentionRepeat', ladder.repeatMinutes);
            _fillMinutes('chatMentionTelegram', ladder.telegramMinutes);
            if (btn) btn.disabled = false;
        } catch (err) {
            if (_handleRequestAccessError(err)) return;
            console.error('[ChatSettings] mention ladder load failed', err);
            _notify('Не вдалося завантажити налаштування згадок. Оновіть сторінку.', 'error');
        }
    }

    async function _saveMentionLadder() {
        if (!_guardManageSettings()) return;
        try {
            await _request('PUT', '/api/settings/chat-mention-ladder', {
                repeatMinutes: Number($('chatMentionRepeat').value),
                telegramMinutes: Number($('chatMentionTelegram').value)
            });
            _notify('Налаштування згадок збережено', 'success');
        } catch (err) {
            if (_handleRequestAccessError(err)) return;
            console.error('[ChatSettings] save mention ladder failed', err);
            _notify('Не вдалося зберегти налаштування згадок', 'error');
        }
    }

    async function _saveGuardian() {
        if (!_guardManageSettings()) return;
        try {
            var data = await _request('PUT', '/api/settings/chat/guardian', {
                enabled: $('guardianEnabled')?.checked !== false,
                digestEnabled: $('guardianDigestEnabled')?.checked !== false,
                securityLogEnabled: $('guardianSecurityLogEnabled')?.checked !== false,
                analyticsEnabled: $('guardianAnalyticsEnabled')?.checked !== false,
                provider: $('guardianProvider')?.value || 'auto',
                model: $('guardianModel')?.value || ''
            });
            _state.guardian = data;
            _setStatus($('guardianAiStatus'), data.ai || {});
            _notify('Налаштування модерації збережено', 'success');
        } catch (err) {
            if (_handleRequestAccessError(err)) return;
            console.error('[ChatSettings] save Guardian failed', err);
            _notify('Не вдалося зберегти налаштування модерації', 'error');
        }
    }

    async function _refreshProviderDiagnostics() {
        if (!_guardManageSettings()) return;
        var btn = $('aiProviderRefreshBtn');
        if (btn) btn.disabled = true;
        try {
            _state.providerDiagnostics = await _request('GET', '/api/settings/ai/providers');
            _renderProviderDiagnostics(_state.providerDiagnostics);
            _notify('Стан підключень оновлено', 'success');
        } catch (err) {
            if (_handleRequestAccessError(err)) return;
            console.error('[ChatSettings] provider diagnostics failed', err);
            _notify('Не вдалося оновити стан підключень', 'error');
        } finally {
            if (btn) btn.disabled = _canManageSettings() !== true;
        }
    }

    function _bind() {
        $('chatAiSaveBtn')?.addEventListener('click', _saveChatAi);
        $('chatAiTestBtn')?.addEventListener('click', _testChatAi);
        $('chatIntegrationsSaveBtn')?.addEventListener('click', _saveIntegrations);
        $('chatMentionSaveBtn')?.addEventListener('click', _saveMentionLadder);
        $('guardianSaveBtn')?.addEventListener('click', _saveGuardian);
        $('aiProviderRefreshBtn')?.addEventListener('click', _refreshProviderDiagnostics);
        $('chatAiProvider')?.addEventListener('change', function () {
            _syncModelSelect('chatAiProvider', 'chatAiModel');
        });
        $('guardianProvider')?.addEventListener('change', function () {
            _syncModelSelect('guardianProvider', 'guardianModel');
        });
    }

    function _revealShell() {
        if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
        else if (typeof Sidebar !== 'undefined' && Sidebar.markShellReady) Sidebar.markShellReady();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () {
            _bind();
            _load();
        });
    } else {
        _bind();
        _load();
    }
})();
