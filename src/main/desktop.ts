/**
 * Desktop integration: tray, unread badge, downloads, launch at login.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {app, dialog, Menu, nativeImage, shell, Tray, type BrowserWindow, type DownloadItem} from "electron";

import type {Prefs} from "../shared/prefs.js";
import {cleanFileName} from "../shared/viewer.js";
import {APP_NAME} from "./constants.js";
import {createLogger} from "./logger.js";

const log = createLogger("desktop");

// ------------------------------------------------------------------- tray

export class TrayController {
    private tray: Tray | null = null;
    private unread = 0;

    constructor(
        private readonly iconPath: string,
        private readonly handlers: {
            show: () => void;
            compose: () => void;
            checkMail: () => void;
            settings: () => void;
            about: () => void;
            checkUpdates: () => void;
            installUpdate: (() => void) | null;
            quit: () => void;
        },
    ) {}

    sync(enabled: boolean): void {
        if (enabled && !this.tray) this.create();
        if (!enabled && this.tray) {
            this.tray.destroy();
            this.tray = null;
        }
    }

    get active(): boolean {
        return this.tray !== null;
    }

    private create(): void {
        try {
            const image = nativeImage.createFromPath(this.iconPath).resize({width: process.platform === "win32" ? 16 : 22});
            this.tray = new Tray(image);
            this.tray.on("click", () => this.handlers.show());
            this.refresh();
        } catch (e) {
            log.warn("tray unavailable", e);
            this.tray = null;
        }
    }

    setUnread(count: number): void {
        this.unread = count;
        this.refresh();
    }

    private refresh(): void {
        if (!this.tray) return;
        this.tray.setToolTip(this.unread > 0 ? `${APP_NAME}: ${this.unread} unread` : APP_NAME);
        this.tray.setContextMenu(
            Menu.buildFromTemplate([
                {label: `Show ${APP_NAME}`, click: () => this.handlers.show()},
                {label: "New message…", click: () => this.handlers.compose()},
                {label: "Check for new mail", click: () => this.handlers.checkMail()},
                {type: "separator"},
                {label: "Settings…", click: () => this.handlers.settings()},
                {label: "About and licence…", click: () => this.handlers.about()},
                {type: "separator"},
                {label: "Check for updates…", click: () => this.handlers.checkUpdates()},
                ...(this.handlers.installUpdate ? [{label: "Install update from file…", click: () => this.handlers.installUpdate?.()}] : []),
                {type: "separator"},
                {label: `Quit ${APP_NAME}`, click: () => this.handlers.quit()},
            ]),
        );
    }
}

// ----------------------------------------------------------------- badge

/** Windows taskbar overlay / Linux launcher badge. `pngDataUrl` is rendered by the shell. */
export const applyUnreadBadge = (win: Electron.BrowserWindow, count: number, pngDataUrl: string | null): void => {
    if (process.platform === "win32") {
        if (count > 0 && pngDataUrl && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(pngDataUrl) && pngDataUrl.length < 200_000) {
            win.setOverlayIcon(nativeImage.createFromDataURL(pngDataUrl), `${count} unread`);
        } else {
            win.setOverlayIcon(null, "");
        }
    } else {
        try {
            app.setBadgeCount(count > 0 ? count : 0);
        } catch {
            /* unsupported desktop */
        }
    }
};

// -------------------------------------------------------------- downloads

export const resolveDownloadFolder = (prefs: Prefs): string =>
    prefs.downloads.mode === "folder" && prefs.downloads.folder ? prefs.downloads.folder : app.getPath("downloads");

const uniquePath = (folder: string, filename: string): string => {
    const safe = filename.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/^\.+/, "_").slice(0, 200) || "download";
    const ext = path.extname(safe);
    const stem = safe.slice(0, safe.length - ext.length);
    let candidate = path.join(folder, safe);
    for (let i = 1; fs.existsSync(candidate) && i < 1000; i++) candidate = path.join(folder, `${stem} (${i})${ext}`);
    return candidate;
};

