/**
 * Local storage monitoring and cleanup. See STORAGE.md.
 *
 * Central Station keeps no mailbox archive. The data folder holds settings, the
 * account list, the encrypted credential vault, the small encrypted header
 * cache, Chromium's own engine data, and the website data of Tuta and Yahoo website accounts.
 * The allowance is a managed soft limit: caches are cleaned when the total
 * goes over it, and the user is told if it still cannot be met.
 */

import fs from "node:fs";
import path from "node:path";
import type {Session} from "electron";

import type {StorageBreakdown, StorageClearKind, StorageReport} from "../shared/ipc.js";
import type {Prefs} from "../shared/prefs.js";
import {PREVIEW_TEMP_DIR} from "./attachments.js";
import {HEADER_CACHE_DIR} from "./cache.js";
import {createLogger} from "./logger.js";

const log = createLogger("storage");
const MB = 1024 * 1024;
const PENDING_FILE = "pending-cleanup.json";

const empty = (): StorageBreakdown => ({headerCache: 0, webAccounts: 0, engineCache: 0, siteData: 0, previewTemp: 0, logs: 0, settings: 0, other: 0});

/** Map a path (relative to the data dir, split into segments) to a category. Exported for tests. */
export const classify = (segments: string[]): keyof StorageBreakdown => {
    const has = (s: string) => segments.includes(s);
    const first = segments[0] ?? "";
    const last = segments[segments.length - 1] ?? "";
    if (first === HEADER_CACHE_DIR) return "headerCache";
    if (first === PREVIEW_TEMP_DIR) return "previewTemp";
    if (first === "logs" || first === "Crashpad") return "logs";
    if (segments.length === 1 && ["preferences.json", "accounts.json", "vault.bin"].includes(last)) return "settings";
    if (first === "Partitions" && (segments[1] ?? "").startsWith("web-")) return "webAccounts";
    if (["Cache", "Cache_Data", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache", "GrShaderCache", "ShaderCache", "Shared Dictionary"].some(has)) return "engineCache";
    if (["IndexedDB", "Local Storage", "Session Storage", "Service Worker", "blob_storage", "WebStorage"].some(has) || /^Cookies(-journal)?$/.test(last)) return "siteData";
    return "other";
};

const walk = async (root: string, visit: (rel: string[], size: number) => void): Promise<void> => {
    const stack: string[] = [root];
    while (stack.length) {
        const dir = stack.pop()!;
        let entries: fs.Dirent[];
        try {
            entries = await fs.promises.readdir(dir, {withFileTypes: true});
        } catch {
            continue;
        }
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) stack.push(full);
            else if (entry.isFile()) {
                try {
                    visit(path.relative(root, full).split(path.sep), (await fs.promises.stat(full)).size);
                } catch {
                    /* vanished */
                }
            }
        }
    }
};

export const dirSize = async (root: string): Promise<number> => {
    let total = 0;
    await walk(root, (_r, s) => (total += s));
    return total;
};

const rmQuiet = (p: string): void => {
    try {
        fs.rmSync(p, {recursive: true, force: true, maxRetries: 2});
    } catch (e) {
        log.warn("could not remove", path.basename(p), (e as Error).message);
    }
};

