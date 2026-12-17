CREATE TYPE order_status AS ENUM ('pending', 'confirmed', 'cancelled');

CREATE TABLE orders (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  whatsapp_sender_id TEXT NOT NULL CHECK (btrim(whatsapp_sender_id) <> ''),
  status order_status NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cell_phone_article_id BIGINT,
  computer_article_id BIGINT,
  smart_glasses_article_id BIGINT,
  CONSTRAINT orders_cell_phone_article_fk
    FOREIGN KEY (cell_phone_article_id) REFERENCES cell_phone_articles (id) ON DELETE RESTRICT,
  CONSTRAINT orders_computer_article_fk
    FOREIGN KEY (computer_article_id) REFERENCES computer_articles (id) ON DELETE RESTRICT,
  CONSTRAINT orders_smart_glasses_article_fk
    FOREIGN KEY (smart_glasses_article_id) REFERENCES smart_glasses_articles (id) ON DELETE RESTRICT,
  CONSTRAINT orders_exactly_one_article
    CHECK (num_nonnulls(cell_phone_article_id, computer_article_id, smart_glasses_article_id) = 1)
);

CREATE UNIQUE INDEX orders_pending_sender_idx ON orders (whatsapp_sender_id)
  WHERE status = 'pending';
