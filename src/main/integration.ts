/**
 * Desktop shortcuts (desktop icon, Start menu / application launcher) and
 * manual updates.
 *
 * "Install update from file" runs an installer the user has downloaded
 * themselves, after verifying it against the release's checksum file (the
 * offline alternative to "Check for updates", see updater.ts).
 */

import {spawn} from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {app, dialog, shell, type BrowserWindow} from "electron";

import type {ShortcutKind, ShortcutStatus} from "../shared/ipc.js";
import {APP_ID, APP_NAME, RESOURCES_ROOT} from "./constants.js";
import {createLogger} from "./logger.js";
import {isNewerVersion} from "./updater.js";

const log = createLogger("integration");

const testDir = (name: string): string | null => (!app.isPackaged ? process.env[name] || null : null);

/** The file the user actually launches (the portable wrapper, the AppImage, or the installed exe). */
export const launchTarget = (): string => process.env["PORTABLE_EXECUTABLE_FILE"] || process.env["APPIMAGE"] || process.execPath;

const desktopDir = (): string => testDir("CS_TEST_DESKTOP_DIR") ?? app.getPath("desktop");

const launcherDir = (): string => {
    const override = testDir("CS_TEST_LAUNCHER_DIR");
    if (override) return override;
    if (process.platform === "win32") return path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs");
    return path.join(process.env["XDG_DATA_HOME"] || path.join(os.homedir(), ".local", "share"), "applications");
};

const shortcutFile = (kind: ShortcutKind): string =>
    process.platform === "win32" ? path.join(kind === "desktop" ? desktopDir() : launcherDir(), `${APP_NAME}.lnk`) : path.join(kind === "desktop" ? desktopDir() : launcherDir(), "central-station.desktop");

/** Linux: an entry installed by the pacman package (not ours to remove). */
const systemLauncher = (): string | null => {
    if (process.platform !== "linux") return null;
    for (const p of ["/usr/share/applications/central-station.desktop", "/usr/local/share/applications/central-station.desktop"]) if (fs.existsSync(p)) return p;
    return null;
};

/** Linux: give the AppImage/tarball an icon the launcher can find. */
const ensureLinuxIcon = (): string => {
    const dir = path.join(process.env["XDG_DATA_HOME"] || path.join(os.homedir(), ".local", "share"), "icons", "hicolor", "512x512", "apps");
    const dest = path.join(dir, "central-station.png");
    try {
        fs.mkdirSync(dir, {recursive: true});
        fs.copyFileSync(path.join(RESOURCES_ROOT, "icons", "icon.png"), dest);
        return "central-station";
    } catch {
        return path.join(RESOURCES_ROOT, "icons", "icon.png");
    }
};

const desktopEntry = (icon: string): string =>
    [
        "[Desktop Entry]",
        "Type=Application",
        `Name=${APP_NAME}`,
        "Comment=All your Gmail and other mail accounts in one window",
        `Exec="${launchTarget()}" %U`,
        `Icon=${icon}`,
        "Terminal=false",
        "Categories=Network;Email;",
        "StartupWMClass=central-station",
        "",
    ].join("\n");

export const shortcutStatus = (): ShortcutStatus => {
    const sys = systemLauncher();
    return {
        desktop: fs.existsSync(shortcutFile("desktop")),
        launcher: fs.existsSync(shortcutFile("launcher")) || sys !== null,
        launcherManagedBySystem: sys !== null,
        // macOS: apps live in /Applications and are kept in the Dock by the user; nothing to create.
        canManage: process.platform !== "darwin" && (app.isPackaged || testDir("CS_TEST_DESKTOP_DIR") !== null),
        platform: process.platform,
    };
};

export const setShortcut = (kind: ShortcutKind, enabled: boolean): ShortcutStatus => {
    const status = shortcutStatus();
    if (process.platform === "darwin") throw new Error("Not available on this system.");
    if (!status.canManage) throw new Error("Shortcuts can only be managed in the installed app.");
    if (kind === "launcher" && status.launcherManagedBySystem) return status;
    const file = shortcutFile(kind);
    if (!enabled) {
        fs.rmSync(file, {force: true});
        return shortcutStatus();
    }
    fs.mkdirSync(path.dirname(file), {recursive: true});
    if (process.platform === "win32") {
        const target = launchTarget();
        const ok = shell.writeShortcutLink(file, "create", {
            target,
            cwd: path.dirname(target),
            icon: target,
            iconIndex: 0,
            appUserModelId: APP_ID,
            description: "All your Gmail and other mail accounts in one window",
        });
        if (!ok) throw new Error("Windows refused to create the shortcut.");
    } else {
        fs.writeFileSync(file, desktopEntry(ensureLinuxIcon()), {encoding: "utf8", mode: 0o755});
    }
    log.info("shortcut created", kind);
    return shortcutStatus();
};

