# User guide

## Accounts

Press **Add account** at the bottom of the accounts column or in Settings > Accounts, then choose **Gmail** or **Other mail**. The panel shows the steps, with buttons to the pages you need. It stays open while you are in your browser.

- **Gmail, Simple setup**: your address and an app password. 2-Step Verification must be on. What to do if it does not work: [GOOGLE_SETUP.md](GOOGLE_SETUP.md).
- **Gmail, Advanced (Google sign-in)**: sign in on Google's page through your own Google Cloud project instead.
- **Other mail**: pick your provider and follow its steps; the servers are filled in. For any other address choose **Another provider**; the servers are guessed and can be changed under **Server settings**. **Test connection** checks both servers.
- **Tuta** (under Other mail): opens Tuta's own website inside the app, because Tuta does not let other mail apps connect. Its unread count shows in the column.
- **Yahoo website** (under Other mail): Yahoo does not offer app passwords to every account. If your Account Security page has no **Create app password** button, this opens Yahoo's own website inside the app and you sign in there with your normal Yahoo password (the Sign in with Google button does not work there). Yahoo's page looks and behaves like in a browser, so the app's message list, sections and picture settings do not apply to it. Reload leads back to the mail if you end up on another Yahoo page. If you can get an app password, **Yahoo Mail** is the better choice.

Outlook.com, Hotmail and Microsoft 365 cannot be added: Microsoft does not let mail apps sign in with a password.

Gmail accounts are listed first, other mail below the line. Drag an account to move it, or right-click it for Move up / Move down, Sign in again, settings and Remove. Click an account to show its folders.

## Reading

Click a folder to list its messages; the newest are at the top and more load as you scroll. Click a message to preview it on the right, double-click (or Enter) to open it in a window of its own. Every row has, from left to right, a tick box, an envelope to mark the message read or unread, a star and a bin (in Trash: tick box, Restore and Delete forever). Dates show the day as well, such as "Yesterday 19 Dec"; Settings > Reading can shorten them to the date only.

**Pictures.** Pictures sent inside a message always show. Pictures that a message only links to, as most newsletters do, are blocked until you press **Show pictures** or **Always for this sender**, because loading them can tell the sender that you opened the message. To always load them, choose Settings > Reading > Pictures in messages > **Always show**.

**Right-click** selected text to copy it, a link to open or copy it, or a picture to copy it.

**Several messages.** Tick their boxes, or use Ctrl-click and Shift-click (Shift also works on the boxes). The box in the row under the search box, after Gmail's sections, selects every message shown (scroll down first to load more). With two or more ticked, their actions appear in that row: read/unread, star, delete and clear; in Trash, Restore and Delete forever. Deleted messages disappear at once; the list fills up again when you pause.

**Links.** Pointing at a link in a message shows, at the bottom of the message, where it really goes and what a click does: a click opens web links in your browser and mail links in a new message. Check the address before you click a link that claims to be from your bank or similar.

Keys in the list: ↑ ↓ (or J K) move, Enter opens, R reply, A reply all, F forward, U read/unread, S star, Delete moves to Trash (Shift+Delete deletes for good), Ctrl+A selects all, Ctrl/Shift-click selects several. F5 checks for new mail, Ctrl+N writes a message.

**Filter.** The button beside the search box shows only **Unread**, **Read** or **Starred** messages. It works together with search and with Gmail's sections, and goes back to All when you open another folder. Under Unread, the message you are reading stays in the list until you leave it.

**Stars** are kept by the mail server, so a star set here also shows in Gmail on the web and on your phone, and the other way round. Gmail accounts have a **Starred** folder above Trash with every starred message, also those outside the Inbox; taking a star off there removes the message from that folder only. If it says that Gmail does not show the folder, open Settings > Labels on gmail.com and tick **Show in IMAP** next to Starred.

## Gmail sections

A Gmail Inbox opens on **Primary**. The row above the list shows Gmail's other sections, if they hold mail: **Promotions**, **Social**, **Updates** and **Forums**. A dot means new mail since you last opened that section here. The unread number and notifications count Primary only. Searching covers the whole Inbox. Gmail does the sorting; to move a message to another section, use Gmail itself.

## Attachments

Click an attachment name to preview it in its own window, or the download arrow to save it. Settings > Attachments sets whether previews open in their own window or in the preview column (**Back to message** or Esc returns to the message), and whether you are asked where to save.

## Writing

**Write** opens a new message from the selected account. Change the sender with **From**. **Cc** and **Bcc** show extra fields. Use the toolbar for bold, italics, lists, quotes and links, or switch to **Plain text**. The two lists at the start of the toolbar set the font and size: of the selected text, or of the whole message when nothing is selected. The default for new messages, replies and forwards is in Settings > Reading > Writing. The font is sent with the message; recipients see it if they have it, otherwise a similar font. Inter, Albert Sans and Hanken Grotesk come with Central Station (Albert Sans and Hanken Grotesk have no Russian letters, which then show in another font). Fonts installed on your computer are offered too. Aptos is offered only when it is installed as a normal font: Microsoft Office keeps its own copy, which other programs cannot use. Attach with the paperclip or by dropping files on the window. Ctrl+Enter sends, Ctrl+S saves a draft (drafts are also saved automatically). Closing a changed message asks whether to keep it as a draft. Signatures are set per account (Settings > Accounts > Edit).

On Linux, spell checking is off until you turn it on in Settings > Privacy & security, because its dictionaries have to be downloaded. Spelling mistakes are underlined; right-click a word for suggestions or to add it to the dictionary. English is always checked. Add Russian, French, Spanish or German in the right-click menu under **Spelling**, or in Settings > Privacy & security. A dictionary your system does not have is downloaded once from Google's servers; your text never leaves the computer.

## Trash

In Trash you can **Restore** to the Inbox or **Delete forever**. Right-click Trash in the column, or use the button above the list, to empty it.

## Appearance

Settings > Appearance: system, light or dark mode, a light and a dark theme, accent colour, interface size, density and how selected, unread and read messages look. The moon/sun button in the title bar switches light and dark (Ctrl+Shift+L).

## Tray, start-up and updates

Settings > Window & startup: tray icon, keep running when closed, start at login, desktop and launcher shortcuts. With "Keep running when closed" on, the X button hides the window in the tray, and the app keeps checking for mail; click the tray icon to bring it back, and choose Quit in the tray icon's menu to close it completely. The minimise button keeps the window on the taskbar, with its running line. On Linux, "Minimise to the tray" can make minimising hide the window too.

If Gmail (Google sign-in) says that Google asked to slow down, the app waits and tries again by itself for up to a minute. Settings > About & updates: check at start (on by default), check now, skipped version.
