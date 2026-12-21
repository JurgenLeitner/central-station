/**
 * Mail service: owns one provider per account, keeps folder counts up to date,
 * checks for new mail in the background and performs every mail action the UI
 * asks for. Holds nothing on disk except what the header cache stores.
 */

import {EventEmitter} from "node:events";

import type {AddImapRequest, ImapSettings} from "../shared/ipc.js";
import {FOLDERS, type AccountInfo, type AllFolderCounts, type ComposeData, type FilterId, type FolderId, type ListPage, type MessageDetail, type MessageSummary, OTHER_SECTIONS, type SectionDots, type SectionId, WEB_SERVICE_NAMES, type WebService} from "../shared/mail.js";
import {AccountStore, newAccountId, sanitizeImapSettings, type AccountRecord, isGmailAccount} from "./accounts.js";
import {HeaderCache, MessageCache} from "./cache.js";
import {createLogger} from "./logger.js";
import {buildMessage, parseMessage, type ParsedMessage} from "./mime.js";
import {revokeToken, signInWithGoogle} from "./oauth.js";
import {GmailProvider} from "./providers/gmail.js";
import {isGoogleHost} from "./providers/presets.js";
import {ImapProvider} from "./providers/imap.js";
import {AuthError, type Fetcher, type MailProvider, type SectionState} from "./providers/types.js";
import {MailPages, renderBody, type BodyTheme} from "./render.js";
import type {Vault} from "./vault.js";

const log = createLogger("mail");

type Counts = AllFolderCounts;

export interface MailServiceDeps {
    accounts: AccountStore;
    vault: Vault;
    headers: HeaderCache;
    fetcher: Fetcher;
    openBrowser: (url: string) => void;
    bodyTheme: () => BodyTheme;
    remoteImages: () => "ask" | "always";
    trustedSenders: () => string[];
    intervalMinutes: () => number;
}

export interface NewMail {
    accountId: string;
    items: MessageSummary[];
}

/** Google shows app passwords in groups of four; the spaces are not part of them. */
const cleanPassword = (s: ImapSettings, password: string): string => (isGoogleHost(s.imapHost) ? password.replace(/\s/g, "") : password);

/** After deletes, marks and stars, counts and sections are fetched once, when the clicking stops. */
export const COUNTS_PAUSE_MS = 2500;

export class MailService extends EventEmitter {
    private readonly providers = new Map<string, MailProvider>();
    private readonly status = new Map<string, {status: AccountInfo["status"]; detail: string}>();
    private readonly counts = new Map<string, Counts>();
    private readonly sections = new Map<string, SectionState>();
    /** In-memory only: secrets entered this session when the OS key store is unavailable. */
    private readonly sessionSecrets = new Map<string, string>();
    readonly pages = new MailPages();
    readonly messages = new MessageCache();
    private timer: NodeJS.Timeout | null = null;
    private polling = false;
    private readonly countTimers = new Map<string, NodeJS.Timeout>();
    /** Requests waiting because the provider asked to slow down, per account. */
    private readonly slow = new Map<string, number>();

    constructor(private readonly deps: MailServiceDeps) {
        super();
    }

    // ------------------------------------------------------------- accounts

    start(): void {
        for (const a of this.deps.accounts.all()) if (a.kind !== "web") void this.connect(a.id);
        this.reschedule();
    }

    reschedule(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = setInterval(() => void this.pollAll(), Math.max(1, this.deps.intervalMinutes()) * 60_000);
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
        for (const t of this.countTimers.values()) clearTimeout(t);
        this.countTimers.clear();
        for (const p of this.providers.values()) void p.close();
        this.providers.clear();
        this.deps.headers.flush();
    }

    private secret(id: string): string | null {
        return this.deps.vault.get(id) ?? this.sessionSecrets.get(id) ?? null;
    }

    private storeSecret(id: string, secret: string): void {
        if (this.deps.vault.persistent) this.deps.vault.set(id, secret);
        else this.sessionSecrets.set(id, secret);
    }

    infos(): AccountInfo[] {
        return this.deps.accounts.all().map((a) => {
            const st = a.kind === "web" ? {status: "ok" as const, detail: ""} : (this.status.get(a.id) ?? {status: this.secret(a.id) ? ("connecting" as const) : ("needs-login" as const), detail: ""});
            return {id: a.id, kind: a.kind, gmail: isGmailAccount(a), email: a.email, name: a.name, color: a.color, signature: a.signature, ...(a.service ? {service: a.service} : {}), status: st.status, statusDetail: st.detail};
        });
    }

