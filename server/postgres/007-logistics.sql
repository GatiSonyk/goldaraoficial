-- Additive: one local simulated consignment per order. Live multi-volume
-- provider shipments require their own mapping before real label purchasing.
CREATE TABLE logistics_shipments (
 environment text NOT NULL CHECK(environment='test'),
 order_id uuid NOT NULL,
 id uuid NOT NULL,
 state text NOT NULL CHECK(state IN ('label_ready','posted','delivered','exception')),
 tracking_code text NOT NULL CHECK(tracking_code ~ '^DEMO-[0-9a-f]{16}$'),
 revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 poll_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(environment,order_id),
 UNIQUE(environment,id),
 UNIQUE(environment,tracking_code),
 FOREIGN KEY(environment,order_id) REFERENCES orders(environment,id)
);
CREATE TABLE logistics_events (
 environment text NOT NULL CHECK(environment='test'),
 order_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>=0),
 state text NOT NULL CHECK(state IN ('label_ready','posted','delivered','exception')),
 actor text NOT NULL CHECK(length(actor) BETWEEN 1 AND 120),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(environment,order_id,revision),
 FOREIGN KEY(environment,order_id) REFERENCES logistics_shipments(environment,order_id)
);
ALTER TABLE shop_admin_audit DROP CONSTRAINT shop_admin_audit_action_check;
ALTER TABLE shop_admin_audit ADD CONSTRAINT shop_admin_audit_action_check CHECK(action IN ('login','logout','product_create','product_update','settings_update','integration_update','upload','order_view','fulfillment_update','simulation_payment','simulation_logistics'));
ALTER TABLE shop_integration_secrets DROP CONSTRAINT shop_integration_secrets_name_check;
ALTER TABLE shop_integration_secrets ADD CONSTRAINT shop_integration_secrets_name_check CHECK(name IN ('MP_ACCESS_TOKEN','MP_WEBHOOK_SECRET','MELHOR_ENVIO_TOKEN','MELHOR_ENVIO_USER_AGENT','MELHOR_ENVIO_WEBHOOK_SECRET'));
