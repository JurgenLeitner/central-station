# Central Station

One light desktop window for all your mail: several Gmail accounts, other IMAP mail (Yahoo, iCloud, GMX, Fastmail, your own domain and more) and Tuta. For Windows 11 and Arch Linux / Omarchy.

![Main window](docs/screenshot.png)

## What it does

- **Accounts column**: Gmail accounts at the top, other mail below a line. Drag to reorder, or use Move up / Move down.
- **Four folders per account**: Inbox, Sent, Drafts and Trash, nothing else.
- **Gmail sections**: Inbox shows Primary; Promotions, Social, Updates and Forums are one click away above the list.
- **Three columns**: accounts, message list, preview. Double-click a message to open it in its own window.
- **Attachments** open in a preview window (PDF, Word, Excel, PowerPoint, images, text, CSV, audio, video, archives), held in memory, never saved unless you choose to.
- **Full mail**: write, reply, reply all, forward, drafts, attachments, delete, restore, delete forever, empty Trash, search.
- **Tuta** runs its own web app inside the window (Tuta has no IMAP), in an isolated session that can only talk to Tuta. **Yahoo** can be shown the same way if Yahoo gives you no app password.
- **Colour schemes**: six themes, light and dark, accent colours, density and list styles.
- **Desktop integration**: tray icon with unread count, notifications, start at login, desktop and Start menu / launcher shortcuts, `mailto:` links.
- **Updates**: checked on every start; you are asked before anything is installed.

## Light by design

There is no local mailbox. Messages and attachments are fetched when you open them and kept in memory. On disk there are only settings, encrypted sign-ins, a small encrypted cache of recent message headers (so folders open instantly, 50 MB at most by default) and Tuta's own web data. You set the overall allowance in Settings > Storage. See [STORAGE.md](STORAGE.md).

## Getting started

1. Install: [docs/INSTALL.md](docs/INSTALL.md). The Windows installer asks where to install.
2. Press **Add account** at the bottom of the accounts column, choose **Gmail** or **Other mail** and follow the steps on screen.
3. For Gmail, make an app password on Google's site and paste it in, about a minute per account: [docs/GOOGLE_SETUP.md](docs/GOOGLE_SETUP.md).

Most other providers also need an **app password** rather than your normal password. Central Station fills in the server settings for common providers and links to their help page.

## Privacy and security

No analytics, telemetry, crash reporting or AI. Message bodies are sanitised and shown in a frame that cannot run scripts or load anything; remote images are blocked until you allow them and are then fetched without cookies. Spelling is checked on your computer; a missing dictionary is downloaded once from Google. Sign-ins are encrypted with your system's key store. Details in [SECURITY.md](SECURITY.md).

## Documentation

[User guide](docs/USER_GUIDE.md) · [Install](docs/INSTALL.md) · [Adding Gmail](docs/GOOGLE_SETUP.md) · [Architecture](ARCHITECTURE.md) · [Design](DESIGN.md) · [Testing](docs/TESTING.md) · [Security](SECURITY.md) · [Storage](STORAGE.md) · [Development](DEVELOPMENT.md) · [Changelog](CHANGELOG.md)

## Licence

GPL-3.0-or-later. See [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md). Not affiliated with Google, Yahoo or Tuta.