/** Before Chromium opens its folders: remove crash dumps, paged-out blobs, leftovers and scheduled caches. */
export const runStartupCleanup = (dataDir: string): void => {
    rmQuiet(path.join(dataDir, "Crashpad", "reports"));
    rmQuiet(path.join(dataDir, "Crashpad", "pending"));
    rmQuiet(path.join(dataDir, "Crashpad", "completed"));
    rmQuiet(path.join(dataDir, "crashDumps"));
    rmQuiet(path.join(dataDir, "blob_storage"));
    rmQuiet(path.join(dataDir, PREVIEW_TEMP_DIR));
    try {
        for (const p of fs.readdirSync(path.join(dataDir, "Partitions"))) rmQuiet(path.join(dataDir, "Partitions", p, "blob_storage"));
    } catch {
        /* none */
    }
    const pending = path.join(dataDir, PENDING_FILE);
    if (fs.existsSync(pending)) {
        for (const d of ["GPUCache", "DawnGraphiteCache", "DawnWebGPUCache", "GrShaderCache", "ShaderCache", "Code Cache", "Cache"]) rmQuiet(path.join(dataDir, d));
        try {
            for (const p of fs.readdirSync(path.join(dataDir, "Partitions"))) {
                for (const d of ["Cache", "Code Cache", "GPUCache"]) rmQuiet(path.join(dataDir, "Partitions", p, d));
            }
        } catch {
            /* none */
        }
        rmQuiet(pending);
    }
};

export interface StorageDeps {
    dataDir: string;
    installDir: string;
    prefs: () => Prefs;
    appSession: () => Session;
    webSessions: () => Session[];
    clearHeaders: () => void;
    enforceHeaders: () => void;
    clearWebData: () => Promise<void>;
    clearPreviews: () => void;
    memory: () => {messages: number; bytes: number; openViewers: number};
    encryption: () => "os" | "unavailable";
}

export class StorageManager {
    private timer: NodeJS.Timeout | null = null;
    private installSize: number | null = null;

    constructor(private readonly deps: StorageDeps) {}

    async report(): Promise<StorageReport> {
        const breakdown = empty();
        let total = 0;
        await walk(this.deps.dataDir, (rel, size) => {
            breakdown[classify(rel)] += size;
            total += size;
        });
        if (this.installSize === null) this.installSize = await dirSize(this.deps.installDir).catch(() => 0);
        const prefs = this.deps.prefs();
        const allowance = prefs.storage.allowanceMB * MB;
        return {
            measuredAt: Date.now(),
            dataDir: this.deps.dataDir,
            total,
            breakdown,
            allowanceBytes: allowance,
            headerCacheBudgetBytes: prefs.storage.headerCacheMB * MB,
            installSize: this.installSize,
            installDir: this.deps.installDir,
            overAllowance: total > allowance,
            memory: this.deps.memory(),
            encryption: this.deps.encryption(),
        };
    }

    async clear(kind: StorageClearKind): Promise<void> {
        switch (kind) {
            case "cache":
                await Promise.allSettled([this.deps.appSession().clearCache(), ...this.deps.webSessions().map((s) => s.clearCache())]);
                try {
                    fs.writeFileSync(path.join(this.deps.dataDir, PENDING_FILE), "{}");
                } catch {
                    /* ignore */
                }
                break;
            case "headers":
                this.deps.clearHeaders();
                break;
            case "web":
                await this.deps.clearWebData();
                break;
            case "previews":
                this.deps.clearPreviews();
                break;
            case "logs":
                rmQuiet(path.join(this.deps.dataDir, "logs", "central-station.log.1"));
                try {
                    fs.truncateSync(path.join(this.deps.dataDir, "logs", "central-station.log"), 0);
                } catch {
                    /* none */
                }
                break;
        }
    }

    /** Returns a warning when the allowance cannot be met, else null. */
    async enforce(): Promise<string | null> {
        this.deps.enforceHeaders();
        let r = await this.report();
        if (!r.overAllowance) return null;
        if (this.deps.prefs().storage.autoCleanup) {
            await this.clear("cache");
            this.deps.clearPreviews();
            r = await this.report();
            if (!r.overAllowance) return null;
        }
        return `Central Station uses ${Math.round(r.total / MB)} MB, more than your ${this.deps.prefs().storage.allowanceMB} MB allowance. See Settings → Storage.`;
    }

    startMonitoring(onWarning: (w: string | null) => void): void {
        this.timer = setInterval(() => void this.enforce().then(onWarning).catch(() => undefined), 15 * 60_000);
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
    }
}
