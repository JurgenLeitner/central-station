# Storage

Central Station keeps no mailbox archive. What it writes, inside its data folder:

| What | Where | Size |
| --- | --- | --- |
| Settings | `preferences.json` | a few KB |
| Account list (addresses, server names, order, colours; no secrets) | `accounts.json` | a few KB |
| Encrypted sign-ins | `vault.bin` | a few KB |
| Encrypted header cache: first page of each folder (sender, subject, date, flags) | `header-cache/` | budget 10, 25 or 50 MB (default 50) |
| Spelling dictionaries you turned on and your system lacks | `Dictionaries/` | about 1 MB each, German 7 MB |
| Website accounts, Tuta and Yahoo (their own sign-in and offline data) | `Partitions/web-*` | set by the provider |
| Engine caches | `Cache`, `Code Cache`, `GPUCache` | HTTP cache capped from the allowance |
| Small diagnostic log | `logs/` | 2 x 256 KB |

The data folder is `%APPDATA%\Central Station` on Windows, `~/.config/Central Station` on Linux, or `CentralStation-data` next to the portable exe.

Message bodies, attachments and full message lists live in memory only and are released as you move on (a small least-recently-used cache). The header cache is not wiped on quit, so folders open instantly next time; it is encrypted with the system key store and skipped entirely when no key store is available.

Settings > Storage shows the total against your allowance (50, 100 or 250 MB, default 100 MB), what is in memory, and buttons to clear each part. With automatic cleanup on, caches are trimmed when the total goes over the allowance; sign-ins and settings are never removed automatically.
