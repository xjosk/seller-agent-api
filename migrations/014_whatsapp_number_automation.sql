CREATE TABLE whatsapp_number_automation (
  business_id TEXT NOT NULL CHECK (btrim(business_id) <> ''),
  waba_id TEXT NOT NULL CHECK (btrim(waba_id) <> ''),
  phone_number_id TEXT NOT NULL CHECK (btrim(phone_number_id) <> ''),
  status TEXT NOT NULL DEFAULT 'UNVALIDATED' CHECK (status IN ('UNVALIDATED', 'ENABLED', 'BLOCKED')),
  version BIGINT NOT NULL DEFAULT 0 CHECK (version >= 0),
  reason TEXT NOT NULL CHECK (btrim(reason) <> ''),
  actor TEXT NOT NULL CHECK (btrim(actor) <> ''),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (business_id, phone_number_id)
);

ALTER TABLE whatsapp_agent_jobs ADD COLUMN expected_number_version BIGINT NOT NULL DEFAULT 0;
ALTER TABLE whatsapp_agent_attempts ADD COLUMN expected_number_version BIGINT NOT NULL DEFAULT 0;

CREATE FUNCTION set_whatsapp_number_automation(
  target_business TEXT, target_waba TEXT, target_phone TEXT, expected_version BIGINT,
  target_status TEXT, change_reason TEXT, change_actor TEXT
) RETURNS BIGINT LANGUAGE plpgsql AS $$
DECLARE new_version BIGINT;
BEGIN
  IF target_status IS NULL OR target_status NOT IN ('BLOCKED', 'ENABLED') THEN
    RAISE EXCEPTION 'Invalid WhatsApp automation status';
  END IF;
  UPDATE whatsapp_number_automation
  SET status = target_status, version = version + 1, reason = change_reason,
    actor = change_actor, changed_at = clock_timestamp()
  WHERE business_id = target_business AND waba_id = target_waba AND phone_number_id = target_phone
    AND version = expected_version
  RETURNING version INTO new_version;
  IF new_version IS NULL THEN
    RAISE EXCEPTION 'Unknown WhatsApp scope or stale automation version';
  END IF;

  UPDATE whatsapp_agent_jobs j SET state = 'CANCELLED'
  FROM whatsapp_conversations c
  WHERE c.id = j.conversation_id AND c.business_id = target_business AND c.phone_number_id = target_phone
    AND j.expected_number_version <> new_version AND j.state IN ('PENDING', 'RUNNING');

  UPDATE whatsapp_agent_attempts a SET state = 'DISCARDED', updated_at = clock_timestamp()
  FROM whatsapp_agent_jobs j JOIN whatsapp_conversations c ON c.id = j.conversation_id
  WHERE j.id = a.job_id AND c.business_id = target_business AND c.phone_number_id = target_phone
    AND a.expected_number_version <> new_version AND a.state = 'PREPARED';

  RETURN new_version;
END;
$$;
