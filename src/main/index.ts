/**
 * Central Station: main process entry point.
 */

import fs from "node:fs";
import path from "node:path";
import {app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, session, shell, type IpcMainInvokeEvent} from "electron";

import {APP_ACTIONS, STORAGE_CLEAR_KINDS, type AddImapRequest, type AppAction, type AppInfo, type ShellTheme, type StorageClearKind, type WebViewBounds} from "../shared/ipc.js";
import {displayName, FILTERS, isWebService, SECTIONS, WEB_SERVICE_NAMES, type ComposeData, type ComposeInit, type ComposeMode, type FolderId} from "../shared/mail.js";
import {httpCacheBudgetMB, type Prefs} from "../shared/prefs.js";
import {resolveActiveTheme, shellVariables} from "../shared/theme-vars.js";
import {AccountStore} from "./accounts.js";
import {AttachmentService} from "./attachments.js";
import {applySpelling, installTextMenus} from "./context-menu.js";
import {HeaderCache} from "./cache.js";
import {draftData, mailtoData, newMessage, replyData} from "./compose-data.js";
import {APP_ID, APP_NAME, GOOGLE_CONSOLE_URL, RESOURCES_ROOT, UI_ORIGIN} from "./constants.js";
import {applyLaunchAtLogin, applyUnreadBadge, chooseFolder, handleClassicDownload, resolveDownloadFolder, revealFile, saveBytes, TrayController} from "./desktop.js";
import {canInstallUpdateFromFile, installUpdateFromFile, setShortcut, shortcutStatus} from "./integration.js";
import {createLogger, initLogger} from "./logger.js";
import {MailService} from "./mail-service.js";
import {apiFetch, lockDownAppSession} from "./network.js";
import {PrefsStore} from "./prefs-store.js";
import {IMAP_PRESETS, isPresetLink} from "./providers/presets.js";
import {denyAllPermissions, installWebContentsGuards, openExternalSafely, registerPrivilegedSchemes, registerUiProtocol} from "./security.js";
import {runStartupCleanup, StorageManager} from "./storage.js";
import {checkForUpdates} from "./updater.js";
import {encryptionAvailable, Vault} from "./vault.js";
import {WebAccounts} from "./webaccounts.js";
import {MainWindow, SecondaryWindows} from "./window.js";

const MB = 1024 * 1024;

// ------------------------------------------------------------------ identity & data directory

app.setName(APP_NAME);
if (process.env["PORTABLE_EXECUTABLE_DIR"]) {
    app.setPath("userData", path.join(process.env["PORTABLE_EXECUTABLE_DIR"], "CentralStation-data"));
} else if (!app.isPackaged && process.env["CS_TEST_PROFILE"]) {
    app.setPath("userData", path.resolve(process.env["CS_TEST_PROFILE"]));
}
const dataDir = app.getPath("userData");
app.setPath("crashDumps", path.join(dataDir, "Crashpad"));
app.setAppLogsPath(path.join(dataDir, "logs"));
initLogger(path.join(dataDir, "logs"), !app.isPackaged && process.env["CS_LOG_LEVEL"] === "debug" ? "debug" : "warn");
const log = createLogger("main");

const firstRun = !fs.existsSync(path.join(dataDir, "preferences.json"));
runStartupCleanup(dataDir);
const prefsStore = new PrefsStore(dataDir);
if (firstRun && process.platform === "linux") prefsStore.update({privacy: {spellcheck: false}});

if (app.isPackaged && !process.argv.includes("--cs-devtools")) {
    const sw = app.commandLine;
    if (sw.hasSwitch("remote-debugging-port") || sw.hasSwitch("remote-debugging-pipe") || sw.hasSwitch("inspect") || sw.hasSwitch("inspect-brk")) {
        log.error("debugging switches refused in packaged build");
        app.exit(1);
    }
}

// ------------------------------------------------------------------ engine switches (before ready)

app.commandLine.appendSwitch("disk-cache-size", String(httpCacheBudgetMB(prefsStore.get().storage.allowanceMB) * MB));
app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
if (process.platform === "linux") {
    app.commandLine.appendSwitch("ozone-platform-hint", "auto");
    app.commandLine.appendSwitch("enable-features", "WaylandWindowDecorations");
}
app.enableSandbox();
registerPrivilegedSchemes();
if (process.platform === "win32") app.setAppUserModelId(APP_ID);
Menu.setApplicationMenu(null);
// Spell checking is opt-in per session (the engine downloads missing dictionaries from Google).
app.on("session-created", (s) => s.setSpellCheckerEnabled(false));

// mailto: links can start Central Station (when it is registered as the mail handler).
const mailtoArg = (argv: string[]): string | null => argv.find((a) => /^mailto:/i.test(a)) ?? null;

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    void app.whenReady().then(bootstrap).catch((e) => {
        log.error("bootstrap failed", e);
        dialog.showErrorBox(APP_NAME, "Central Station could not start. See the log in the data folder.");
        app.exit(1);
    });
}

