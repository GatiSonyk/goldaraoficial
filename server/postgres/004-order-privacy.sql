-- V4: record the policy/contract version and optional-choice context separately.
-- Existing rows have unknown historical evidence: do not manufacture retroactive consent.
ALTER TABLE orders ADD COLUMN privacy_context jsonb NOT NULL DEFAULT '{}'::jsonb
 CHECK(jsonb_typeof(privacy_context)='object');