/**
 * A download the attachment viewer did not take (for example a non-attachment
 * file, or when the in-memory path is unavailable). Files go straight to the
 * user's chosen location — never into the app data directory — and are never
 * opened automatically.
 */
export const handleClassicDownload = (
    item: DownloadItem,
    p: Prefs,
    notify: (result: {ok: boolean; file: string | null; name: string}) => void,
): void => {
    {
        const name = item.getFilename();
        if (p.downloads.mode === "ask") {
            item.setSaveDialogOptions({
                title: "Save attachment",
                defaultPath: path.join(resolveDownloadFolder(p), name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")),
            });
        } else {
            const folder = resolveDownloadFolder(p);
            try {
                fs.mkdirSync(folder, {recursive: true});
            } catch {
                /* falls back to Chromium's prompt if unwritable */
            }
            item.setSavePath(uniquePath(folder, name));
        }
        item.once("done", (_ev, state) => {
            if (state === "completed") notify({ok: true, file: item.getSavePath(), name: path.basename(item.getSavePath())});
            else if (state === "interrupted") notify({ok: false, file: null, name});
        });
    }
};

/**
 * Write attachment bytes the user chose to download. `ask` shows a save dialog
 * (the user confirms the destination); otherwise the configured folder is used.
 * Returns the saved path, or null if cancelled.
 */
export const saveBytes = async (parent: BrowserWindow | null, rawName: string, data: Buffer, ask: boolean, p: Prefs): Promise<string | null> => {
    const name = cleanFileName(rawName);
    const folder = resolveDownloadFolder(p);
    let target: string | null = null;
    const testDir = !app.isPackaged ? process.env["CS_TEST_SAVE_DIR"] : undefined;
    if (testDir) {
        // Automated tests: no dialog, write into the throw-away test folder.
        fs.mkdirSync(testDir, {recursive: true});
        target = uniquePath(testDir, name);
    } else if (ask) {
        const options = {title: "Save attachment", defaultPath: path.join(folder, name), properties: ["createDirectory", "showOverwriteConfirmation"] as Array<"createDirectory" | "showOverwriteConfirmation">};
        const r = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
        target = r.canceled || !r.filePath ? null : r.filePath;
    } else {
        fs.mkdirSync(folder, {recursive: true});
        target = uniquePath(folder, name);
    }
    if (!target) return null;
    const partial = `${target}.cs-partial`;
    try {
        await fs.promises.writeFile(partial, data);
        await fs.promises.rename(partial, target);
    } catch (e) {
        fs.rmSync(partial, {force: true});
        throw e;
    }
    return target;
};

export const chooseFolder = async (parent: Electron.BrowserWindow, current: string): Promise<string | null> => {
    const r = await dialog.showOpenDialog(parent, {
        title: "Choose download folder",
        defaultPath: current || app.getPath("downloads"),
        properties: ["openDirectory", "createDirectory"],
    });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
};

export const revealFile = (file: string): void => shell.showItemInFolder(file);

// ------------------------------------------------------------ autostart

const linuxAutostartFile = (): string => path.join(process.env["XDG_CONFIG_HOME"] || path.join(os.homedir(), ".config"), "autostart", "central-station.desktop");

export const applyLaunchAtLogin = (enabled: boolean): void => {
    if (!app.isPackaged) return; // never register a dev build
    try {
        if (process.platform === "linux") {
            const file = linuxAutostartFile();
            if (enabled) {
                const exec = process.env["APPIMAGE"] || process.execPath;
                fs.mkdirSync(path.dirname(file), {recursive: true});
                fs.writeFileSync(
                    file,
                    [
                        "[Desktop Entry]",
                        "Type=Application",
                        `Name=${APP_NAME}`,
                        `Exec="${exec}" --cs-autostart`,
                        "Icon=central-station",
                        "X-GNOME-Autostart-enabled=true",
                        "",
                    ].join("\n"),
                    "utf8",
                );
            } else {
                fs.rmSync(file, {force: true});
            }
        } else {
            app.setLoginItemSettings({openAtLogin: enabled, args: ["--cs-autostart"]});
        }
    } catch (e) {
        log.warn("could not update launch-at-login", e);
    }
};
