ALTER TABLE whatsapp_reservation_orders
  ADD COLUMN payment_reported_at TIMESTAMPTZ,
  ADD COLUMN confirmed_at TIMESTAMPTZ;

CREATE TABLE whatsapp_reservation_payments (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  folio BIGINT NOT NULL REFERENCES whatsapp_reservation_orders,
  message_id TEXT NOT NULL UNIQUE CHECK (btrim(message_id) <> ''),
  evidence_key TEXT NOT NULL UNIQUE CHECK (btrim(evidence_key) <> ''),
  evidence_media_type TEXT NOT NULL
    CHECK (evidence_media_type IN ('image/jpeg', 'image/png', 'application/pdf')),
  reported_at TIMESTAMPTZ NOT NULL,
  message_received_at TIMESTAMPTZ,
  report_outcome TEXT NOT NULL CHECK (report_outcome IN ('payment_review', 'reconciliation_required')),
  status TEXT NOT NULL CHECK (status IN (
    'reported', 'verified', 'rejected', 'reconciliation_required', 'refund_pending', 'refunded'
  )),
  amount NUMERIC CHECK (amount > 0 AND amount < 10000000000 AND scale(amount) <= 2),
  currency TEXT CHECK (currency ~ '^[A-Z]{3}$'),
  bank_reference TEXT CHECK (btrim(bank_reference) <> ''),
  receiving_account_id TEXT CHECK (btrim(receiving_account_id) <> ''),
  bank_transaction_id TEXT CHECK (btrim(bank_transaction_id) <> ''),
  verified_at TIMESTAMPTZ,
  reviewed_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  resolution_actor TEXT CHECK (btrim(resolution_actor) <> ''),
  resolution_reason TEXT CHECK (btrim(resolution_reason) <> ''),
  UNIQUE (folio, id),
  CONSTRAINT whatsapp_reservation_payments_bank_identity_key
    UNIQUE (receiving_account_id, bank_transaction_id),
  CHECK ((amount IS NULL) = (currency IS NULL)),
  CHECK (num_nonnulls(receiving_account_id, bank_transaction_id, verified_at) IN (0, 3)),
  CHECK (verified_at IS NULL OR amount IS NOT NULL),
  CHECK (status <> 'verified' OR verified_at IS NOT NULL),
  CHECK (num_nonnulls(resolved_at, resolution_actor, resolution_reason) IN (0, 3))
);

CREATE INDEX whatsapp_reservation_payments_folio_idx
  ON whatsapp_reservation_payments (folio, reported_at, id);
CREATE INDEX whatsapp_reservation_payments_review_idx
  ON whatsapp_reservation_payments (status, reviewed_at, reported_at, id);

CREATE TABLE whatsapp_reservation_payment_operations (
  operation_id TEXT PRIMARY KEY CHECK (btrim(operation_id) <> ''),
  folio BIGINT NOT NULL REFERENCES whatsapp_reservation_orders,
  payment_id BIGINT NOT NULL,
  actor TEXT NOT NULL CHECK (btrim(actor) <> ''),
  occurred_at TIMESTAMPTZ NOT NULL,
  reason TEXT NOT NULL CHECK (btrim(reason) <> ''),
  action TEXT NOT NULL CHECK (action IN ('report', 'confirm', 'reject', 'cancel', 'reconcile')),
  from_status TEXT,
  to_status TEXT NOT NULL,
  FOREIGN KEY (folio, payment_id) REFERENCES whatsapp_reservation_payments (folio, id)
);

CREATE INDEX whatsapp_reservation_payment_operations_folio_idx
  ON whatsapp_reservation_payment_operations (folio, occurred_at, operation_id);