    allCounts(): Record<string, Counts> {
        return Object.fromEntries(this.counts);
    }

    /** Accounts with inbox sections: which ones hold mail, and whether the newest is unread and not yet listed here. */
    allSections(): Record<string, SectionDots> {
        const out: Record<string, SectionDots> = {};
        for (const [id, state] of this.sections) {
            const dots: SectionDots = {};
            for (const s of OTHER_SECTIONS) {
                const o = state.others[s];
                if (o) dots[s] = o.unread && !this.deps.headers.get(id, `inbox:${s}`)?.some((m) => m.id === o.newest);
            }
            out[id] = dots;
        }
        return out;
    }

    totalUnread(): number {
        let n = 0;
        for (const c of this.counts.values()) n += c.inbox.unread;
        return n;
    }

    private setStatus(id: string, status: AccountInfo["status"], detail = ""): void {
        const prev = this.status.get(id);
        if (prev?.status === status && prev.detail === detail) return;
        this.status.set(id, {status, detail});
        this.emit("accounts");
    }

    private makeProvider(a: AccountRecord, secret: string): MailProvider {
        if (a.kind === "gmail") return new GmailProvider(a.id, () => this.deps.vault.getGoogle(), secret, this.deps.fetcher);
        if (a.kind === "imap" && a.imap) return new ImapProvider(a.id, a.email, a.name, a.imap, secret);
        throw new Error("This account has no mail connection.");
    }

    private provider(id: string): MailProvider {
        const p = this.providers.get(id);
        if (p) return p;
        const a = this.deps.accounts.get(id);
        if (!a) throw new Error("Unknown account.");
        const secret = this.secret(id);
        if (!secret) {
            this.setStatus(id, "needs-login", "Sign in again to use this account.");
            throw new AuthError("Sign in again to use this account.");
        }
        const np = this.makeProvider(a, secret);
        if (np instanceof GmailProvider) {
            np.onSlowDown = (on) => {
                const n = (this.slow.get(id) ?? 0) + (on ? 1 : -1);
                this.slow.set(id, Math.max(0, n));
                if (on && n === 1) this.emit("notice", `${a.email}: Google asked to slow down. Retrying…`);
            };
        }
        np.onChange = (folder) => {
            void this.refreshCounts(id);
            this.emit("changed", {accountId: id, folder});
            // Pushed by the server: notify now instead of at the next timed check.
            if (folder === "inbox") void this.checkNewMail(id).catch(() => undefined);
        };
        this.providers.set(id, np);
        return np;
    }

    /** Wrap provider calls: maps auth failures onto the account status. */
    private async run<T>(id: string, fn: (p: MailProvider) => Promise<T>): Promise<T> {
        try {
            const r = await fn(this.provider(id));
            if (this.status.get(id)?.status !== "ok") this.setStatus(id, "ok");
            return r;
        } catch (e) {
            if (e instanceof AuthError) {
                this.setStatus(id, "needs-login", e.message);
                const p = this.providers.get(id);
                this.providers.delete(id);
                void p?.close();
            } else {
                this.setStatus(id, "error", (e as Error).message);
            }
            throw e;
        }
    }

    async connect(id: string): Promise<void> {
        if (!this.secret(id)) {
            this.setStatus(id, "needs-login", "Sign in to use this account.");
            return;
        }
        this.setStatus(id, "connecting");
        try {
            await this.run(id, (p) => p.verify());
            await this.refreshCounts(id);
            // Prime "new mail" detection without notifying about existing mail.
            await this.run(id, (p) => p.poll()).catch(() => undefined);
        } catch (e) {
            log.warn("connect failed", (e as Error).message);
        }
    }

    async refreshCounts(id: string): Promise<void> {
        try {
            const c = await this.run(id, (p) => p.counts());
            const s = await this.run(id, (p) => p.sections());
            if (s) {
                this.sections.set(id, s);
                c.inbox.unread = s.primaryUnread;
            } else this.sections.delete(id);
            this.counts.set(id, c);
            this.emit("counts");
        } catch {
            /* status already updated */
        }
    }

    private async checkNewMail(id: string): Promise<void> {
        const {newInbox} = await this.run(id, (p) => p.poll());
        if (!newInbox.length) return;
        // Only Primary raises a notification; other sections just get a dot.
        const items = newInbox.filter((m) => !m.section);
        if (items.length) this.emit("new-mail", {accountId: id, items} satisfies NewMail);
        this.emit("changed", {accountId: id, folder: "inbox"});
    }

