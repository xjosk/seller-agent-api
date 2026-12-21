ALTER TABLE whatsapp_reservation_orders
  ADD CONSTRAINT whatsapp_reservation_orders_status_check
    CHECK (status IN ('pending', 'waitlisted', 'awaiting_payment', 'payment_review', 'confirmed', 'expired', 'cancelled')),
  ADD CHECK (status NOT IN ('awaiting_payment', 'payment_review', 'expired') OR expires_at IS NOT NULL),
  ADD CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancellation_reason IS NOT NULL));

CREATE INDEX whatsapp_reservation_orders_expiry_idx
  ON whatsapp_reservation_orders (status, expires_at, folio);
CREATE INDEX whatsapp_reservation_orders_queue_idx
  ON whatsapp_reservation_orders (created_at, folio) WHERE status = 'waitlisted';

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

CREATE TABLE whatsapp_reservation_promotion_turns (
  folio BIGINT NOT NULL REFERENCES whatsapp_reservation_orders,
  message_id TEXT NOT NULL,
  acquired BOOLEAN NOT NULL,
  PRIMARY KEY (folio, message_id)
);

CREATE TABLE whatsapp_reservation_outbox (
  folio BIGINT NOT NULL REFERENCES whatsapp_reservation_orders,
  event_type TEXT NOT NULL CHECK (event_type = 'payment_authorized'),
  amount_mxn NUMERIC(12,2) NOT NULL CHECK (amount_mxn > 0),
  channel TEXT NOT NULL CHECK (channel IN ('turn', 'template')),
  turn_message_id TEXT,
  delivery_state TEXT NOT NULL DEFAULT 'pending'
    CHECK (delivery_state IN ('pending', 'uncertain', 'sent', 'skipped')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (folio, event_type),
  CHECK ((channel = 'turn') = (turn_message_id IS NOT NULL))
);

CREATE INDEX whatsapp_reservation_outbox_pending_idx
  ON whatsapp_reservation_outbox (folio) WHERE delivery_state = 'pending';
