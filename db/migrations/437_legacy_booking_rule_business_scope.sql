-- MIGRATION_KIND: schema
-- SAFETY: Adds nullable ownership columns, a deterministic lookup function and indexes. Existing rule rows are unchanged.
-- ROLLBACK: Revert the application first and retain the additive schema.

ALTER TABLE automation_rules ADD COLUMN IF NOT EXISTS business_context VARCHAR(64);
ALTER TABLE rule_definitions ADD COLUMN IF NOT EXISTS business_context VARCHAR(64);
ALTER TABLE rule_execution_log ADD COLUMN IF NOT EXISTS business_context VARCHAR(64);

CREATE OR REPLACE FUNCTION legacy_automation_rule_business_context(owner_context text, filters jsonb, rule_actions jsonb)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT COALESCE(owner_context, (
        SELECT min(declaration.context)
        FROM (
            SELECT filters->>'business_context' AS context
            UNION ALL SELECT filters->>'businessContext'
            UNION ALL
            SELECT value->>'business_context' FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(rule_actions) = 'array' THEN rule_actions ELSE '[]'::jsonb END
            )
            UNION ALL
            SELECT value->>'businessContext' FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(rule_actions) = 'array' THEN rule_actions ELSE '[]'::jsonb END
            )
        ) declaration
        WHERE declaration.context ~ '^[a-z0-9_-]{1,64}$'
        HAVING count(DISTINCT declaration.context) = 1
    ), 'event_genix')
$$;

CREATE INDEX IF NOT EXISTS idx_automation_rules_effective_context
    ON automation_rules (legacy_automation_rule_business_context(business_context, trigger_condition, actions));
CREATE INDEX IF NOT EXISTS idx_rule_definitions_active_trigger_context
    ON rule_definitions (trigger_event, legacy_automation_rule_business_context(business_context, conditions, actions))
    WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_rule_execution_log_recent ON rule_execution_log (executed_at DESC);
