# Notices and attribution

Central Station is licensed under the GNU General Public License v3.0 or later (see `LICENSE`).

## Calyx

The desktop shell, attachment viewer, updater, tray and shortcut integration, theme system and storage manager come from **Calyx** (a desktop interface for Proton Mail by the same author, GPL-3.0-or-later) and were adapted for Central Station.

## Runtime libraries

- **Electron / Chromium**: see `LICENSE.electron.txt` and `LICENSES.chromium.html` shipped with the application.
- **ImapFlow** 2.15.1, **mailparser** 3.15.6, **Nodemailer** 10.6.8: © Postal Systems OÜ / Andris Reinman, MIT (Nodemailer: MIT-0 style licence in its package).
- **sanitize-html** 2.19.0: © Apostrophe Technologies, MIT.

## Bundled assets

- **Inter** typeface (variable; Latin, Latin Extended, Cyrillic and Cyrillic Extended): © The Inter Project Authors, SIL Open Font License 1.1 (`dist/ui/fonts/Inter-LICENSE.txt`), via `@fontsource-variable/inter`.
- **Albert Sans** typeface (variable; Latin and Latin Extended): © 2021 The Albert Sans Project Authors, SIL Open Font License 1.1 (`dist/ui/fonts/AlbertSans-LICENSE.txt`), via `@fontsource-variable/albert-sans`.
- **Hanken Grotesk** typeface (variable; Latin, Latin Extended and Cyrillic Extended): © 2021 The Hanken Grotesk Project Authors, SIL Open Font License 1.1 (`dist/ui/fonts/HankenGrotesk-LICENSE.txt`), via `@fontsource-variable/hanken-grotesk`.
- **Attachment viewer libraries**, bundled unmodified in `dist/ui/vendor/`, each with its licence file:
  - **PDF.js** (pdfjs-dist 6.5.438): © Mozilla Foundation, Apache License 2.0.
  - **docx-preview** 0.4.1: © Volodymyr Baydalka, Apache License 2.0.
  - **JSZip** 3.x: © Stuart Knightley and contributors, dual MIT / GPL-3.0 (used under MIT).
  - **SheetJS Community Edition** 0.20.3: © SheetJS LLC, Apache License 2.0. Vendored in `third_party/xlsx/` from the official SheetJS distribution (sha256 of `xlsx.mjs`: `1a0fb062ee9781b13f6687371b202aaefc53b6ce55b530c027e01f9c087b77db`).
  - **fflate** 0.8.4: © Arjun Barrett, MIT.
- The app icon and interface icons are original work for this project.

## Test-only

- **hoodiecrow-imap** and **smtp-server** (MIT) run local test mail servers in the test suite. They are not shipped.

## Trademarks

Gmail and Google are trademarks of Google LLC. Tuta is a trademark of Tutao GmbH. Yahoo, iCloud, GMX, WEB.DE, Fastmail, Zoho, Posteo and mailbox.org are trademarks of their owners. Central Station is independent and not affiliated with or endorsed by any of them.
