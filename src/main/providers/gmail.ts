/**
 * Gmail through the official Gmail API (REST, JSON). Uses the account's
 * refresh token to get short-lived access tokens. Nothing is stored here.
 */

import {OTHER_SECTIONS, type AllFolderCounts, type FilterId, type FolderId, type MessageSummary, type OtherSection, type SectionId} from "../../shared/mail.js";
import {decodeEntities, parseAddressHeader} from "../addresses.js";
import {createLogger} from "../logger.js";
import {refreshAccessToken} from "../oauth.js";
import type {GoogleClient} from "../vault.js";
import {AuthError, ProviderError, type Fetcher, type MailProvider, type OutgoingMessage, type RawPage, type SectionState} from "./types.js";

const log = createLogger("gmail");

const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const PAGE_SIZE = 50;

export const LABEL: Record<FolderId, string> = {inbox: "INBOX", sent: "SENT", drafts: "DRAFT", starred: "STARRED", trash: "TRASH"};

const SECTION_LABEL: Record<OtherSection, string> = {promotions: "CATEGORY_PROMOTIONS", social: "CATEGORY_SOCIAL", updates: "CATEGORY_UPDATES", forums: "CATEGORY_FORUMS"};
/** Primary is whatever is in none of the other sections, so no message can go missing. */
const PRIMARY_QUERY = OTHER_SECTIONS.map((s) => `-category:${s}`).join(" ");

interface GmailHeader {
    name: string;
    value: string;
}
interface GmailMessage {
    id: string;
    threadId?: string;
    labelIds?: string[];
    snippet?: string;
    internalDate?: string;
    historyId?: string;
    raw?: string;
    payload?: {mimeType?: string; headers?: GmailHeader[]; parts?: Array<{filename?: string; mimeType?: string}>};
}

const b64urlEncode = (buf: Buffer): string => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlDecode = (s: string): Buffer => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

/** Map a Gmail metadata message to our summary. Exported for tests. */
export const summaryFromGmail = (m: GmailMessage, accountId: string, folder: FolderId): MessageSummary => {
    const headers = m.payload?.headers ?? [];
    const h = (name: string) => headers.find((x) => x.name.toLowerCase() === name)?.value ?? "";
    const labels = m.labelIds ?? [];
    const dateHeader = Date.parse(h("date"));
    const section = folder === "inbox" ? OTHER_SECTIONS.find((s) => labels.includes(SECTION_LABEL[s])) : undefined;
    return {
        id: m.id,
        accountId,
        folder,
        ...(section ? {section} : {}),
        from: parseAddressHeader(h("from")),
        to: parseAddressHeader(h("to")),
        subject: h("subject"),
        snippet: decodeEntities(m.snippet ?? ""),
        date: m.internalDate ? Number(m.internalDate) : Number.isFinite(dateHeader) ? dateHeader : 0,
        unread: labels.includes("UNREAD"),
        starred: labels.includes("STARRED"),
        hasAttachments: m.payload?.mimeType === "multipart/mixed" || !!m.payload?.parts?.some((p) => !!p.filename),
    };
};

/** Run async jobs with limited concurrency, keeping order. */
const mapLimit = async <T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> => {
    const out: R[] = new Array(items.length);
    let i = 0;
    const worker = async () => {
        while (i < items.length) {
            const n = i++;
            out[n] = await fn(items[n]!);
        }
    };
    await Promise.all(Array.from({length: Math.min(limit, items.length)}, worker));
    return out;
};

/** Waits between tries when Google asks to slow down: about a minute in all. Tests shorten them. */
export const SLOW_DOWN_WAITS = [2000, 4000, 8000, 16000, 30000];
/** Message summaries kept per account, so a reloaded list only fetches what is new. */
const KNOWN_MAX = 5000;

interface HistoryRecord {
    messagesAdded?: Array<{message: GmailMessage}>;
    messagesDeleted?: Array<{message: GmailMessage}>;
    labelsAdded?: Array<{message: GmailMessage; labelIds?: string[]}>;
    labelsRemoved?: Array<{message: GmailMessage; labelIds?: string[]}>;
}

/** Google's answer when too many requests came too fast ("Quota exceeded", "Rate limit exceeded"). */
const isSlowDown = (status: number, body: {error?: {message?: string; status?: string; errors?: Array<{reason?: string}>}}): boolean =>
    status === 429 || (status === 403 && (body.error?.status === "RESOURCE_EXHAUSTED" || !!body.error?.errors?.some((e) => /rateLimit|quota/i.test(e.reason ?? "")) || /quota|rate limit/i.test(body.error?.message ?? "")));

