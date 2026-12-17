ALTER TABLE whatsapp_catalog_selections
  ADD COLUMN pending_step TEXT,
  ADD COLUMN selected_article_id TEXT,
  ADD CONSTRAINT whatsapp_catalog_selections_follow_up_check CHECK (
    (pending_step IS NULL AND selected_article_id IS NULL)
    OR (pending_step IS NOT NULL AND (
      (pending_step IN ('choose_detail_number', 'choose_add_number') AND selected_article_id IS NULL)
      OR (pending_step IN ('choose_action', 'offer_photo') AND selected_article_id IS NOT NULL
        AND selected_article_id = ANY (article_ids))
    ))
  );
