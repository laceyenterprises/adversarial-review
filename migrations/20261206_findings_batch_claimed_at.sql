-- FINDINGSCATCHUP-02: when a batch was claimed, so the per-repository claim
-- window survives restarts. Written on insert; launched_at is set at dispatch
-- and day has no time of day, so neither can answer "claimed within the interval".
-- Existing rows are backfilled with the latest instant their day allows, capped
-- at the migration time, so a pre-migration claim never opens a window early.
ALTER TABLE finding_batches ADD COLUMN claimed_at TEXT;
UPDATE finding_batches SET claimed_at=min(day||'T23:59:59.999Z',strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  WHERE claimed_at IS NULL;
