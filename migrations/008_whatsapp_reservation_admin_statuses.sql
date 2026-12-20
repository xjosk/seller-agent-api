ALTER TABLE whatsapp_reservation_orders
  DROP CONSTRAINT whatsapp_reservation_orders_status_check,
  ADD CONSTRAINT whatsapp_reservation_orders_status_check
    CHECK (status IN ('pending_admin_confirmation', 'confirmed', 'cancelled', 'unavailable'));
