CREATE TABLE whatsapp_order_close_prompts (
  whatsapp_sender_id TEXT PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES orders (id)
);
