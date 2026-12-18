/**
 * staff-schedule-shell.js - shared DOM shell for the staff schedule workspace.
 *
 * Used by /staff as the standalone page and by HR Pulse -> Schedule as an
 * in-page schedule surface. It intentionally owns markup only; data loading
 * and interactions stay in js/staff-page.js.
 */
(function () {
    function scheduleWorkspaceTemplate(options = {}) {
        const includePulseNav = options.includePulseNav !== false;
        const nav = includePulseNav
            ? `
            <nav class="staff-pulse-nav" aria-label="Навігація пульсу компанії">
                <div class="staff-pulse-nav-items" id="staffPulseNavItems" data-pulse-switcher="staff"></div>
            </nav>`
            : '';

        return `
            ${includePulseNav ? `<section id="staffTeamSchedule" aria-label="Графік команди">` : ''}
            ${nav}
            <h2 class="staff-schedule-table-caption">Графік роботи</h2>

            <div class="workspace-command-bar staff-schedule-command-bar" aria-label="Керування періодом і діями графіка">
                <a class="staff-schedule-skip-link" href="#scheduleWrapper" data-schedule-skip-link>Перейти до таблиці</a>
                <div class="schedule-controls">
                    <div class="schedule-toolbar-row">
                        <div class="week-nav">
                            <button type="button" id="prevWeekBtn" title="Попередній період" aria-label="Показати попередній період">‹</button>
                            <button type="button" id="weekLabel" class="week-label" aria-haspopup="dialog" aria-expanded="false" aria-controls="schedulePeriodPopover" title="Обрати період"></button>
                            <button type="button" id="nextWeekBtn" title="Наступний період" aria-label="Показати наступний період">›</button>
                            <button type="button" id="todayWeekBtn" class="schedule-toolbar-today" title="Вчора, сьогодні і найближчі дні">До сьогодні</button>
                        </div>
                        <div id="scheduleDisplayMode" class="schedule-layout-switch" role="group" aria-label="Вигляд графіка">
                            <button type="button" data-layout="day" aria-pressed="false" title="Зміни за один день списком"><span class="schedule-layout-icon" aria-hidden="true">☰</span><span class="schedule-toolbar-label">Список</span></button>
                            <button type="button" data-layout="week" aria-pressed="true" title="Таблиця за весь період"><span class="schedule-layout-icon" aria-hidden="true">▦</span><span class="schedule-toolbar-label">Таблиця</span></button>
                        </div>
                        <button type="button" id="scheduleSearchToggle" class="schedule-toolbar-button schedule-search-toggle" aria-label="Пошук працівника" aria-expanded="false"><span aria-hidden="true">🔍</span></button>
                        <div class="staff-schedule-search-row" role="search" aria-label="Пошук співробітників у графіку">
                            <input type="search" id="scheduleStaffSearch" class="staff-schedule-search" aria-label="Пошук співробітників у графіку" placeholder="Пошук працівника" autocomplete="off">
                        </div>
                        <button type="button" id="scheduleFiltersBtn" class="schedule-toolbar-button" aria-haspopup="dialog" aria-expanded="false" aria-controls="scheduleFiltersPanel" title="Фільтри"><span class="schedule-filters-icon" aria-hidden="true"></span><span class="schedule-filters-text">Фільтри</span><span id="scheduleFiltersCount" class="schedule-filters-count" hidden></span></button>
                        <button type="button" id="scheduleLegendBtn" class="schedule-toolbar-button schedule-legend-trigger" data-schedule-legend aria-haspopup="dialog" aria-label="Позначення в графіку" title="Позначення в графіку"><span class="schedule-legend-icon" aria-hidden="true">?</span><span class="schedule-toolbar-label">Позначення</span></button>
                        <button type="button" id="scheduleToggleAllGroupsBtn" class="schedule-toolbar-button schedule-groups-toggle-btn" data-schedule-groups-toggle title="Розгорнути / згорнути всі відділи" hidden><span class="schedule-groups-icon" aria-hidden="true">⇅</span><span class="schedule-toolbar-label">Розгорнути всі</span></button>
                        <div id="scheduleStaffFilterInfo" class="staff-schedule-filter-info" aria-live="polite"></div>
                        <button type="button" id="scheduleMyRowBtn" class="schedule-toolbar-button" aria-controls="scheduleWrapper" hidden disabled>Мій рядок</button>
                        <button type="button" id="scheduleAddFreelanceBtn" class="btn-page-primary schedule-add-freelance" aria-haspopup="dialog" aria-label="Додати зміну" hidden><span aria-hidden="true">+</span><span class="schedule-toolbar-label">Додати зміну</span></button>
                        <button type="button" id="scheduleBrushBtn" class="schedule-toolbar-button schedule-brush-toggle" aria-pressed="false" aria-label="Пензлик: заповнювати графік дотиком" title="Пензлик" hidden><span aria-hidden="true">✎</span></button>
                        <div class="schedule-more">
                            <button type="button" id="scheduleMoreBtn" class="schedule-toolbar-button" aria-haspopup="menu" aria-expanded="false" aria-controls="scheduleMoreMenu" aria-label="Ще дії графіка"><span class="schedule-toolbar-label">Ще</span><span class="schedule-more-icon" aria-hidden="true"></span></button>
                            <div id="scheduleMoreMenu" class="schedule-more-menu" role="menu" aria-label="Ще дії графіка" hidden>
                                <button type="button" role="menuitem" class="schedule-more-phone" data-schedule-more-proxy="todayWeekBtn">До сьогодні</button>
                                <button type="button" role="menuitem" class="schedule-more-phone" data-schedule-more-proxy="scheduleMyRowBtn" hidden>Мій рядок</button>
                                <button type="button" role="menuitem" class="schedule-more-compact" data-schedule-marker-toggle aria-pressed="false" hidden>Маркер змін</button>
                                <button type="button" role="menuitem" class="schedule-more-compact" data-schedule-more-proxy="scheduleLegendBtn">Позначення в графіку</button>
                                <button type="button" role="menuitem" class="schedule-more-compact" data-schedule-more-proxy="scheduleToggleAllGroupsBtn" hidden>Розгорнути / згорнути всі відділи</button>
                                <button type="button" role="menuitem" class="schedule-more-compact" data-schedule-more-proxy="logoutBtn">Вийти з CRM</button>
                                <button type="button" role="menuitem" id="copyWeekBtn" class="staff-schedule-action-button" disabled aria-disabled="true">Копіювати тиждень<small data-copy-week-hint></small></button>
                                <button type="button" role="menuitem" id="exportExcelBtn" class="staff-schedule-action-button" title="Експорт графіку в Excel" hidden disabled aria-disabled="true">Експорт у Excel<small>.xlsx</small></button>
                                <button type="button" role="menuitem" id="printBtn" class="staff-schedule-action-button" title="Друк Excel-таблиці графіку" disabled aria-disabled="true">Друк</button>
                                <button type="button" role="menuitem" id="scheduleOcrOpenBtn" class="staff-schedule-action-button" aria-haspopup="dialog" hidden>Розпізнати графік із фото<small>платно</small></button>
                                <button type="button" role="menuitem" id="scheduleSubstitutionJournalBtn" class="staff-schedule-action-button" aria-haspopup="dialog" hidden>Журнал підмін<small>за період графіка</small></button>
                                <button type="button" role="menuitem" id="scheduleAttendanceHelpBtn" class="staff-schedule-action-button" aria-haspopup="dialog">Як відмітити прихід і вихід</button>
                                <a id="staffFreelanceFinanceLink" class="staff-schedule-action-button" href="/finance?mode=operations&amp;tab=freelance" hidden>Фріланс-розрахунки<small>Фінанси ↗</small></a>
                                <div id="staffScheduleActions" class="schedule-more-section" data-schedule-more-section="view" role="none"></div>
                            </div>
                        </div>
                    </div>
                    <div id="schedulePeriodPopover" class="schedule-popover schedule-period-popover" role="dialog" aria-label="Вибір періоду графіка" hidden>
                        <p class="schedule-popover-title">Швидкий вибір</p>
                        <div class="staff-schedule-range-presets" role="group" aria-label="Швидкі періоди графіка">
                            <button type="button" class="staff-schedule-range-preset" data-schedule-range-preset="week" title="Вчора, сьогодні і найближчі дні" aria-label="Показати тиждень від учора">Тиждень</button>
                            <button type="button" class="staff-schedule-range-preset" data-schedule-range-preset="first-half" title="Показати 1–15 число місяця" aria-label="Показати 1–15 число місяця">1–15</button>
                            <button type="button" class="staff-schedule-range-preset" data-schedule-range-preset="second-half" title="Показати 16–31 число місяця" aria-label="Показати 16–31 число місяця">16–31</button>
                            <button type="button" class="staff-schedule-range-preset" data-schedule-range-preset="month" title="Показати весь місяць" aria-label="Показати весь місяць">Місяць</button>
                        </div>
                        <p class="schedule-popover-title">Свій період</p>
                        <div id="scheduleRangeFields" class="staff-schedule-range-row" aria-label="Вибір періоду графіка">
                            <label class="staff-schedule-date-field">
                                <span>Від</span>
                                <input type="date" id="scheduleDateFrom" class="staff-schedule-date-input">
                            </label>
                            <label class="staff-schedule-date-field">
                                <span>До</span>
                                <input type="date" id="scheduleDateTo" class="staff-schedule-date-input">
                            </label>
                        </div>
                        <div class="schedule-popover-actions">
                            <button type="button" class="btn-page-secondary" data-schedule-popover-close>Скасувати</button>
                            <button type="button" id="applyScheduleRangeBtn" class="btn-page-primary staff-schedule-range-apply">Показати</button>
                        </div>
                    </div>
                    <div id="scheduleFiltersPanel" class="schedule-popover schedule-filters-panel" role="dialog" aria-label="Фільтри графіка" hidden>
                        <label class="schedule-filter-field" for="scheduleWorkModeFilter">
                            <span>Формат виходу</span>
                            <select id="scheduleWorkModeFilter" class="staff-schedule-search">
                                <option value="all">Усі</option>
                                <option value="regular">За графіком</option>
                                <option value="freelance">Є фріланс</option>
                            </select>
                        </label>
                        <div class="schedule-filters-depts" data-schedule-filters-depts></div>
                        <div class="schedule-popover-actions">
                            <button type="button" id="scheduleFiltersResetBtn" class="btn-page-secondary">Скинути все</button>
                            <button type="button" class="btn-page-primary" data-schedule-popover-close>Готово</button>
                        </div>
                    </div>
                    <div class="schedule-marker-slot" data-schedule-marker-slot></div>
                    <div id="deptFilter" class="dept-filter" role="group" aria-label="Відділи: у чипі — скільки людей у відділі, включно з тими, для кого це друга професія"></div>
                </div>
            </div>

            <div id="scheduleMarkerSlot" class="schedule-marker-slot">
                <div id="scheduleMarkerBar" class="schedule-marker-bar" role="group" aria-labelledby="scheduleMarkerLabel" hidden>
                    <span id="scheduleMarkerLabel" class="schedule-marker-label">Маркер</span>
                    <button type="button" class="schedule-marker-hint" data-marker-hint aria-expanded="false" aria-label="Що означають маркери" title="Що означають маркери">?</button>
                    <div class="schedule-marker-tools">
                        <label class="schedule-marker-tool"><input type="radio" name="scheduleMarker" value="" checked><span title="Звичайний клік"><i class="schedule-marker-icon" aria-hidden="true">↖</i><b class="schedule-marker-text">Звичайний клік</b></span></label>
                        <label class="schedule-marker-tool" data-marker-kind="dayoff"><input type="radio" name="scheduleMarker" value="dayoff"><span title="Вихідний"><i class="schedule-marker-icon" aria-hidden="true">○</i><b class="schedule-marker-text">Вихідний</b></span></label>
                        <label class="schedule-marker-tool" data-marker-kind="working"><input type="radio" name="scheduleMarker" value="typical"><span title="Типова зміна"><i class="schedule-marker-icon" aria-hidden="true">▣</i><b class="schedule-marker-text">Типова зміна</b></span></label>
                        <label class="schedule-marker-tool" data-marker-kind="working"><input type="radio" name="scheduleMarker" value="custom"><span title="Свій час…"><i class="schedule-marker-icon" aria-hidden="true">◷</i><b class="schedule-marker-text">Свій час…</b></span></label>
                        <label class="schedule-marker-tool" data-marker-kind="vacation"><input type="radio" name="scheduleMarker" value="vacation"><span title="Відпустка"><i class="schedule-marker-icon" aria-hidden="true">☂</i><b class="schedule-marker-text">Відпустка</b></span></label>
                        <label class="schedule-marker-tool" data-marker-kind="sick"><input type="radio" name="scheduleMarker" value="sick"><span title="Лікарняний"><i class="schedule-marker-icon" aria-hidden="true">✚</i><b class="schedule-marker-text">Лікарняний</b></span></label>
                    </div>
                    <span class="schedule-marker-custom" data-marker-custom hidden>
                        <label>Початок <input type="text" inputmode="numeric" placeholder="гг:хх" autocomplete="off" spellcheck="false" data-plan-time data-marker-start></label>
                        <label>Завершення <input type="text" inputmode="numeric" placeholder="гг:хх" autocomplete="off" spellcheck="false" data-plan-time data-marker-end></label>
                    </span>
                    <label class="schedule-marker-overwrite" title="Перезаписувати зміни"><input type="checkbox" data-marker-overwrite><i class="schedule-marker-icon" aria-hidden="true">⟳</i><span class="schedule-marker-text">Перезаписувати зміни</span></label>
                </div>
                <div class="schedule-brush-strip" data-brush-strip role="group" aria-label="Пензлик: оберіть зміну й торкайтеся клітинок" hidden></div>
                <div class="schedule-marker-status" data-marker-status role="status" aria-live="polite" hidden>
                    <span data-marker-message></span>
                    <button type="button" class="btn-page-secondary" data-marker-unlock disabled aria-disabled="true" title="Запит на відкриття періоду з'явиться згодом" hidden>🔒 Відкрити період</button>
                    <button type="button" class="btn-page-secondary" data-marker-undo hidden>Скасувати</button>
                    <button type="button" class="btn-page-secondary" data-marker-exit>Готово</button>
                </div>
            </div>
            <dialog id="scheduleCopyWeekDialog" class="schedule-freelance-dialog schedule-copy-week-dialog" aria-labelledby="scheduleCopyWeekTitle" aria-describedby="scheduleCopyWeekScope">
                <form method="dialog" class="schedule-copy-week-form">
                    <h2 id="scheduleCopyWeekTitle">Копіювати тиждень</h2>
                    <p id="scheduleCopyWeekScope" data-copy-week-scope></p>
                    <label for="scheduleCopyWeekSource">Звідки (7 днів)</label>
                    <select id="scheduleCopyWeekSource" name="source" data-copy-week-source></select>
                    <label for="scheduleCopyWeekTarget">Куди</label>
                    <select id="scheduleCopyWeekTarget" name="target" data-copy-week-target></select>
                    <p class="schedule-copy-week-summary" data-copy-week-summary role="status" aria-live="polite"></p>
                    <ul class="schedule-copy-week-notes">
                        <li>Разова ставка не копіюється. Для нової дати застосовуються чинні умови оплати.</li>
                        <li>Формат блоків зберігається. Фактичний час і виплати не копіюються.</li>
                        <li>У цільовому тижні не має бути записів. Якщо вони з’являться до підтвердження, копіювання буде зупинено.</li>
                    </ul>
                    <div class="schedule-freelance-dialog-actions">
                        <button type="button" class="btn-page-secondary" data-copy-week-cancel>Скасувати</button>
                        <button type="button" class="btn-page-primary" data-copy-week-confirm disabled>Копіювати</button>
                    </div>
                </form>
            </dialog>

            <section id="scheduleDataRegion" class="staff-schedule-data-region" data-schedule-state="idle" data-has-committed-range="false" aria-label="Дані графіка роботи" aria-busy="false">
                <div id="scheduleSummary" class="schedule-summary"></div>

                <div id="scheduleRangeState" class="staff-schedule-range-state" data-state="idle" role="status" aria-live="polite" aria-atomic="true" hidden>
                    <span class="staff-schedule-range-state-indicator" aria-hidden="true"></span>
                    <div class="staff-schedule-range-state-copy">
                        <strong id="scheduleRangeStateTitle"></strong>
                        <span id="scheduleRangeStateMessage"></span>
                    </div>
                    <button type="button" id="scheduleRangeRetryBtn" class="staff-schedule-range-retry" hidden>Повторити</button>
                </div>

                <div id="loadViewWrapper" class="schedule-wrapper" style="display:none">
                    <table class="schedule-table load-table">
                        <caption class="staff-schedule-table-caption">Навантаження співробітників за вибраний період</caption>
                        <thead id="loadViewHead"></thead>
                        <tbody id="loadViewBody"></tbody>
                    </table>
                </div>

                <div id="scheduleMonthDensity" class="staff-schedule-month-density" role="group" aria-label="Вигляд графіка за місяць" hidden>
                    <button type="button" data-schedule-month-density="compact" aria-pressed="true">Місяць компактно</button>
                    <button type="button" data-schedule-month-density="detailed" aria-pressed="false">Місяць детально</button>
                    <span class="staff-schedule-month-density-hint">Натисніть зміну для повних деталей</span>
                </div>
                <dialog id="scheduleTransferDialog" class="schedule-freelance-dialog" aria-labelledby="scheduleTransferTitle">
                    <h2 id="scheduleTransferTitle">Замінити працівника</h2>
                    <form class="schedule-transfer-form" aria-labelledby="scheduleTransferTitle">
                        <p data-transfer-context></p>
                        <label for="scheduleTransferBlock">Вихід</label>
                        <select name="segment" id="scheduleTransferBlock"></select>
                        <label class="schedule-transfer-partial"><input type="checkbox" name="partial"> Тільки частину</label>
                        <div class="schedule-shift-fields" data-transfer-times hidden>
                            <label>Початок<input name="start" type="text" inputmode="numeric" placeholder="гг:хх" autocomplete="off" spellcheck="false" data-plan-time required></label>
                            <label>Завершення<input name="end" type="text" inputmode="numeric" placeholder="гг:хх" autocomplete="off" spellcheck="false" data-plan-time required></label>
                            <label data-break-field hidden>Початок перерви<input name="breakStart" type="text" inputmode="numeric" placeholder="гг:хх" autocomplete="off" spellcheck="false" data-plan-time></label>
                        </div>
                        <label for="scheduleTransferWorker">Кого поставити</label>
                        <select name="worker" id="scheduleTransferWorker" required></select>
                        <p data-transfer-status role="status"></p>
                        <ul data-transfer-preview aria-label="Графік після передачі" aria-live="polite"></ul>
                        <details data-transfer-note><summary>Додати причину заміни</summary>
                            <label>Причина <input type="text" name="reason"></label>
                        </details>
                        <button type="button" class="btn-page-secondary" data-transfer-retry hidden>Оновити доступність</button>
                        <div class="schedule-freelance-dialog-actions">
                            <button type="button" class="btn-page-secondary" data-transfer-close>Скасувати</button>
                            <button type="submit" class="btn-page-primary">Зберегти заміну</button>
                        </div>
                    </form>
                </dialog>
                <dialog id="scheduleFreelanceStaffDialog" class="schedule-freelance-dialog" aria-labelledby="scheduleFreelanceStaffTitle">
                    <h2 id="scheduleFreelanceStaffTitle" tabindex="-1">Додати зміну</h2>
                    <p class="schedule-freelance-dialog-context" data-freelance-date-label></p>
                    <form aria-labelledby="scheduleFreelanceStaffTitle">
                        <div class="form-group" data-freelance-date-field hidden>
                            <label for="scheduleFreelanceDate">Дата виходу</label>
                            <input type="date" name="date" id="scheduleFreelanceDate" aria-describedby="scheduleFreelanceDateHint" required disabled>
                            <p id="scheduleFreelanceDateHint"></p>
                        </div>
                        <p class="schedule-quick-block" data-quick-block hidden></p>
                        <div class="schedule-quick-templates" data-quick-templates role="group" aria-label="Швидкий вибір — зберігає одним натиском" hidden></div>
                        <div class="schedule-shift-fields" data-quick-time-fields>
                            <input type="hidden" name="workMode" value="regular">
                            <label>Початок<input type="text" inputmode="numeric" placeholder="гг:хх" autocomplete="off" spellcheck="false" data-plan-time name="shiftStart" aria-describedby="scheduleQuickTimeHint" required></label>
                            <label>Завершення<input type="text" inputmode="numeric" placeholder="гг:хх" autocomplete="off" spellcheck="false" data-plan-time name="shiftEnd" aria-describedby="scheduleQuickTimeHint" required></label>
                        </div>
                        <p id="scheduleQuickTimeHint" class="schedule-time-hint">24-годинний формат. Наприклад, 09:00 або 18:30.</p>
                        <p class="schedule-night-hint" data-quick-night-hint aria-live="polite" hidden></p>
                        <div class="form-group" data-freelance-pay hidden>
                            <label for="scheduleFreelancePayMode">Оплата за вихід</label>
                            <select id="scheduleFreelancePayMode" name="freelancePayMode">
                                <option value="profession">За ставкою професії</option>
                                <option value="custom">Власна сума</option>
                            </select>
                            <div data-custom-pay hidden>
                                <label for="scheduleFreelanceAmount">Сума за весь вихід, грн</label>
                                <input id="scheduleFreelanceAmount" name="customFreelanceAmount" type="number" inputmode="numeric"
                                    min="1" max="2147483647" step="1" required disabled>
                            </div>
                        </div>
                        <div class="form-group">
                            <search>
                                <label for="scheduleFreelanceSearch">Пошук за іменем або професією</label>
                                <div class="sch-picker-field">
                                    <input type="search" name="candidateSearch" id="scheduleFreelanceSearch" aria-describedby="scheduleFreelanceStaffStatus" aria-controls="scheduleFreelanceStaff" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false">
                                    <button type="button" data-candidate-toggle aria-label="Список працівників" aria-expanded="false" aria-controls="scheduleFreelanceStaff" hidden>▾</button>
                                </div>
                            </search>
                        </div>
                        <div class="form-group">
                                <fieldset id="scheduleFreelanceStaff" class="sch-candidates" aria-describedby="scheduleFreelanceStaffStatus">
                                    <legend>Співробітник</legend>
                                    <div data-candidate-list></div>
                                </fieldset>
                            <p id="scheduleFreelanceStaffStatus" role="status"></p>
                        </div>
                        <fieldset class="form-group sch-status-group schedule-role-choice" data-shift-role hidden>
                            <legend>Роль на зміні</legend>
                            <div class="sch-status-switch" data-shift-role-pills></div>
                            <select id="scheduleShiftRole" name="profession" hidden aria-hidden="true" tabindex="-1"></select>
                        </fieldset>
                        <div class="form-group" data-quick-shift-note hidden>
                            <label for="scheduleQuickShiftNote">Примітка зміни</label>
                            <input type="text" id="scheduleQuickShiftNote" name="segmentNote">
                        </div>
                        <p class="schedule-profession-change" data-profession-change role="status" hidden></p>
                        <p data-existing-shifts role="status"></p>
                        <div class="schedule-quick-more">
                            <button type="button" data-add-another-shift class="btn-page-secondary" hidden>+ Ще зміна</button>
                            <button type="button" data-full-day-editor class="btn-page-secondary" hidden>Детальніше</button>
                        </div>
                        <p data-shift-error role="alert" tabindex="-1"></p>
                        <div class="schedule-combination-question" data-combination-question role="group" aria-labelledby="scheduleCombinationText" tabindex="-1" hidden>
                            <p id="scheduleCombinationText" data-combination-text></p>
                            <label data-combination-break hidden>Коли перерва<select></select></label>
                            <div class="schedule-combination-actions">
                                <button type="button" class="btn-page-primary" data-combination-yes>Так, оплатити обидві</button>
                                <button type="button" class="btn-page-secondary" data-combination-no>Ні, змінити години</button>
                            </div>
                        </div>
                        <div class="schedule-freelance-dialog-actions">
                            <button type="button" class="btn-page-secondary" onclick="this.closest('dialog').close()">Закрити</button>
                            <button type="submit" class="btn-page-primary">Зберегти зміну</button>
                        </div>
                    </form>
                </dialog>
                <dialog id="scheduleFreelanceCard" class="schedule-freelance-dialog" aria-labelledby="scheduleFreelanceCardTitle">
                    <div class="schedule-freelance-card-header">
                        <h2 id="scheduleFreelanceCardTitle">Фріланс-зміна</h2>
                        <button type="button" class="btn-page-secondary" data-card-close aria-label="Закрити" autofocus>×</button>
                    </div>
                    <div class="schedule-freelance-dialog-context schedule-shift-identity">
                        <p data-card-person></p>
                        <p data-card-period></p>
                    </div>
                    <p data-card-role></p>
                    <p class="schedule-freelance-card-note" data-card-note></p>
                    <p data-card-error role="alert" tabindex="-1"></p>
                    <button type="button" class="schedule-freelance-card-day" data-card-day>Відкрити план дня</button>
                    <div class="schedule-freelance-dialog-actions" data-card-actions>
                        <button type="button" class="btn-page-secondary sch-cancel-freelance" data-card-cancel>Скасувати зміну</button>
                        <button type="button" class="btn-page-primary" data-card-edit>Редагувати</button>
                    </div>
                    <div data-card-confirm hidden>
                        <p>Скасувати цю фріланс-зміну?</p>
                        <div class="schedule-freelance-dialog-actions">
                            <button type="button" class="btn-page-secondary" data-card-keep>Залишити зміну</button>
                            <button type="button" class="btn-page-secondary sch-cancel-freelance" data-card-submit aria-label="Підтвердити скасування">Підтвердити</button>
                        </div>
                    </div>
                </dialog>
                <div id="scheduleWrapper" class="schedule-wrapper" role="region" aria-label="Графік співробітників" tabindex="0">
                    <section id="scheduleDayList" aria-label="Зміни за день" hidden>
                        <h2 data-day-park></h2>
                        <div class="staff-schedule-day-strip" data-day-strip role="group" aria-label="День графіка"></div>
                        <div data-day-departments></div>
                    </section>
                    <table class="schedule-table">
                        <caption class="staff-schedule-table-caption">Графік роботи співробітників за вибраний період</caption>
                        <thead id="scheduleHead"></thead>
                        <tbody id="scheduleBody"></tbody>
                    </table>
                </div>

                <section class="schedule-secondary-diagnostics" aria-label="Schedule diagnostics">
                    <div id="scheduleAttendanceSummary" class="schedule-attendance-summary" aria-live="polite"></div>
                    <div id="scheduleHealthPanel" class="schedule-health-panel" aria-live="polite" hidden></div>
                    <div id="scheduleForecastPanel" class="schedule-forecast-panel" aria-live="polite" hidden></div>
                    <div id="managerAccountabilityPanel" class="manager-accountability-panel" aria-live="polite" hidden></div>
                </section>
            </section>
            <dialog id="scheduleAttendanceHelpDialog" class="schedule-legend-dialog" aria-labelledby="scheduleAttendanceHelpTitle">
                <div class="schedule-legend-head">
                    <h2 id="scheduleAttendanceHelpTitle">Як відмітити прихід і вихід</h2>
                    <button type="button" class="schedule-legend-close" data-schedule-help-close aria-label="Закрити підказку">×</button>
                </div>
                <p>Попросіть відповідального за зміну відкрити «Event Genix Check-in» на робочому пристрої. На початку зміни перевірте напис «Режим: Check-in», після роботи — «Режим: Check-out». Станьте перед камерою й дочекайтеся підтвердження на екрані. Якщо відмітки немає, повідомте керівника зміни, щоб він звірив її в HR.</p>
            </dialog>
            <dialog id="scheduleOcrDialog" class="schedule-freelance-dialog schedule-ocr-dialog" aria-labelledby="scheduleOcrDialogTitle">
            <div class="schedule-ocr-dialog-head">
                <h2 id="scheduleOcrDialogTitle">Розпізнати графік із фото</h2>
                <button type="button" class="btn-page-secondary" data-schedule-ocr-close>Закрити</button>
            </div>
            <details id="scheduleOcrPanel" class="schedule-ocr-panel" open hidden>
                <summary>Розпізнати графік із фото</summary>
                <p>Завантажте плановий графік. Спочатку перевірте розпізнані рядки, потім виберіть зміни для застосування. Фактичні приходи не змінюються.</p>
                <form id="scheduleOcrForm" class="schedule-ocr-form">
                    <label>Фото графіка (PNG або JPEG, до 4 МБ)
                        <input id="scheduleOcrFile" type="file" accept="image/png,image/jpeg" required>
                    </label>
                    <label>Дата документа
                        <input id="scheduleOcrDate" type="date" required>
                    </label>
                    <label class="schedule-ocr-check"><input id="scheduleOcrPaidConfirm" type="checkbox" required> Підтверджую розпізнавання; операція може бути платною.</label>
                    <button type="submit" id="scheduleOcrPreviewBtn" class="btn-page-primary">Розпізнати й перевірити</button>
                </form>
                <p id="scheduleOcrStatus" role="status" aria-live="polite"></p>
                <section id="scheduleOcrReview" aria-label="Перевірка розпізнаного графіка" hidden>
                    <p id="scheduleOcrReviewSummary"></p>
                    <div id="scheduleOcrRows" class="schedule-ocr-rows"></div>
                    <label class="schedule-ocr-check"><input id="scheduleOcrApplyConfirm" type="checkbox"> Я перевірив вибрані рядки й підтверджую зміни планового графіка.</label>
                    <button type="button" id="scheduleOcrApplyBtn" class="btn-page-primary" disabled>Застосувати вибрані зміни</button>
                </section>
            </details>
            </dialog>
            ${includePulseNav ? '</section>' : ''}
            ${includePulseNav ? `
            <section id="staffPersonalSchedule" class="staff-personal-schedule" aria-labelledby="staffPersonalScheduleTitle" hidden>
                <h2 id="staffPersonalScheduleTitle">Моя зміна</h2>
                <div id="staffPersonalScheduleContent" aria-live="polite"></div>
            </section>` : ''}`;
    }

    function scheduleModalTemplate() {
        return `
            <div id="schModalOverlay" class="sch-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="schModalTitle" aria-busy="false">
                <div class="sch-modal sch-modal--schedule">
                    <h3 id="schModalTitle">План дня</h3>
                    <p id="schModalContext" class="sch-modal-context"></p>
                    <div class="sch-modal-scroll">
                        <div id="schReadOnlyHint" class="sch-readonly-hint" hidden></div>
                        <fieldset class="form-group sch-status-group">
                            <legend id="schStatusLegend">Статус дня</legend>
                            <div class="sch-status-switch" data-status-switch>
                                <label><input type="radio" name="schStatusChoice" value="working"><span>Робочий</span></label>
                                <label><input type="radio" name="schStatusChoice" value="dayoff"><span>Вихідний</span></label>
                                <label><input type="radio" name="schStatusChoice" value="vacation"><span>Відпустка</span></label>
                                <label><input type="radio" name="schStatusChoice" value="sick"><span>Лікарняний</span></label>
                                <label><input type="radio" name="schStatusChoice" value="remote"><span>Віддалено</span></label>
                            </div>
                            <select id="schStatus" aria-labelledby="schStatusLegend" hidden>
                                <option value="working">Робочий день</option>
                                <option value="remote">Віддалено</option>
                                <option value="dayoff">Вихідний</option>
                                <option value="vacation">Відпустка</option>
                                <option value="sick">Лікарняний</option>
                            </select>
                        </fieldset>
                        <div id="schNonWorkingWarning" class="sch-nonworking-warning" role="status" hidden></div>
                        <section id="schDayPlanEditor" class="sch-day-plan-editor" aria-labelledby="schDayPlanTitle">
                            <div class="sch-day-plan-head">
                                <div>
                                    <strong id="schDayPlanTitle">Зміни дня</strong>
                                </div>
                            </div>
                            <div id="schSegmentsList" class="sch-segments-list"></div>
                        </section>
                        <button type="button" id="schAddSegmentBtn" class="btn-page-secondary sch-add-segment-btn">Додати зміну</button>
                        <div id="schShiftPreferencePanel" class="sch-shift-preferences" hidden></div>
                        <div class="form-group sch-day-note-group">
                            <label for="schNote">Примітка дня</label>
                            <input type="text" id="schNote" placeholder="Необов'язково">
                        </div>
                        <div id="schPlanSummary" class="sch-plan-summary" role="status" aria-live="polite"></div>
                        <details id="schPlanMore" class="sch-plan-disclosure sch-plan-more">
                            <summary>Більше: основна професія, підміна, історія</summary>
                            <div id="schDaySettings" class="sch-plan-more-section">
                                <div class="form-group sch-primary-profession-group">
                                    <label for="schPrimaryProfession">Основна професія дня</label>
                                    <select id="schPrimaryProfession"></select>
                                </div>
                            </div>
                            <section id="schPlanExtra" class="sch-plan-more-section" aria-labelledby="schPlanExtraTitle">
                                <h4 id="schPlanExtraTitle">Підміна</h4>
                                <div id="schReplacementDetails" class="sch-replacement-details" hidden></div>
                                <div class="modal-actions sch-replacement-actions">
                                    <button type="button" id="schReplaceBtn" class="btn-page-secondary sch-replacement-action" hidden>Замінити працівника</button>
                                    <button type="button" id="schPartialReplacement" class="btn-page-secondary" hidden>Підміна з погодженням оплати</button>
                                    <button type="button" id="schShiftSubstitutionList" class="btn-page-secondary" hidden>Журнал підмін за день</button>
                                    <button type="button" id="schClearReplacementBtn" class="btn-page-secondary sch-replacement-action sch-clear-replacement-btn" hidden>Скасувати заміну</button>
                                </div>
                            </section>
                            <details class="sch-history-panel">
                                <summary id="schHistoryTitle">Історія змін</summary>
                                <div class="sch-history-head">
                                    <button type="button" id="schHistoryRefreshBtn" class="sch-history-refresh">Оновити</button>
                                </div>
                                <div id="schHistoryList" class="sch-history-list" aria-live="polite" aria-busy="false">
                                    <div class="sch-history-empty">Історія завантажиться після відкриття клітинки</div>
                                </div>
                            </details>
                        </details>
                    </div>
                    <div class="modal-actions sch-primary-actions">
                        <button type="button" id="schSaveBtn" class="btn-page-primary">Зберегти план</button>
                        <button type="button" id="schCancelBtn" class="btn-page-secondary">Закрити</button>
                    </div>
                </div>
            </div>

            <div id="fillWeekOverlay" class="sch-modal-overlay" role="dialog" aria-modal="true" aria-label="Заповнити тиждень">
                <div class="sch-modal sch-modal--fill-week">
                    <h3 id="fillWeekTitle">Заповнити тиждень</h3>
                    <p id="fillWeekPeriodHint" class="fill-period-hint"></p>
                    <div class="form-group">
                        <label>Працівник</label>
                        <select id="fillStaffSelect"></select>
                    </div>
                    <div class="form-group">
                        <label>Дні тижня</label>
                        <div id="fillDaysRow">
                            <label><input type="checkbox" value="1" checked> Пн</label>
                            <label><input type="checkbox" value="2" checked> Вт</label>
                            <label><input type="checkbox" value="3" checked> Ср</label>
                            <label><input type="checkbox" value="4" checked> Чт</label>
                            <label><input type="checkbox" value="5" checked> Пт</label>
                            <label><input type="checkbox" value="6"> Сб</label>
                            <label><input type="checkbox" value="0"> Нд</label>
                        </div>
                    </div>
                    <div class="form-group">
                        <label>Статус</label>
                        <select id="fillStatus">
                            <option value="working">Робочий день</option>
                            <option value="remote">Віддалено</option>
                            <option value="dayoff">Вихідний</option>
                            <option value="vacation">Відпустка</option>
                            <option value="sick">Лікарняний</option>
                        </select>
                    </div>
                    <div id="fillNonWorkingWarning" class="sch-nonworking-warning" hidden>
                        Неробочий статус очистить робочий план на вибраних датах.
                    </div>
                    <section id="fillDayPlanEditor" class="sch-day-plan-editor" aria-labelledby="fillDayPlanTitle">
                        <div class="sch-day-plan-head">
                            <div>
                                <strong id="fillDayPlanTitle">Шаблон часових блоків</strong>
                                <span>Повний шаблон застосовується до кожної вибраної дати.</span>
                            </div>
                            <button type="button" id="fillAddSegmentBtn" class="btn-page-secondary sch-add-segment-btn">+ Додати часовий блок</button>
                        </div>
                        <div id="fillSegmentsList" class="sch-segments-list" aria-live="polite"></div>
                        <div class="form-group sch-primary-profession-group">
                            <label for="fillPrimaryProfession">Основна роль дня</label>
                            <select id="fillPrimaryProfession"></select>
                        </div>
                        <div id="fillPlanSummary" class="sch-plan-summary" role="status" aria-live="polite"></div>
                    </section>
                    <div class="form-group">
                        <label>Примітка</label>
                        <input type="text" id="fillNote" aria-label="Необов'язково" placeholder="Необов'язково">
                    </div>
                    <div class="modal-actions">
                        <button type="button" id="fillSaveBtn" class="btn-page-primary">Заповнити</button>
                        <button type="button" id="fillCancelBtn" class="btn-page-secondary">Скасувати</button>
                    </div>
                </div>
            </div>

            <div id="linkModalOverlay" class="sch-modal-overlay">
                <div class="sch-modal">
                    <h3 id="linkModalTitle">Зв'язати акаунт</h3>
                    <p id="linkModalSubtitle"></p>
                    <div class="form-group">
                        <label>Пошук акаунту</label>
                        <input type="text" id="linkSearchInput" placeholder="Пошук по імені або логіну...">
                    </div>
                    <div id="linkUsersList"></div>
                    <div class="modal-actions">
                        <button type="button" id="linkConfirmBtn" class="btn-page-primary" disabled>Зв'язати</button>
                        <button type="button" id="linkCreateAccountBtn" class="btn-page-secondary">Створити акаунт</button>
                        <button type="button" id="linkCancelBtn" class="btn-page-secondary">Скасувати</button>
                    </div>
                </div>
            </div>`;
    }

    function ensureScheduleModals() {
        if (document.getElementById('schModalOverlay')) return;
        const root = document.createElement('div');
        root.id = 'staffScheduleModalRoot';
        root.innerHTML = scheduleModalTemplate();
        document.body.appendChild(root);
    }

    function resolveHost(options = {}) {
        if (options.host instanceof Element) return options.host;
        if (typeof options.host === 'string') return document.querySelector(options.host);
        if (options.mode === 'hr') return document.getElementById('hrStaffScheduleShell');
        return document.querySelector('[data-staff-schedule-shell]');
    }

    function ensure(options = {}) {
        const host = resolveHost(options);
        if (!host) return null;
        if (host.dataset.staffScheduleReady !== 'true') {
            host.innerHTML = scheduleWorkspaceTemplate({
                includePulseNav: options.includePulseNav !== false
            });
            host.dataset.staffScheduleReady = 'true';
            host.dataset.staffScheduleMode = options.mode || host.dataset.staffScheduleShell || 'standalone';
        }
        ensureScheduleModals();
        return host;
    }

    window.StaffScheduleShell = {
        ensure,
        scheduleWorkspaceTemplate,
        scheduleModalTemplate
    };
})();
