-- Migration v16 — remove the embedded Google Calendar built-in (#222).
--
-- Signed out (every integration runs in its own isolated session), calendar.google.com opens
-- Google's sign-in / Workspace onboarding inside the app's main pane — a dead end, and a
-- duplicate of the first-party Calendar panel (#45/#50), which reads the same data with the
-- account's own tokens. The built-in is removed from the seed; this deletes the row an earlier
-- launch already created, so existing installs stop listing it too.
--
-- Custom integrations are untouched, and anyone who genuinely wants the web app can re-add it
-- as a custom integration (a user-chosen URL in the same isolated-partition mechanism).

DELETE FROM integrations WHERE id = 'google-calendar';