// ------------------------------------------------------------------ state

let mainWindow: MainWindow | null = null;
let secondary: SecondaryWindows;
let vault: Vault;
let accounts: AccountStore;
let headers: HeaderCache;
let mail: MailService;
let web: WebAccounts;
let storage: StorageManager;
let tray: TrayController;
let attachments: AttachmentService;
let lastDownload: string | null = null;
let quitting = false;
const webUnread = new Map<string, number>();

const iconPath = (): string => path.join(RESOURCES_ROOT, "icons", "icon.png");
const installDir = (): string => path.dirname(process.execPath);
const currentTheme = () => resolveActiveTheme(prefsStore.get(), nativeTheme.shouldUseDarkColors);

const shellTheme = (): ShellTheme => {
    const theme = currentTheme();
    const p = prefsStore.get();
    return {
        mode: theme.mode,
        themeId: theme.id,
        vars: shellVariables(p, theme),
        reduceMotion: p.appearance.reduceMotion,
        density: p.appearance.density,
        selectionStyle: p.appearance.selectionStyle,
        unreadStyle: p.appearance.unreadStyle,
        readStyle: p.appearance.readStyle,
    };
};

const syncNativeTheme = (p: Prefs): void => {
    nativeTheme.themeSource = p.appearance.theme === "system" ? "system" : resolveActiveTheme(p, false).mode;
};

const toast = (t: Parameters<MainWindow["toast"]>[0]) => mainWindow?.toast(t);

const pushCounts = (): void => {
    const payload = {counts: mail.allCounts(), sections: mail.allSections(), web: Object.fromEntries(webUnread)};
    mainWindow?.send("mail:counts", payload);
    let total = mail.totalUnread();
    for (const n of webUnread.values()) total += n;
    tray?.setUnread(total);
};

const applyAppearance = (): void => {
    const t = shellTheme();
    mainWindow?.pushTheme(t);
    secondary?.broadcast("shell:theme", t);
    attachments?.pushTheme();
    web?.setBackground(t.vars["--c-reader"] ?? "#ffffff");
};

// ------------------------------------------------------------------ bootstrap