export class GmailProvider implements MailProvider {
    private accessToken = "";
    private expiresAt = 0;
    private historyId: string | null = null;
    /** Metadata of messages already fetched, with their labels kept current through the history. */
    private readonly known = new Map<string, GmailMessage>();
    /** Unread Inbox messages that arrived since the last poll(). */
    private readonly arrived = new Set<string>();
    private syncing: Promise<void> | null = null;
    onChange?: (folder: FolderId | null) => void;
    /** Called with true while Google asks to slow down and requests are retried, false when that is over. */
    onSlowDown?: (slow: boolean) => void;

    constructor(
        private readonly accountId: string,
        private readonly client: () => GoogleClient | null,
        private readonly refreshToken: string,
        private readonly fetcher: Fetcher,
    ) {}

    private async token(force = false): Promise<string> {
        if (!force && this.accessToken && Date.now() < this.expiresAt - 60_000) return this.accessToken;
        const client = this.client();
        if (!client) throw new AuthError("Set up your Google client in Settings → Accounts first.");
        const t = await refreshAccessToken(client, this.refreshToken, this.fetcher);
        this.accessToken = t.accessToken;
        this.expiresAt = t.expiresAt;
        return this.accessToken;
    }

    private async api<T>(path: string, init: RequestInit = {}, retry = true, attempt = 0): Promise<T> {
        const token = await this.token();
        let res: Response;
        try {
            res = await this.fetcher(`${API}${path}`, {
                ...init,
                headers: {...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${token}`, ...(init.body ? {"content-type": "application/json"} : {})},
            });
        } catch (e) {
            throw new ProviderError(`Gmail could not be reached (${(e as Error).message}).`);
        }
        if (res.status === 401 && retry) {
            await this.token(true);
            return this.api<T>(path, init, false, attempt);
        }
        if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as {error?: {message?: string; status?: string; errors?: Array<{reason?: string}>}};
            if (isSlowDown(res.status, body) && attempt < SLOW_DOWN_WAITS.length) {
                if (attempt === 0) this.onSlowDown?.(true);
                await new Promise((r) => setTimeout(r, SLOW_DOWN_WAITS[attempt]));
                try {
                    return await this.api<T>(path, init, retry, attempt + 1);
                } finally {
                    if (attempt === 0) this.onSlowDown?.(false);
                }
            }
            if (res.status === 401 || res.status === 403) {
                if (body.error?.status === "PERMISSION_DENIED" && /insufficient|scope/i.test(body.error.message ?? "")) throw new AuthError("Gmail access was not granted. Sign in again and allow access to Gmail.");
                if (res.status === 401) throw new AuthError("Google needs you to sign in again.");
            }
            const err = new ProviderError(`Gmail: ${body.error?.message ?? `HTTP ${res.status}`}`);
            (err as ProviderError & {status?: number}).status = res.status;
            throw err;
        }
        if (res.status === 204) return undefined as T;
        const text = await res.text();
        return (text ? JSON.parse(text) : undefined) as T;
    }

    async verify(): Promise<void> {
        const p = await this.api<{historyId?: string}>("/profile");
        if (p.historyId && !this.historyId) this.historyId = p.historyId;
    }

    async profileEmail(): Promise<string> {
        const p = await this.api<{emailAddress: string; historyId?: string}>("/profile");
        if (p.historyId) this.historyId = p.historyId;
        return p.emailAddress;
    }

    async counts(): Promise<AllFolderCounts> {
        const entries = await Promise.all(
            (Object.keys(LABEL) as FolderId[]).map(async (f) => {
                const l = await this.api<{messagesTotal?: number; messagesUnread?: number}>(`/labels/${LABEL[f]}`);
                return [f, {unread: l.messagesUnread ?? 0, total: l.messagesTotal ?? 0}] as const;
            }),
        );
        return Object.fromEntries(entries) as AllFolderCounts;
    }

    private remember(m: GmailMessage): void {
        this.known.delete(m.id);
        this.known.set(m.id, m);
        while (this.known.size > KNOWN_MAX) this.known.delete(this.known.keys().next().value!);
    }

    /** Change the labels of messages we know, so their summaries stay right without fetching them again. */
    private relabel(ids: string[], add: string[], remove: string[]): void {
        for (const id of ids) {
            const m = this.known.get(id);
            if (!m) continue;
            m.labelIds = [...new Set([...(m.labelIds ?? []).filter((l) => !remove.includes(l)), ...add])];
        }
    }

    /** Summaries for these ids; only messages not seen before are fetched (5 units each). */
    private async summaries(ids: string[], folder: FolderId): Promise<MessageSummary[]> {
        const q = "format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date";
        const missing = ids.filter((id) => !this.known.has(id));
        await mapLimit(missing, 10, async (id) => {
            try {
                this.remember(await this.api<GmailMessage>(`/messages/${encodeURIComponent(id)}?${q}`));
            } catch (e) {
                if ((e as {status?: number}).status !== 404) throw e;
            }
        });
        return ids.map((id) => this.known.get(id)).filter((m): m is GmailMessage => !!m).map((m) => summaryFromGmail(m, this.accountId, folder));
    }

    /**
     * Read what changed since the last look (2 units a page): new Inbox mail, and read, star and
     * section changes made here or anywhere else, such as on a phone.
     */
    private sync(): Promise<void> {
        this.syncing ??= this.readHistory().finally(() => (this.syncing = null));
        return this.syncing;
    }

    private async readHistory(): Promise<void> {
        if (!this.historyId) return void (await this.verify());
        let pageToken: string | null = null;
        let latest = this.historyId;
        try {
            do {
                const params = new URLSearchParams({startHistoryId: this.historyId, maxResults: "500"});
                for (const t of ["messageAdded", "messageDeleted", "labelAdded", "labelRemoved"]) params.append("historyTypes", t);
                if (pageToken) params.set("pageToken", pageToken);
                const r: {history?: HistoryRecord[]; historyId?: string; nextPageToken?: string} = await this.api(`/history?${params}`);
                for (const h of r.history ?? []) {
                    for (const a of h.messagesAdded ?? []) if (a.message.labelIds?.includes("INBOX") && a.message.labelIds.includes("UNREAD")) this.arrived.add(a.message.id);
                    for (const d of h.messagesDeleted ?? []) {
                        this.known.delete(d.message.id);
                        this.arrived.delete(d.message.id);
                    }
                    for (const a of h.labelsAdded ?? []) this.relabel([a.message.id], a.labelIds ?? [], []);
                    for (const a of h.labelsRemoved ?? []) this.relabel([a.message.id], [], a.labelIds ?? []);
                }
                if (r.historyId) latest = r.historyId;
                pageToken = r.nextPageToken ?? null;
            } while (pageToken);
        } catch (e) {
            if ((e as {status?: number}).status === 404) {
                // Too old for Google to say what changed: forget what we know and start again.
                log.info("history expired; resetting");
                this.historyId = null;
                this.known.clear();
                await this.verify();
                return;
            }
            throw e;
        }
        this.historyId = latest;
    }

    async list(folder: FolderId, cursor: string | null, query: string, section?: SectionId, filter: FilterId = "all"): Promise<RawPage> {
        const params = new URLSearchParams({labelIds: LABEL[folder], maxResults: String(PAGE_SIZE)});
        if (folder === "trash") params.set("includeSpamTrash", "true");
        if (cursor) params.set("pageToken", cursor);
        const limit = folder === "inbox" && !query.trim() ? section : undefined;
        let q = query.trim();
        if (limit === "primary") q = PRIMARY_QUERY;
        else if (limit) params.append("labelIds", SECTION_LABEL[limit]);
        if (filter === "unread") params.append("labelIds", "UNREAD");
        else if (filter === "starred" && folder !== "starred") params.append("labelIds", "STARRED");
        // There is no label for "read". The brackets keep an OR in the user's search together.
        else if (filter === "read") q = q ? `(${q}) is:read` : "is:read";
        if (q) params.set("q", q);
        // Labels of remembered messages must be current before they are shown again.
        if (!cursor) await this.sync();
        const r = await this.api<{messages?: Array<{id: string}>; nextPageToken?: string; resultSizeEstimate?: number}>(`/messages?${params}`);
        const items = await this.summaries((r.messages ?? []).map((m) => m.id), folder);
        return {items, next: r.nextPageToken ?? null, total: null, ...(limit ? {section: limit} : {})};
    }

    async sections(): Promise<SectionState | null> {
        const ids = async (labels: string[], max: number, q = ""): Promise<string[]> => {
            const params = new URLSearchParams({maxResults: String(max)});
            for (const l of ["INBOX", ...labels]) params.append("labelIds", l);
            if (q) params.set("q", q);
            return ((await this.api<{messages?: Array<{id: string}>}>(`/messages?${params}`))?.messages ?? []).map((m) => m.id);
        };
        const [primary, ...rest] = await Promise.all([
            ids(["UNREAD"], 500, PRIMARY_QUERY),
            ...OTHER_SECTIONS.map(async (id) => {
                const [newest, unread] = await Promise.all([ids([SECTION_LABEL[id]], 1), ids([SECTION_LABEL[id], "UNREAD"], 1)]);
                return {id, newest: newest[0], unread: newest[0] !== undefined && newest[0] === unread[0]};
            }),
        ]);
        const others: SectionState["others"] = {};
        for (const s of rest) if (s.newest !== undefined) others[s.id] = {newest: s.newest, unread: s.unread};
        return {primaryUnread: primary.length, others};
    }

    async fetchRaw(_folder: FolderId, id: string): Promise<Buffer> {
        const m = await this.api<GmailMessage>(`/messages/${encodeURIComponent(id)}?format=raw`);
        if (!m.raw) throw new ProviderError("Gmail returned an empty message.");
        return b64urlDecode(m.raw);
    }

    async setUnread(_folder: FolderId, ids: string[], unread: boolean): Promise<void> {
        if (!ids.length) return;
        await this.api("/messages/batchModify", {method: "POST", body: JSON.stringify({ids, ...(unread ? {addLabelIds: ["UNREAD"]} : {removeLabelIds: ["UNREAD"]})})});
        this.relabel(ids, unread ? ["UNREAD"] : [], unread ? [] : ["UNREAD"]);
    }

    async setStarred(_folder: FolderId, ids: string[], starred: boolean): Promise<void> {
        if (!ids.length) return;
        await this.api("/messages/batchModify", {method: "POST", body: JSON.stringify({ids, ...(starred ? {addLabelIds: ["STARRED"]} : {removeLabelIds: ["STARRED"]})})});
        this.relabel(ids, starred ? ["STARRED"] : [], starred ? [] : ["STARRED"]);
    }

    async trash(folder: FolderId, ids: string[]): Promise<void> {
        if (folder === "drafts") {
            for (const id of ids) await this.deleteDraft(id);
            return;
        }
        await mapLimit(ids, 5, (id) => this.api(`/messages/${encodeURIComponent(id)}/trash`, {method: "POST"}));
    }

    async restore(ids: string[]): Promise<void> {
        await mapLimit(ids, 5, (id) => this.api(`/messages/${encodeURIComponent(id)}/untrash`, {method: "POST"}));
    }

    async deleteForever(_folder: FolderId, ids: string[]): Promise<void> {
        for (let i = 0; i < ids.length; i += 1000) {
            await this.api("/messages/batchDelete", {method: "POST", body: JSON.stringify({ids: ids.slice(i, i + 1000)})});
        }
        for (const id of ids) this.known.delete(id);
    }

    async emptyTrash(): Promise<void> {
        let pageToken: string | null = null;
        const ids: string[] = [];
        do {
            const params = new URLSearchParams({labelIds: "TRASH", includeSpamTrash: "true", maxResults: "500"});
            if (pageToken) params.set("pageToken", pageToken);
            const r: {messages?: Array<{id: string}>; nextPageToken?: string} = await this.api(`/messages?${params}`);
            ids.push(...(r.messages ?? []).map((m) => m.id));
            pageToken = r.nextPageToken ?? null;
        } while (pageToken && ids.length < 20_000);
        await this.deleteForever("trash", ids);
    }

    async send(msg: OutgoingMessage): Promise<void> {
        // Gmail adds a copy to Sent itself.
        await this.api("/messages/send", {method: "POST", body: JSON.stringify({raw: b64urlEncode(msg.raw)})});
    }

    private async draftIdFor(messageId: string): Promise<string | null> {
        let pageToken: string | null = null;
        do {
            const params = new URLSearchParams({maxResults: "500"});
            if (pageToken) params.set("pageToken", pageToken);
            const r: {drafts?: Array<{id: string; message?: {id: string}}>; nextPageToken?: string} = await this.api(`/drafts?${params}`);
            const hit = (r.drafts ?? []).find((d) => d.message?.id === messageId);
            if (hit) return hit.id;
            pageToken = r.nextPageToken ?? null;
        } while (pageToken);
        return null;
    }

    async saveDraft(raw: Buffer, previous: string | null): Promise<string> {
        const body = JSON.stringify({message: {raw: b64urlEncode(raw)}});
        const draftId = previous ? await this.draftIdFor(previous) : null;
        const r = draftId
            ? await this.api<{id: string; message: {id: string}}>(`/drafts/${encodeURIComponent(draftId)}`, {method: "PUT", body})
            : await this.api<{id: string; message: {id: string}}>("/drafts", {method: "POST", body});
        return r.message.id;
    }

    async deleteDraft(id: string): Promise<void> {
        const draftId = await this.draftIdFor(id);
        if (draftId) await this.api(`/drafts/${encodeURIComponent(draftId)}`, {method: "DELETE"});
    }

    async poll(): Promise<{newInbox: MessageSummary[]}> {
        if (!this.historyId) {
            await this.verify();
            return {newInbox: []};
        }
        await this.sync();
        const added = [...this.arrived].slice(0, 20);
        this.arrived.clear();
        if (!added.length) return {newInbox: []};
        const items = await this.summaries(added, "inbox");
        return {newInbox: items.filter((m) => m.unread)};
    }

    async close(): Promise<void> {
        this.accessToken = "";
        this.known.clear();
    }
}
