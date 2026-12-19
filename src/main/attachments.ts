/**
 * Attachment viewer: windows of its own, or (setting) the preview column of the main window.
 *
 * Attachments come from messages already held in memory (see MailService). The
 * bytes stay in the main process while a viewer shows them and are released when
 * it closes. Nothing is written to disk unless the user chooses "Open in another
 * app" (a temporary copy in the access-restricted "Preview Temp" folder, deleted
 * when the viewer closes, at quit, or at the next start) or Download.
 *
 * Rendering happens in a sandboxed window on its own in-memory session that
 * cannot reach the network, with the document itself in a cross-origin
 * sandboxed frame (cstation://render) using bundled pdf.js, docx-preview,
 * SheetJS and fflate.
 */

import {execFile} from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {app, BrowserWindow, dialog, ipcMain, screen, session, shell, WebContentsView, type IpcMainInvokeEvent, type Session, type WebContents, type WebPreferences} from "electron";

import {formatSize} from "../shared/format.js";
import type {WebViewBounds} from "../shared/ipc.js";
import {describeFile, MAX_PREVIEW_BYTES, VIEWER_ORIGIN, type PreviewFileMeta, type ViewerState, type ViewerTheme} from "../shared/viewer.js";
import {APP_NAME, PREVIEW_PARTITION} from "./constants.js";
import {createLogger} from "./logger.js";
import {devToolsAllowed, openExternalSafely, registerUiProtocol} from "./security.js";

const log = createLogger("attachments");

export const PREVIEW_TEMP_DIR = "Preview Temp";
const VIEWER_ENTRY = `${VIEWER_ORIGIN}/renderer/viewer/viewer.html`;
const testFlag = (name: string): boolean => !app.isPackaged && process.env[name] === "1";

export interface AttachmentSource {
    load: (index: number) => Promise<{name: string; mime: string; data: Buffer; siblings: Array<{index: number; name: string; size: number}>}>;
}

interface Viewer {
    key: string;
    /** Window the viewer is shown in: its own, or the main window when `view` is set. */
    win: BrowserWindow;
    wc: WebContents;
    /** Set for a viewer shown inside the main window's preview column. */
    view: WebContentsView | null;
    source: AttachmentSource;
    state: ViewerState;
    data: Buffer | null;
    tempDir: string | null;
}

export interface AttachmentDeps {
    dataDir: string;
    theme: () => ViewerTheme;
    iconPath: string | undefined;
    mainWindow: () => BrowserWindow | null;
    /** The viewer in the preview column closed itself (Escape, Ctrl+W, crash). */
    onInlineClosed: () => void;
    saveBytes: (parent: BrowserWindow | null, name: string, data: Buffer, ask: boolean) => Promise<string | null>;
}

const viewerPreferences = (): WebPreferences => ({
    partition: PREVIEW_PARTITION,
    preload: path.join(__dirname, "..", "preload", "viewer.js"),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    plugins: false,
    spellcheck: false,
    devTools: devToolsAllowed(),
    navigateOnDragDrop: false,
    safeDialogs: true,
    enableWebSQL: false,
    v8CacheOptions: "none",
    autoplayPolicy: "document-user-activation-required",
});

export class AttachmentService {
    private readonly viewers = new Map<number, Viewer>();
    private readonly pendingDeletes = new Set<string>();
    private previewSession: Session | null = null;
    private aclApplied = false;
    private saveDir: string | null = null;
    private inline: Viewer | null = null;
    private inlineBounds: WebViewBounds | null = null;

    constructor(private readonly deps: AttachmentDeps) {}

    get tempRoot(): string {
        return path.join(this.deps.dataDir, PREVIEW_TEMP_DIR);
    }

    stats(): {openViewers: number; inMemoryBytes: number} {
        let bytes = 0;
        for (const v of this.viewers.values()) bytes += v.data?.length ?? 0;
        return {openViewers: this.viewers.size, inMemoryBytes: bytes};
    }

