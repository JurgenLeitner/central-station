/**
 * Standard IMAP (reading) + SMTP (sending) for third-party providers.
 * TLS is always required: direct TLS or STARTTLS, never plain text.
 */

import {ImapFlow, type FetchMessageObject, type ImapFlowOptions, type MessageStructureObject, type SearchObject} from "imapflow";
import nodemailer from "nodemailer";

import type {ImapSettings} from "../../shared/ipc.js";
import {OTHER_SECTIONS, type Address, type AllFolderCounts, type FilterId, type FolderId, type MessageSummary, type OtherSection, type SectionId} from "../../shared/mail.js";
import {isGoogleHost} from "./presets.js";
import {createLogger} from "../logger.js";
import {AuthError, ProviderError, type MailProvider, type OutgoingMessage, type RawPage, type SectionState} from "./types.js";

const log = createLogger("imap");
const PAGE_SIZE = 50;
/** Gmail may move a message between sections without the Inbox changing, so ask again after a while. */
const SECTION_MAX_AGE = 5 * 60_000;

const TRASH_NAMES = ["Trash", "Deleted Items", "Deleted Messages", "Deleted", "INBOX.Trash", "Bin"];
const SENT_NAMES = ["Sent", "Sent Items", "Sent Messages", "INBOX.Sent", "Sent Mail"];
const DRAFT_NAMES = ["Drafts", "Draft", "INBOX.Drafts"];

/** Does a body structure contain a real attachment? Exported for tests. */
export const hasAttachment = (node: MessageStructureObject | undefined): boolean => {
    if (!node) return false;
    if (node.childNodes?.length) return node.childNodes.some(hasAttachment);
    const disp = (node.disposition ?? "").toLowerCase();
    const filename = node.dispositionParameters?.["filename"] ?? node.parameters?.["name"];
    if (disp === "attachment") return true;
    return !!filename && !node.type.startsWith("text/") && disp !== "inline";
};

const addr = (list: Array<{name?: string; address?: string}> | undefined): Address[] =>
    (list ?? []).filter((a) => a.address).map((a) => ({name: (a.name ?? "").trim(), address: (a.address ?? "").trim()}));

export const summaryFromImap = (m: FetchMessageObject, accountId: string, folder: FolderId): MessageSummary => {
    const env = m.envelope ?? {};
    const d = env.date ? new Date(env.date) : m.internalDate ? new Date(m.internalDate) : null;
    return {
        id: String(m.uid),
        accountId,
        folder,
        from: addr(env.from),
        to: addr(env.to),
        subject: env.subject ?? "",
        snippet: "",
        date: d && Number.isFinite(d.getTime()) ? d.getTime() : 0,
        unread: !(m.flags?.has("\\Seen") ?? false),
        starred: m.flags?.has("\\Flagged") ?? false,
        hasAttachments: hasAttachment(m.bodyStructure),
    };
};

type FolderPaths = Record<Exclude<FolderId, "starred">, string> & {starred?: string};

const uidList = (ids: string[]): string => ids.filter((i) => /^\d+$/.test(i)).join(",");

const friendlyError = (e: unknown): Error => {
    const err = e as {authenticationFailed?: boolean; responseText?: string; code?: string; message?: string};
    if (err.authenticationFailed) return new AuthError("The server did not accept the user name or password. Many providers need an app password.");
    if (err.code === "ENOTFOUND") return new ProviderError("The mail server's name could not be found. Check the server settings.");
    if (err.code === "ECONNREFUSED" || err.code === "ETIMEDOUT" || err.code === "ECONNRESET") return new ProviderError("The mail server could not be reached.");
    if (/certificate|self.signed|CERT_/i.test(err.message ?? "")) return new ProviderError("The mail server's security certificate was not accepted.");
    return new ProviderError(err.responseText || err.message || "The mail server reported an error.");
};

export class ImapProvider implements MailProvider {
    private client: ImapFlow | null = null;
    private connecting: Promise<ImapFlow> | null = null;
    private paths: FolderPaths | null = null;
    private lastUidNext: number | null = null;
    private sectionCache: {key: string; at: number; uids: Record<OtherSection, number[]>} | null = null;
    private inboxTimer: NodeJS.Timeout | null = null;
    onChange?: (folder: FolderId | null) => void;

