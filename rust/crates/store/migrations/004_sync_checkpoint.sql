-- Migration v4 — initial-sync progress checkpoint per folder (#82).
--
-- The sync loop fetches a folder's envelopes newest-first in pages and commits each
-- page atomically (#79). After a committed page it records the page's resume floor in
-- `sync_cursor` (the page's lowest UID), so a user cancel or a crash resumes strictly
-- below it — no re-fetch of committed pages, no half-written state. `initial_synced`
-- flips to 1 once a folder's whole sweep completes, so a resumed run skips folders that
-- are already done instead of re-listing them from the top.
ALTER TABLE folders ADD COLUMN sync_cursor    INTEGER;
ALTER TABLE folders ADD COLUMN initial_synced INTEGER NOT NULL DEFAULT 0;
