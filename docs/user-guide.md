# Nuvora user guide

What Nuvora can do, and where to find it. The names in **bold** are the ones on the screen.

- [Install](#install)
- [Accounts](#accounts)
- [Smart lanes](#smart-lanes)
- [Read and tidy up](#read-and-tidy-up)
- [Search](#search)
- [Write](#write)
- [Calendar](#calendar)
- [Contacts](#contacts)
- [Privacy](#privacy)
- [Backup and import](#backup-and-import)
- [Settings](#settings)
- [Shortcuts](#shortcuts)
- [When something is wrong](#when-something-is-wrong)

## Install

Published versions are on the [releases page](https://github.com/plune-ai/nuvora/releases). There
are files for Windows, macOS and Linux. They are not signed yet, so your system warns about them.

If there is no release yet, or you want to build it yourself, the [README](../README.md) says how.

Your mail is not in the folder of the program. Removing the program keeps it here:

| System  | Folder                                         |
| ------- | ---------------------------------------------- |
| Windows | `%LOCALAPPDATA%\ai.plune.nuvora`               |
| macOS   | `~/Library/Application Support/ai.plune.nuvora` |
| Linux   | `~/.local/share/ai.plune.nuvora`               |

## Accounts

**Add account…** in the sidebar connects a mailbox. Add as many as you like.

- **Google** and **Microsoft** open your browser, and you sign in there.
- For another mailbox, enter the address and the password. Nuvora looks up the servers of your
  provider. If it does not know them, enter them yourself, and use **Test connection**.
- Some providers want an app password instead of your usual one. You create it on their site.

IMAP keeps the mail on the server and shows the same state on every device. POP3 fetches the mail
and leaves a copy on the server.

**All accounts** shows everything in one list. Click an account to see only its mail.

To remove an account, open **Accounts** and choose **Remove…**. Its mail and its keys leave this
computer. The mail on the server stays.

## Smart lanes

A lane is a view of your mail. It moves nothing.

| Lane            | Shows                                              |
| --------------- | -------------------------------------------------- |
| **Inbox**       | The inboxes of all accounts                        |
| **Today**       | What arrived today                                 |
| **Waiting**     | Mail you sent that nobody has answered             |
| **Drafts**      | Messages you have not finished                     |
| **Snoozed**     | Messages that come back later                      |
| **Attachments** | Mail with files                                    |
| **Newsletters** | Mail from mailing lists                            |
| **Mentions**    | Mail addressed directly to you                     |
| **Purchases**   | Orders and receipts                                |
| **Travel**      | Trips and bookings                                 |

**More lanes** opens the rest. The pin next to a lane keeps it in the sidebar. Purchases and Travel
look for English words in the subject and the sender, and they do it on your computer.

## Read and tidy up

- **Snooze** hides a message until the time you choose.
- Right-click a message for more: labels, another folder, blocking its sender.
- Drag a message to a folder to move it.
- **Rules** sort new mail when it arrives. **Run on the inbox** applies a rule to the mail you have.
- **Open in window** puts a message in a window of its own. **Print** prints it.
- **Speed read** shows the text one word at a time.

## Search

Press `/` and type. Nuvora searches the mail that is on your computer, so it also works without a
connection. The filters narrow the result to an account, a folder, a period or mail with files.
**Files** looks for attachments by name.

## Write

**New message** opens the composer. After **Send** you have ten seconds to press **Undo**.

- **Send later…** sends at the time you choose. Nuvora has to be running then.
- Without a connection the message waits in the **Outbox** and goes out later. If Nuvora cannot
  know whether a message has left, it says **May have been sent** and leaves the decision to you.
- **Signatures** and **Templates** save typing. A template can have fields that you fill in.
- **Drive…** attaches a file from Google Drive. Google asks for your permission the first time.

## Calendar

**Calendar** shows a day, a week or a month.

- An invitation in a message has a card below the text. **Accept**, **Maybe** or **Decline** goes to
  the organizer.
- **New event** stays on this computer, or goes to the online calendar you choose.
- **Connect** shows the events of a Google or Microsoft account. **Add a calendar…** adds a CalDAV
  server.
- To change an event that is in an online calendar, open it where it lives.

Reminders appear while Nuvora is running.

## Contacts

People you write with appear in **Contacts** by themselves. You can add your own, put them into
groups and export them. **Connect** also shows the address book of a Google or Microsoft account.
Nuvora does not change it.

## Privacy

- Your mail is on your computer. Nuvora has no server of its own.
- Passwords and sign-in keys are in the keychain of your system, not in the mail database.
- Pictures from the network are blocked, because they tell the sender that you opened the message.
  **Show images** loads them once, and you can allow a sender for good. Nuvora names the tracking
  pixels it finds.
- There are no analytics and no crash reports.

## Backup and import

**Backup…** copies all your mail into a folder you choose. Passwords are not in it. **Restore a
backup…** goes back to such a copy; your current mail is kept in the folder `previous`, inside the
folder from [Install](#install).

**Import…** takes in files of other programs: `.eml` and `.mbox` for mail, `.vcf` for contacts and
`.ics` for events.

## Settings

**Settings** turns the notifications about new mail on and off. They appear only while you are not
looking at Nuvora. It also decides whether Nuvora keeps running, with an icon in the tray, when you
close its window.

## Shortcuts

| Key       | Does                         |
| --------- | ---------------------------- |
| `↓` `↑`   | Next and previous message    |
| `c`       | New message                  |
| `r` `a`   | Reply, reply all             |
| `f`       | Forward                      |
| `e`       | Archive                      |
| `#`       | Move to Trash                |
| `u`       | Read or unread               |
| `s`       | Star                         |
| `/`       | Search                       |
| `]` `[`   | Next and previous account    |
| `?`       | Show the shortcuts           |

**Shortcuts** in the sidebar changes every key, and has a set with the keys of Gmail.

## When something is wrong

- **Sync error:** open **Accounts**. When a sign-in has expired, it offers **Sign in again**. Your
  mail stays where it is.
- **A message has not left:** look into the **Outbox**. It gives the reason and lets you try again.
- **Nuvora does not start:** it says why in a window. Only one copy can work with a profile.
- For anything else, [open an issue](https://github.com/plune-ai/nuvora/issues/new). Please leave out
  passwords and private mail.
