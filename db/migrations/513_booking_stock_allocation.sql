-- MIGRATION_KIND: schema
-- SAFETY: Nullable snapshot, no backfill. Only new Park roots explicitly enrolled by the booking writers move stock. Re-running preserves allocations.
-- ROLLBACK: Keep the column and trigger for enrolled bookings. Stop new enrollment before a rollback and disable the old asynchronous stock handlers.

-- NULL means unknown legacy provenance or a non-participating booking. An object
-- maps warehouse item IDs to amounts actually issued, including {} for none.
-- JSON true is an insert-only request, never a durable value. Restoring rows
-- with persisted snapshots must not issue materials a second time.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS stock_allocation jsonb;

CREATE OR REPLACE FUNCTION sync_booking_stock_v513() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    previous jsonb := '{}'::jsonb;
    desired jsonb := '{}'::jsonb;
    allocated jsonb := '{}'::jsonb;
    item record;
    released integer;
    issued integer;
    delta integer;
    movement_reason text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.stock_allocation IS DISTINCT FROM 'true'::jsonb THEN RETURN NEW; END IF;
        IF NEW.business_context IS DISTINCT FROM 'event_genix' OR NEW.linked_to IS NOT NULL THEN
            NEW.stock_allocation := NULL;
            RETURN NEW;
        END IF;
    ELSE
        -- Never infer historical deductions from today's product requirements.
        IF OLD.stock_allocation IS NULL THEN RETURN NEW; END IF;
        IF (NEW.status, NEW.program_id, NEW.linked_to, NEW.business_context)
            IS NOT DISTINCT FROM (OLD.status, OLD.program_id, OLD.linked_to, OLD.business_context)
        THEN RETURN NEW; END IF;
        previous := OLD.stock_allocation;
    END IF;

    IF NEW.status = 'confirmed' AND NEW.business_context = 'event_genix'
        AND NEW.linked_to IS NULL AND NEW.program_id IS NOT NULL THEN
        SELECT COALESCE(jsonb_object_agg(req.stock_id, req.quantity), '{}'::jsonb)
          INTO desired
          FROM product_stock_requirements req
          JOIN products p ON p.id = req.product_id
         WHERE req.product_id = NEW.program_id AND req.stock_id IS NOT NULL
           AND req.quantity > 0 AND COALESCE(p.business_context, 'event_genix') = 'event_genix';
    END IF;

    -- Lock the union in a stable order. If a program changes, the materials
    -- already assigned to this booking are available to its replacement.
    FOR item IN
        SELECT id, quantity, is_active, location_id
          FROM warehouse_stock
         WHERE id IN (SELECT key::integer FROM jsonb_object_keys(previous || desired) AS keys(key))
           AND COALESCE(business_context, 'event_genix') = 'event_genix'
         ORDER BY id FOR UPDATE
    LOOP
        released := COALESCE((previous ->> item.id::text)::integer, 0);
        issued := CASE WHEN item.is_active THEN
            LEAST(GREATEST(item.quantity + released, 0), COALESCE((desired ->> item.id::text)::integer, 0))
            ELSE 0 END;
        IF issued > 0 THEN
            allocated := allocated || jsonb_build_object(item.id::text, issued);
        END IF;
        delta := released - issued;
        IF delta = 0 THEN CONTINUE; END IF;

        movement_reason := CASE WHEN delta > 0 THEN 'Повернення за бронюванням ' ELSE 'Бронювання ' END || NEW.id;
        UPDATE warehouse_stock
           SET quantity = quantity + delta, updated_by = 'booking', updated_at = NOW()
         WHERE id = item.id;
        INSERT INTO warehouse_history (stock_id, change, reason, created_by, business_context)
        VALUES (item.id, delta, movement_reason, 'booking', 'event_genix');
        INSERT INTO warehouse_stock_movements (
            warehouse_stock_id, movement_type, from_location_id, to_location_id,
            quantity, reason, created_by, business_context
        ) VALUES (
            item.id, CASE WHEN delta < 0 THEN 'issue' ELSE 'manual_adjustment' END,
            CASE WHEN delta < 0 THEN item.location_id END,
            CASE WHEN delta > 0 THEN item.location_id END,
            ABS(delta), movement_reason, 'booking', 'event_genix'
        );
    END LOOP;
    NEW.stock_allocation := allocated;
    RETURN NEW;
END;
$$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'bookings'::regclass AND tgname = 'booking_stock_v513') THEN
        CREATE TRIGGER booking_stock_v513
        BEFORE INSERT OR UPDATE OF status, program_id, linked_to, business_context ON bookings
        FOR EACH ROW EXECUTE FUNCTION sync_booking_stock_v513();
    END IF;
END;
$$;
