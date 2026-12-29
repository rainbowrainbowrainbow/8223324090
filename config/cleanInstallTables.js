'use strict';

/**
 * What a new, separate copy of the CRM keeps from the rows that startup and
 * migrations write into an empty database. Used only by
 * scripts/prepare-clean-install.js.
 *
 * Every table that holds rows after the migrations must be listed here once.
 * An unlisted one stops the preparation, so a later migration that seeds rows
 * needs a decision: neutral reference data (KEEP), or one business's data (CLEAR).
 */

// Neutral reference data and technical state, kept as is.
const KEEP = Object.freeze([
    'achievement_catalog', 'achievements', 'business_card_categories', 'catalog_definitions',
    'catalog_subcategories', 'character_items', 'chat_channels', 'daily_quests', 'demo_scenarios',
    'feature_flags', 'guardian_escalation_config', 'guardian_rules', 'hr_compensation_policies',
    'hr_profession_checklist_items', 'hr_professions', 'hr_shift_templates', 'page_statuses',
    'print_routing_rules', 'print_templates', 'product_ai_settings', 'product_categories',
    'report_bot_category_map', 'retention_policies', 'role_definitions', 'schema_migrations',
    'sla_rules', 'support_counter', 'system_components', 'training_course_lectures', 'training_courses'
]);

// Useful structure mixed with the first business's own values. The statements
// remove or neutralize those values. They run once, on a database that the same
// script has just created.
const ADJUST = Object.freeze({
    admission_ticket_types: ['UPDATE admission_ticket_types SET requirement_text = NULL'],
    catalog_settings: ["UPDATE catalog_settings SET trend_region = 'Україна'"],
    content_templates: ["DELETE FROM content_templates WHERE description ILIKE '%парк%'"],
    finance_accounts: ["DELETE FROM finance_accounts WHERE business_context IS DISTINCT FROM 'event_genix'"],
    finance_categories: ["DELETE FROM finance_categories WHERE business_context IS DISTINCT FROM 'event_genix'"],
    // The settings screen can only update these rows, so they stay with neutral values.
    graduation_settings: [`UPDATE graduation_settings
        SET value = CASE WHEN key IN ('coefficient', 'markup') THEN 1 ELSE 0 END,
            label = CASE key WHEN 'markup' THEN 'Надбавка (множник)' WHEN 'kickback_rate' THEN 'Відсоток відкату' ELSE label END`],
    level_thresholds: ["UPDATE level_thresholds SET title = 'Герой команди' WHERE title ILIKE '%парк%'"],
    onboarding_templates: ["DELETE FROM onboarding_templates WHERE items::text ILIKE '%парк%'"],
    quick_replies: ["DELETE FROM quick_replies WHERE category IN ('general', 'info')"],
    report_templates: ["DELETE FROM report_templates WHERE code = 'park-standard-report'"],
    // Messages to customers stay off until the new owner reads and enables them.
    rule_definitions: [
        "UPDATE rule_definitions SET is_active = FALSE WHERE actions::text LIKE '%use_customer_chat%'",
        `UPDATE rule_definitions
            SET actions = REPLACE(REPLACE(actions::text,
                ' Не забудьте взяти шкарпетки! 🧦', ''), ' і отримайте бонус 🎁', '')::jsonb
          WHERE actions::text LIKE '%use_customer_chat%'`
    ],
    settings: ["DELETE FROM settings WHERE key LIKE '%:dar' OR key LIKE '%:maysternya_doli' OR key LIKE '%:crm'"],
    shop_items: ["DELETE FROM shop_items WHERE type <> 'digital'"],
    social_accounts: ['UPDATE social_accounts SET account_name = NULL'],
    social_platform_rules: ["UPDATE social_platform_rules SET default_hashtags = '{}'"],
    // An empty table is refilled with a sample price on first read, so one blank row stays.
    subscription: ['UPDATE subscription SET amount = NULL, next_payment_date = NULL, notes = NULL'],
    users: ["DELETE FROM users WHERE username NOT IN ('guardian', 'system')"]
});

// One business's people, prices, places, texts and decisions.
const CLEAR = Object.freeze([
    'accountants', 'admission_ticket_tariff_audit', 'admission_ticket_tariff_versions', 'announcements',
    'automation_rules', 'brand_guidelines', 'call_scripts', 'catalog_pages', 'chat_channel_members',
    'chat_sticker_packs', 'contractors', 'decisions', 'depremium_templates', 'employee_profiles',
    'game_streaks', 'game_wallets', 'graduation_diploma_templates', 'graduation_package_items',
    'graduation_packages', 'graduation_services', 'job_vacancies', 'loyalty_tiers', 'packages',
    'playlists', 'price_rules', 'products', 'quiz_questions', 'sales_discount_rules', 'sales_scripts',
    'scheduler_executions', 'seasonal_quests', 'staff', 'staff_role_assignments', 'staff_schedule',
    'staff_shift_preferences', 'team_challenges', 'teams', 'timeline_resources', 'upsell_catalog',
    'user_profiles_ext', 'warehouse_locations', 'warehouse_stock', 'worker_roles'
]);

module.exports = { KEEP, ADJUST, CLEAR };
