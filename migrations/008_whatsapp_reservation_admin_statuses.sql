ALTER TABLE whatsapp_reservation_orders
  ALTER COLUMN created_at SET DEFAULT clock_timestamp(),
  ADD CONSTRAINT whatsapp_reservation_orders_status_check
    CHECK (status IN ('pending', 'awaiting_payment', 'payment_review', 'confirmed', 'expired', 'cancelled')),
  ADD CHECK (status NOT IN ('awaiting_payment', 'payment_review', 'expired') OR expires_at IS NOT NULL),
  ADD CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancellation_reason IS NOT NULL));

CREATE INDEX whatsapp_reservation_orders_expiry_idx
  ON whatsapp_reservation_orders (status, expires_at, folio);

CREATE INDEX whatsapp_reservation_orders_pending_articles_idx
  ON whatsapp_reservation_orders USING GIN (article_ids) WHERE status = 'pending';

CREATE TABLE whatsapp_reservation_conflict_jobs (
  folio BIGINT PRIMARY KEY REFERENCES whatsapp_reservation_orders,
  approved_at TIMESTAMPTZ NOT NULL,
  last_folio BIGINT NOT NULL DEFAULT 0,
  completed_at TIMESTAMPTZ
);

CREATE INDEX whatsapp_reservation_conflict_jobs_open_idx
  ON whatsapp_reservation_conflict_jobs (approved_at, folio) WHERE completed_at IS NULL;

CREATE TABLE whatsapp_reservation_items (
  folio BIGINT NOT NULL REFERENCES whatsapp_reservation_orders,
  article_id BIGINT NOT NULL,
  article_name TEXT NOT NULL,
  unit_price_mxn NUMERIC(10,2) NOT NULL CHECK (unit_price_mxn > 0),
  cell_phone_id BIGINT REFERENCES cell_phone_articles ON DELETE SET NULL,
  computer_id BIGINT REFERENCES computer_articles ON DELETE SET NULL,
  smart_glasses_id BIGINT REFERENCES smart_glasses_articles ON DELETE SET NULL,
  PRIMARY KEY (folio, article_id),
  CHECK (num_nonnulls(cell_phone_id, computer_id, smart_glasses_id) <= 1),
  CHECK (article_id = COALESCE(cell_phone_id, computer_id, smart_glasses_id, article_id))
);

CREATE INDEX whatsapp_reservation_items_article_idx ON whatsapp_reservation_items (article_id);
CREATE INDEX whatsapp_reservation_items_phone_idx ON whatsapp_reservation_items (cell_phone_id);
CREATE INDEX whatsapp_reservation_items_computer_idx ON whatsapp_reservation_items (computer_id);
CREATE INDEX whatsapp_reservation_items_glasses_idx ON whatsapp_reservation_items (smart_glasses_id);

CREATE FUNCTION require_reservation_item_link() RETURNS trigger AS $$
BEGIN
  IF num_nonnulls(NEW.cell_phone_id, NEW.computer_id, NEW.smart_glasses_id) <> 1 THEN
    RAISE EXCEPTION 'A new reservation item must reference a device' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER whatsapp_reservation_items_require_link
BEFORE INSERT ON whatsapp_reservation_items
FOR EACH ROW EXECUTE FUNCTION require_reservation_item_link();

CREATE TABLE whatsapp_reservation_transitions (
  folio BIGINT NOT NULL REFERENCES whatsapp_reservation_orders,
  operation_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  reason TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  PRIMARY KEY (folio, operation_id, to_status)
);

CREATE TABLE whatsapp_reservation_outbox (
  folio BIGINT NOT NULL REFERENCES whatsapp_reservation_orders,
  event_type TEXT NOT NULL
    CHECK (event_type IN ('payment_authorized', 'payment_confirmed', 'request_rejected', 'article_unavailable')),
  amount_mxn NUMERIC(12,2),
  destination TEXT CHECK (btrim(destination) <> ''),
  custom_text TEXT CHECK (btrim(custom_text) <> ''),
  chat_received_at TIMESTAMPTZ,
  delivery_state TEXT NOT NULL DEFAULT 'pending'
    CHECK (delivery_state IN ('pending', 'uncertain', 'sent', 'skipped', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (folio, event_type),
  CHECK (
    (event_type IN ('request_rejected', 'article_unavailable') AND amount_mxn IS NULL)
    OR (event_type IN ('payment_authorized', 'payment_confirmed') AND amount_mxn IS NOT NULL AND amount_mxn > 0)
  )
);

CREATE INDEX whatsapp_reservation_outbox_pending_idx
  ON whatsapp_reservation_outbox (folio) WHERE delivery_state = 'pending';
