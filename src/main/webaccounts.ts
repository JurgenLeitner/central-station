/**
 * Embedded web accounts (Tuta). Tuta offers no IMAP/SMTP, so its own official
 * web app is shown in the main window, Calyx-style: unmodified, sandboxed, no
 * preload, each account in its own persistent partition. Tuta's login, 2FA,
 * encryption and folders all run unchanged.
 */

import {WebContentsView, session, type BrowserWindow, type DownloadItem, type WebContents} from "electron";

import type {WebViewBounds} from "../shared/ipc.js";
import {TUTA_URL, WEB_PARTITION_PREFIX} from "./constants.js";
import {createLogger} from "./logger.js";
import {applyWebPermissions, devToolsAllowed} from "./security.js";
import {installWebPolicy} from "./network.js";

const log = createLogger("web");
const WORLD = 1004;

export interface WebDeps {
    window: () => BrowserWindow | null;
    notificationsEnabled: () => boolean;
    spellcheck: () => boolean;
    onUnread: (accountId: string, unread: number) => void;
    /** Show downloaded bytes in the attachment viewer. */
    openInViewer: (name: string, mime: string, data: Buffer) => void;
    classicDownload: (item: DownloadItem) => void;
    background: () => string;
}

/** "(3) Tuta Mail" → 3. Exported for tests. */
export const unreadFromTitle = (title: string): number => {
    const m = /^\((\d{1,6})\)/.exec(title.trim());
    return m ? Number(m[1]) : 0;
};

const captureCode = (url: string): string => `(async () => {
  try {
    const blob = await (await fetch(${JSON.stringify(url)})).blob();
    if (blob.size > 200 * 1024 * 1024) return { error: "too-large" };
    const data = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error); r.readAsDataURL(blob); });
    return { data };
  } catch (e) { return { error: String((e && e.name) || "fetch-failed") }; }
})()`;

export class WebAccounts {
    private readonly views = new Map<string, WebContentsView>();
    private active: string | null = null;
    private bounds: WebViewBounds | null = null;
    private hidden = false;

    constructor(private readonly deps: WebDeps) {}

    partition(accountId: string): string {
        return `${WEB_PARTITION_PREFIX}${accountId}`;
    }

    private view(accountId: string): WebContentsView {
        const existing = this.views.get(accountId);
        if (existing) return existing;
        const partition = this.partition(accountId);
        const s = session.fromPartition(partition);
        installWebPolicy(s);
        applyWebPermissions(s, this.deps.notificationsEnabled);
        s.setSpellCheckerEnabled(this.deps.spellcheck());
        s.on("will-download", (event, item, wc) => this.onDownload(event, item, wc));
        const v = new WebContentsView({
            webPreferences: {
                partition,
                sandbox: true,
                contextIsolation: true,
                nodeIntegration: false,
                nodeIntegrationInSubFrames: false,
                webSecurity: true,
                allowRunningInsecureContent: false,
                spellcheck: this.deps.spellcheck(),
                devTools: devToolsAllowed(),
                navigateOnDragDrop: false,
                safeDialogs: true,
                autoplayPolicy: "document-user-activation-required",
                enableWebSQL: false,
            },
        });
        v.setBackgroundColor(this.deps.background());
        v.webContents.on("page-title-updated", (e, title) => {
            e.preventDefault();
            this.deps.onUnread(accountId, unreadFromTitle(title));
        });
        v.webContents.on("render-process-gone", (_e, d) => {
            log.warn("web account renderer gone", d.reason);
            if (!v.webContents.isDestroyed()) v.webContents.reload();
        });
        void v.webContents.loadURL(TUTA_URL);
        this.views.set(accountId, v);
        return v;
    }

    private onDownload(event: Electron.Event, item: DownloadItem, wc: WebContents): void {
        const url = item.getURL();
        if (!url.startsWith("blob:https://")) {
            this.deps.classicDownload(item);
            return;
        }
        // Tuta decrypted the file in the page: keep it in memory and show it in the viewer.
        event.preventDefault();
        const name = item.getFilename();
        const mime = item.getMimeType();
        void wc
            .executeJavaScriptInIsolatedWorld(WORLD, [{code: captureCode(url)}], true)
            .then((r: {data?: string; error?: string}) => {
                if (!r?.data) {
                    log.info("in-memory capture failed; saving normally", r?.error ?? "");
                    wc.downloadURL(url);
                    return;
                }
                const comma = r.data.indexOf(",");
                this.deps.openInViewer(name, mime, Buffer.from(r.data.slice(comma + 1), "base64"));
            })
            .catch((e) => log.warn("capture failed", (e as Error).message));
    }

    /** Load an account in the background so its unread count and notifications work before it is opened. */
    warm(accountId: string): void {
        this.view(accountId);
    }

    select(accountId: string | null): void {
        this.active = accountId;
        if (accountId) this.view(accountId);
        this.layout();
    }

    setBounds(b: WebViewBounds | null): void {
        this.bounds = b;
        this.layout();
    }

    /** Hide while settings or dialogs drawn by the app are open. */
    setHidden(hidden: boolean): void {
        this.hidden = hidden;
        this.layout();
    }

    private layout(): void {
        const win = this.deps.window();
        if (!win || win.isDestroyed()) return;
        for (const [id, v] of this.views) {
            const show = id === this.active && !this.hidden && !!this.bounds && this.bounds.width > 20;
            const attached = win.contentView.children.includes(v);
            if (show) {
                if (!attached) win.contentView.addChildView(v);
                v.setBounds(this.bounds!);
                v.setVisible(true);
            } else if (attached) {
                v.setVisible(false);
                win.contentView.removeChildView(v);
            }
        }
        if (this.active && !this.hidden) this.views.get(this.active)?.webContents.focus();
    }

    reload(accountId: string): void {
        this.views.get(accountId)?.webContents.reload();
    }

    setBackground(color: string): void {
        for (const v of this.views.values()) v.setBackgroundColor(color);
    }

    async remove(accountId: string): Promise<void> {
        const v = this.views.get(accountId);
        if (v) {
            const win = this.deps.window();
            if (win && !win.isDestroyed() && win.contentView.children.includes(v)) win.contentView.removeChildView(v);
            v.webContents.close();
            this.views.delete(accountId);
        }
        if (this.active === accountId) this.active = null;
        const s = session.fromPartition(this.partition(accountId));
        await Promise.allSettled([s.clearStorageData(), s.clearCache()]);
    }

    sessions(): Electron.Session[] {
        return [...this.views.keys()].map((id) => session.fromPartition(this.partition(id)));
    }

    async clearCaches(): Promise<void> {
        await Promise.allSettled(this.sessions().map((s) => s.clearCache()));
    }

    detachAll(): void {
        this.active = null;
        this.layout();
    }
}
