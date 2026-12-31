-- MIGRATION_KIND: schema
-- SAFETY: Additive and idempotent. Creates two new empty tables. No existing purchase, stock or message row is read or changed.
-- ROLLBACK: Restore the previous application. Keep the tables: they hold what people have reported.

-- «Закінчуються капці»: what is needed, how much and by when, before anybody decides from whom to buy. The order itself stays
-- in procurement_lists; this row only points at it.
CREATE TABLE IF NOT EXISTS procurement_needs (
    id BIGSERIAL PRIMARY KEY,
    business_context VARCHAR(64) NOT NULL DEFAULT 'event_genix',
    kind VARCHAR(10) NOT NULL DEFAULT 'goods' CHECK (kind IN ('goods', 'service')),
    title VARCHAR(255) NOT NULL,
    category VARCHAR(80) NOT NULL DEFAULT 'general',
    warehouse_stock_id INTEGER REFERENCES warehouse_stock(id) ON DELETE SET NULL,
    location_id INTEGER REFERENCES warehouse_locations(id) ON DELETE SET NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit VARCHAR(30) NOT NULL,
    needed_on DATE,
    budget_amount NUMERIC(14,2) CHECK (budget_amount IS NULL OR budget_amount > 0),
    is_urgent BOOLEAN NOT NULL DEFAULT false,
    -- What a person counted with their own eyes. When it differs from the stock record, the stock has to be recounted first.
    reported_quantity INTEGER CHECK (reported_quantity IS NULL OR reported_quantity >= 0),
    requirements VARCHAR(1000),
    status VARCHAR(12) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'cancelled')),
    close_reason VARCHAR(500),
    procurement_list_id INTEGER REFERENCES procurement_lists(id) ON DELETE SET NULL,
    task_id INTEGER,
    delegation_id BIGINT,
    owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- One open need per item and place: the second person who reports the same shortage joins the first one.
CREATE UNIQUE INDEX IF NOT EXISTS uq_procurement_needs_open_item
    ON procurement_needs (business_context, warehouse_stock_id, COALESCE(location_id, 0)) WHERE status = 'open' AND warehouse_stock_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_procurement_needs_status ON procurement_needs (business_context, status, id DESC);
CREATE INDEX IF NOT EXISTS idx_procurement_needs_list ON procurement_needs (procurement_list_id) WHERE procurement_list_id IS NOT NULL;

-- Where the need came from. Only the number of a chat message is kept: its text is read from the chat by those who may see it.
CREATE TABLE IF NOT EXISTS procurement_need_sources (
    id BIGSERIAL PRIMARY KEY,
    need_id BIGINT NOT NULL REFERENCES procurement_needs(id) ON DELETE CASCADE,
    source_kind VARCHAR(12) NOT NULL CHECK (source_kind IN ('manual', 'chat', 'low_stock', 'agent')),
    chat_channel_id INTEGER,
    chat_message_id BIGINT,
    reported_quantity INTEGER CHECK (reported_quantity IS NULL OR reported_quantity >= 0),
    note VARCHAR(500),
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_procurement_need_sources_need ON procurement_need_sources (need_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_procurement_need_sources_message
    ON procurement_need_sources (chat_message_id, need_id) WHERE chat_message_id IS NOT NULL;
