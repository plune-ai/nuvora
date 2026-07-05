-- Incremental sync flag mirror (#83).
--
-- Initial sync (#79) only mirrored \Seen and \Flagged. A CONDSTORE flag sweep must also
-- reconcile \Answered and \Deleted so the local store reflects server-side flag changes
-- (replied-to, marked-for-expunge) — add the two missing 0|1 columns.
ALTER TABLE messages ADD COLUMN answered INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
