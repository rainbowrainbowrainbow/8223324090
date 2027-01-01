-- MIGRATION_KIND: schema
-- SAFETY: DRAFT, kept out of db/migrations until the owner approves it. Additive and idempotent: one new empty table.
-- ROLLBACK: Leave the table in place. It holds the proof that a repeated payment request was already recorded.
-- A receipt survives a reversal on purpose: a late retry must never post a payment that a person has cancelled.
CREATE TABLE IF NOT EXISTS finance_booking_payment_receipts (
    business_context text NOT NULL,
    booking_id text NOT NULL,
    request_id uuid NOT NULL,
    transaction_id bigint NOT NULL UNIQUE,
    command jsonb NOT NULL,
    result jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (business_context, booking_id, request_id)
);
