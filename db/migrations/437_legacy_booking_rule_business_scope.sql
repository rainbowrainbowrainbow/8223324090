-- MIGRATION_KIND: mixed
-- SAFETY: Adds nullable context columns and indexes. Existing rules retain explicit booking ownership where declared.
-- DATA_SCOPE: Existing booking settings rules and booking.* event rules with a single unambiguous context declaration.
-- ROLLBACK: Revert the application first and retain the added columns and all existing records.

ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS business_context VARCHAR(64);
ALTER TABLE rule_definitions ADD COLUMN IF NOT EXISTS business_context VARCHAR(64);
ALTER TABLE rule_execution_log ADD COLUMN IF NOT EXISTS business_context VARCHAR(64);

WITH declarations AS (
    SELECT id, trigger_condition AS filters, actions, 'settings' AS store FROM automation_rules WHERE business_context IS NULL
    UNION ALL
    SELECT id, conditions, actions, 'events' FROM rule_definitions
    WHERE business_context IS NULL AND trigger_event LIKE 'booking.%'
), ownership AS (
    SELECT rule.store, rule.id, min(declaration.context) AS context
    FROM declarations rule
    CROSS JOIN LATERAL (
        SELECT rule.filters->>'business_context' AS context
        UNION ALL SELECT rule.filters->>'businessContext'
        UNION ALL
        SELECT action->>'business_context' FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(rule.actions) = 'array' THEN rule.actions ELSE '[]'::jsonb END
        ) action
        UNION ALL
        SELECT action->>'businessContext' FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(rule.actions) = 'array' THEN rule.actions ELSE '[]'::jsonb END
        ) action
    ) declaration
    WHERE declaration.context ~ '^[a-z0-9_-]{1,64}$'
    GROUP BY rule.store, rule.id
    HAVING count(DISTINCT declaration.context) = 1
), settings_update AS (
    UPDATE automation_rules rule SET business_context = owner.context
    FROM ownership owner WHERE owner.store = 'settings' AND owner.id = rule.id AND rule.business_context IS NULL
)
UPDATE rule_definitions rule SET business_context = owner.context
FROM ownership owner WHERE owner.store = 'events' AND owner.id = rule.id AND rule.business_context IS NULL;

CREATE INDEX IF NOT EXISTS idx_automation_rules_effective_context
    ON automation_rules (COALESCE(business_context, 'event_genix'));
CREATE INDEX IF NOT EXISTS idx_rule_definitions_active_trigger_context
    ON rule_definitions (trigger_event, COALESCE(business_context, 'event_genix')) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_rule_execution_log_recent ON rule_execution_log (executed_at DESC);
