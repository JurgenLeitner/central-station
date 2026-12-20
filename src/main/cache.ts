/**
 * Caches.
 *
 * HeaderCache: the first page of each folder's message list (sender, subject,
 * snippet, date, flags; never bodies or attachments), so lists appear instantly
 * after a restart. One file per account in "header-cache/", encrypted with the
 * OS key store, capped by the user's budget (oldest folders dropped first). If
 * the OS has no key store, nothing is written.
 *
 * MessageCache: parsed messages that were opened recently, in memory only.
 */

import fs from "node:fs";
import path from "node:path";

import type {FolderId, MessageSummary, SectionId} from "../shared/mail.js";
import {createLogger} from "./logger.js";
import type {ParsedMessage} from "./mime.js";
import {encryptionAvailable, openText, sealText} from "./vault.js";

const log = createLogger("cache");
export const HEADER_CACHE_DIR = "header-cache";

interface FolderEntry {
    items: MessageSummary[];
    savedAt: number;
}
/** A folder, or one Gmail section of the Inbox. */
export type ListKey = FolderId | `inbox:${SectionId}`;
type AccountCache = Partial<Record<ListKey, FolderEntry>>;

export class HeaderCache {
    private readonly dir: string;
    private readonly memory = new Map<string, AccountCache>();
    private readonly dirty = new Set<string>();
    private timer: NodeJS.Timeout | null = null;

    constructor(
        dataDir: string,
        private readonly budgetBytes: () => number,
    ) {
        this.dir = path.join(dataDir, HEADER_CACHE_DIR);
    }

    private file(accountId: string): string {
        return path.join(this.dir, `${accountId}.bin`);
    }

    private load(accountId: string): AccountCache {
        const hit = this.memory.get(accountId);
        if (hit) return hit;
        let data: AccountCache = {};
        if (encryptionAvailable()) {
            try {
                const text = openText(fs.readFileSync(this.file(accountId)));
                if (text) data = JSON.parse(text) as AccountCache;
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code !== "ENOENT") log.warn("header cache unreadable; ignoring", (e as Error).message);
            }
        }
        this.memory.set(accountId, data);
        return data;
    }

    get(accountId: string, folder: ListKey): MessageSummary[] | null {
        return this.load(accountId)[folder]?.items ?? null;
    }

    put(accountId: string, folder: ListKey, items: MessageSummary[]): void {
        const data = this.load(accountId);
        data[folder] = {items: items.slice(0, 60), savedAt: Date.now()};
        this.dirty.add(accountId);
        this.scheduleSave();
    }

    /** Update flags of cached items (read/unread, starred) or drop items (moved/deleted). */
    patch(accountId: string, folder: FolderId, ids: string[], change: {unread?: boolean; starred?: boolean; remove?: boolean}): void {
        const data = this.load(accountId);
        const set = new Set(ids);
        const entries = (Object.keys(data) as ListKey[]).filter((k) => k === folder || k.startsWith(`${folder}:`)).map((k) => data[k]!);
        if (!entries.length) return;
        const {remove, ...flags} = change;
        for (const entry of entries) entry.items = remove ? entry.items.filter((m) => !set.has(m.id)) : entry.items.map((m) => (set.has(m.id) ? {...m, ...flags} : m));
        this.dirty.add(accountId);
        this.scheduleSave();
    }

    private scheduleSave(): void {
        if (this.timer) return;
        this.timer = setTimeout(() => {
            this.timer = null;
            this.flush();
        }, 2000);
    }

    flush(): void {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        if (!encryptionAvailable()) {
            this.dirty.clear();
            return;
        }
        for (const id of this.dirty) {
            const data = this.memory.get(id);
            if (!data) continue;
            try {
                const sealed = sealText(JSON.stringify(data));
                if (!sealed) continue;
                fs.mkdirSync(this.dir, {recursive: true, mode: 0o700});
                const tmp = `${this.file(id)}.tmp`;
                fs.writeFileSync(tmp, sealed, {mode: 0o600});
                fs.renameSync(tmp, this.file(id));
            } catch (e) {
                log.warn("header cache not saved", (e as Error).message);
            }
        }
        this.dirty.clear();
        this.enforceBudget();
    }

    size(): number {
        try {
            return fs.readdirSync(this.dir).reduce((n, f) => n + fs.statSync(path.join(this.dir, f)).size, 0);
        } catch {
            return 0;
        }
    }

    /** Drop the oldest folders until the files fit the budget. */
    enforceBudget(): void {
        const budget = this.budgetBytes();
        let total = this.size();
        if (total <= budget) return;
        const entries: Array<{account: string; folder: ListKey; savedAt: number}> = [];
        for (const f of fs.readdirSync(this.dir)) {
            const id = f.replace(/\.bin$/, "");
            const data = this.load(id);
            for (const [folder, e] of Object.entries(data)) if (e) entries.push({account: id, folder: folder as ListKey, savedAt: e.savedAt});
        }
        entries.sort((a, b) => a.savedAt - b.savedAt);
        for (const e of entries) {
            if (total <= budget) break;
            delete this.load(e.account)[e.folder];
            this.dirty.add(e.account);
            this.flushQuiet();
            total = this.size();
        }
    }

    private flushQuiet(): void {
        const ids = [...this.dirty];
        this.dirty.clear();
        for (const id of ids) {
            const data = this.memory.get(id) ?? {};
            const sealed = Object.keys(data).length ? sealText(JSON.stringify(data)) : null;
            try {
                if (sealed) fs.writeFileSync(this.file(id), sealed, {mode: 0o600});
                else fs.rmSync(this.file(id), {force: true});
            } catch {
                /* ignore */
            }
        }
    }

    removeAccount(accountId: string): void {
        this.memory.delete(accountId);
        this.dirty.delete(accountId);
        try {
            fs.rmSync(this.file(accountId), {force: true});
        } catch {
            /* ignore */
        }
    }

    clear(): void {
        this.memory.clear();
        this.dirty.clear();
        try {
            fs.rmSync(this.dir, {recursive: true, force: true});
        } catch {
            /* ignore */
        }
    }
}

