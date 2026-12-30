-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates two new empty tables. No existing contractor, purchase or stock row is read or changed.
-- ROLLBACK: Restore the previous application. Keep the tables: they hold what people have entered.

-- A supplier is a contractor. This table holds only what the contractor card has no place for; a contractor without a row
-- here keeps working as before and reads as «not verified».
CREATE TABLE IF NOT EXISTS contractor_supplier_profiles (
    contractor_id INTEGER PRIMARY KEY REFERENCES contractors(id) ON DELETE CASCADE,
    business_context VARCHAR(64) NOT NULL DEFAULT 'event_genix',
    supplies_goods BOOLEAN NOT NULL DEFAULT false,
    provides_services BOOLEAN NOT NULL DEFAULT false,
    -- An active card is not a verified one: only a person with the approval right moves it to 'verified'.
    verification_status VARCHAR(16) NOT NULL DEFAULT 'candidate'
        CHECK (verification_status IN ('candidate', 'verified', 'suspended')),
    verification_note TEXT,
    verified_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    verified_at TIMESTAMPTZ,
    review_on DATE,
    responsible_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    legal_name VARCHAR(200),
    tax_code VARCHAR(20),
    email VARCHAR(160),
    website VARCHAR(300),
    payment_terms TEXT,
    delivery_terms TEXT,
    return_terms TEXT,
    min_order_amount NUMERIC(14,2) CHECK (min_order_amount IS NULL OR min_order_amount >= 0),
    -- [{ name, role, phone, email }] and [{ title, url }]; both are saved with the card as a whole.
    contacts JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(contacts) = 'array'),
    documents JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(documents) = 'array'),
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((verification_status = 'verified') = (verified_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_contractor_supplier_profiles_status
    ON contractor_supplier_profiles (business_context, verification_status);

-- Who did what with a card, a price, a need or a purchase. No foreign keys: the story outlives the records.
CREATE TABLE IF NOT EXISTS procurement_journal (
    id BIGSERIAL PRIMARY KEY,
    event_id UUID NOT NULL UNIQUE,
    parent_event_id UUID,
    business_context VARCHAR(64) NOT NULL DEFAULT 'event_genix',
    event VARCHAR(60) NOT NULL,
    contractor_id INTEGER,
    offer_id BIGINT,
    need_id BIGINT,
    procurement_list_id INTEGER,
    task_id INTEGER,
    actor_type VARCHAR(12) NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user', 'agent', 'system')),
    actor_user_id INTEGER,
    actor_agent_id BIGINT,
    on_behalf_of_user_id INTEGER,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_procurement_journal_contractor ON procurement_journal (contractor_id, id DESC) WHERE contractor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_procurement_journal_need ON procurement_journal (need_id, id DESC) WHERE need_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_procurement_journal_list ON procurement_journal (procurement_list_id, id DESC) WHERE procurement_list_id IS NOT NULL;