    constructor(
        private readonly accountId: string,
        private readonly email: string,
        private readonly name: string,
        private readonly settings: ImapSettings,
        private readonly password: string,
    ) {}

    private options(): ImapFlowOptions {
        return {
            host: this.settings.imapHost,
            port: this.settings.imapPort,
            secure: this.settings.imapSecurity === "tls",
            auth: {user: this.settings.username, pass: this.password},
            logger: false,
            clientInfo: {name: "Central Station"},
            tls: {minVersion: "TLSv1.2"},
            ...(this.settings.imapSecurity === "starttls" ? ({doSTARTTLS: true} as object) : {}),
        } as ImapFlowOptions;
    }

    private async connection(): Promise<ImapFlow> {
        if (this.client?.usable) return this.client;
        if (this.connecting) return this.connecting;
        this.connecting = (async () => {
            const c = new ImapFlow(this.options());
            c.on("error", (e: Error) => log.warn("connection error", e.message));
            c.on("close", () => {
                if (this.client === c) this.client = null;
            });
            c.on("exists", (d: {path: string}) => {
                if (this.paths && d.path === this.paths.inbox) this.onChange?.("inbox");
            });
            try {
                await c.connect();
            } catch (e) {
                const err = friendlyError(e);
                if (err instanceof AuthError && isGoogleHost(this.settings.imapHost)) throw new AuthError("Google did not accept this app password. Your normal Google password does not work here. Changing that password also cancels app passwords: make a new one at myaccount.google.com/apppasswords.");
                throw err;
            }
            this.client = c;
            return c;
        })().finally(() => {
            this.connecting = null;
        });
        return this.connecting;
    }

    private async folders(): Promise<FolderPaths> {
        if (this.paths) return this.paths;
        const c = await this.connection();
        const list = await c.list();
        const bySpecial = (use: string) => list.find((m) => m.specialUse === use)?.path;
        const byName = (names: string[]) => list.find((m) => names.some((n) => m.path.toLowerCase() === n.toLowerCase() || m.name.toLowerCase() === n.toLowerCase()))?.path;
        const o = this.settings.folders;
        let trash = o.trash || bySpecial("\\Trash") || byName(TRASH_NAMES);
        if (!trash) {
            try {
                trash = (await c.mailboxCreate("Trash")).path;
            } catch {
                trash = "Trash";
            }
        }
        let drafts = o.drafts || bySpecial("\\Drafts") || byName(DRAFT_NAMES);
        if (!drafts) {
            try {
                drafts = (await c.mailboxCreate("Drafts")).path;
            } catch {
                drafts = "Drafts";
            }
        }
        let sent = o.sent || bySpecial("\\Sent") || byName(SENT_NAMES);
        if (!sent) {
            try {
                sent = (await c.mailboxCreate("Sent")).path;
            } catch {
                sent = "Sent";
            }
        }
        // Gmail's Starred, unless the user hid it from mail apps.
        const starred = bySpecial("\\Flagged");
        this.paths = {inbox: "INBOX", sent, drafts, trash, ...(starred ? {starred} : {})};
        return this.paths;
    }

    /** Run `fn` with `folder` selected, then return to the Inbox so the server can push new mail (IDLE). */
    private async withFolder<T>(folder: FolderId, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
        try {
            const c = await this.connection();
            const path = (await this.folders())[folder];
            if (!path) throw new ProviderError("Gmail does not show its Starred folder to mail apps. On gmail.com open Settings, then Labels, and tick Show in IMAP next to Starred.");
            const lock = await c.getMailboxLock(path);
            try {
                return await fn(c);
            } finally {
                lock.release();
                if (folder !== "inbox") this.scheduleInbox();
            }
        } catch (e) {
            if (e instanceof AuthError || e instanceof ProviderError) throw e;
            throw friendlyError(e);
        }
    }

