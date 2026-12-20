# Security

## Reporting

Please open a private security advisory on GitHub (Security > Report a vulnerability) rather than a public issue.

## Design

- **No shared credentials.** Gmail uses an app password, which the user can cancel in their Google Account at any time; it gives access to all mail in that account. As an advanced option it uses an OAuth client from the user's own Google Cloud project, the desktop loopback flow (127.0.0.1, random port) with PKCE and a `state` check. The normal Google password is never needed. Refresh tokens, app passwords, IMAP passwords and the Google client secret are stored in `vault.bin`, encrypted with Electron `safeStorage` (Windows DPAPI, Linux Secret Service). On Linux, if only the plain-text fallback is available, secrets stay in memory and nothing secret is written.
- **TLS only.** IMAP and SMTP require direct TLS or STARTTLS (never plain text), TLS 1.2 or newer, certificates verified.
- **Renderer isolation.** All app pages are served from the custom `cstation://` scheme with a strict CSP, `contextIsolation`, `sandbox`, no Node.js, and a preload that exposes only an allow-listed `invoke`/`on` bridge. IPC handlers check the sending frame; sensitive ones only answer the main window.
- **Message bodies.** HTML is cleaned with sanitize-html in the main process (no scripts, forms, frames, event handlers, `javascript:` links), then served from memory at `cstation://mail/<random id>` with `default-src 'none'; img-src data:; script-src 'none'` and shown in an `<iframe sandbox>` without `allow-scripts` or `allow-same-origin`. Remote images, CSS backgrounds included, are removed; if the user allows them, the main process fetches them over https only, through a cookie-less session, and inlines them as `data:` URLs, so the page itself never touches the network. Links open in the default browser; `mailto:` opens the compose window.
- **Attachments** are held in memory and shown by the Calyx viewer in its own sandboxed page, either in a separate window or over the preview column. A temporary copy is written only for "Open in another app" and is deleted when the viewer closes, at quit and at the next start.
- **Tuta** runs in a `WebContentsView` with its own persistent partition, no preload and a request filter that allows only Tuta's hosts (plus https images in mail, as Tuta decides). Navigation elsewhere opens the default browser. Its page may show notifications (only while notifications are on in Settings), write text to the clipboard and go full screen; every other permission is denied. Tuta accounts load when the app starts, so their unread count and notifications work before you open them.
- **Yahoo website accounts** work the same way and are limited to Yahoo's hosts (`yahoo.com`, `yahoo.net`, `yimg.com`, `yahooapis.com`, `oath.com`), https images, and Google's reCAPTCHA paths, which Yahoo may use at sign-in. Advertising and tracking scripts from other companies are therefore not loaded. The password is typed on Yahoo's page; the app never sees or stores it. Each website account can only navigate within its own service.
- **Updates** come only from this repository's GitHub releases. The installer is downloaded through a separate cookie-less session and verified against `SHA256SUMS-*.txt` before it runs. The user is always asked first.
- **Packaged builds** enable Electron fuses (no `ELECTRON_RUN_AS_NODE`, no `NODE_OPTIONS`, no inspector, ASAR integrity) and refuse remote-debugging switches.
- **Logs** contain no addresses, subjects, URLs with paths, tokens or message content.

## Known limits

- Windows and Linux builds are not code-signed.
- With the advanced Google sign-in, an unverified Google OAuth app shows Google's warning screen on first sign-in; this is expected for a personal client.
