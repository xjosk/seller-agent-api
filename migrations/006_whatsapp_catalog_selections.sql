CREATE TABLE whatsapp_catalog_selections (
  whatsapp_sender_id TEXT PRIMARY KEY CHECK (btrim(whatsapp_sender_id) <> ''),
  catalog_date DATE NOT NULL,
  article_ids TEXT[] NOT NULL CHECK (cardinality(article_ids) > 0)
);