    install(): void {
        this.previewSession = session.fromPartition(PREVIEW_PARTITION, {cache: false});
        const ps = this.previewSession;
        registerUiProtocol(ps, ["viewer", "render"]);
        ps.webRequest.onBeforeRequest({urls: ["<all_urls>"]}, (d, cb) => {
            const ok = /^(cstation:\/\/(viewer|render)\/|blob:cstation:\/\/render\/|data:|devtools:)/.test(d.url);
            cb({cancel: !ok});
        });
        ps.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "fullscreen"));
        ps.setPermissionCheckHandler((_wc, permission) => permission === "fullscreen");
        ps.setDevicePermissionHandler(() => false);
        ps.on("will-download", (e) => e.preventDefault());
        ps.setSpellCheckerEnabled(false);
        this.registerIpc();
    }

    /** Open (or reuse) a viewer for one attachment of a message. */
    async open(source: AttachmentSource, index: number, parent: BrowserWindow | null): Promise<void> {
        const viewer = this.openWindow(source, parent);
        await this.loadIndex(viewer, index);
    }

    /** Show bytes that are already in memory (e.g. a download from a web account). */
    openBytes(name: string, mime: string, data: Buffer, parent: BrowserWindow | null): void {
        const source: AttachmentSource = {load: async () => ({name, mime, data, siblings: [{index: 0, name, size: data.length}]})};
        void this.open(source, 0, parent);
    }

    private openWindow(source: AttachmentSource, parent: BrowserWindow | null): Viewer {
        const theme = this.deps.theme();
        const ref = parent ?? this.deps.mainWindow();
        const area = screen.getDisplayMatching(ref?.getBounds() ?? screen.getPrimaryDisplay().bounds).workArea;
        const width = Math.min(1100, Math.round(area.width * 0.7));
        const height = Math.min(900, Math.round(area.height * 0.85));
        const offset = (this.viewers.size % 6) * 28;
        const win = new BrowserWindow({
            title: `${APP_NAME} Viewer`,
            width,
            height,
            x: area.x + Math.round((area.width - width) / 2) + offset,
            y: area.y + Math.round((area.height - height) / 2) + offset,
            minWidth: 520,
            minHeight: 380,
            show: false,
            autoHideMenuBar: true,
            backgroundColor: theme.vars["--c-reader"] ?? "#ffffff",
            icon: this.deps.iconPath,
            webPreferences: viewerPreferences(),
        });
        win.setMenuBarVisibility(false);
        const viewer = this.register(source, win, win.webContents, null);
        const id = win.webContents.id;
        win.on("closed", () => this.releaseViewer(id));
        win.once("ready-to-show", () => win.show());
        void win.loadURL(VIEWER_ENTRY);
        return viewer;
    }

    /** Show an attachment inside the main window; the page reports where with setInlineBounds. */
    async openInline(source: AttachmentSource, index: number): Promise<void> {
        const host = this.deps.mainWindow();
        if (!host || host.isDestroyed()) return;
        this.closeInline();
        const view = new WebContentsView({webPreferences: viewerPreferences()});
        view.setBackgroundColor(this.deps.theme().vars["--c-reader"] ?? "#ffffff");
        const viewer = this.register(source, host, view.webContents, view);
        this.inline = viewer;
        host.contentView.addChildView(view);
        this.layoutInline();
        void view.webContents.loadURL(VIEWER_ENTRY);
        await this.loadIndex(viewer, index);
    }

    setInlineBounds(b: WebViewBounds | null): void {
        this.inlineBounds = b;
        this.layoutInline();
    }

    private layoutInline(): void {
        const view = this.inline?.view;
        if (!view) return;
        const b = this.inlineBounds;
        const show = !!b && b.width > 20 && b.height > 20;
        if (show) view.setBounds(b);
        view.setVisible(show);
    }

    closeInline(): void {
        const v = this.inline;
        if (!v?.view) return;
        this.inline = null;
        this.inlineBounds = null;
        if (!v.win.isDestroyed()) v.win.contentView.removeChildView(v.view);
        const id = v.wc.id;
        if (!v.wc.isDestroyed()) v.wc.close();
        this.releaseViewer(id);
    }

    /** Close from inside the viewer. */
    private dismiss(v: Viewer): void {
        if (!v.view) {
            if (!v.win.isDestroyed()) v.win.close();
        } else if (this.inline === v) {
            this.closeInline();
            this.deps.onInlineClosed();
        }
    }

    private register(source: AttachmentSource, win: BrowserWindow, wc: WebContents, view: WebContentsView | null): Viewer {
        const viewer: Viewer = {
            key: crypto.randomUUID(),
            win,
            wc,
            view,
            source,
            data: null,
            tempDir: null,
            state: {seq: 0, status: "loading", message: "Opening the attachment…", file: null, siblings: [], currentIndex: -1, canSwitch: false, openedExternally: false, embedded: !!view},
        };
        this.viewers.set(wc.id, viewer);
        wc.on("will-frame-navigate", (e) => {
            if (!e.isMainFrame && !/^cstation:\/\/render\/renderer\/render\/render\.html$/.test(e.url) && !/^about:(blank|srcdoc)$/.test(e.url)) e.preventDefault();
        });
        wc.on("before-input-event", (e, input) => this.viewerShortcut(viewer, e, input));
        wc.on("render-process-gone", (_e, d) => {
            log.warn("viewer renderer gone", d.reason);
            this.dismiss(viewer);
        });
        return viewer;
    }

    private async loadIndex(v: Viewer, index: number): Promise<void> {
        this.setViewerState(v, {status: "loading", message: "Opening the attachment…", currentIndex: index});
        try {
            const r = await v.source.load(index);
            if (v.wc.isDestroyed()) return;
            const siblings = r.siblings.map((s) => ({index: s.index, name: s.name, sizeLabel: formatSize(s.size)}));
            const meta: PreviewFileMeta = {...describeFile(r.name, r.mime, r.data.length), size: r.data.length};
            if (r.data.length > MAX_PREVIEW_BYTES) {
                v.data = r.data;
                this.setViewerState(v, {seq: v.state.seq + 1, status: "error", message: `This file is larger than ${Math.round(MAX_PREVIEW_BYTES / 1024 / 1024)} MB and can't be previewed. You can still download it.`, file: meta, siblings, canSwitch: siblings.length > 1, currentIndex: index});
                return;
            }
            v.data = r.data;
            if (!v.view) v.win.setTitle(`${meta.name} — ${APP_NAME} Viewer`);
            this.setViewerState(v, {seq: v.state.seq + 1, status: "ready", message: "", file: meta, siblings, canSwitch: siblings.length > 1, currentIndex: index});
            if (v.view) {
                v.wc.focus();
                return;
            }
            if (v.win.isMinimized()) v.win.restore();
            v.win.focus();
        } catch (e) {
            this.setViewerState(v, {status: "error", message: (e as Error).message});
        }
    }

    private viewerShortcut(v: Viewer, e: Electron.Event, input: Electron.Input): void {
        if (input.type !== "keyDown") return;
        const mod = process.platform === "darwin" ? input.meta : input.control;
        const key = input.key.toLowerCase();
        const send = (k: string) => {
            e.preventDefault();
            if (!v.wc.isDestroyed()) v.wc.send("viewer:key", k);
        };
        if (mod && key === "f") return send("find");
        if (key === "f3") return send(input.shift ? "find-prev" : "find-next");
        if (mod && (key === "=" || key === "+")) return send("zoom-in");
        if (mod && key === "-") return send("zoom-out");
        if (mod && key === "0") return send("zoom-reset");
        if (mod && key === "s") return send("download");
        if (key === "f11") {
            e.preventDefault();
            v.win.setFullScreen(!v.win.isFullScreen());
            return;
        }
        if (key === "escape") {
            e.preventDefault();
            if (v.win.isFullScreen()) v.win.setFullScreen(false);
            else this.dismiss(v);
            return;
        }
        if (mod && key === "w") {
            e.preventDefault();
            this.dismiss(v);
            return;
        }
        if (mod && (key === "p" || key === "r")) e.preventDefault();
    }

    private setViewerState(v: Viewer, patch: Partial<ViewerState>): void {
        v.state = {...v.state, ...patch};
        if (!v.wc.isDestroyed()) v.wc.send("viewer:state", v.state);
    }

    private releaseViewer(id: number): void {
        const v = this.viewers.get(id);
        if (!v) return;
        v.data = null;
        if (v.tempDir) this.removeNow(v.tempDir);
        this.viewers.delete(id);
        if (this.viewers.size === 0 && this.previewSession) {
            void this.previewSession.clearCache().catch(() => undefined);
            void this.previewSession.clearStorageData().catch(() => undefined);
        }
    }

    closeAll(): void {
        this.closeInline();
        for (const v of [...this.viewers.values()]) if (!v.win.isDestroyed()) v.win.destroy();
    }

    pushTheme(): void {
        const theme = this.deps.theme();
        for (const v of this.viewers.values()) if (!v.wc.isDestroyed()) v.wc.send("viewer:theme", theme);
    }

    // ---------------------------------------------------------- temp files

    private ensureTempRoot(): string {
        const dir = this.tempRoot;
        fs.mkdirSync(dir, {recursive: true, mode: 0o700});
        if (!this.aclApplied) {
            this.aclApplied = true;
            if (process.platform === "win32" && process.env["USERNAME"]) {
                const user = process.env["USERDOMAIN"] ? `${process.env["USERDOMAIN"]}\\${process.env["USERNAME"]}` : process.env["USERNAME"];
                execFile("icacls", [dir, "/inheritance:r", "/grant:r", `${user}:(OI)(CI)F`, "/grant:r", "*S-1-5-18:(OI)(CI)F", "/q"], {windowsHide: true}, (err) => {
                    if (err) log.warn("could not restrict preview temp folder", err.message);
                });
            } else {
                try {
                    fs.chmodSync(dir, 0o700);
                } catch {
                    /* ignore */
                }
            }
        }
        return dir;
    }

    private removeNow(p: string): void {
        try {
            fs.rmSync(p, {recursive: true, force: true, maxRetries: 2});
            this.pendingDeletes.delete(p);
        } catch {
            this.pendingDeletes.add(p);
        }
    }

    retryPendingDeletes(): void {
        for (const p of [...this.pendingDeletes]) this.removeNow(p);
    }

    clearUnusedTemp(): void {
        const root = this.tempRoot;
        if (!fs.existsSync(root)) return;
        const inUse = new Set([...this.viewers.values()].map((v) => v.tempDir).filter((d): d is string => !!d));
        for (const name of fs.readdirSync(root)) {
            const p = path.join(root, name);
            if (!inUse.has(p)) this.removeNow(p);
        }
    }

    shutdown(): void {
        this.closeAll();
        try {
            fs.rmSync(this.tempRoot, {recursive: true, force: true, maxRetries: 3});
        } catch (e) {
            log.warn("preview temp folder not fully removed at quit; it will be removed at next start", (e as Error).message);
        }
    }

    // ------------------------------------------------------------------ IPC

    private registerIpc(): void {
        const handle = (channel: string, fn: (v: Viewer, ...args: unknown[]) => unknown) =>
            ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
                const v = this.viewers.get(event.sender.id);
                const frameUrl = event.senderFrame?.url ?? "";
                if (!v || v.wc !== event.sender || !frameUrl.startsWith(`${VIEWER_ORIGIN}/`)) throw new Error("forbidden");
                return fn(v, ...args);
            });

        handle("viewer:init", (v) => ({state: v.state, theme: this.deps.theme(), platform: process.platform}));
        handle("viewer:file", (v) => {
            if (!v.data || !v.state.file || v.state.status !== "ready") return null;
            return {meta: v.state.file, seq: v.state.seq, data: new Uint8Array(v.data)};
        });
        handle("viewer:switch", (v, index) => {
            if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= v.state.siblings.length) return;
            if (index === v.state.currentIndex && v.state.status === "ready") return;
            return this.loadIndex(v, index);
        });
        handle("viewer:download", async (v) => {
            if (!v.data || !v.state.file) return null;
            const saved = await this.deps.saveBytes(v.win, v.state.file.name, v.data, true);
            if (saved) this.saveDir = path.dirname(saved);
            return saved;
        });
        handle("viewer:reveal", (_v, file) => {
            if (typeof file === "string" && this.saveDir && path.dirname(file) === this.saveDir && fs.existsSync(file)) shell.showItemInFolder(file);
        });
        handle("viewer:open-external", async (v) => {
            const meta = v.state.file;
            if (!v.data || !meta || meta.dangerous) return false;
            if (!v.tempDir) v.tempDir = path.join(this.ensureTempRoot(), v.key);
            fs.mkdirSync(v.tempDir, {recursive: true, mode: 0o700});
            const file = path.join(v.tempDir, meta.name);
            await fs.promises.writeFile(file, v.data, {mode: 0o600});
            const err = testFlag("CS_TEST_NO_EXTERNAL") ? "" : await shell.openPath(file);
            if (err) {
                this.removeNow(file);
                throw new Error(err);
            }
            this.setViewerState(v, {openedExternally: true});
            return true;
        });
        handle("viewer:fullscreen", (v) => v.win.setFullScreen(!v.win.isFullScreen()));
        handle("viewer:open-link", async (v, href) => {
            if (typeof href !== "string" || href.length > 4096) return;
            let url: URL;
            try {
                url = new URL(href);
            } catch {
                return;
            }
            if (!["http:", "https:", "mailto:"].includes(url.protocol)) return;
            const r = await dialog.showMessageBox(v.win, {
                type: "question",
                buttons: ["Cancel", "Open in browser"],
                defaultId: 0,
                cancelId: 0,
                title: "Open link",
                message: "Open this link from the attachment in your browser?",
                detail: url.toString().slice(0, 600),
            });
            if (r.response === 1) openExternalSafely(url.toString());
        });
    }
}

export const cleanupPreviewTemp = (dataDir: string): void => {
    try {
        fs.rmSync(path.join(dataDir, PREVIEW_TEMP_DIR), {recursive: true, force: true, maxRetries: 2});
    } catch (e) {
        log.warn("could not remove leftover preview files", (e as Error).message);
    }
};
