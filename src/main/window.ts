/**
 * Windows: the main window (title bar + three columns, all drawn by the local app
 * page), message windows and compose windows. Embedded web accounts are placed
 * over the main window by webaccounts.ts.
 */

import path from "node:path";
import {BrowserWindow, dialog, screen} from "electron";

import type {ShellState, ShellTheme, ShellToast} from "../shared/ipc.js";
import {APP_NAME, COMPOSE_ENTRY, MESSAGE_ENTRY, TITLE_BAR_HEIGHT, UI_ENTRY} from "./constants.js";
import {createLogger} from "./logger.js";
import type {PrefsStore} from "./prefs-store.js";
import {devToolsAllowed} from "./security.js";

const log = createLogger("window");

/** Tell the page which link the mouse is over (also inside message bodies, which run no scripts), so it can say where it goes. */
const reportHoveredLinks = (wc: Electron.WebContents): void => {
    wc.on("update-target-url", (_e, url) => {
        if (!wc.isDestroyed()) wc.send("link:hover", /^(https?|mailto):/i.test(url) ? url : "");
    });
};

/**
 * The minimise button: on Windows and macOS always a normal minimise, so the taskbar icon keeps its running
 * line. Linux window managers (Hyprland and other tiling ones) often cannot minimise, so there it can hide
 * the window in the tray instead ("Minimise to the tray"). The X button with "Keep running when closed"
 * hides the window in the tray everywhere, like other apps that live in the tray.
 */
export const minimiseCanHide = (): boolean => process.platform === "linux";

export const preloadPath = (): string => path.join(__dirname, "..", "preload", "shell.js");

const appWebPreferences = (): Electron.WebPreferences => ({
    preload: preloadPath(),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    spellcheck: false,
    devTools: devToolsAllowed(),
    navigateOnDragDrop: false,
    safeDialogs: true,
    enableWebSQL: false,
});

export interface MainWindowDeps {
    prefs: PrefsStore;
    iconPath: string | undefined;
    initialTheme: () => ShellTheme;
    onShortcut: (action: string) => boolean;
    trayActive: () => boolean;
    onSettingsChange: (open: boolean) => void;
    onOnline?: () => void;
}

export class MainWindow {
    readonly win: BrowserWindow;
    private state: ShellState;
    private quitting = false;
    private boundsTimer: NodeJS.Timeout | null = null;

    constructor(private readonly deps: MainWindowDeps) {
        const prefs = deps.prefs.get();
        const theme = deps.initialTheme();
        const linux = process.platform === "linux";
        const integrated = !(linux && prefs.window.nativeFrame);
        const bounds = this.restoreBounds(prefs.window.bounds);

        this.state = {settingsOpen: false, settingsSection: null, storageWarning: null, online: true, platform: process.platform, integratedTitleBar: integrated};

        this.win = new BrowserWindow({
            title: APP_NAME,
            show: false,
            ...bounds,
            minWidth: 760,
            minHeight: 480,
            backgroundColor: theme.vars["--c-chrome"],
            icon: deps.iconPath,
            autoHideMenuBar: true,
            ...(integrated ? {titleBarStyle: "hidden" as const, titleBarOverlay: {color: theme.vars["--c-chrome"] ?? "#ffffff", symbolColor: theme.vars["--c-text-weak"] ?? "#333333", height: TITLE_BAR_HEIGHT}} : {}),
            webPreferences: appWebPreferences(),
        });
        this.win.setMenuBarVisibility(false);
        if (prefs.window.maximized) this.win.maximize();
        this.wire();
        void this.win.loadURL(UI_ENTRY);
        this.win.webContents.once("did-finish-load", () => {
            this.pushTheme(deps.initialTheme());
            this.pushState();
            this.win.webContents.setZoomFactor(deps.prefs.get().appearance.uiScale);
        });
        this.win.once("ready-to-show", () => {
            // Started at login "in the tray": stays hidden there until its icon is clicked.
            if (!(prefs.tray.enabled && prefs.tray.startMinimized && process.argv.includes("--cs-autostart"))) this.win.show();
        });
    }

    private restoreBounds(saved: {x: number; y: number; width: number; height: number} | null) {
        const fallback = {width: 1400, height: 880};
        if (!saved) return fallback;
        const visible = screen.getAllDisplays().some((d) => {
            const a = d.workArea;
            return saved.x < a.x + a.width - 80 && saved.x + saved.width > a.x + 80 && saved.y >= a.y - 20 && saved.y < a.y + a.height - 80;
        });
        return visible ? saved : fallback;
    }