/** Recently opened messages, in memory only (bounded by count and bytes). */
export class MessageCache {
    private readonly map = new Map<string, {msg: ParsedMessage; bytes: number}>();
    private total = 0;

    constructor(
        private readonly maxItems = 30,
        private readonly maxBytes = 150 * 1024 * 1024,
    ) {}

    static key(accountId: string, folder: FolderId, id: string): string {
        return `${accountId}\u0000${folder}\u0000${id}`;
    }

    get(key: string): ParsedMessage | null {
        const hit = this.map.get(key);
        if (!hit) return null;
        this.map.delete(key);
        this.map.set(key, hit);
        return hit.msg;
    }

    put(key: string, msg: ParsedMessage): void {
        const bytes = msg.attachments.reduce((n, a) => n + a.content.length, 0) + (msg.html?.length ?? 0) * 2 + msg.text.length * 2;
        this.drop(key);
        this.map.set(key, {msg, bytes});
        this.total += bytes;
        while ((this.map.size > this.maxItems || this.total > this.maxBytes) && this.map.size > 1) {
            const first = this.map.keys().next().value as string;
            this.drop(first);
        }
    }

    drop(key: string): void {
        const hit = this.map.get(key);
        if (hit) {
            this.total -= hit.bytes;
            this.map.delete(key);
        }
    }

    dropAccount(accountId: string): void {
        for (const k of [...this.map.keys()]) if (k.startsWith(`${accountId}\u0000`)) this.drop(k);
    }

    stats(): {messages: number; bytes: number} {
        return {messages: this.map.size, bytes: this.total};
    }

    clear(): void {
        this.map.clear();
        this.total = 0;
    }
}
