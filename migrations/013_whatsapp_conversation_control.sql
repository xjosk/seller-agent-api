CREATE TABLE whatsapp_conversations (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_id TEXT NOT NULL CHECK (btrim(business_id) <> ''),
  phone_number_id TEXT NOT NULL CHECK (btrim(phone_number_id) <> ''),
  customer_id TEXT NOT NULL CHECK (btrim(customer_id) <> ''),
  legacy_sender_id TEXT UNIQUE,
  mode TEXT NOT NULL CHECK (mode IN ('BOT_ACTIVE', 'HUMAN_ACTIVE')),
  revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
  mode_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  mode_changed_by TEXT NOT NULL,
  pause_reason TEXT,
  resumed_at TIMESTAMPTZ,
  last_human_message_at TIMESTAMPTZ,
  UNIQUE (business_id, phone_number_id, customer_id),
  UNIQUE (business_id, phone_number_id, id),
  CHECK ((mode = 'HUMAN_ACTIVE') = (pause_reason IS NOT NULL))
);

CREATE TABLE whatsapp_conversation_aliases (
  business_id TEXT NOT NULL,
  phone_number_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('BSUID', 'PHONE')),
  value TEXT NOT NULL CHECK (btrim(value) <> ''),
  conversation_id BIGINT NOT NULL,
  PRIMARY KEY (business_id, phone_number_id, kind, value),
  FOREIGN KEY (business_id, phone_number_id, conversation_id)
    REFERENCES whatsapp_conversations (business_id, phone_number_id, id)
);

CREATE TABLE whatsapp_conversation_messages (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES whatsapp_conversations,
  meta_message_id TEXT,
  reply_to_message_id BIGINT,
  direction TEXT NOT NULL CHECK (direction IN ('INBOUND', 'OUTBOUND')),
  origin TEXT NOT NULL CHECK (origin IN ('CUSTOMER', 'BOT', 'BUSINESS_APP', 'ADMIN_NOTIFICATION')),
  type TEXT NOT NULL,
  content JSONB,
  provider_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decision TEXT NOT NULL CHECK (decision IN (
    'QUEUED', 'SUPPRESSED_HUMAN_MODE', 'INELIGIBLE', 'IDENTITY_UNRESOLVED', 'CONFIRMED'
  )),
  CHECK ((origin = 'CUSTOMER') = (direction = 'INBOUND')),
  CHECK ((origin = 'BOT') = (reply_to_message_id IS NOT NULL)),
  FOREIGN KEY (conversation_id, reply_to_message_id) REFERENCES whatsapp_conversation_messages (conversation_id, id),
  UNIQUE (conversation_id, meta_message_id),
  UNIQUE (conversation_id, id)
);

CREATE TABLE whatsapp_conversation_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_id TEXT NOT NULL,
  phone_number_id TEXT NOT NULL,
  conversation_id BIGINT,
  type TEXT NOT NULL,
  semantic_key TEXT NOT NULL,
  data JSONB,
  result TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, phone_number_id, type, semantic_key),
  FOREIGN KEY (business_id, phone_number_id, conversation_id)
    REFERENCES whatsapp_conversations (business_id, phone_number_id, id)
);

CREATE TABLE whatsapp_agent_jobs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id BIGINT NOT NULL,
  message_id BIGINT NOT NULL UNIQUE,
  expected_revision BIGINT NOT NULL CHECK (expected_revision >= 0),
  state TEXT NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING', 'RUNNING', 'DONE', 'CANCELLED', 'FAILED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at TIMESTAMPTZ,
  claim_count INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (conversation_id, message_id) REFERENCES whatsapp_conversation_messages (conversation_id, id)
);

CREATE INDEX whatsapp_agent_jobs_ready ON whatsapp_agent_jobs (available_at, id)
  WHERE state IN ('PENDING', 'RUNNING');
CREATE INDEX whatsapp_agent_jobs_conversation ON whatsapp_agent_jobs (conversation_id, id);

CREATE TABLE whatsapp_agent_attempts (
  job_id BIGINT NOT NULL REFERENCES whatsapp_agent_jobs,
  action_key TEXT NOT NULL,
  revision BIGINT NOT NULL CHECK (revision >= 0),
  state TEXT NOT NULL CHECK (state IN ('PREPARED', 'STARTED', 'CONFIRMED', 'DISCARDED', 'UNCERTAIN')),
  result JSONB,
  external_id TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, action_key)
);

CREATE TABLE whatsapp_conversation_control_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES whatsapp_conversations,
  previous_mode TEXT CHECK (previous_mode IN ('BOT_ACTIVE', 'HUMAN_ACTIVE')),
  new_mode TEXT NOT NULL CHECK (new_mode IN ('BOT_ACTIVE', 'HUMAN_ACTIVE')),
  revision BIGINT NOT NULL CHECK (revision >= 0),
  actor TEXT NOT NULL,
  reason TEXT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  operation_id TEXT,
  UNIQUE (conversation_id, revision),
  UNIQUE (conversation_id, operation_id)
);

-- Same-mode commands have a durable result without creating a transition.
CREATE TABLE whatsapp_conversation_control_operations (
  business_id TEXT NOT NULL,
  phone_number_id TEXT NOT NULL,
  conversation_id BIGINT NOT NULL,
  operation_id TEXT NOT NULL CHECK (btrim(operation_id) <> ''),
  request JSONB NOT NULL,
  result JSONB NOT NULL,
  PRIMARY KEY (business_id, phone_number_id, operation_id),
  FOREIGN KEY (business_id, phone_number_id, conversation_id)
    REFERENCES whatsapp_conversations (business_id, phone_number_id, id)
);