    private scheduleInbox(delay = 1500): void {
        if (this.inboxTimer) clearTimeout(this.inboxTimer);
        this.inboxTimer = setTimeout(() => {
            this.inboxTimer = null;
            void (async () => {
                const c = this.client;
                if (!c?.usable || !this.paths) return;
                const lock = await c.getMailboxLock(this.paths.inbox);
                lock.release();
            })().catch(() => undefined);
        }, delay);
    }

    async verify(): Promise<void> {
        await this.folders();
        await this.verifySmtp();
    }

    async verifySmtp(): Promise<void> {
        const t = this.transport();
        try {
            await t.verify();
        } catch (e) {
            const err = e as {code?: string; message?: string};
            if (err.code === "EAUTH") throw new AuthError("The outgoing (SMTP) server did not accept the user name or password.");
            throw new ProviderError(`Outgoing server: ${err.message ?? "could not connect"}`);
        } finally {
            t.close();
        }
    }

    private transport() {
        return nodemailer.createTransport({
            host: this.settings.smtpHost,
            port: this.settings.smtpPort,
            secure: this.settings.smtpSecurity === "tls",
            requireTLS: this.settings.smtpSecurity === "starttls",
            auth: {user: this.settings.username, pass: this.password},
            tls: {minVersion: "TLSv1.2"},
            connectionTimeout: 20_000,
            greetingTimeout: 20_000,
            socketTimeout: 60_000,
            logger: false,
        });
    }

    async counts(): Promise<AllFolderCounts> {
        try {
            const c = await this.connection();
            const paths = await this.folders();
            const out = {} as AllFolderCounts;
            for (const [f, path] of Object.entries(paths) as Array<[FolderId, string]>) {
                const s = await c.status(path, {messages: true, unseen: true});
                out[f] = {unread: s ? (s.unseen ?? 0) : 0, total: s ? (s.messages ?? 0) : 0};
            }
            return out;
        } catch (e) {
            if (e instanceof AuthError || e instanceof ProviderError) throw e;
            throw friendlyError(e);
        }
    }

    async list(folder: FolderId, cursor: string | null, query: string, section?: SectionId, filter: FilterId = "all"): Promise<RawPage> {
        return this.withFolder(folder, async (c) => {
            const box = c.mailbox;
            const exists = box ? box.exists : 0;
            const q = query.trim();
            const from = cursor && /^\d+$/.test(cursor) ? Number(cursor) : null;
            const fetchQuery = {uid: true, envelope: true, flags: true, bodyStructure: true, internalDate: true};
            const filed = section && folder === "inbox" && !q ? await this.sectionUids(c) : null;
            if (!q && !filed && filter === "all") {
                const end = from === null ? exists : Math.min(from, exists);
                if (end < 1) return {items: [], next: null, total: exists};
                const start = Math.max(1, end - PAGE_SIZE + 1);
                const msgs = await c.fetchAll(`${start}:${end}`, fetchQuery);
                msgs.sort((a, b) => b.seq - a.seq);
                return {items: msgs.map((m) => summaryFromImap(m, this.accountId, folder)), next: start > 1 ? String(start - 1) : null, total: exists};
            }
            let all: number[];
            if (filed && section && section !== "primary" && filter === "all") all = filed[section];
            else {
                const criteria: SearchObject = {
                    ...(filter === "unread" ? {seen: false} : filter === "read" ? {seen: true} : filter === "starred" ? {flagged: true} : {}),
                    ...(q ? {or: [{subject: q}, {from: q}, {to: q}, {body: q}]} : {}),
                };
                const found = await c.search(Object.keys(criteria).length ? criteria : {all: true}, {uid: true});
                all = (Array.isArray(found) ? found : []).sort((a, b) => b - a);
                if (filed && section) {
                    const other = new Set(section === "primary" ? OTHER_SECTIONS.flatMap((id) => filed[id]) : filed[section]);
                    all = all.filter((uid) => other.has(uid) !== (section === "primary"));
                }
            }
            const shown = filed && section ? {section} : {};
            // The cursor is the last UID shown, so messages deleted or read meanwhile skip nothing.
            const rest = from === null ? all : all.filter((uid) => uid < from);
            const slice = rest.slice(0, PAGE_SIZE);
            if (!slice.length) return {items: [], next: null, total: all.length, ...shown};
            const msgs = await c.fetchAll(slice.join(","), fetchQuery, {uid: true});
            msgs.sort((a, b) => b.uid - a.uid);
            return {items: msgs.map((m) => summaryFromImap(m, this.accountId, folder)), next: rest.length > PAGE_SIZE ? String(slice[slice.length - 1]) : null, total: all.length, ...shown};
        });
    }

