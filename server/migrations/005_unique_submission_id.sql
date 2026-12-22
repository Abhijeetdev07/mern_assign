-- Prevent duplicate leads when the same form submission_id is sent more than once.
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_submission_id
ON leads (submission_id)
WHERE submission_id IS NOT NULL;