    private async pollAll(): Promise<void> {
        if (this.polling) return;
        this.polling = true;
        try {
            for (const a of this.deps.accounts.all()) {
                if (a.kind === "web" || !this.secret(a.id)) continue;
                try {
                    await this.checkNewMail(a.id);
                    await this.refreshCounts(a.id);
                } catch {
                    /* reported through status */
                }
            }
        } finally {
            this.polling = false;
        }
    }

    async refresh(id: string | null): Promise<void> {
        if (id) {
            if (!this.providers.has(id) && this.status.get(id)?.status !== "ok") await this.connect(id);
            else await this.refreshCounts(id);
            this.emit("changed", {accountId: id, folder: null});
        } else {
            await this.pollAll();
        }
    }

    async addGmail(loginHint?: string, replaceId?: string): Promise<AccountInfo> {
        const client = this.deps.vault.getGoogle();
        if (!client) throw new Error("Add your Google client ID and secret first (Settings → Accounts → Advanced).");
        const tokens = await signInWithGoogle(client, this.deps.openBrowser, this.deps.fetcher, loginHint);
        const probe = new GmailProvider("probe", () => client, tokens.refreshToken, this.deps.fetcher);
        const email = await probe.profileEmail();
        const existing = replaceId ? this.deps.accounts.get(replaceId) : this.deps.accounts.findByEmail("gmail", email);
        if (replaceId && existing && existing.email.toLowerCase() !== email.toLowerCase()) {
            throw new Error(`You signed in as ${email}, but this account is ${existing.email}. Sign in with the matching Google account.`);
        }
        if (!existing && this.deps.accounts.findByEmail("imap", email)) throw new Error("This address is already added with an app password. Remove it first to switch to Google sign-in.");
        const rec = existing ?? this.deps.accounts.add({id: newAccountId(), kind: "gmail", email, name: "", color: "", signature: ""});
        this.dropProvider(rec.id);
        this.storeSecret(rec.id, tokens.refreshToken);
        await this.connect(rec.id);
        this.emit("accounts");
        return this.infos().find((i) => i.id === rec.id)!;
    }

    async testImap(req: AddImapRequest): Promise<void> {
        const settings = sanitizeImapSettings(req.settings);
        if (!settings) throw new Error("Fill in the server names and user name.");
        const p = new ImapProvider("probe", req.email, req.name, settings, cleanPassword(settings, req.password));
        try {
            await p.verify();
        } finally {
            await p.close();
        }
    }

    async addImap(req: AddImapRequest, replaceId?: string): Promise<AccountInfo> {
        const settings = sanitizeImapSettings(req.settings);
        if (!settings) throw new Error("Fill in the server names and user name.");
        await this.testImap({...req, settings});
        let rec: AccountRecord;
        if (replaceId) {
            rec = this.deps.accounts.update(replaceId, {imap: settings, ...(req.name ? {name: req.name} : {})});
        } else {
            if (this.deps.accounts.findByEmail("imap", req.email) || (isGoogleHost(settings.imapHost) && this.deps.accounts.findByEmail("gmail", req.email))) throw new Error("This address is already added.");
            rec = this.deps.accounts.add({id: newAccountId(), kind: "imap", email: req.email.trim(), name: req.name.trim(), color: "", signature: "", imap: settings});
        }
        this.dropProvider(rec.id);
        this.storeSecret(rec.id, cleanPassword(settings, req.password));
        await this.connect(rec.id);
        this.emit("accounts");
        return this.infos().find((i) => i.id === rec.id)!;
    }

    addWeb(service: WebService, label: string): AccountInfo {
        const rec = this.deps.accounts.add({id: newAccountId(), kind: "web", email: label.trim() || WEB_SERVICE_NAMES[service], name: "", color: "", signature: "", service});
        this.emit("accounts");
        return this.infos().find((i) => i.id === rec.id)!;
    }

    update(id: string, patch: {name?: string; color?: string; signature?: string; imap?: ImapSettings}): void {
        this.deps.accounts.update(id, patch);
        if (patch.imap) this.dropProvider(id);
        this.emit("accounts");
    }

    private dropProvider(id: string): void {
        const p = this.providers.get(id);
        this.providers.delete(id);
        void p?.close();
    }

    async remove(id: string): Promise<void> {
        const a = this.deps.accounts.get(id);
        if (!a) return;
        const secret = this.secret(id);
        this.dropProvider(id);
        if (a.kind === "gmail" && secret) await revokeToken(secret, this.deps.fetcher);
        this.deps.vault.set(id, null);
        this.sessionSecrets.delete(id);
        this.deps.headers.removeAccount(id);
        this.messages.dropAccount(id);
        this.counts.delete(id);
        this.sections.delete(id);
        this.status.delete(id);
        this.deps.accounts.remove(id);
        this.emit("accounts");
        this.emit("counts");
    }