async function bootstrap(): Promise<void> {
    const appSession = session.defaultSession;
    vault = new Vault(dataDir);
    accounts = new AccountStore(dataDir);
    headers = new HeaderCache(dataDir, () => prefsStore.get().storage.headerCacheMB * MB);

    mail = new MailService({
        accounts,
        vault,
        headers,
        fetcher: apiFetch,
        openBrowser: (url) => openExternalSafely(url),
        bodyTheme: () => {
            const t = shellTheme();
            return {text: t.vars["--c-text"] ?? "#222", background: t.vars["--c-reader"] ?? "#fff", link: t.vars["--c-accent"] ?? "#1a56c4", mode: t.mode};
        },
        remoteImages: () => prefsStore.get().reading.remoteImages,
        trustedSenders: () => prefsStore.get().reading.trustedSenders,
        intervalMinutes: () => prefsStore.get().sync.intervalMinutes,
    });

    registerUiProtocol(appSession, ["app", "mail"], (id) => mail.pages.get(id));
    lockDownAppSession(appSession);
    denyAllPermissions(appSession);
    applySpelling(appSession, prefsStore.get().privacy);

    installWebContentsGuards({
        externalLink: (url) => {
            if (/^mailto:/i.test(url)) openCompose("new", null, null, null, url);
            else openExternalSafely(url);
        },
    });
    installTextMenus({
        privacy: () => prefsStore.get().privacy,
        setPrivacy: (patch) => void prefsStore.update({privacy: patch}),
        openLink: (url) => {
            if (/^mailto:/i.test(url)) openCompose("new", null, null, null, url);
            else openExternalSafely(url);
        },
    });
    syncNativeTheme(prefsStore.get());

    attachments = new AttachmentService({
        dataDir,
        theme: () => {
            const t = shellTheme();
            return {mode: t.mode, vars: t.vars};
        },
        iconPath: process.platform === "linux" ? iconPath() : undefined,
        mainWindow: () => mainWindow?.win ?? null,
        onInlineClosed: () => mainWindow?.send("attachment:closed", null),
        saveBytes: async (parent, name, data, ask) => {
            try {
                const saved = await saveBytes(parent, name, data, ask, prefsStore.get());
                if (saved) lastDownload = saved;
                return saved;
            } catch (e) {
                dialog.showErrorBox(APP_NAME, `The file could not be saved: ${(e as Error).message}`);
                return null;
            }
        },
    });
    attachments.install();

    web = new WebAccounts({
        window: () => mainWindow?.win ?? null,
        service: (id) => accounts.get(id)?.service ?? "tuta",
        notificationsEnabled: () => prefsStore.get().notifications.enabled,
        applySpelling: (s) => applySpelling(s, prefsStore.get().privacy),
        onUnread: (id, n) => {
            if (webUnread.get(id) === n) return;
            webUnread.set(id, n);
            pushCounts();
        },
        openInViewer: (name, mime, data) => attachments.openBytes(name, mime, data, mainWindow?.win ?? null),
        classicDownload: (item) =>
            handleClassicDownload(item, prefsStore.get(), ({ok, file, name}) => {
                if (ok && file) {
                    lastDownload = file;
                    toast({kind: "success", message: `Saved ${name}`, action: "show-last-download", actionLabel: "Show in folder"});
                } else toast({kind: "error", message: `Download of ${name} did not complete.`});
            }),
        background: () => shellTheme().vars["--c-reader"] ?? "#ffffff",
    });

    storage = new StorageManager({
        dataDir,
        installDir: installDir(),
        prefs: () => prefsStore.get(),
        appSession: () => appSession,
        webSessions: () => web.sessions(),
        clearHeaders: () => headers.clear(),
        enforceHeaders: () => headers.enforceBudget(),
        clearWebData: async () => {
            for (const a of accounts.all()) if (a.kind === "web") await web.remove(a.id);
        },
        clearPreviews: () => attachments.clearUnusedTemp(),
        memory: () => {
            const m = mail.messages.stats();
            const v = attachments.stats();
            return {messages: m.messages, bytes: m.bytes + v.inMemoryBytes + mail.pages.bytes(), openViewers: v.openViewers};
        },
        encryption: () => (encryptionAvailable() ? "os" : "unavailable"),
    });

    secondary = new SecondaryWindows({
        iconPath: process.platform === "linux" ? iconPath() : undefined,
        theme: shellTheme,
        zoom: () => prefsStore.get().appearance.uiScale,
        parent: () => mainWindow?.win ?? null,
    });

    tray = new TrayController(iconPath(), {
        show: () => mainWindow?.show(),
        compose: () => openCompose("new", null, null, null),
        checkMail: () => void mail.refresh(null),
        settings: () => {
            mainWindow?.show();
            mainWindow?.setState({settingsOpen: true, settingsSection: null});
        },
        about: () => {
            mainWindow?.show();
            mainWindow?.setState({settingsSection: null});
            mainWindow?.setState({settingsOpen: true, settingsSection: "about"});
        },
        checkUpdates: () => void handleAction("check-updates"),
        installUpdate: canInstallUpdateFromFile() ? () => void handleAction("install-update") : null,
        quit: () => void handleAction("quit"),
    });
    tray.sync(prefsStore.get().tray.enabled);

    mail.on("accounts", () => mainWindow?.send("mail:accounts", mail.infos()));
    mail.on("counts", pushCounts);
    mail.on("changed", (e) => {
        mainWindow?.send("mail:changed", e);
        secondary.broadcast("mail:changed", e);
    });
    mail.on("notice", (message: string) => toast({kind: "info", message}));
    mail.on("new-mail", (e: {accountId: string; items: Array<{from: Array<{name: string; address: string}>; subject: string}>}) => notifyNewMail(e));

    registerIpc();
    createMainWindow();
    mail.start();
    for (const a of accounts.all()) if (a.kind === "web") web.warm(a.id);

    const startMailto = mailtoArg(process.argv);
    if (startMailto) setTimeout(() => openCompose("new", null, null, null, startMailto), 1500);

    nativeTheme.on("updated", () => {
        if (prefsStore.get().appearance.theme === "system") applyAppearance();
    });

    prefsStore.on("change", (next: Prefs, prev: Prefs) => {
        if (JSON.stringify(next.appearance) !== JSON.stringify(prev.appearance)) {
            syncNativeTheme(next);
            applyAppearance();
            if (next.appearance.uiScale !== prev.appearance.uiScale) {
                mainWindow?.win.webContents.setZoomFactor(next.appearance.uiScale);
                secondary.setZoom(next.appearance.uiScale);
            }
        }
        if (next.tray.enabled !== prev.tray.enabled) tray.sync(next.tray.enabled);
        if (next.startup.launchAtLogin !== prev.startup.launchAtLogin) applyLaunchAtLogin(next.startup.launchAtLogin);
        if (JSON.stringify(next.privacy) !== JSON.stringify(prev.privacy)) for (const s of [appSession, ...web.sessions()]) applySpelling(s, next.privacy);
        if (next.sync.intervalMinutes !== prev.sync.intervalMinutes) mail.reschedule();
        if (next.notifications.unreadBadge !== prev.notifications.unreadBadge && mainWindow) applyUnreadBadge(mainWindow.win, 0, null);
        if (next.storage.allowanceMB !== prev.storage.allowanceMB || next.storage.headerCacheMB !== prev.storage.headerCacheMB) {
            void storage.enforce().then((w) => mainWindow?.setState({storageWarning: w}));
        }
    });

    setTimeout(() => void storage.enforce().then((w) => w && mainWindow?.setState({storageWarning: w})), 8_000);
    storage.startMonitoring((w) => mainWindow?.setState({storageWarning: w}));
    setInterval(() => attachments.retryPendingDeletes(), 60_000);

    if (prefsStore.get().updates.checkOnStart && app.isPackaged) {
        setTimeout(() => {
            void checkForUpdates({
                parent: () => mainWindow?.win ?? null,
                toast,
                silent: true,
                skipped: prefsStore.get().updates.skipped,
                onSkip: (v) => prefsStore.update({updates: {skipped: v}}),
            });
        }, 12_000);
    }
}

