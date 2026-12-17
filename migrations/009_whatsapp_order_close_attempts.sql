CREATE TABLE whatsapp_order_close_attempts (
  whatsapp_sender_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  order_id BIGINT REFERENCES orders (id),
  ignored BOOLEAN NOT NULL,
  reply TEXT,
  needs_cleanup BOOLEAN NOT NULL DEFAULT FALSE,
  sent BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (whatsapp_sender_id, message_id)
);

CREATE INDEX whatsapp_order_close_cleanup_idx
  ON whatsapp_order_close_attempts (whatsapp_sender_id) WHERE needs_cleanup;
