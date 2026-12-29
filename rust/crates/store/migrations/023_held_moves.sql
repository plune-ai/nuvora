-- Undo (#489): a move waits for a few seconds before the server hears of it. Until then the
-- message stays in its folder with `deleted = 1`, and `send_at` says when the move may run.
ALTER TABLE outbox_queue ADD COLUMN message_id INTEGER
  REFERENCES messages(id) ON DELETE SET NULL;
CREATE INDEX idx_outbox_message_id ON outbox_queue (message_id) WHERE message_id IS NOT NULL;
