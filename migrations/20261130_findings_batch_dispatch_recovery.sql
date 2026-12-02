-- Consecutive initial dispatch failures with unproven keyed receipt custody.
ALTER TABLE finding_batches ADD COLUMN dispatch_unknown_streak INTEGER NOT NULL DEFAULT 0;

-- Verified before preparation submission so a lost receipt can still carry
-- the same attribution through the existing publisher dispatch.
ALTER TABLE finding_batches ADD COLUMN kb_source_agent TEXT;
