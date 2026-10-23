# Nuvora user guide

Everything you need to run Nuvora day to day. The app is local-first: your mail
lives on this machine, and nothing is sent anywhere except your own mail servers
(and Google, if you connect its calendar).

## First run

1. Launch Nuvora — the **Add account** screen appears.
2. Pick your provider:
   - **Google** or **Microsoft** — sign in in your system browser. Nuvora never sees
     your password.
   - **Other mailbox** — enter IMAP/SMTP settings. Most providers are detected
     automatically from your address; you can also choose the **POP3** protocol if
     your provider offers nothing else.
3. The first sync runs immediately — progress shows under the toolbar.

## AI help (optional)

Set three environment variables before launching — `AI_PROVIDER` (anthropic, openai or
openrouter), the matching API key (`ANTHROPIC_API_KEY` / `OPENAI_API_KEY` /
`OPENROUTER_API_KEY`) and `AI_MODEL` — and two violet buttons appear:

- **✨ Summarize** in a conversation condenses the whole thread into a few sentences.
- **✨ Draft reply** in the quick-reply box writes a draft you edit before sending.

The key stays on this machine (in the main process); the mail text goes only to the
provider you configured. Without these variables the buttons simply don't appear.

## Reading and replying

- Click a message to open its thread in the reading pane.
- **Reply / Reply all / Forward** sit above the message; a quick inline reply box
  opens right under the message.
- **Print**, **Export** (saves an .eml file) and **Open in window** (keeps this mail
  visible while you scan others) are in the same row.

## Staying organized

- **Star**, archive or move messages from the row or the reading pane.
- **Snooze** hides a message until a time you pick; it returns to the inbox then.
- **Rules** (sidebar) file incoming mail automatically — by sender, subject,
  attachments or any combination.
- **Import mail…** brings messages from another client (.eml, .mbox) and contacts
  (.vcf) into the account you pick.
- **Calendar** (sidebar) keeps your own events — day/week/month, reminders, and
  invitations from the mail you can answer with one click.

## Accounts

- **Add account…** connects another mailbox any time. Re-running sign-in for an
  account whose Google login expired refreshes it — nothing is lost.
- **Backup…** copies your mail database and attachments to a folder you choose.
  Do it now and then. **Restore** puts a chosen backup back: Nuvora stages it, closes,
  and applies it on the next launch — the current store is kept in a safety folder, so
  a restore is reversible. Restores work on the machine that made the backup.
- Settings (**⚙ Close / theme** rows in the sidebar) — the theme follows your system
  or can be pinned light/dark; closing the window can quit the app or hide it to the
  tray.

## If something goes wrong

- **Google sign-in expired** — you'll see a clear message; use _Add account…_ and
  sign in again. Your mail is not affected.
- **Queued mail** (an offline send) waits in the outbox and goes out on reconnect —
  the pill in the corner shows how much is waiting.
- **Calendar says "API not enabled"** — the Google account's project needs the
  Calendar API enabled in the Google Cloud Console; the error links the exact page.
- Deeper logs live at `%APPDATA%/nuvora/logs` (Windows), `~/Library/Application
Support/nuvora/logs` (macOS), `~/.config/nuvora/logs` (Linux) — attach them when
  reporting a problem.
