/**
 * Encrypted store for credentials: OAuth refresh tokens, IMAP passwords and the
 * Google client details.
 *
 * Encryption uses Electron's safeStorage: DPAPI on Windows, the Secret Service
 * (GNOME Keyring / KWallet) on Linux. If the operating system offers no real key
 * store (Linux without a keyring, where Chromium would fall back to a fixed key),
 * nothing is written to disk: credentials are kept in memory for this session
 * only and the user is asked again after a restart.
 */

import fs from "node:fs";
import path from "node:path";
import {safeStorage} from "electron";

import {createLogger} from "./logger.js";

const log = createLogger("vault");

export interface GoogleClient {
    clientId: string;
    clientSecret: string;
}

export interface Secrets {
    google: GoogleClient | null;
    /** accountId → secret (IMAP password or OAuth refresh token). */
    accounts: Record<string, string>;
}

const empty = (): Secrets => ({google: null, accounts: {}});

export const encryptionAvailable = (): boolean => {
    try {
        if (!safeStorage.isEncryptionAvailable()) return false;
        if (process.platform === "linux") {
            const backend = safeStorage.getSelectedStorageBackend();
            return backend !== "basic_text" && backend !== "unknown";
        }
        return true;
    } catch {
        return false;
    }
};

/** Encrypt / decrypt arbitrary text with the OS key store (used by the header cache too). */
export const sealText = (text: string): Buffer | null => (encryptionAvailable() ? safeStorage.encryptString(text) : null);
export const openText = (data: Buffer): string | null => {
    try {
        return safeStorage.decryptString(data);
    } catch {
        return null;
    }
};

export class Vault {
    private secrets: Secrets = empty();
    private readonly file: string;
    readonly persistent: boolean;

    constructor(dataDir: string) {
        this.file = path.join(dataDir, "vault.bin");
        this.persistent = encryptionAvailable();
        if (!this.persistent) {
            log.warn("no OS key store available; credentials will be kept in memory only");
            // A vault written earlier with a real key store cannot be read now; keep it untouched.
            return;
        }
        try {
            const text = openText(fs.readFileSync(this.file));
            if (text) this.secrets = this.sanitize(JSON.parse(text));
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT") log.warn("vault unreadable", e);
        }
    }

    private sanitize(v: unknown): Secrets {
        const out = empty();
        if (!v || typeof v !== "object") return out;
        const o = v as {google?: unknown; accounts?: unknown};
        const g = o.google as {clientId?: unknown; clientSecret?: unknown} | null | undefined;
        if (g && typeof g.clientId === "string" && typeof g.clientSecret === "string") out.google = {clientId: g.clientId, clientSecret: g.clientSecret};
        if (o.accounts && typeof o.accounts === "object") {
            for (const [k, s] of Object.entries(o.accounts as Record<string, unknown>)) if (typeof s === "string" && /^[a-z0-9-]{4,64}$/.test(k)) out.accounts[k] = s;
        }
        return out;
    }

    private save(): void {
        if (!this.persistent) return;
        try {
            const data = sealText(JSON.stringify(this.secrets));
            if (!data) return;
            const tmp = `${this.file}.tmp`;
            fs.writeFileSync(tmp, data, {mode: 0o600});
            fs.renameSync(tmp, this.file);
        } catch (e) {
            log.error("vault not saved", e);
        }
    }

    getGoogle(): GoogleClient | null {
        return this.secrets.google ? {...this.secrets.google} : null;
    }

    setGoogle(client: GoogleClient | null): void {
        this.secrets.google = client ? {...client} : null;
        this.save();
    }

    get(accountId: string): string | null {
        return this.secrets.accounts[accountId] ?? null;
    }

    set(accountId: string, secret: string | null): void {
        if (secret === null) delete this.secrets.accounts[accountId];
        else this.secrets.accounts[accountId] = secret;
        this.save();
    }

    clear(): void {
        this.secrets = empty();
        try {
            fs.rmSync(this.file, {force: true});
        } catch {
            /* ignore */
        }
    }
}
