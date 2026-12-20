ALTER TABLE whatsapp_catalog_selections
  DROP CONSTRAINT whatsapp_catalog_selections_pkey,
  DROP CONSTRAINT whatsapp_catalog_selections_article_ids_check,
  ADD PRIMARY KEY (whatsapp_sender_id, catalog_date),
  ADD COLUMN numbered_article_ids TEXT[] NOT NULL DEFAULT '{}';

UPDATE whatsapp_catalog_selections
SET numbered_article_ids = article_ids;
