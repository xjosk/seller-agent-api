CREATE TABLE order_items (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  cell_phone_article_id BIGINT,
  computer_article_id BIGINT,
  smart_glasses_article_id BIGINT,
  CONSTRAINT orders_cell_phone_article_fk
    FOREIGN KEY (cell_phone_article_id) REFERENCES cell_phone_articles (id) ON DELETE RESTRICT,
  CONSTRAINT orders_computer_article_fk
    FOREIGN KEY (computer_article_id) REFERENCES computer_articles (id) ON DELETE RESTRICT,
  CONSTRAINT orders_smart_glasses_article_fk
    FOREIGN KEY (smart_glasses_article_id) REFERENCES smart_glasses_articles (id) ON DELETE RESTRICT,
  CHECK (num_nonnulls(cell_phone_article_id, computer_article_id, smart_glasses_article_id) = 1),
  UNIQUE (order_id, cell_phone_article_id),
  UNIQUE (order_id, computer_article_id),
  UNIQUE (order_id, smart_glasses_article_id)
);

INSERT INTO order_items (order_id, cell_phone_article_id, computer_article_id, smart_glasses_article_id)
SELECT id, cell_phone_article_id, computer_article_id, smart_glasses_article_id FROM orders;

ALTER TABLE orders
  DROP COLUMN cell_phone_article_id,
  DROP COLUMN computer_article_id,
  DROP COLUMN smart_glasses_article_id;
