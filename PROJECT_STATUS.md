# Project status

The latest version is on the [releases page](https://github.com/JurgenLeitner/central-station/releases/latest), with installers for Windows and packages for Linux. What changed in each version is in [CHANGELOG.md](CHANGELOG.md).

Unit, provider integration and end-to-end tests pass on Windows 11 and on Linux in CI; the release packages are built in CI.

Not yet fully verified by hand (checklist in [docs/TESTING.md](docs/TESTING.md)): stars and quick bulk deletes on live Gmail through the Google API, Tuta sign-in, the Windows installer on a clean PC, Omarchy/Hyprland window behaviour.

Ideas for later: per-account notification settings, simple contacts autocomplete from recent senders, conversation view, signed Windows builds.
