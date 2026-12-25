-- Local preview generation history, not Meta import receipts.
CREATE TABLE meta_export_history (
 environment text NOT NULL CHECK(environment IN ('test','live')),
 id uuid NOT NULL,
 revision text NOT NULL CHECK(revision ~ '^[0-9a-f]{64}$'),
 sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
 eligible integer NOT NULL CHECK(eligible > 0),
 pending integer NOT NULL CHECK(pending >= 0),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(environment,id)
);
CREATE INDEX meta_export_history_recent ON meta_export_history(environment,created_at DESC,id);
