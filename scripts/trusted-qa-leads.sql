-- Disposable local sandbox only. Installed atomically by trusted-qa-leads.js.
-- The single control row binds the entire database to one immutable run.
CREATE TABLE qa6_control (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    run bigint NOT NULL REFERENCES trusted_qa_runs(id),
    owner_id integer NOT NULL,
    deadline timestamptz NOT NULL,
    release_sha text NOT NULL CHECK (release_sha ~ '^[a-f0-9]{40}$'),
    guarded_tables text[] NOT NULL,
    baseline jsonb NOT NULL
);

CREATE FUNCTION qa6_digest(doc jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$
    SELECT encode(sha256(convert_to(doc::text, 'UTF8')), 'hex')
$$;

CREATE FUNCTION qa6_owned(owner_id bigint, kind text, key text) RETURNS boolean
LANGUAGE sql AS $$
    SELECT EXISTS (SELECT FROM trusted_qa_run_entities WHERE run_id=owner_id
        AND entity_type=kind AND entity_id=key AND cleanup_state='active')
$$;

CREATE FUNCTION qa6_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'QA6_FORBIDDEN_%', TG_TABLE_NAME;
END
$$;

CREATE FUNCTION qa6_capture() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public SET timezone = 'UTC' AS $$
DECLARE
    r trusted_qa_runs%ROWTYPE;
    doc jsonb := to_jsonb(NEW);
    kind text := TG_TABLE_NAME;
    key_name text := CASE WHEN kind='booking_counter' THEN 'year' ELSE 'id' END;
    item text := doc->>key_name;
    old_key text := to_jsonb(OLD)->>key_name;
    marker text;
BEGIN
    SELECT q.* INTO STRICT r FROM trusted_qa_runs q JOIN qa6_control b ON b.run=q.id
        WHERE q.source='isolated_lead_qa_v1' AND q.business_context='event_genix'
          AND q.operator_user_id=b.owner_id AND q.required_user_id=b.owner_id AND q.expires_at<=b.deadline
          AND q.test_customer_marker='QA6-' || substr(q.run_id,5)
          AND current_database()='qa6_test_' || substr(q.run_id,5) FOR UPDATE OF q;
    IF TG_OP='DELETE' THEN
        IF r.state='cleanup_pending' THEN
            UPDATE trusted_qa_run_entities SET cleanup_state='cleaned', updated_at=now()
             WHERE run_id=r.id AND entity_type=kind AND entity_id=old_key
               AND cleanup_state='active' AND payload->>'digest'=qa6_digest(to_jsonb(OLD));
            IF FOUND THEN RETURN NULL; END IF;
        END IF;
        RAISE EXCEPTION 'QA6_DELETE';
    END IF;
    -- Booking deletion also clears leads.booking_id and recalculates customer totals.
    IF r.state='cleanup_pending' AND TG_OP='UPDATE' AND old_key=item AND (
        (kind='customers' AND (doc - ARRAY['total_bookings','total_spent','last_visit','updated_at']) =
            (to_jsonb(OLD) - ARRAY['total_bookings','total_spent','last_visit','updated_at']))
        OR (kind='leads' AND doc->>'booking_id' IS NULL AND
            (doc - ARRAY['booking_id','updated_at']) = (to_jsonb(OLD) - ARRAY['booking_id','updated_at'])
        AND EXISTS (SELECT FROM trusted_qa_run_entities WHERE run_id=r.id
            AND entity_type='bookings' AND entity_id=to_jsonb(OLD)->>'booking_id')))
    THEN
        UPDATE trusted_qa_run_entities SET payload=jsonb_build_object('digest',qa6_digest(doc))
         WHERE run_id=r.id AND entity_type=kind AND entity_id=item AND cleanup_state='active'
           AND payload->>'digest'=qa6_digest(to_jsonb(OLD));
        IF FOUND THEN RETURN NULL; END IF;
    END IF;
    IF r.state<>'active' OR r.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'QA6_CLOSED_%_%_%',kind,TG_OP,pg_trigger_depth(); END IF;
    marker := r.test_customer_marker || ' ';
    IF (doc ? 'business_context' AND doc->>'business_context' IS DISTINCT FROM r.business_context)
       OR (kind='booking_banquet_links' AND (NOT qa6_owned(r.id,'bookings',doc->>'booking_a_id')
           OR NOT qa6_owned(r.id,'bookings',doc->>'booking_b_id')))
       OR (kind='history' AND NOT coalesce((
            (doc->>'action'='create' AND qa6_owned(r.id,'bookings',doc#>>'{data,id}'))
            OR (doc->>'action'='booking_shared_room_link_created'
                AND qa6_owned(r.id,'bookings',doc#>>'{data,booking_id}')
                AND qa6_owned(r.id,'bookings',doc#>>'{data,target_booking_id}'))),false))
       OR (kind='user_action_log' AND (doc->>'username' IS DISTINCT FROM
            (SELECT username FROM users WHERE id=r.required_user_id)
            OR coalesce(doc->>'action','') NOT IN ('api:POST','api:DELETE')
            OR coalesce(doc->>'target','') !~ '^/([0-9]+(/link-customer)?)?$'))
       OR kind='outbox_events'
       OR (kind='leads' AND NOT coalesce(starts_with(doc->>'client_name', marker), false))
       OR (kind='customers' AND NOT coalesce(starts_with(doc->>'name', marker), false))
       OR (kind IN ('lines_by_date','bookings') AND (doc->>'line_id' IS DISTINCT FROM r.run_id
           OR doc->>'date' IS DISTINCT FROM r.allowed_date::text))
       OR (kind='bookings' AND (doc->>'program_id' IS DISTINCT FROM r.required_program_id
           OR doc->>'room_resource_id' IS DISTINCT FROM r.required_room_resource_id
           OR doc->>'skip_notification' IS DISTINCT FROM 'true' OR doc->>'status' IS DISTINCT FROM 'preliminary' OR coalesce(doc->>'time','') NOT IN ('14:00','16:00') OR doc->>'duration' IS DISTINCT FROM '60'
           OR NOT qa6_owned(r.id,'customers',doc->>'customer_id')))
       OR (kind IN ('lead_interactions','lead_customer_links','lead_event_preferences')
           AND NOT qa6_owned(r.id,'leads',doc->>'lead_id'))
       OR (kind='lead_interactions' AND doc->>'user_id' IS NOT NULL AND doc->>'user_id'<>r.required_user_id::text)
       OR (doc->>'lead_id' IS NOT NULL AND NOT qa6_owned(r.id,'leads',doc->>'lead_id'))
       OR (doc->>'customer_id' IS NOT NULL AND NOT qa6_owned(r.id,'customers',doc->>'customer_id'))
       OR (doc->>'booking_id' IS NOT NULL AND NOT qa6_owned(r.id,'bookings',doc->>'booking_id'))
    THEN RAISE EXCEPTION 'QA6_SCOPE_%',kind; END IF;
    IF TG_OP='INSERT' THEN
        IF (SELECT count(*) FROM trusted_qa_run_entities WHERE run_id=r.id AND entity_type=kind) >= TG_ARGV[0]::int
            OR (SELECT count(*) FROM trusted_qa_run_entities WHERE run_id=r.id) >= r.max_entity_count
        THEN RAISE EXCEPTION 'QA6_LIMIT'; END IF;
        INSERT INTO trusted_qa_run_entities (run_id,entity_type,entity_id,payload)
            VALUES (r.id,kind,item,jsonb_build_object('digest',qa6_digest(doc)));
    ELSE
        UPDATE trusted_qa_run_entities SET payload=jsonb_build_object('digest',qa6_digest(doc)),updated_at=now()
            WHERE run_id=r.id AND entity_type=kind AND entity_id=item AND old_key=item
              AND cleanup_state='active' AND payload->>'digest'=qa6_digest(to_jsonb(OLD));
        IF NOT FOUND THEN RAISE EXCEPTION 'QA6_UNOWNED_%',kind; END IF;
    END IF;
    RETURN NULL;
END
$$;
