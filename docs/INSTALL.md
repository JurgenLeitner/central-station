# Installing Central Station

Downloads are on the [releases page](https://github.com/JurgenLeitner/central-station/releases). Each release lists SHA-256 checksums (`SHA256SUMS-windows.txt`, `SHA256SUMS-linux.txt`).

## Windows 11

- **CentralStation-Setup-x.y.z.exe**: the installer. It always asks where to install, so you can pick any drive or folder (for example `Z:\Programs\Central Station`). Updates reuse the same folder. A Start menu shortcut is always created; a desktop shortcut is offered.
- **CentralStation-Portable-x.y.z.exe**: no installation. Keeps its data in a `CentralStation-data` folder next to the exe.

The builds are not code-signed, so SmartScreen may say "Windows protected your PC". Choose **More info > Run anyway**.

## Arch Linux and Omarchy

- **central-station-x.y.z-x64.pacman**: `sudo pacman -U central-station-x.y.z-x64.pacman`
- **CentralStation-x.y.z-x86_64.AppImage**: `chmod +x` it and run it from anywhere you like.
- **CentralStation-x.y.z-x64.tar.gz**: unpack anywhere and run `central-station`. `packaging/arch/PKGBUILD` turns it into a package.

Sign-ins are encrypted with the Secret Service. Install and unlock `gnome-keyring` (or KWallet). Without a key store Central Station still works but keeps passwords in memory only, so you sign in again after each restart.

On Hyprland, if the window frame looks wrong, turn on Settings > Window & startup > **Use the native window frame**.

## Updates

At every start Central Station asks GitHub whether a newer release exists. If there is one it asks you first; you can install it, read the notes, wait, or skip that version. Downloads are checked against the published SHA-256 before anything runs.
