-- V3: isolated persistent admin sessions, throttling, audit and encrypted secrets.
CREATE TABLE shop_admin_sessions (
 environment text NOT NULL CHECK(environment IN ('test','live')),
 scope text NOT NULL CHECK(scope ~ '^[0-9a-f]{64}$'),
 token_hash text NOT NULL CHECK(token_hash ~ '^[0-9a-f]{64}$'),
 credential_fingerprint text NOT NULL CHECK(credential_fingerprint ~ '^[0-9a-f]{64}$'),
 username text NOT NULL CHECK(length(username) BETWEEN 1 AND 120),
 expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(environment,scope,token_hash)
);
CREATE INDEX shop_admin_sessions_expiry ON shop_admin_sessions(environment,scope,expires_at);
CREATE TABLE shop_admin_login_windows (
 environment text NOT NULL CHECK(environment IN ('test','live')),
 scope text NOT NULL CHECK(scope ~ '^[0-9a-f]{64}$'),
 bucket text NOT NULL CHECK(bucket ~ '^[0-9a-f]{64}$'),
 attempts integer NOT NULL CHECK(attempts BETWEEN 1 AND 35),
 expires_at timestamptz NOT NULL,
 PRIMARY KEY(environment,scope,bucket)
);
CREATE INDEX shop_admin_login_expiry ON shop_admin_login_windows(environment,scope,expires_at);
CREATE TABLE shop_admin_audit (
 environment text NOT NULL CHECK(environment IN ('test','live')),
 id uuid NOT NULL,
 actor text NOT NULL CHECK(length(actor) BETWEEN 1 AND 120),
 action text NOT NULL CHECK(action IN ('login','logout','product_create','product_update','settings_update','integration_update','upload','order_view','fulfillment_update')),
 object_id text NOT NULL DEFAULT '' CHECK(length(object_id)<=120),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(environment,id)
);
CREATE INDEX shop_admin_audit_recent ON shop_admin_audit(environment,created_at DESC);
CREATE TABLE shop_integration_secrets (
 environment text NOT NULL CHECK(environment IN ('test','live')),
 name text NOT NULL CHECK(name IN ('MP_ACCESS_TOKEN','MP_WEBHOOK_SECRET','MELHOR_ENVIO_TOKEN','MELHOR_ENVIO_USER_AGENT')),
 key_version smallint NOT NULL DEFAULT 1 CHECK(key_version=1),
 iv bytea NOT NULL CHECK(octet_length(iv)=12),
 tag bytea NOT NULL CHECK(octet_length(tag)=16),
 ciphertext bytea NOT NULL CHECK(octet_length(ciphertext) BETWEEN 1 AND 32768),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(environment,name)
);