    /**
     * Which Inbox messages Gmail filed outside Primary. Gmail has no folders for its sections, so this
     * uses its own search (X-GM-RAW). Kept in memory and asked again only when the Inbox changed.
     * Call with the Inbox selected. Null: no sections here, or Gmail refused the search.
     */
    private async sectionUids(c: ImapFlow): Promise<Record<OtherSection, number[]> | null> {
        if (!c.capabilities.has("X-GM-EXT-1")) return null;
        const s = await c.status("INBOX", {uidNext: true, messages: true});
        const key = s ? `${s.uidNext}/${s.messages}` : "";
        const hit = this.sectionCache;
        if (hit && hit.key === key && Date.now() - hit.at < SECTION_MAX_AGE) return hit.uids;
        const uids = {} as Record<OtherSection, number[]>;
        for (const id of OTHER_SECTIONS) {
            const found = await c.search({gmraw: `category:${id}`}, {uid: true}).catch(() => false as const);
            if (!Array.isArray(found)) {
                log.info("inbox sections are not available; showing the whole inbox");
                return null;
            }
            uids[id] = found.sort((a, b) => b - a);
        }
        this.sectionCache = {key, at: Date.now(), uids};
        return uids;
    }

    async sections(): Promise<SectionState | null> {
        return this.withFolder("inbox", async (c) => {
            const uids = await this.sectionUids(c);
            if (!uids) return null;
            const found = await c.search({seen: false}, {uid: true});
            const unseen = new Set(Array.isArray(found) ? found : []);
            const primary = new Set(unseen);
            const others: SectionState["others"] = {};
            for (const id of OTHER_SECTIONS) {
                for (const uid of uids[id]) primary.delete(uid);
                const newest = uids[id][0];
                if (newest !== undefined) others[id] = {newest: String(newest), unread: unseen.has(newest)};
            }
            return {primaryUnread: primary.size, others};
        });
    }

    async fetchRaw(folder: FolderId, id: string): Promise<Buffer> {
        return this.withFolder(folder, async (c) => {
            const m = await c.fetchOne(id, {source: true}, {uid: true});
            if (!m || !m.source) throw new ProviderError("The message is no longer on the server.");
            return m.source;
        });
    }

    async setUnread(folder: FolderId, ids: string[], unread: boolean): Promise<void> {
        const range = uidList(ids);
        if (!range) return;
        await this.withFolder(folder, async (c) => {
            if (unread) await c.messageFlagsRemove(range, ["\\Seen"], {uid: true});
            else await c.messageFlagsAdd(range, ["\\Seen"], {uid: true});
        });
    }

    async setStarred(folder: FolderId, ids: string[], starred: boolean): Promise<void> {
        const range = uidList(ids);
        if (!range) return;
        await this.withFolder(folder, async (c) => {
            if (starred) await c.messageFlagsAdd(range, ["\\Flagged"], {uid: true});
            else await c.messageFlagsRemove(range, ["\\Flagged"], {uid: true});
        });
    }

    async trash(folder: FolderId, ids: string[]): Promise<void> {
        if (folder === "trash" || folder === "drafts") return this.deleteForever(folder, ids);
        const range = uidList(ids);
        if (!range) return;
        const trash = (await this.folders()).trash;
        await this.withFolder(folder, async (c) => {
            await c.messageMove(range, trash, {uid: true});
        });
    }

