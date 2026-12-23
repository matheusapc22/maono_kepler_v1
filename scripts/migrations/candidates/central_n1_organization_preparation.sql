-- Unnumbered release candidate. Validate on disposable SQLite only.
-- A NULL value preserves every existing organization and the prior behavior.
ALTER TABLE organizations ADD COLUMN central_prepared_at TEXT;
