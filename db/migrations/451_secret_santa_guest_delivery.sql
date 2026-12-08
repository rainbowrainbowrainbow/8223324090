-- MIGRATION_KIND: schema
-- SAFETY: Adds nullable guest profile fields and an empty table for hashed delivery keys. Existing envelopes keep their keys.
-- ROLLBACK: Retain these fields and the delivery lookup on application rollback so issued links continue to work.

ALTER TABLE secret_santa_participants
    ADD COLUMN IF NOT EXISTS delivery_contact varchar(160),
    ADD COLUMN IF NOT EXISTS interests varchar(400),
    ADD COLUMN IF NOT EXISTS avoid_gifts varchar(400);

CREATE TABLE IF NOT EXISTS secret_santa_delivery_keys (
    key_hash text PRIMARY KEY,
    participant_id integer NOT NULL REFERENCES secret_santa_participants(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS secret_santa_delivery_participant_idx ON secret_santa_delivery_keys(participant_id);