function createMainWindow(): void {
    mainWindow = new MainWindow({
        prefs: prefsStore,
        iconPath: process.platform === "linux" ? iconPath() : undefined,
        initialTheme: shellTheme,
        trayActive: () => tray.active,
        onShortcut: (a) => {
            if (a === "compose") {
                openCompose("new", null, null, null);
                return true;
            }
            if ((APP_ACTIONS as readonly string[]).includes(a)) {
                void handleAction(a as AppAction);
                return true;
            }
            return false;
        },
        onSettingsChange: (open) => web.setHidden(open),
    });
    mainWindow.win.on("closed", () => {
        mainWindow = null;
        attachments?.closeAll();
        secondary?.closeAll();
    });
}

function notifyNewMail(e: {accountId: string; items: Array<{from: Array<{name: string; address: string}>; subject: string}>}): void {
    const p = prefsStore.get();
    if (!p.notifications.enabled || !Notification.isSupported()) return;
    const acc = accounts.get(e.accountId);
    if (!acc) return;
    const n = e.items.length;
    const first = e.items[0];
    const body = p.notifications.showDetails && first ? (n === 1 ? `${displayName(first.from[0])}: ${first.subject || "(no subject)"}` : `${n} new messages, latest from ${displayName(first.from[0])}`) : `${n} new message${n === 1 ? "" : "s"}`;
    const note = new Notification({title: acc.name ? `${acc.name} (${acc.email})` : acc.email, body, silent: false, ...(process.platform === "linux" ? {icon: iconPath()} : {})});
    note.on("click", () => {
        mainWindow?.show();
        mainWindow?.setState({settingsOpen: false});
        mainWindow?.send("mail:select", {accountId: e.accountId, folder: "inbox"});
    });
    note.show();
}

app.on("second-instance", (_e, argv) => {
    const m = mailtoArg(argv);
    if (m) openCompose("new", null, null, null, m);
    else mainWindow?.show();
});

app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => attachments?.shutdown());
app.on("before-quit", () => {
    mainWindow?.markQuitting();
    prefsStore.flush();
    if (quitting) return;
    quitting = true;
    storage?.stop();
    mail?.stop();
    secondary?.closeAll();
});

// ------------------------------------------------------------------ compose & windows

const firstMailAccount = (): string | null => accounts.all().find((a) => a.kind !== "web")?.id ?? null;

function openCompose(mode: ComposeMode, accountId: string | null, folder: FolderId | null, id: string | null, mailto?: string): void {
    void (async () => {
        const accId = accountId && accounts.get(accountId)?.kind !== "web" ? accountId : firstMailAccount();
        if (!accId) {
            toast({kind: "info", message: "Add a Gmail or other mail account first (Settings → Accounts)."});
            return;
        }
        const acc = accounts.get(accId)!;
        let data: ComposeData;
        if (mailto) data = mailtoData(accId, acc.signature, mailto);
        else if (mode === "new" || !folder || !id) data = newMessage(accId, acc.signature);
        else {
            const msg = await mail.source(accId, folder, id);
            data = mode === "draft" ? draftData(accId, id, msg) : replyData(mode, accId, acc.email, acc.signature, msg);
        }
        const init: ComposeInit = {
            mode: mailto ? "new" : mode,
            data,
            accounts: accounts
                .all()
                .filter((a) => a.kind !== "web")
                .map((a) => ({id: a.id, email: a.email, name: a.name, kind: a.kind})),
        };
        secondary.open("compose", init);
    })().catch((e) => toast({kind: "error", message: (e as Error).message}));
}

// ------------------------------------------------------------------ actions

