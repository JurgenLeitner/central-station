# Development

Requires Node.js 24.

```
npm ci
npm start            # build and run
npm run dev          # with developer tools
npm run typecheck
npm test             # unit tests + IMAP/SMTP provider against local test servers (needs openssl)
npm run test:e2e     # the real app against local IMAP/SMTP servers (Linux: xvfb-run -a npm run test:e2e)
npm run icons        # render assets/icon.svg to PNGs
npm run dist:win     # Windows installer + portable (on Windows)
npm run dist:linux   # AppImage, pacman, tar.gz
```

Test-only environment variables work in unpackaged builds only: `CS_TEST_PROFILE` (data folder), `CS_TEST_DESKTOP_DIR`, `CS_TEST_LAUNCHER_DIR`, `CS_TEST_SAVE_DIR`, `CS_TEST_NO_EXTERNAL`, `CS_LOG_LEVEL=debug`.

Tests never use real accounts. The end-to-end test starts hoodiecrow-imap and smtp-server with a throw-away certificate, adds an account through the UI and reads, previews, replies, sends, deletes and restores.

GitHub rulesets block deleting or force-pushing `main`, and moving or deleting `v*` tags: a moved tag would rebuild a release and break its published checksums.

Releases: bump `version` in `package.json`, update `CHANGELOG.md`, push a tag `vX.Y.Z`. GitHub Actions tests, builds Windows and Linux packages, writes `SHA256SUMS-*.txt` and attaches everything to the release. The in-app updater relies on these file names.

The repository must never contain personal data: no real addresses, tokens or client IDs, also not in tests or screenshots.
