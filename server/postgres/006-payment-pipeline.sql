-- Additive migration. Payment jobs and staff notifications share the durable outbox.
ALTER TABLE orders ADD COLUMN preference_started_at timestamptz;
ALTER TABLE orders ADD COLUMN payment_poll_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX orders_payment_poll_idx ON orders(environment,payment_poll_at)
 WHERE preference_id IS NOT NULL OR preference_started_at IS NOT NULL;
CREATE TABLE admin_notification_reads (
 environment text NOT NULL,
 event_id uuid NOT NULL,
 read_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(environment,event_id),
 FOREIGN KEY(environment,event_id) REFERENCES outbox(environment,id)
);
CREATE INDEX outbox_notifications_idx ON outbox(environment,event_type,created_at DESC);
