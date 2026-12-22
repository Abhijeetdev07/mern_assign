-- Migration 003 used `WHERE content IS NOT NULL`, so existing rows stayed NULL.
-- Copy `body` into `content` for all notes that still have NULL content.
UPDATE notes SET content = body WHERE content IS NULL;
