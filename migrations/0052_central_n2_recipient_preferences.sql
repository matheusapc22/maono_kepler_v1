-- Unnumbered local candidate; follows the Central N2 epoch candidate.
-- Preferences belong to the membership, not to tickets or inbox history.
CREATE TABLE central_notice_recipient_preferences (
  membership_id INTEGER PRIMARY KEY REFERENCES organization_users(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  resumed_at TEXT CHECK (resumed_at IS NULL OR julianday(resumed_at) IS NOT NULL)
);
