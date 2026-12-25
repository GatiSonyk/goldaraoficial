-- Version 1. Transactional commerce core. No access to the CRM database.
CREATE TABLE skus (
 environment text NOT NULL CHECK (environment IN ('test','live')),
 sku text NOT NULL CHECK (sku ~ '^[a-z0-9-]{1,80}$'),
 name text NOT NULL CHECK (length(name) BETWEEN 1 AND 250),
 active boolean NOT NULL,
 price_cents bigint NOT NULL CHECK (price_cents BETWEEN 1 AND 9000000000000),
 installments_max smallint CHECK (installments_max BETWEEN 1 AND 12),
 stock_on_hand integer NOT NULL CHECK (stock_on_hand >= 0),
 stock_reserved integer NOT NULL DEFAULT 0 CHECK (stock_reserved >= 0 AND stock_reserved <= stock_on_hand),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (environment,sku)
);
CREATE TABLE orders (
 environment text NOT NULL CHECK (environment IN ('test','live')),
 id uuid NOT NULL,
 request_key uuid NOT NULL,
 request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
 status text NOT NULL DEFAULT 'creating' CHECK (status IN ('creating','pending','approved','refunded','review','cancelled')),
 reservation_state text NOT NULL DEFAULT 'held' CHECK (reservation_state IN ('held','consumed','released')),
 subtotal_cents bigint NOT NULL CHECK (subtotal_cents BETWEEN 1 AND 900000000000000),
 shipping_cents bigint NOT NULL CHECK (shipping_cents BETWEEN 0 AND 9000000000000),
 total_cents bigint GENERATED ALWAYS AS (subtotal_cents + shipping_cents) STORED,
 currency char(3) NOT NULL DEFAULT 'BRL' CHECK (currency='BRL'),
 customer jsonb NOT NULL CHECK (jsonb_typeof(customer)='object'),
 fulfillment jsonb NOT NULL CHECK (jsonb_typeof(fulfillment)='object'),
 attribution jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(attribution)='object'),
 preference_id text,
 payment_url text,
 preference_expires_at timestamptz,
 approved_payment_id text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(environment,id),
 UNIQUE(environment,request_key),
 CHECK (status NOT IN ('approved','refunded') OR (reservation_state='consumed' AND approved_payment_id IS NOT NULL)),
 CHECK (status <> 'cancelled' OR reservation_state='released')
);
CREATE UNIQUE INDEX orders_preference_unique ON orders(environment,preference_id) WHERE preference_id IS NOT NULL;
CREATE UNIQUE INDEX orders_approved_payment_unique ON orders(environment,approved_payment_id) WHERE approved_payment_id IS NOT NULL;
CREATE INDEX orders_status_idx ON orders(environment,status,created_at DESC);
CREATE TABLE order_items (
 environment text NOT NULL,
 order_id uuid NOT NULL,
 sku text NOT NULL,
 name text NOT NULL,
 quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10),
 unit_price_cents bigint NOT NULL CHECK (unit_price_cents > 0),
 installments_max smallint CHECK (installments_max BETWEEN 1 AND 12),
 PRIMARY KEY(environment,order_id,sku),
 FOREIGN KEY(environment,order_id) REFERENCES orders(environment,id),
 FOREIGN KEY(environment,sku) REFERENCES skus(environment,sku)
);
CREATE INDEX order_items_sku_idx ON order_items(environment,sku);
CREATE TABLE stock_movements (
 environment text NOT NULL,
 order_id uuid NOT NULL,
 sku text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('reserve','consume','release')),
 quantity integer NOT NULL CHECK(quantity>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(environment,order_id,sku,kind),
 FOREIGN KEY(environment,order_id,sku) REFERENCES order_items(environment,order_id,sku)
);
CREATE TABLE payment_attempts (
 environment text NOT NULL,
 payment_id text NOT NULL CHECK(payment_id ~ '^[0-9]{1,30}$'),
 order_id uuid NOT NULL,
 status text NOT NULL CHECK(status IN ('pending','approved','rejected','cancelled','in_process','authorized','refunded','charged_back')),
 amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
 refunded_cents bigint NOT NULL DEFAULT 0 CHECK(refunded_cents>=0),
 currency char(3) NOT NULL CHECK(currency='BRL'),
 provider_updated_at timestamptz NOT NULL,
 PRIMARY KEY(environment,payment_id),
 FOREIGN KEY(environment,order_id) REFERENCES orders(environment,id)
);
CREATE INDEX payment_attempts_order_idx ON payment_attempts(environment,order_id,status);
CREATE TABLE payment_reviews (
 environment text NOT NULL,
 order_id uuid NOT NULL,
 payment_id text NOT NULL,
 reason text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(environment,order_id,payment_id,reason),
 FOREIGN KEY(environment,order_id) REFERENCES orders(environment,id)
);
CREATE TABLE closure_checks (
 environment text NOT NULL,
 order_id uuid NOT NULL,
 preference_id text NOT NULL,
 evidence_reference text NOT NULL,
 verified_at timestamptz NOT NULL,
 PRIMARY KEY(environment,order_id),
 FOREIGN KEY(environment,order_id) REFERENCES orders(environment,id)
);
CREATE TABLE outbox (
 environment text NOT NULL CHECK(environment IN ('test','live')),
 id uuid NOT NULL,
 event_key text NOT NULL,
 event_type text NOT NULL,
 payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','leased','sent','dead')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts >= 0),
 available_at timestamptz NOT NULL DEFAULT now(),
 lease_token uuid,
 leased_until timestamptz,
 last_error_code text,
 created_at timestamptz NOT NULL DEFAULT now(),
 sent_at timestamptz,
 PRIMARY KEY(environment,id),
 UNIQUE(environment,event_key),
 CHECK (state <> 'leased' OR (lease_token IS NOT NULL AND leased_until IS NOT NULL))
);
CREATE INDEX outbox_ready_idx ON outbox(environment,state,available_at,leased_until);
