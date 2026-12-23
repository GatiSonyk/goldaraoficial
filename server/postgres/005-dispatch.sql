-- Version 5: fulfillment workflow, optimistic revision and separate audit trail.
ALTER TABLE orders ADD COLUMN dispatch_status text NOT NULL DEFAULT 'pending'
 CHECK(dispatch_status IN ('pending','preparing','ready','collected','shipped','delivered'));
ALTER TABLE orders ADD COLUMN tracking_code text
 CHECK(tracking_code IS NULL OR tracking_code ~ '^[-.a-zA-Z0-9]{2,80}$');
ALTER TABLE orders ADD COLUMN dispatch_revision integer NOT NULL DEFAULT 0 CHECK(dispatch_revision>=0);
ALTER TABLE orders ADD COLUMN dispatch_updated_at timestamptz;
ALTER TABLE orders ADD CONSTRAINT dispatch_mode_check CHECK (
 dispatch_status IN ('pending','preparing') OR
 ((fulfillment->>'type'='pickup') AND dispatch_status IN ('ready','collected')) OR
 ((fulfillment->>'type'='shipping') AND dispatch_status IN ('shipped','delivered') AND tracking_code IS NOT NULL)
);
ALTER TABLE orders ADD CONSTRAINT tracking_shipping_only CHECK(tracking_code IS NULL OR fulfillment->>'type'='shipping');
CREATE TABLE dispatch_changes (
 environment text NOT NULL,
 order_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>0),
 from_status text NOT NULL,
 to_status text NOT NULL,
 tracking_changed boolean NOT NULL,
 actor text NOT NULL CHECK(length(actor) BETWEEN 1 AND 120),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(environment,order_id,revision),
 FOREIGN KEY(environment,order_id) REFERENCES orders(environment,id)
);
-- Test-only simulated payment actions share the same audited transaction.
ALTER TABLE shop_admin_audit DROP CONSTRAINT shop_admin_audit_action_check;
ALTER TABLE shop_admin_audit ADD CONSTRAINT shop_admin_audit_action_check CHECK(action IN ('login','logout','product_create','product_update','settings_update','integration_update','upload','order_view','fulfillment_update','simulation_payment'));