async function handleAction(action: AppAction): Promise<void> {
    const mw = mainWindow;
    const prefs = prefsStore.get();
    switch (action) {
        case "open-settings":
            mw?.setState({settingsOpen: true, settingsSection: null});
            break;
        case "close-settings":
            mw?.setState({settingsOpen: false});
            break;
        case "toggle-theme-mode": {
            const active = currentTheme();
            prefsStore.update({appearance: {theme: active.mode === "dark" ? prefs.appearance.lightTheme : prefs.appearance.darkTheme}});
            break;
        }
        case "zoom-in":
        case "zoom-out":
        case "zoom-reset": {
            const step = action === "zoom-in" ? 0.05 : action === "zoom-out" ? -0.05 : 0;
            prefsStore.update({appearance: {uiScale: action === "zoom-reset" ? 1 : Math.round((prefs.appearance.uiScale + step) * 100) / 100}});
            break;
        }
        case "choose-download-folder": {
            if (!mw) break;
            const folder = await chooseFolder(mw.win, prefs.downloads.folder);
            if (folder) prefsStore.update({downloads: {mode: "folder", folder}});
            break;
        }
        case "open-download-folder":
            void shell.openPath(resolveDownloadFolder(prefs));
            break;
        case "open-data-folder":
            void shell.openPath(dataDir);
            break;
        case "show-last-download":
            if (lastDownload) revealFile(lastDownload);
            break;
        case "open-google-console":
            openExternalSafely(GOOGLE_CONSOLE_URL);
            break;
        case "reset-app-data": {
            if (!mw) break;
            const r = await dialog.showMessageBox(mw.win, {
                type: "warning",
                buttons: ["Cancel", "Reset and restart"],
                defaultId: 0,
                cancelId: 0,
                title: "Reset application data",
                message: "Remove all Central Station data from this computer?",
                detail: "This removes every account, saved sign-in, the Google client details, the header cache, Tuta and Yahoo website sign-ins and your settings. Your mail on the servers is not affected.",
            });
            if (r.response !== 1) break;
            for (const a of accounts.all()) await mail.remove(a.id).catch(() => undefined);
            await Promise.allSettled([...web.sessions().map((s) => s.clearStorageData()), appSession().clearStorageData(), appSession().clearCache()]);
            headers.clear();
            vault.clear();
            accounts.clear();
            prefsStore.reset();
            try {
                fs.writeFileSync(path.join(dataDir, "pending-cleanup.json"), "{}");
            } catch {
                /* ignore */
            }
            app.relaunch();
            app.exit(0);
            break;
        }
        case "check-updates":
            await checkForUpdates({parent: () => mainWindow?.win ?? null, toast});
            break;
        case "install-update":
            await installUpdateFromFile(mw?.win ?? null);
            break;
        case "quit":
            app.quit();
            break;
    }
}

const appSession = () => session.defaultSession;

// ------------------------------------------------------------------ IPC

const fromApp = (event: IpcMainInvokeEvent): boolean => {
    const frameUrl = event.senderFrame?.url ?? "";
    if (!frameUrl.startsWith(`${UI_ORIGIN}/`)) return false;
    if (mainWindow && event.sender === mainWindow.win.webContents) return true;
    return secondary.owns(event.sender.id);
};
const fromMain = (event: IpcMainInvokeEvent): boolean => !!mainWindow && event.sender === mainWindow.win.webContents;

let licenceText: string | null = null;
const readLicence = (): string => {
    if (licenceText === null) {
        try {
            licenceText = fs.readFileSync(path.join(app.getAppPath(), "LICENSE"), "utf8");
        } catch {
            return "";
        }
    }
    return licenceText;
};

const str = (v: unknown, max = 2000): string => {
    if (typeof v !== "string" || v.length > max) throw new Error("bad argument");
    return v;
};
const folderArg = (v: unknown): FolderId => {
    if (!mail.isFolder(v)) throw new Error("bad folder");
    return v;
};
const idsArg = (v: unknown): string[] => {
    if (!Array.isArray(v) || v.length > 5000 || !v.every((x) => typeof x === "string" && x.length < 200)) throw new Error("bad ids");
    return v as string[];
};

/** The page reports CSS pixels; native views are placed in window units (CSS pixels × zoom). */
const viewBounds = (b: unknown): WebViewBounds | null => {
    if (b === null) return null;
    const o = b as WebViewBounds;
    if (![o?.x, o?.y, o?.width, o?.height].every((n) => typeof n === "number" && Number.isFinite(n))) throw new Error("bad bounds");
    const z = prefsStore.get().appearance.uiScale;
    return {x: Math.round(o.x * z), y: Math.round(o.y * z), width: Math.max(0, Math.round(o.width * z)), height: Math.max(0, Math.round(o.height * z))};
};