    private persistBounds(): void {
        if (this.boundsTimer) clearTimeout(this.boundsTimer);
        this.boundsTimer = setTimeout(() => {
            if (this.win.isDestroyed()) return;
            const maximized = this.win.isMaximized();
            const patch: Record<string, unknown> = {maximized};
            if (!maximized && !this.win.isMinimized() && !this.win.isFullScreen()) patch["bounds"] = this.win.getBounds();
            this.deps.prefs.update({window: patch});
        }, 500);
    }

    private wire(): void {
        const w = this.win;
        w.on("resize", () => this.persistBounds());
        w.on("move", () => this.persistBounds());
        w.on("maximize", () => this.persistBounds());
        w.on("unmaximize", () => this.persistBounds());
        w.on("minimize", () => {
            const prefs = this.deps.prefs.get();
            if (minimiseCanHide() && prefs.tray.enabled && prefs.tray.minimizeToTray && this.deps.trayActive()) w.hide();
        });
        w.on("close", (e) => {
            const prefs = this.deps.prefs.get();
            if (!this.quitting && prefs.tray.enabled && prefs.tray.closeToTray && this.deps.trayActive()) {
                e.preventDefault();
                w.hide();
            }
        });
        reportHoveredLinks(w.webContents);
        w.webContents.on("before-input-event", (e, input) => this.handleShortcut(e, input));
        w.webContents.on("render-process-gone", (_e, details) => {
            log.error("app renderer gone", details.reason);
            if (!w.isDestroyed()) void w.loadURL(UI_ENTRY);
        });
    }

    handleShortcut(e: Electron.Event, input: Electron.Input): void {
        if (input.type !== "keyDown") return;
        const mod = input.control || input.meta;
        const key = input.key.toLowerCase();
        const run = (action: string) => {
            if (this.deps.onShortcut(action)) e.preventDefault();
        };
        if (mod && !input.shift && !input.alt && key === ",") return run(this.state.settingsOpen ? "close-settings" : "open-settings");
        if (key === "escape" && this.state.settingsOpen) return run("close-settings");
        if (mod && input.shift && !input.alt && key === "l") return run("toggle-theme-mode");
        if (mod && !input.shift && key === "n") return run("compose");
        if (mod && (key === "=" || key === "+")) return run("zoom-in");
        if (mod && key === "-") return run("zoom-out");
        if (mod && key === "0") return run("zoom-reset");
        if (key === "f11") {
            e.preventDefault();
            this.win.setFullScreen(!this.win.isFullScreen());
            return;
        }
        if (mod && key === "q" && process.platform === "linux") return run("quit");
    }

    get shellState(): ShellState {
        return {...this.state};
    }

    setState(patch: Partial<ShellState>): void {
        const before = this.state.settingsOpen;
        this.state = {...this.state, ...patch};
        if (before !== this.state.settingsOpen) this.deps.onSettingsChange(this.state.settingsOpen);
        this.pushState();
    }

    pushState(): void {
        if (!this.win.isDestroyed()) this.win.webContents.send("shell:state", this.state);
    }

    pushTheme(theme: ShellTheme): void {
        if (this.win.isDestroyed()) return;
        this.win.webContents.send("shell:theme", theme);
        this.win.setBackgroundColor(theme.vars["--c-chrome"] ?? "#ffffff");
        if (this.state.integratedTitleBar) {
            try {
                this.win.setTitleBarOverlay({color: theme.vars["--c-chrome"] ?? "#ffffff", symbolColor: theme.vars["--c-text-weak"] ?? "#333333", height: TITLE_BAR_HEIGHT});
            } catch {
                /* not supported */
            }
        }
    }

    send(channel: string, payload: unknown): void {
        if (!this.win.isDestroyed()) this.win.webContents.send(channel, payload);
    }

    toast(toast: ShellToast): void {
        this.send("shell:toast", toast);
    }

    show(): void {
        if (this.win.isMinimized()) this.win.restore();
        this.win.show();
        this.win.focus();
    }

    markQuitting(): void {
        this.quitting = true;
    }
}

// ---------------------------------------------------------------- secondary windows

export type SecondaryKind = "message" | "compose";

