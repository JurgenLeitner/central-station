/**
 * The list of accounts and their order (accounts.json in the data folder).
 * No secrets are stored here; those live in the encrypted vault.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {EventEmitter} from "node:events";

import type {ImapSettings} from "../shared/ipc.js";
import {isEmail, isWebService, type AccountKind, type WebService} from "../shared/mail.js";
import {createLogger} from "./logger.js";
import {isGoogleHost} from "./providers/presets.js";

const log = createLogger("accounts");

export interface AccountRecord {
    id: string;
    kind: AccountKind;
    email: string;
    name: string;
    color: string;
    signature: string;
    /** imap only */
    imap?: ImapSettings;
    /** web only */
    service?: WebService;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 320): string => (typeof v === "string" ? v.slice(0, max) : "");
const port = (v: unknown, d: number): number => (typeof v === "number" && Number.isInteger(v) && v > 0 && v < 65536 ? v : d);
const host = (v: unknown): string => {
    const s = str(v, 253).trim().toLowerCase();
    return /^[a-z0-9.-]+$/.test(s) ? s : "";
};
const folderName = (v: unknown): string => str(v, 200).replace(/[\u0000-\u001f]/g, "");

export const sanitizeImapSettings = (v: unknown): ImapSettings | null => {
    if (!isObj(v)) return null;
    const folders = isObj(v["folders"]) ? v["folders"] : {};
    const s: ImapSettings = {
        imapHost: host(v["imapHost"]),
        imapPort: port(v["imapPort"], 993),
        imapSecurity: v["imapSecurity"] === "starttls" ? "starttls" : "tls",
        smtpHost: host(v["smtpHost"]),
        smtpPort: port(v["smtpPort"], 465),
        smtpSecurity: v["smtpSecurity"] === "starttls" ? "starttls" : "tls",
        username: str(v["username"]).trim(),
        saveSent: typeof v["saveSent"] === "boolean" ? v["saveSent"] : true,
        folders: {sent: folderName(folders["sent"]), drafts: folderName(folders["drafts"]), trash: folderName(folders["trash"])},
    };
    return s.imapHost && s.smtpHost && s.username ? s : null;
};

const sanitizeRecord = (v: unknown): AccountRecord | null => {
    if (!isObj(v)) return null;
    const id = str(v["id"], 64);
    const kind = v["kind"];
    if (!/^[a-z0-9-]{4,64}$/.test(id) || (kind !== "gmail" && kind !== "imap" && kind !== "web")) return null;
    const email = str(v["email"]).trim();
    if (kind !== "web" && !isEmail(email)) return null;
    const color = typeof v["color"] === "string" && /^#[0-9a-f]{6}$/i.test(v["color"]) ? v["color"].toLowerCase() : "";
    const rec: AccountRecord = {id, kind, email, name: str(v["name"], 120).trim(), color, signature: str(v["signature"], 4000)};
    if (kind === "imap") {
        const imap = sanitizeImapSettings(v["imap"]);
        if (!imap) return null;
        rec.imap = imap;
    }
    if (kind === "web") rec.service = isWebService(v["service"]) ? v["service"] : "tuta";
    return rec;
};

/** Gmail by either route: an app password (IMAP) or the user's own Google Cloud client (Gmail API). */
export const isGmailAccount = (a: AccountRecord): boolean => a.kind === "gmail" || (a.kind === "imap" && !!a.imap && isGoogleHost(a.imap.imapHost));

export const newAccountId = (): string => crypto.randomUUID();

export class AccountStore extends EventEmitter {
    private list: AccountRecord[] = [];
    private readonly file: string;

    constructor(dataDir: string) {
        super();
        this.file = path.join(dataDir, "accounts.json");
        try {
            const raw = JSON.parse(fs.readFileSync(this.file, "utf8")) as unknown;
            const arr = isObj(raw) && Array.isArray(raw["accounts"]) ? raw["accounts"] : [];
            this.list = arr.map(sanitizeRecord).filter((r): r is AccountRecord => r !== null);
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT") log.warn("accounts file unreadable", e);
        }
        this.normaliseOrder();
    }

    /** Gmail accounts first, then the others; order within each group is the user's. */
    private normaliseOrder(): void {
        this.list = [...this.list.filter(isGmailAccount), ...this.list.filter((a) => !isGmailAccount(a))];
    }

    all(): AccountRecord[] {
        return this.list.map((a) => structuredClone(a));
    }

    get(id: string): AccountRecord | null {
        const a = this.list.find((x) => x.id === id);
        return a ? structuredClone(a) : null;
    }

    findByEmail(kind: AccountKind, email: string): AccountRecord | null {
        const e = email.toLowerCase();
        return this.list.find((a) => a.kind === kind && a.email.toLowerCase() === e) ?? null;
    }

    add(rec: AccountRecord): AccountRecord {
        const clean = sanitizeRecord(rec);
        if (!clean) throw new Error("Invalid account details.");
        this.list.push(clean);
        this.normaliseOrder();
        this.save();
        return structuredClone(clean);
    }

    update(id: string, patch: Partial<Pick<AccountRecord, "name" | "color" | "signature" | "imap">>): AccountRecord {
        const i = this.list.findIndex((a) => a.id === id);
        if (i < 0) throw new Error("Unknown account.");
        const clean = sanitizeRecord({...this.list[i], ...patch});
        if (!clean) throw new Error("Invalid account details.");
        this.list[i] = clean;
        this.save();
        return structuredClone(clean);
    }

    remove(id: string): void {
        this.list = this.list.filter((a) => a.id !== id);
        this.save();
    }

    /** Apply a new order (ids). Unknown ids are ignored; Gmail accounts always stay above the separator. */
    reorder(ids: string[]): void {
        const pos = new Map(ids.map((id, i) => [id, i]));
        this.list.sort((a, b) => (pos.get(a.id) ?? 1e6) - (pos.get(b.id) ?? 1e6));
        this.normaliseOrder();
        this.save();
    }

    private save(): void {
        try {
            fs.mkdirSync(path.dirname(this.file), {recursive: true});
            const tmp = `${this.file}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify({version: 1, accounts: this.list}, null, 2), {encoding: "utf8", mode: 0o600});
            fs.renameSync(tmp, this.file);
        } catch (e) {
            log.error("accounts not saved", e);
        }
        this.emit("change");
    }

    clear(): void {
        this.list = [];
        try {
            fs.rmSync(this.file, {force: true});
        } catch {
            /* ignore */
        }
    }
}
