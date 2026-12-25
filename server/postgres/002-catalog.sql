-- Version 2: canonical catalog/stock, draft products and administrative adjustments.
ALTER TABLE skus ALTER COLUMN price_cents DROP NOT NULL;
ALTER TABLE skus ADD CONSTRAINT sku_active_requires_price CHECK (NOT active OR price_cents IS NOT NULL);

CREATE TABLE catalog_state (
 environment text PRIMARY KEY CHECK (environment IN ('test','live')),
 revision uuid NOT NULL,
 merchant jsonb NOT NULL CHECK (jsonb_typeof(merchant)='object'),
 fulfillment jsonb NOT NULL CHECK (jsonb_typeof(fulfillment)='object'),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE catalog_products (
 environment text NOT NULL,
 sku text NOT NULL,
 metadata jsonb NOT NULL CHECK (jsonb_typeof(metadata)='object'),
 PRIMARY KEY(environment,sku),
 FOREIGN KEY(environment,sku) REFERENCES skus(environment,sku),
 FOREIGN KEY(environment) REFERENCES catalog_state(environment),
 CHECK (NOT (metadata ?| ARRAY['stock','stockAvailable','stockCommitted','active','priceCents','installmentsMax','id']))
);
CREATE TABLE catalog_stock_adjustments (
 environment text NOT NULL,
 id uuid NOT NULL,
 sku text NOT NULL,
 before_on_hand integer NOT NULL CHECK(before_on_hand>=0),
 after_on_hand integer NOT NULL CHECK(after_on_hand>=0),
 reserved integer NOT NULL CHECK(reserved>=0 AND reserved<=before_on_hand AND reserved<=after_on_hand),
 actor text NOT NULL CHECK(length(actor) BETWEEN 1 AND 120),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(environment,id),
 FOREIGN KEY(environment,sku) REFERENCES skus(environment,sku)
);