export interface SecondaryDeps {
    iconPath: string | undefined;
    theme: () => ShellTheme;
    zoom: () => number;
    parent: () => BrowserWindow | null;
}

export class SecondaryWindows {
    private readonly windows = new Map<number, {kind: SecondaryKind; win: BrowserWindow; data: unknown; dirty: boolean}>();

    constructor(private readonly deps: SecondaryDeps) {}

    open(kind: SecondaryKind, data: unknown, hash = ""): BrowserWindow {
        const theme = this.deps.theme();
        const parent = this.deps.parent();
        const area = screen.getDisplayMatching(parent?.getBounds() ?? screen.getPrimaryDisplay().bounds).workArea;
        const width = Math.min(kind === "compose" ? 860 : 920, Math.round(area.width * 0.8));
        const height = Math.min(kind === "compose" ? 760 : 900, Math.round(area.height * 0.88));
        const offset = (this.windows.size % 6) * 26;
        const win = new BrowserWindow({
            title: kind === "compose" ? "New message" : APP_NAME,
            width,
            height,
            x: area.x + Math.round((area.width - width) / 2) + offset,
            y: area.y + Math.round((area.height - height) / 2) + offset,
            minWidth: 520,
            minHeight: 400,
            show: false,
            autoHideMenuBar: true,
            backgroundColor: theme.vars["--c-reader"] ?? "#ffffff",
            icon: this.deps.iconPath,
            webPreferences: {...appWebPreferences(), spellcheck: kind === "compose"},
        });
        win.setMenuBarVisibility(false);
        const id = win.webContents.id;
        const entry = {kind, win, data, dirty: false};
        this.windows.set(id, entry);
        win.on("page-title-updated", (e) => e.preventDefault());
        if (kind === "message") reportHoveredLinks(win.webContents);
        win.webContents.on("before-input-event", (e, input) => {
            if (input.type !== "keyDown") return;
            const mod = input.control || input.meta;
            const key = input.key.toLowerCase();
            if ((mod && key === "w") || (key === "escape" && kind === "message")) {
                e.preventDefault();
                win.close();
            }
        });
        win.on("close", (e) => {
            if (entry.kind !== "compose" || !entry.dirty || win.isDestroyed()) return;
            const r = dialog.showMessageBoxSync(win, {
                type: "question",
                buttons: ["Save draft", "Discard", "Cancel"],
                defaultId: 0,
                cancelId: 2,
                title: "Close message",
                message: "Save this message as a draft?",
                detail: "Your changes have not been saved yet.",
            });
            if (r === 2) {
                e.preventDefault();
            } else if (r === 0) {
                e.preventDefault();
                entry.dirty = false;
                win.webContents.send("compose:command", "save-and-close");
            }
        });
        win.on("closed", () => this.windows.delete(id));
        win.once("ready-to-show", () => win.show());
        win.webContents.once("did-finish-load", () => {
            win.webContents.setZoomFactor(this.deps.zoom());
            win.webContents.send("shell:theme", this.deps.theme());
        });
        void win.loadURL(`${kind === "compose" ? COMPOSE_ENTRY : MESSAGE_ENTRY}${hash ? `#${hash}` : ""}`);
        return win;
    }

    owns(senderId: number): boolean {
        return this.windows.has(senderId);
    }

    dataFor<T>(senderId: number, kind: SecondaryKind): T | null {
        const w = this.windows.get(senderId);
        return w && w.kind === kind ? (w.data as T) : null;
    }

    windowFor(senderId: number): BrowserWindow | null {
        return this.windows.get(senderId)?.win ?? null;
    }

    setDirty(senderId: number, dirty: boolean): void {
        const w = this.windows.get(senderId);
        if (w) w.dirty = dirty;
    }

    close(senderId: number): void {
        const w = this.windows.get(senderId);
        if (w) {
            w.dirty = false;
            w.win.close();
        }
    }

    broadcast(channel: string, payload: unknown): void {
        for (const w of this.windows.values()) if (!w.win.isDestroyed()) w.win.webContents.send(channel, payload);
    }

    setZoom(z: number): void {
        for (const w of this.windows.values()) if (!w.win.isDestroyed()) w.win.webContents.setZoomFactor(z);
    }

    closeAll(): void {
        for (const w of [...this.windows.values()]) {
            w.dirty = false;
            if (!w.win.isDestroyed()) w.win.destroy();
        }
    }
}
