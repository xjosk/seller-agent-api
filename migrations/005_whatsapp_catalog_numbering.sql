CREATE TABLE whatsapp_catalog_numbering (
  whatsapp_sender_id TEXT NOT NULL CHECK (btrim(whatsapp_sender_id) <> ''),
  catalog_date DATE NOT NULL,
  numbered_article_ids TEXT[] NOT NULL,
  PRIMARY KEY (whatsapp_sender_id, catalog_date)
);

CREATE TABLE whatsapp_catalog_pages (
  whatsapp_sender_id TEXT PRIMARY KEY CHECK (btrim(whatsapp_sender_id) <> ''),
  catalog_date DATE NOT NULL,
  article_ids TEXT[] NOT NULL CHECK (cardinality(article_ids) > 0)
);