    async restore(ids: string[]): Promise<void> {
        const range = uidList(ids);
        if (!range) return;
        await this.withFolder("trash", async (c) => {
            await c.messageMove(range, "INBOX", {uid: true});
        });
    }

    async deleteForever(folder: FolderId, ids: string[]): Promise<void> {
        let range = uidList(ids);
        if (!range) return;
        // Gmail only archives a message that is deleted outside Trash, so move it there first.
        if (folder !== "trash" && (await this.connection()).capabilities.has("X-GM-EXT-1")) {
            const trash = (await this.folders()).trash;
            const moved = await this.withFolder(folder, (c) => c.messageMove(range, trash, {uid: true}));
            range = moved && moved.uidMap ? [...moved.uidMap.values()].join(",") : "";
            if (!range) return;
            folder = "trash";
        }
        await this.withFolder(folder, async (c) => {
            await c.messageDelete(range, {uid: true});
        });
    }

    async emptyTrash(): Promise<void> {
        await this.withFolder("trash", async (c) => {
            if (c.mailbox && c.mailbox.exists > 0) await c.messageDelete("1:*");
        });
    }

    async send(msg: OutgoingMessage): Promise<void> {
        const t = this.transport();
        try {
            await t.sendMail({envelope: {from: msg.from, to: msg.recipients}, raw: msg.raw});
        } catch (e) {
            const err = e as {code?: string; message?: string; response?: string};
            if (err.code === "EAUTH") throw new AuthError("The outgoing server did not accept the user name or password.");
            throw new ProviderError(`The message could not be sent: ${err.response ?? err.message ?? "unknown error"}`);
        } finally {
            t.close();
        }
        if (this.settings.saveSent) {
            try {
                const c = await this.connection();
                await c.append((await this.folders()).sent, msg.raw, ["\\Seen"]);
            } catch (e) {
                log.warn("could not store sent copy", (e as Error).message);
            }
        }
    }

    async saveDraft(raw: Buffer, previous: string | null): Promise<string> {
        const c = await this.connection();
        const drafts = (await this.folders()).drafts;
        let res;
        try {
            res = await c.append(drafts, raw, ["\\Draft", "\\Seen"]);
        } catch (e) {
            throw friendlyError(e);
        }
        if (previous) await this.deleteDraft(previous).catch(() => undefined);
        return res && res.uid ? String(res.uid) : "";
    }

    async deleteDraft(id: string): Promise<void> {
        await this.deleteForever("drafts", [id]);
    }

    async poll(): Promise<{newInbox: MessageSummary[]}> {
        const c = await this.connection();
        await this.folders();
        // Servers push new mail (IDLE) only for the open folder: open the Inbox after every (re)connect.
        if (!c.mailbox && !this.inboxTimer) this.scheduleInbox(0);
        const s = await c.status("INBOX", {uidNext: true});
        const next = s ? (s.uidNext ?? null) : null;
        const prev = this.lastUidNext;
        this.lastUidNext = next;
        if (prev === null || next === null || next <= prev) return {newInbox: []};
        return this.withFolder("inbox", async (cc) => {
            const msgs = await cc.fetchAll(`${prev}:*`, {uid: true, envelope: true, flags: true, bodyStructure: true, internalDate: true}, {uid: true});
            const uids = await this.sectionUids(cc);
            const sectionOf = (uid: number) => (uids ? OTHER_SECTIONS.find((id) => uids[id].includes(uid)) : undefined);
            const fresh = msgs.filter((m) => m.uid >= prev && !m.flags?.has("\\Seen")).slice(-20);
            return {
                newInbox: fresh.map((m) => {
                    const section = sectionOf(m.uid);
                    return {...summaryFromImap(m, this.accountId, "inbox"), ...(section ? {section} : {})};
                }),
            };
        });
    }

    async close(): Promise<void> {
        if (this.inboxTimer) clearTimeout(this.inboxTimer);
        const c = this.client;
        this.client = null;
        if (c) await c.logout().catch(() => c.close());
    }

    get fromAddress(): string {
        return this.name ? `"${this.name.replace(/"/g, "")}" <${this.email}>` : this.email;
    }
}
