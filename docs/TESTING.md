# Testing

## Automated

No suite uses a real account.

| Suite | Command | Covers |
| --- | --- | --- |
| Unit | `npm test` | IPC allow-list, preferences, theme contrast, message cleaning, building and parsing mail, Bcc per account type, Gmail against a fake API, Google sign-in flow, presets, Tuta network rules, updater, spreadsheet formulas |
| IMAP/SMTP | `npm test` (needs `openssl`) | The provider against local servers: list, search, read, mark, Trash, restore, delete, drafts, send, Sent copy, pushed new mail, deleting and inbox sections on a Gmail-like server |
| End-to-end | `npm run test:e2e` (Linux: under `xvfb-run -a`) | The real app with a throw-away profile: the Add account panel, add an account, read, blocked images, attachments in a window and in the preview column, reply and send, Trash, themes, Gmail sections, no password or message text in any file of the profile |

Screenshots go to `test/.artifacts/` (not committed).

## By hand, before a release

These need real accounts, so only the owner can do them, on their own computer. Never put real addresses or mail in the repository.

**Gmail**
- [ ] Add two accounts with app passwords ([GOOGLE_SETUP.md](GOOGLE_SETUP.md)); both sit above the line and are still signed in after a restart.
- [ ] A sent message appears **once** in Sent.
- [ ] After saving a draft several times and deleting it, no copies are left in All Mail on gmail.com.
- [ ] Inbox sections hold the same messages as on gmail.com, and new mail in Promotions gives a dot but no notification.
- [ ] Optional, Advanced: Google sign-in with your own client.
- [ ] Send a message with someone in **Bcc**: it arrives, and the other recipients cannot see the Bcc address.
- [ ] Reply: the answer lands in the same conversation on gmail.com.
- [ ] Star a message here: it is starred on gmail.com, and in **Starred**. Take the star off in either place.
- [ ] Delete and restore: the message is back in the **Inbox**.
- [ ] Draft: save, reopen, send; it leaves Drafts. Delete forever and empty Trash.
- [ ] Attachments, search, new-mail notification.

**Other mail (IMAP)**
- [ ] Add an account with an app password; send, receive, delete, restore.
- [ ] Right after starting the app, without opening a folder, a new message raises a notification.

**Tuta**
- [ ] Sign in, restart: still signed in.
- [ ] After a restart, the unread count shows without clicking the account.
- [ ] Notifications appear, and stop when turned off in Settings > Notifications.

**Yahoo website**
- [ ] Sign in (also with a code or robot check), restart: still signed in.
- [ ] Read, write, send, open and download an attachment.
- [ ] The unread count matches; a link in a message opens the browser.

**Windows**
- [ ] The installer asks for the folder; installing on another drive works; desktop and Start menu shortcuts.
- [ ] Tray icon, unread badge, start at login, close to tray.
- [ ] Attachments open in a window and in the preview column, also after resizing and with a different interface size.
- [ ] Portable exe keeps its data next to itself.

**Arch / Omarchy**
- [ ] pacman package and AppImage start under Hyprland; the window frame looks right.
- [ ] Sign-ins survive a restart with `gnome-keyring` unlocked.

**Updates**
- [ ] From the second release on: the app offers the new version, checks it and installs it.
