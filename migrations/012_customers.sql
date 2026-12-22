CREATE TABLE customers (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  whatsapp_sender_id TEXT NOT NULL UNIQUE REFERENCES whatsapp_senders,
  custom_name TEXT CHECK (btrim(custom_name) <> ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ
);

CREATE INDEX customers_active_idx ON customers (id DESC) WHERE archived_at IS NULL;

ALTER TABLE whatsapp_reservation_payments
  DROP CONSTRAINT whatsapp_reservation_payments_check3,
  ADD CONSTRAINT whatsapp_reservation_payments_verification_check CHECK (
    status <> 'verified' OR verified_at IS NOT NULL OR (
      resolution_reason IS NOT DISTINCT FROM 'administratively_confirmed'
      AND resolved_at IS NOT NULL AND amount IS NULL
    )
  );