    reorder(ids: string[]): void {
        this.deps.accounts.reorder(ids);
        this.emit("accounts");
    }

    // ------------------------------------------------------------- reading

    cachedList(accountId: string, folder: FolderId, section?: SectionId): ListPage | null {
        let items = section ? this.deps.headers.get(accountId, `inbox:${section}`) : this.deps.headers.get(accountId, folder);
        if (!items && section === "primary") {
            // Servers without sections keep one Inbox list. For Gmail that list would show every section.
            const a = this.deps.accounts.get(accountId);
            if (a && !isGmailAccount(a)) items = this.deps.headers.get(accountId, "inbox");
        }
        return items ? {items, next: null, total: null, fromCache: true} : null;
    }

    async list(accountId: string, folder: FolderId, cursor: string | null, query: string, section?: SectionId, filter: FilterId = "all"): Promise<ListPage> {
        const page = await this.run(accountId, (p) => p.list(folder, cursor, query, section, filter));
        if (!cursor && !query.trim() && filter === "all") {
            this.deps.headers.put(accountId, page.section ? `inbox:${page.section}` : folder, page.items);
            // The section has been looked at: its dot goes out.
            if (page.section && page.section !== "primary") this.emit("counts");
        }
        return {...page, fromCache: false};
    }

    private async parsed(accountId: string, folder: FolderId, id: string): Promise<ParsedMessage> {
        const key = MessageCache.key(accountId, folder, id);
        const hit = this.messages.get(key);
        if (hit) return hit;
        const raw = await this.run(accountId, (p) => p.fetchRaw(folder, id));
        const msg = await parseMessage(raw);
        this.messages.put(key, msg);
        return msg;
    }

    async open(accountId: string, folder: FolderId, id: string, showImages: boolean): Promise<MessageDetail> {
        const msg = await this.parsed(accountId, folder, id);
        const sender = msg.from[0]?.address.toLowerCase() ?? "";
        const allow = showImages || this.deps.remoteImages() === "always" || (!!sender && this.deps.trustedSenders().includes(sender));
        const body = await renderBody(msg, allow, this.deps.bodyTheme(), this.deps.fetcher);
        msg.quoteHtml = body.quoteHtml;
        const pageId = this.pages.put(body.page);
        return {
            id,
            accountId,
            folder,
            from: msg.from,
            to: msg.to,
            cc: msg.cc,
            bcc: msg.bcc,
            replyTo: msg.replyTo,
            subject: msg.subject,
            date: msg.date,
            messageId: msg.messageId,
            references: msg.references,
            bodyUrl: `cstation://mail/${pageId}`,
            blockedImages: body.blocked,
            imagesShown: allow,
            attachments: msg.attachments.map((a, index) => ({index, name: a.name, mime: a.mime, size: a.size, inline: a.inline})),
            text: msg.text,
            quoteHtml: body.quoteHtml,
            unread: false,
        };
    }

    async attachment(accountId: string, folder: FolderId, id: string, index: number): Promise<{name: string; mime: string; data: Buffer; siblings: Array<{index: number; name: string; size: number}>}> {
        const msg = await this.parsed(accountId, folder, id);
        const a = msg.attachments[index];
        if (!a) throw new Error("This attachment is no longer available.");
        return {name: a.name, mime: a.mime, data: a.content, siblings: msg.attachments.map((x, i) => ({index: i, name: x.name, size: x.size}))};
    }

    // ------------------------------------------------------------- actions

    private async after(accountId: string, folders: FolderId[]): Promise<void> {
        await this.refreshCounts(accountId);
        for (const f of folders) this.emit("changed", {accountId, folder: f});
    }

    /** Fetch counts and sections once the actions stop for a moment, instead of after every one. */
    private countsSoon(accountId: string): void {
        const t = this.countTimers.get(accountId);
        if (t) clearTimeout(t);
        this.countTimers.set(
            accountId,
            setTimeout(() => {
                this.countTimers.delete(accountId);
                void this.refreshCounts(accountId);
            }, COUNTS_PAUSE_MS),
        );
    }

    /**
     * Windows showing `folder` drop these messages from their list (and top it up later themselves);
     * other folders they went to are listed afresh when opened.
     */
    private removed(accountId: string, folder: FolderId, ids: string[], also: FolderId[]): void {
        this.emit("changed", {accountId, folder, removed: ids});
        for (const f of also) this.emit("changed", {accountId, folder: f});
        this.countsSoon(accountId);
    }