const sanitizeCompose = (v: unknown): ComposeData => {
    const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
    const atts = Array.isArray(o["attachments"]) ? o["attachments"] : [];
    let total = 0;
    const attachmentsOut = atts.slice(0, 100).map((a) => {
        const x = a as {name?: unknown; mime?: unknown; data?: unknown};
        if (!(x.data instanceof Uint8Array)) throw new Error("bad attachment");
        total += x.data.length;
        return {name: str(x.name, 255).replace(/[\u0000-\u001f/\\]/g, "_"), mime: typeof x.mime === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(x.mime) ? x.mime : "application/octet-stream", data: x.data};
    });
    if (total > 35 * MB) throw new Error("The attachments are too large to send (35 MB at most).");
    return {
        accountId: str(o["accountId"], 64),
        to: str(o["to"] ?? "", 20000),
        cc: str(o["cc"] ?? "", 20000),
        bcc: str(o["bcc"] ?? "", 20000),
        subject: str(o["subject"] ?? "", 2000).replace(/[\r\n]+/g, " "),
        html: str(o["html"] ?? "", 20 * MB),
        text: str(o["text"] ?? "", 10 * MB),
        plain: o["plain"] === true,
        attachments: attachmentsOut,
        inReplyTo: str(o["inReplyTo"] ?? "", 1000).replace(/[\r\n]/g, ""),
        references: Array.isArray(o["references"]) ? (o["references"] as unknown[]).filter((r): r is string => typeof r === "string" && r.length < 1000).map((r) => r.replace(/[\r\n]/g, "")).slice(-30) : [],
        draftId: typeof o["draftId"] === "string" && o["draftId"].length < 200 ? o["draftId"] : null,
    };
};

