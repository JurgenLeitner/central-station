# Changelog

## 1.0.2

- The X button with "Keep running when closed" hides the window in the tray again, as in 1.0.0, instead of minimising it (in 1.0.1 it did the same as the minimise button). The minimise button keeps the window on the taskbar. Quit from the tray icon's menu. "Start hidden in the tray" also hides the window again.

## 1.0.1

- Gmail with Google sign-in no longer runs into Google's "Quota exceeded" limit when you click quickly or delete messages one after another. Messages already listed are remembered and kept current through Gmail's change history (also for reading and starring on another device), so reloading a list costs a few requests instead of about fifty. Deleting, marking and starring change the rows in place; the list is topped up once when you pause, or straight away when only a few rows are left, and the counts are fetched once after the pause. If Google still asks to slow down, the app waits and tries again for up to a minute and says so, instead of showing an error.
- Every row has, from left to right, a tick box, an envelope to mark it read or unread, the star and the bin. In Trash: tick box, Restore and Delete forever.
- A select-all box in the row under the search box (after Gmail's sections, behind a "|"). With two or more messages ticked, their actions appear in that row: read/unread, star, delete and clear (in Trash: Restore and Delete forever). This replaces the bar above the list.
- The preview header no longer squeezes the sender into one letter per line when a message has both To and Cc.
- Pointing at a link in a message shows where it really goes and what a click does ("Click to open in your browser", or "Click to write to …" for mail links), in the preview column and in message windows.
- Windows: closing the window with "Keep running when closed" on now minimises it, so its taskbar icon stays with the line that shows it is running. Starting minimised at login does the same. On Linux the window still hides in the tray.
- Font and size pickers when writing, replying and forwarding, for the whole message or the selected text, and a default in Settings > Reading > Writing. The font is sent with the message, with similar fonts for recipients who do not have it. Inter, Albert Sans and Hanken Grotesk come with the app (Albert Sans and Hanken Grotesk have no Russian letters); fonts installed on the computer, such as Aptos, are offered too.
- Inter now includes Latin Extended and Cyrillic letters.

## 1.0.0

First release.

- Gmail with an app password (or, as an advanced option, Google sign-in through your own OAuth client), no account limit; IMAP/SMTP with presets for common providers, and Tuta, or Yahoo without an app password, as an embedded web view.
- Accounts column with Gmail above a separator, other mail below; drag or arrows to reorder.
- One Add account panel: Gmail or Other mail, with step-by-step instructions on screen for each provider.
- Gmail inbox sections: Primary by default, with Promotions, Social, Updates and Forums in a row above the list; unread count and notifications for Primary only.
- Inbox, Sent, Drafts and Trash per account; message list with search, multi-select and keyboard shortcuts; preview column; message windows on double-click.
- Compose with formatting or plain text, attachments (also by drag and drop), drafts with autosave, reply, reply all, forward, signatures.
- Attachment preview from Calyx, in its own window or in the preview column.
- Pictures sent inside a message always show; linked ones, backgrounds included, are blocked until allowed and then fetched without cookies; trusted senders.
- Right-click menu for copy, paste, links and pictures. Spell checking in English, Russian, French, Spanish and German.
- Stars on every row, a filter for unread, read and starred messages, and a Starred folder for Gmail.
- A delete icon on every row, and dates next to "Yesterday" and weekdays.
- Six themes (Porcelain by default) plus accent colours, density and list styles.
- Tray with unread count, notifications, start at login, shortcuts, `mailto:` handling.
- Encrypted header cache with a size budget; storage allowance and cleanup.
- Update check on every start, always asking before installing; checksum-verified.
- Windows installer that asks where to install, portable exe; AppImage, pacman and tar.gz for Linux.