// ------------------------------------------------------------------- updates


/** "CentralStation-Setup-1.2.3.exe" → "1.2.3". Exported for tests. */
export const installerVersion = (file: string): string | null => /^CentralStation-Setup-(\d+\.\d+\.\d+)\.exe$/i.exec(path.win32.basename(file))?.[1] ?? null;

const sha256 = async (file: string): Promise<string> => {
    const hash = crypto.createHash("sha256");
    await new Promise<void>((resolve, reject) => {
        fs.createReadStream(file)
            .on("data", (c) => hash.update(c))
            .on("end", () => resolve())
            .on("error", reject);
    });
    return hash.digest("hex");
};

/** Look for SHA256SUMS-windows.txt next to the installer and compare. */
const verifyChecksum = async (file: string): Promise<"verified" | "mismatch" | "no-sums"> => {
    const sums = path.join(path.dirname(file), "SHA256SUMS-windows.txt");
    if (!fs.existsSync(sums)) return "no-sums";
    const expected = fs
        .readFileSync(sums, "utf8")
        .split(/\r?\n/)
        .map((l) => /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(l.trim()))
        .find((m) => m && m[2] === path.basename(file))?.[1];
    if (!expected) return "no-sums";
    return (await sha256(file)) === expected.toLowerCase() ? "verified" : "mismatch";
};

/** Whether "Install update from file" applies to this build. */
export const canInstallUpdateFromFile = (): boolean => process.platform === "win32" && app.isPackaged && !process.env["PORTABLE_EXECUTABLE_FILE"];

export const installUpdateFromFile = async (parent: BrowserWindow | null): Promise<void> => {
    const show = (type: "info" | "warning" | "error", message: string, detail: string) =>
        parent ? dialog.showMessageBox(parent, {type, title: "Install update", message, detail}) : dialog.showMessageBox({type, title: "Install update", message, detail});
    if (!canInstallUpdateFromFile()) {
        await show(
            "info",
            "Install updates from the releases page",
            process.env["PORTABLE_EXECUTABLE_FILE"]
                ? "This is the portable version. Download the new CentralStation-Portable file and put it in the same folder as this one, so it keeps using the same CentralStation-data folder."
                : process.platform === "linux"
                  ? "Download the new package and install it, for example: sudo pacman -U central-station-<version>-x64.pacman"
                  : "Updates can be installed from the installed app only.",
        );
        return;
    }
    const pick = await (parent
        ? dialog.showOpenDialog(parent, {title: "Choose the Central Station installer you downloaded", defaultPath: app.getPath("downloads"), filters: [{name: "Central Station installer", extensions: ["exe"]}], properties: ["openFile"]})
        : dialog.showOpenDialog({title: "Choose the Central Station installer you downloaded", defaultPath: app.getPath("downloads"), filters: [{name: "Central Station installer", extensions: ["exe"]}], properties: ["openFile"]}));
    const file = pick.canceled ? null : pick.filePaths[0];
    if (!file) return;
    const version = installerVersion(file);
    if (!version) {
        await show("warning", "That isn't a Central Station installer", "Choose a file named like CentralStation-Setup-1.2.3.exe from your Central Station releases page.");
        return;
    }
    if (!isNewerVersion(version, app.getVersion())) {
        await show("info", `Central Station ${app.getVersion()} is already up to date`, `The file you chose is version ${version}.`);
        return;
    }
    const check = await verifyChecksum(file);
    if (check === "mismatch") {
        await show("error", "Checksum does not match", "The installer differs from the one listed in SHA256SUMS-windows.txt. It may be damaged or altered. Download it again from your releases page.");
        return;
    }
    const detail =
        (check === "verified"
            ? "Checksum verified against SHA256SUMS-windows.txt.\n\n"
            : "No SHA256SUMS-windows.txt was found next to the installer, so its checksum could not be verified. Download that file from the same release and put it in the same folder to have it checked.\n\n") +
        "Central Station will close and the installer will start. Your settings and sign-in are kept.";
    const confirm = await (parent
        ? dialog.showMessageBox(parent, {type: check === "verified" ? "question" : "warning", buttons: ["Cancel", "Install and restart"], defaultId: 1, cancelId: 0, title: "Install update", message: `Install Central Station ${version}?`, detail})
        : dialog.showMessageBox({type: "question", buttons: ["Cancel", "Install and restart"], defaultId: 1, cancelId: 0, title: "Install update", message: `Install Central Station ${version}?`, detail}));
    if (confirm.response !== 1) return;
    try {
        spawn(file, [], {detached: true, stdio: "ignore"}).unref();
        app.quit();
    } catch (e) {
        log.warn("could not start installer", e);
        await show("error", "The installer could not be started", (e as Error).message);
    }
};
