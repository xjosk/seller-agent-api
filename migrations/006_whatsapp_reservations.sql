CREATE TABLE whatsapp_senders (
  whatsapp_sender_id TEXT PRIMARY KEY CHECK (btrim(whatsapp_sender_id) <> '')
);

CREATE TABLE whatsapp_reservation_orders (
  folio BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  whatsapp_sender_id TEXT NOT NULL REFERENCES whatsapp_senders,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  article_ids TEXT[] NOT NULL CHECK (cardinality(article_ids) > 0),
  article_names TEXT[] NOT NULL CHECK (cardinality(article_names) = cardinality(article_ids)),
  confirmation_message_id TEXT NOT NULL,
  delivery_destination TEXT CHECK (btrim(delivery_destination) <> ''),
  delivery_phone_number TEXT CHECK (btrim(delivery_phone_number) <> ''),
  confirmation_received_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'pending',
  expires_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancellation_reason TEXT,
  UNIQUE (whatsapp_sender_id, confirmation_message_id)
);

CREATE TABLE whatsapp_reservation_confirmations (
  whatsapp_sender_id TEXT PRIMARY KEY REFERENCES whatsapp_senders,
  article_ids TEXT[] NOT NULL CHECK (cardinality(article_ids) > 0),
  article_names TEXT[],
  cleanup_reason TEXT CHECK (cleanup_reason IN ('confirmed', 'cancelled', 'unavailable')),
  confirmation_message_id TEXT,
  CHECK ((cleanup_reason IS NOT DISTINCT FROM 'confirmed') = (confirmation_message_id IS NOT NULL)),
  FOREIGN KEY (whatsapp_sender_id, confirmation_message_id)
    REFERENCES whatsapp_reservation_orders (whatsapp_sender_id, confirmation_message_id)
);