    async mark(accountId: string, folder: FolderId, ids: string[], unread: boolean): Promise<void> {
        await this.run(accountId, (p) => p.setUnread(folder, ids, unread));
        this.deps.headers.patch(accountId, folder, ids, {unread});
        this.emit("changed", {accountId, folder, updated: {ids, unread}});
        this.countsSoon(accountId);
    }

    async star(accountId: string, folder: FolderId, ids: string[], starred: boolean): Promise<void> {
        await this.run(accountId, (p) => p.setStarred(folder, ids, starred));
        // Without its star a message leaves the Starred folder.
        const leaves = folder === "starred" && !starred;
        this.deps.headers.patch(accountId, folder, ids, leaves ? {remove: true} : {starred});
        if (leaves) this.emit("changed", {accountId, folder, removed: ids});
        else this.emit("changed", {accountId, folder, updated: {ids, starred}});
        if (folder !== "starred") this.emit("changed", {accountId, folder: "starred"});
    }

    async trash(accountId: string, folder: FolderId, ids: string[]): Promise<void> {
        await this.run(accountId, (p) => p.trash(folder, ids));
        this.deps.headers.patch(accountId, folder, ids, {remove: true});
        for (const id of ids) this.messages.drop(MessageCache.key(accountId, folder, id));
        this.removed(accountId, folder, ids, ["trash"]);
    }

    async restore(accountId: string, ids: string[]): Promise<void> {
        await this.run(accountId, (p) => p.restore(ids));
        this.deps.headers.patch(accountId, "trash", ids, {remove: true});
        this.removed(accountId, "trash", ids, ["inbox"]);
    }

    async deleteForever(accountId: string, folder: FolderId, ids: string[]): Promise<void> {
        await this.run(accountId, (p) => p.deleteForever(folder, ids));
        this.deps.headers.patch(accountId, folder, ids, {remove: true});
        for (const id of ids) this.messages.drop(MessageCache.key(accountId, folder, id));
        this.removed(accountId, folder, ids, []);
    }

    async emptyTrash(accountId: string): Promise<void> {
        await this.run(accountId, (p) => p.emptyTrash());
        this.deps.headers.put(accountId, "trash", []);
        await this.after(accountId, ["trash"]);
    }

    // ------------------------------------------------------------- compose

    private sender(accountId: string): {name: string; address: string} {
        const a = this.deps.accounts.get(accountId);
        if (!a || a.kind === "web") throw new Error("Choose an account to send from.");
        return {name: a.name, address: a.email};
    }

    async send(data: ComposeData): Promise<void> {
        const from = this.sender(data.accountId);
        // Gmail delivers to the addresses in the headers, so Bcc has to stay in; Gmail strips it on delivery.
        const built = await buildMessage(data, from, false, this.deps.accounts.get(data.accountId)?.kind === "gmail");
        await this.run(data.accountId, (p) => p.send({raw: built.raw, recipients: built.recipients, from: from.address}));
        if (data.draftId) {
            const draftId = data.draftId;
            await this.run(data.accountId, (p) => p.deleteDraft(draftId)).catch((e) => log.warn("draft not removed after sending", (e as Error).message));
        }
        await this.after(data.accountId, ["sent", "drafts"]);
    }

    async saveDraft(data: ComposeData): Promise<string> {
        const from = this.sender(data.accountId);
        const built = await buildMessage(data, from, true);
        const id = await this.run(data.accountId, (p) => p.saveDraft(built.raw, data.draftId));
        if (data.draftId) this.messages.drop(MessageCache.key(data.accountId, "drafts", data.draftId));
        await this.after(data.accountId, ["drafts"]);
        return id;
    }

    async discardDraft(accountId: string, draftId: string): Promise<void> {
        await this.run(accountId, (p) => p.deleteDraft(draftId));
        await this.after(accountId, ["drafts"]);
    }

    /** Parsed message for building replies / editing drafts. */
    async source(accountId: string, folder: FolderId, id: string): Promise<ParsedMessage> {
        const msg = await this.parsed(accountId, folder, id);
        if (!msg.quoteHtml) msg.quoteHtml = (await renderBody(msg, false, this.deps.bodyTheme(), this.deps.fetcher)).quoteHtml;
        return msg;
    }

    isFolder(v: unknown): v is FolderId {
        return typeof v === "string" && (FOLDERS as readonly string[]).includes(v);
    }
}
