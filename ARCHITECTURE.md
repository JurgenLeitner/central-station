# Architecture

Electron 45 + TypeScript (compiled with `tsc`, no bundler).

## Main process (`src/main`)

- `index.ts`: start-up, IPC handlers, notifications, tray, actions.
- `mail-service.ts`: accounts, providers, polling, counts, caches, events to the UI.
- `providers/gmail.ts`: Gmail REST API (labels INBOX, SENT, DRAFT, TRASH; history for new mail). `providers/imap.ts`: ImapFlow for reading (special-use folder detection, IDLE on the Inbox) and Nodemailer for SMTP. `providers/presets.ts`: server settings for common providers.
- Gmail's inbox sections are not IMAP folders. The provider asks Gmail's search (`X-GM-RAW "category:…"`) which Inbox messages are in the other four; Primary is the rest, so nothing can go missing. The result stays in memory until the Inbox changes (5 minutes at most). If the server refuses, the whole Inbox is shown. The header cache keeps the first page of each opened section, and a dot means its newest message is unread and not on that page.
- Gmail normally uses the IMAP provider with an app password (`isGmailAccount` in `accounts.ts` groups it with the Gmail API accounts). Gmail only archives a message that is deleted outside Trash, so on servers with `X-GM-EXT-1` the provider moves it to Trash first and deletes it there. The Gmail API provider is used only for accounts added with the user's own OAuth client.
- `oauth.ts`: loopback + PKCE sign-in, token refresh, revoke.
- `mime.ts`: parse (mailparser) and build (Nodemailer's MailComposer) RFC 822 messages. Both providers fetch the full raw message so parsing is identical.
- `context-menu.ts`: right-click menu for text, links and pictures; spell checker languages.
- `render.ts`: sanitise bodies, inline allowed remote images, serve pages from memory.
- `cache.ts`: encrypted header cache on disk; in-memory message cache.
- `vault.ts`: secrets encrypted with `safeStorage`.
- `webaccounts.ts`: Tuta or Yahoo's website in a `WebContentsView` placed over the main area, loaded at start; unread count from the page title.
- Bcc: SMTP gets the recipients separately, so the header is left out. The Gmail API reads them from the headers, so it is kept there and Gmail removes it on delivery.
- `attachments.ts`, `window.ts`, `desktop.ts`, `integration.ts`, `updater.ts`, `storage.ts`, `security.ts`, `network.ts`: from Calyx, adapted.

## Renderer (`src/renderer`)

- `index.html` + `shell.ts`: accounts column, message list, preview, website host, toasts, badge.
- `settings.ts`: settings panel and the add-account flows.
- `message.html/ts`: a message in its own window. `compose.html/ts`: compose window.
- `viewer/`, `render/`: the attachment preview, in its own window or over the preview column (PDF.js, docx-preview, SheetJS, own PowerPoint renderer).

## Shared (`src/shared`)

IPC contract (`ipc.ts`, mirrored in `src/preload/shell.ts`; a test keeps them in sync), mail model, preferences, themes.

## Data flow

The UI asks for a folder page (`mail:list`). The main process answers from the encrypted header cache at once, then from the provider. Opening a message fetches its raw source, parses it, renders a cleaned page at `cstation://mail/<id>` and returns the URL with headers and attachment info. Polling (1 to 15 minutes) and IMAP IDLE update counts and raise notifications for new unread Inbox mail.
