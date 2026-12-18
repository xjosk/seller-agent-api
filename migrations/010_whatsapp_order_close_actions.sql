ALTER TABLE whatsapp_order_close_prompts
  ADD COLUMN action TEXT NOT NULL DEFAULT 'confirm' CHECK (action IN ('confirm', 'cancel'));

ALTER TABLE whatsapp_order_close_attempts
  ADD COLUMN action TEXT NOT NULL DEFAULT 'confirm' CHECK (action IN ('confirm', 'cancel'));
