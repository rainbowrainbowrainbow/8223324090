-- MIGRATION_KIND: schema
-- SAFETY: Additive. Empty approvals, no DML, no backfill. NULL generations never qualify for automatic delivery.
-- ROLLBACK: Stop and drain consumers first, keep this schema and all receipts. Keep legacy consumers disabled even after rollback.

-- An operator may approve a fresh process only after fencing old producers and workers.
-- No application endpoint creates grants. A revoked pair cannot be opened again.
CREATE TABLE IF NOT EXISTS telegram_queue_grants (
    company TEXT NOT NULL CHECK (btrim(company) <> ''),
    generation UUID NOT NULL,
    decision_ref TEXT NOT NULL CHECK (btrim(decision_ref) <> ''),
    drained_at TIMESTAMPTZ NOT NULL,
    opened_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    revoked_at TIMESTAMPTZ,
    PRIMARY KEY (company, generation),
    CHECK (drained_at <= opened_at AND (revoked_at IS NULL OR revoked_at >= opened_at))
);
CREATE UNIQUE INDEX IF NOT EXISTS telegram_queue_one_open
    ON telegram_queue_grants (company) WHERE revoked_at IS NULL;

CREATE OR REPLACE FUNCTION telegram_queue_grant_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.opened_at := clock_timestamp();
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
       AND (to_jsonb(NEW) - 'revoked_at') = (to_jsonb(OLD) - 'revoked_at') THEN
        NEW.revoked_at := clock_timestamp();
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Telegram queue grants can only be revoked';
END;
$$;
CREATE OR REPLACE TRIGGER telegram_queue_grant_history
    BEFORE INSERT OR UPDATE OR DELETE ON telegram_queue_grants
    FOR EACH ROW EXECUTE FUNCTION telegram_queue_grant_guard();

ALTER TABLE telegram_crm_delivery_outbox
    ADD COLUMN IF NOT EXISTS queue_company TEXT,
    ADD COLUMN IF NOT EXISTS queue_epoch UUID;
ALTER TABLE notification_outbox
    ADD COLUMN IF NOT EXISTS queue_company TEXT,
    ADD COLUMN IF NOT EXISTS queue_epoch UUID;
ALTER TABLE notification_queue
    ADD COLUMN IF NOT EXISTS queue_company TEXT,
    ADD COLUMN IF NOT EXISTS queue_epoch UUID,
    ADD COLUMN IF NOT EXISTS dispatch_id UUID;

-- A failed booking notification is retained even if the in-memory timer disappears.
-- A claim with no receipt is ambiguous. It is never automatically reclaimed.
CREATE TABLE IF NOT EXISTS telegram_booking_retries (
    id UUID PRIMARY KEY,
    queue_company TEXT NOT NULL,
    queue_epoch UUID,
    chat_id TEXT,
    booking_id TEXT,
    body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
    due_at TIMESTAMPTZ NOT NULL,
    claimed_at TIMESTAMPTZ,
    message_id BIGINT,
    outcome TEXT CHECK (outcome IN ('sent','exhausted','uncertain'))
);

-- Only this process and the exact business can use its grant. No wildcard.
CREATE OR REPLACE FUNCTION telegram_queue_open(c TEXT, g UUID) RETURNS boolean LANGUAGE sql VOLATILE AS $$
    SELECT EXISTS (
        SELECT 1 FROM telegram_queue_grants a
        WHERE a.company=c AND a.generation=g AND a.revoked_at IS NULL
          AND a.generation::text=current_setting('eventgenix.queue_epoch',true)
          AND a.opened_at <= transaction_timestamp()
        FOR SHARE
    )
$$;

CREATE OR REPLACE FUNCTION telegram_queue_stamp() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    company_key TEXT;
    epoch UUID;
BEGIN
    IF TG_OP='UPDATE' THEN
        IF NEW.queue_epoch IS DISTINCT FROM OLD.queue_epoch OR NEW.queue_company IS DISTINCT FROM OLD.queue_company THEN
            RAISE EXCEPTION 'Telegram queue provenance is immutable';
        END IF;
        IF TG_TABLE_NAME IN ('telegram_crm_delivery_outbox','notification_outbox') THEN
            -- Delayed results for already issued claims are still recorded in their original generation.
            IF OLD.status IN ('pending','retry','failed') OR NEW.status IN ('claimed','sending') THEN
                IF NOT telegram_queue_open(OLD.queue_company, OLD.queue_epoch) THEN RETURN NULL; END IF;
            END IF;
        END IF;
        RETURN NEW;
    END IF;
    IF TG_TABLE_NAME='notification_queue' THEN
        company_key := 'event_genix';
    ELSIF TG_TABLE_NAME='telegram_booking_retries' THEN
        company_key := NEW.queue_company;
    ELSE
        SELECT t.business_context INTO company_key FROM tasks t WHERE t.id=NEW.task_id;
    END IF;
    SELECT a.generation INTO epoch FROM telegram_queue_grants a
        WHERE a.company=company_key AND a.revoked_at IS NULL AND telegram_queue_open(a.company,a.generation);
    IF TG_TABLE_NAME='telegram_booking_retries' THEN
        -- A send begun before the grant cannot create a fresh retry after it.
        IF NOT EXISTS (SELECT 1 FROM telegram_queue_grants a WHERE a.company=company_key
                       AND a.generation=epoch AND a.opened_at <= NEW.created_at) THEN epoch := NULL; END IF;
    END IF;
    IF TG_TABLE_NAME='telegram_crm_delivery_outbox' THEN
        -- The cancellation trigger can also run on a late receipt from a previous generation.
        IF NEW.original_delivery_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM telegram_crm_delivery_outbox o WHERE o.id=NEW.original_delivery_id
              AND o.queue_company=company_key AND o.queue_epoch=epoch
        ) THEN epoch := NULL; END IF;
    END IF;
    NEW.queue_company := company_key;
    NEW.queue_epoch := epoch;
    RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER telegram_crm_queue_epoch BEFORE INSERT OR UPDATE ON telegram_crm_delivery_outbox
    FOR EACH ROW EXECUTE FUNCTION telegram_queue_stamp();
CREATE OR REPLACE TRIGGER telegram_hermes_queue_epoch BEFORE INSERT OR UPDATE ON notification_outbox
    FOR EACH ROW EXECUTE FUNCTION telegram_queue_stamp();
CREATE OR REPLACE TRIGGER telegram_digest_queue_epoch BEFORE INSERT OR UPDATE ON notification_queue
    FOR EACH ROW EXECUTE FUNCTION telegram_queue_stamp();
CREATE OR REPLACE TRIGGER telegram_retry_queue_epoch BEFORE INSERT OR UPDATE ON telegram_booking_retries
    FOR EACH ROW EXECUTE FUNCTION telegram_queue_stamp();