function registerIpc(): void {
    const handle = (channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown, mainOnly = false) =>
        ipcMain.handle(channel, async (event, ...args) => {
            if (!fromApp(event) || (mainOnly && !fromMain(event))) throw new Error("forbidden");
            return fn(event, ...args);
        });
    const senderWin = (e: IpcMainInvokeEvent): BrowserWindow | null => BrowserWindow.fromWebContents(e.sender);

    handle("prefs:get", () => prefsStore.get());
    handle("prefs:set", (_e, patch) => prefsStore.update(patch));
    handle("app:info", (): AppInfo => ({
        name: APP_NAME,
        version: app.getVersion(),
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        platform: process.platform,
        arch: process.arch,
        dataDir,
        installDir: installDir(),
        portable: !!process.env["PORTABLE_EXECUTABLE_DIR"],
        packaged: app.isPackaged,
        canInstallUpdate: canInstallUpdateFromFile(),
        encryption: encryptionAvailable() ? "os" : "unavailable",
    }));
    handle("app:action", (_e, a) => {
        if (typeof a !== "string" || !(APP_ACTIONS as readonly string[]).includes(a)) throw new Error("unknown action");
        return handleAction(a as AppAction);
    });
    handle("app:licence", () => readLicence());
    handle("app:open-link", (_e, url) => {
        if (typeof url === "string" && (isPresetLink(url) || /^https:\/\/(github\.com|console\.cloud\.google\.com|support\.google\.com|developers\.google\.com|myaccount\.google\.com|tuta\.com)\//.test(url))) openExternalSafely(url);
    });
    handle("storage:report", () => storage.report(), true);
    handle(
        "storage:clear",
        async (_e, kind) => {
            if (typeof kind !== "string" || !(STORAGE_CLEAR_KINDS as readonly string[]).includes(kind)) throw new Error("unknown kind");
            await storage.clear(kind as StorageClearKind);
            mainWindow?.setState({storageWarning: null});
            return storage.report();
        },
        true,
    );
    handle("shortcuts:status", () => shortcutStatus(), true);
    handle(
        "shortcuts:set",
        (_e, kind, enabled) => {
            if ((kind !== "desktop" && kind !== "launcher") || typeof enabled !== "boolean") throw new Error("bad arguments");
            return setShortcut(kind, enabled);
        },
        true,
    );
    handle(
        "badge:set",
        (_e, count, dataUrl) => {
            if (!mainWindow || typeof count !== "number") return;
            applyUnreadBadge(mainWindow.win, prefsStore.get().notifications.unreadBadge ? Math.max(0, Math.floor(count)) : 0, typeof dataUrl === "string" ? dataUrl : null);
        },
        true,
    );

    // ---------------------------------------------------------------- accounts
    handle("accounts:list", () => mail.infos());
    handle("accounts:presets", () => IMAP_PRESETS);
    handle("accounts:add-gmail", (_e, hint) => mail.addGmail(typeof hint === "string" ? hint : undefined), true);
    handle("accounts:test-imap", (_e, req) => mail.testImap(req as AddImapRequest), true);
    handle(
        "accounts:add-imap",
        (_e, req, replaceId) => {
            const r = req as AddImapRequest;
            if (!r || typeof r.email !== "string" || typeof r.password !== "string" || typeof r.name !== "string") throw new Error("bad request");
            return mail.addImap(r, typeof replaceId === "string" ? replaceId : undefined);
        },
        true,
    );
    handle(
        "accounts:add-web",
        (_e, service, label) => {
            if (!isWebService(service)) throw new Error("unknown service");
            return mail.addWeb(service, str(label, 120));
        },
        true,
    );
    handle(
        "accounts:update",
        (_e, id, patch) => {
            const p = (patch && typeof patch === "object" ? patch : {}) as Record<string, unknown>;
            mail.update(str(id, 64), {
                ...(typeof p["name"] === "string" ? {name: p["name"].slice(0, 120)} : {}),
                ...(typeof p["color"] === "string" ? {color: p["color"]} : {}),
                ...(typeof p["signature"] === "string" ? {signature: p["signature"].slice(0, 4000)} : {}),
            });
        },
        true,
    );
    handle(
        "accounts:remove",
        async (_e, id) => {
            const accId = str(id, 64);
            const acc = accounts.get(accId);
            if (!acc || !mainWindow) return false;
            const r = await dialog.showMessageBox(mainWindow.win, {
                type: "warning",
                buttons: ["Cancel", "Remove"],
                defaultId: 0,
                cancelId: 0,
                title: "Remove account",
                message: `Remove ${acc.email} from Central Station?`,
                detail: acc.kind === "web" ? `Its sign-in and data on this computer are deleted. Your mail stays with ${WEB_SERVICE_NAMES[acc.service ?? "tuta"]}.` : "Its saved sign-in and cached list are deleted from this computer. Your mail stays on the server.",
            });
            if (r.response !== 1) return false;
            if (acc.kind === "web") await web.remove(accId);
            webUnread.delete(accId);
            await mail.remove(accId);
            return true;
        },
        true,
    );
    handle(
        "accounts:reorder",
        (_e, ids) => mail.reorder(idsArg(ids)),
        true,
    );
    handle(
        "accounts:relogin",
        async (_e, id, password) => {
            const acc = accounts.get(str(id, 64));
            if (!acc) throw new Error("Unknown account.");
            if (acc.kind === "gmail") return mail.addGmail(acc.email, acc.id);
            if (acc.kind === "imap" && acc.imap) return mail.addImap({email: acc.email, name: acc.name, password: str(password, 1000), settings: acc.imap}, acc.id);
            throw new Error("Nothing to sign in to.");
        },
        true,
    );
    handle("google:get-client", () => {
        const g = vault.getGoogle();
        return {configured: !!g, clientId: g?.clientId ?? ""};
    });
    handle(
        "google:set-client",
        (_e, clientId, clientSecret) => {
            const id = str(clientId, 300).trim();
            const secret = str(clientSecret, 300).trim();
            if (!id && !secret) {
                vault.setGoogle(null);
                return;
            }
            if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(id)) throw new Error("The client ID should end in .apps.googleusercontent.com.");
            if (!/^[\w-]{10,}$/.test(secret)) throw new Error("The client secret looks incomplete.");
            vault.setGoogle({clientId: id, clientSecret: secret});
        },
        true,
    );

    // ---------------------------------------------------------------- mail
    handle("mail:counts", () => ({counts: mail.allCounts(), sections: mail.allSections(), web: Object.fromEntries(webUnread)}));
    handle("mail:list", async (_e, accountId, folder, cursor, query, cacheOnly, section, filter) => {
        const acc = str(accountId, 64);
        const f = folderArg(folder);
        const s = f === "inbox" ? SECTIONS.find((x) => x === section) : undefined;
        if (cacheOnly === true) return mail.cachedList(acc, f, s);
        return mail.list(acc, f, typeof cursor === "string" ? cursor.slice(0, 500) : null, typeof query === "string" ? query.slice(0, 500) : "", s, FILTERS.find((x) => x === filter) ?? "all");
    });
    handle("mail:open", (_e, accountId, folder, id, images) => mail.open(str(accountId, 64), folderArg(folder), str(id, 200), images === true));
    handle("mail:mark", (_e, accountId, folder, ids, unread) => mail.mark(str(accountId, 64), folderArg(folder), idsArg(ids), unread === true));
    handle("mail:star", (_e, accountId, folder, ids, starred) => mail.star(str(accountId, 64), folderArg(folder), idsArg(ids), starred === true));
    handle("mail:trash", (_e, accountId, folder, ids) => mail.trash(str(accountId, 64), folderArg(folder), idsArg(ids)));
    handle("mail:restore", (_e, accountId, ids) => mail.restore(str(accountId, 64), idsArg(ids)));
    handle("mail:delete-forever", async (e, accountId, folder, ids) => {
        const list = idsArg(ids);
        const win = senderWin(e);
        const opts = {type: "warning" as const, buttons: ["Cancel", "Delete forever"], defaultId: 0, cancelId: 0, title: "Delete forever", message: list.length === 1 ? "Delete this message forever?" : `Delete ${list.length} messages forever?`, detail: "This cannot be undone."};
        const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
        if (r.response !== 1) return false;
        await mail.deleteForever(str(accountId, 64), folderArg(folder), list);
        return true;
    });
    handle("mail:empty-trash", async (e, accountId) => {
        const acc = accounts.get(str(accountId, 64));
        if (!acc) return false;
        const win = senderWin(e);
        const opts = {type: "warning" as const, buttons: ["Cancel", "Empty Trash"], defaultId: 0, cancelId: 0, title: "Empty Trash", message: `Delete everything in Trash for ${acc.email} forever?`, detail: "This cannot be undone."};
        const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
        if (r.response !== 1) return false;
        await mail.emptyTrash(acc.id);
        return true;
    });
    handle("mail:refresh", (_e, accountId) => mail.refresh(typeof accountId === "string" ? accountId : null));
    handle("mail:attachment", async (e, accountId, folder, id, index, inline) => {
        const acc = str(accountId, 64);
        const f = folderArg(folder);
        const msgId = str(id, 200);
        if (typeof index !== "number" || !Number.isInteger(index)) throw new Error("bad index");
        const source = {load: (i: number) => mail.attachment(acc, f, msgId, i)};
        if (inline === true && fromMain(e)) await attachments.openInline(source, index);
        else await attachments.open(source, index, senderWin(e));
    });
    handle("attachment:bounds", (_e, b) => attachments.setInlineBounds(viewBounds(b)), true);
    handle("attachment:close", () => attachments.closeInline(), true);
    handle("mail:save-attachment", async (e, accountId, folder, id, index) => {
        if (typeof index !== "number") throw new Error("bad index");
        const a = await mail.attachment(str(accountId, 64), folderArg(folder), str(id, 200), index);
        const saved = await saveBytes(senderWin(e), a.name, a.data, prefsStore.get().downloads.mode === "ask", prefsStore.get());
        if (saved) {
            lastDownload = saved;
            toast({kind: "success", message: `Saved ${path.basename(saved)}`, action: "show-last-download", actionLabel: "Show in folder"});
        }
    });
    handle("mail:trust-sender", (_e, address) => {
        const a = str(address, 320).toLowerCase().trim();
        const list = prefsStore.get().reading.trustedSenders;
        if (!list.includes(a)) prefsStore.update({reading: {trustedSenders: [...list, a]}});
    });

    // ---------------------------------------------------------------- windows
    handle("window:open-message", (_e, accountId, folder, id) => {
        const acc = str(accountId, 64);
        const f = folderArg(folder);
        const msgId = str(id, 200);
        secondary.open("message", {accountId: acc, folder: f, id: msgId}, [acc, f, encodeURIComponent(msgId)].join("/"));
    });
    handle("window:compose", (_e, mode, accountId, folder, id) => {
        const m = (["new", "reply", "reply-all", "forward", "draft"] as const).find((x) => x === mode) ?? "new";
        openCompose(m, typeof accountId === "string" ? accountId : null, mail.isFolder(folder) ? folder : null, typeof id === "string" ? id : null);
    });
    handle("window:close", (e) => {
        if (secondary.owns(e.sender.id)) secondary.close(e.sender.id);
    });

    // ---------------------------------------------------------------- compose
    handle("compose:init", (e) => secondary.dataFor<ComposeInit>(e.sender.id, "compose"));
    handle("compose:state", (e, dirty) => secondary.setDirty(e.sender.id, dirty === true));
    handle("compose:send", async (e, data) => {
        await mail.send(sanitizeCompose(data));
        secondary.close(e.sender.id);
        toast({kind: "success", message: "Message sent."});
    });
    handle("compose:save", async (e, data) => {
        const id = await mail.saveDraft(sanitizeCompose(data));
        secondary.setDirty(e.sender.id, false);
        return id;
    });
    handle("compose:discard", async (e, accountId, draftId) => {
        if (typeof draftId === "string" && draftId) await mail.discardDraft(str(accountId, 64), draftId);
        secondary.close(e.sender.id);
    });
    handle("compose:pick-files", async (e) => {
        const win = senderWin(e);
        const opts = {title: "Attach files", properties: ["openFile", "multiSelections"] as Array<"openFile" | "multiSelections">};
        const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
        if (r.canceled) return [];
        const out = [];
        for (const f of r.filePaths.slice(0, 50)) {
            const st = await fs.promises.stat(f);
            if (st.size > 35 * MB) throw new Error(`${path.basename(f)} is larger than 35 MB.`);
            out.push({name: path.basename(f), mime: "", data: new Uint8Array(await fs.promises.readFile(f))});
        }
        return out;
    });

    // ---------------------------------------------------------------- web accounts
    handle(
        "web:bounds",
        (_e, b) => web.setBounds(viewBounds(b)),
        true,
    );
    handle(
        "web:select",
        (_e, id) => {
            if (id === null) return web.select(null);
            const acc = accounts.get(str(id, 64));
            web.select(acc?.kind === "web" ? acc.id : null);
        },
        true,
    );
    handle("web:reload", (_e, id) => web.reload(str(id, 64)), true);

}
