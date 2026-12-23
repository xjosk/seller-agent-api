CREATE INDEX whatsapp_conversation_events_admin_profile
  ON whatsapp_conversation_events (conversation_id, id DESC)
  WHERE type = 'MESSAGE_CREATED' AND NULLIF(btrim(data #>> '{contact,profile,name}'), '') IS NOT NULL;
