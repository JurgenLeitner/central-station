/**
 * Mail model shared by the main process and the UI.
 * Nothing here is persisted except through the header cache (encrypted).
 */

/** "starred" exists only where the server has such a folder (Gmail). */
export const FOLDERS = ["inbox", "sent", "drafts", "starred", "trash"] as const;
export type FolderId = (typeof FOLDERS)[number];

export const FOLDER_LABELS: Record<FolderId, string> = {inbox: "Inbox", sent: "Sent", drafts: "Drafts", starred: "Starred", trash: "Trash"};

/** The filter button beside the search box. */
export const FILTERS = ["all", "unread", "read", "starred"] as const;
export type FilterId = (typeof FILTERS)[number];
export const FILTER_LABELS: Record<FilterId, string> = {all: "All", unread: "Unread", read: "Read", starred: "Starred"};

/** Gmail's inbox sections. Primary is everything Gmail did not put in one of the others. */
export const SECTIONS = ["primary", "promotions", "social", "updates", "forums"] as const;
export type SectionId = (typeof SECTIONS)[number];
export type OtherSection = Exclude<SectionId, "primary">;
export const OTHER_SECTIONS = SECTIONS.filter((s): s is OtherSection => s !== "primary");
export const SECTION_LABELS: Record<SectionId, string> = {primary: "Primary", promotions: "Promotions", social: "Social", updates: "Updates", forums: "Forums"};

/** What the UI needs to draw the sections row: only sections that hold mail are listed; true = something new. */
export type SectionDots = Partial<Record<OtherSection, boolean>>;

export type AccountKind = "gmail" | "imap" | "web";
/** Mail services shown through their own website instead of IMAP. */
export const WEB_SERVICE_NAMES = {tuta: "Tuta", yahoo: "Yahoo"} as const;
export type WebService = keyof typeof WEB_SERVICE_NAMES;
export const isWebService = (v: unknown): v is WebService => typeof v === "string" && Object.hasOwn(WEB_SERVICE_NAMES, v);

export interface Address {
    name: string;
    address: string;
}

/** Public account information shown in the UI (no secrets). */
export interface AccountInfo {
    id: string;
    kind: AccountKind;
    /** Gmail by either route (app password or Google sign-in): listed above the separator. */
    gmail: boolean;
    email: string;
    /** Display name used as the sender name and in the sidebar. */
    name: string;
    /** Optional colour dot, "#rrggbb" or "". */
    color: string;
    /** Web accounts: which service. */
    service?: WebService;
    /** Signature appended to new messages (plain text). */
    signature: string;
    /** Whether the account can currently be used (credentials present and accepted). */
    status: "ok" | "needs-login" | "error" | "connecting";
    statusDetail: string;
}

export interface FolderCounts {
    unread: number;
    total: number;
}
/** `starred` is missing when the server has no Starred folder. */
export type AllFolderCounts = Record<Exclude<FolderId, "starred">, FolderCounts> & {starred?: FolderCounts};

export interface MessageSummary {
    /** Provider-specific id, opaque to the UI. */
    id: string;
    accountId: string;
    folder: FolderId;
    from: Address[];
    to: Address[];
    subject: string;
    snippet: string;
    /** Milliseconds since epoch. */
    date: number;
    unread: boolean;
    starred: boolean;
    hasAttachments: boolean;
    /** Set when Gmail filed an Inbox message outside Primary. */
    section?: OtherSection;
}

export interface ListPage {
    items: MessageSummary[];
    /** Opaque cursor for the next page, null when there are no more. */
    next: string | null;
    total: number | null;
    /** The list came from the encrypted header cache and a refresh is running. */
    fromCache: boolean;
}

export interface AttachmentInfo {
    index: number;
    name: string;
    mime: string;
    size: number;
    inline: boolean;
}

export interface MessageDetail {
    id: string;
    accountId: string;
    folder: FolderId;
    from: Address[];
    to: Address[];
    cc: Address[];
    bcc: Address[];
    replyTo: Address[];
    subject: string;
    date: number;
    messageId: string;
    references: string[];
    /** cstation://mail/... page that shows the sanitised body. */
    bodyUrl: string;
    /** Remote images were blocked in this rendering. */
    blockedImages: number;
    imagesShown: boolean;
    attachments: AttachmentInfo[];
    /** Plain-text version (for quoting in replies). */
    text: string;
    /** Sanitised HTML (for quoting in replies). */
    quoteHtml: string;
    unread: boolean;
}

export interface OutgoingAttachment {
    name: string;
    mime: string;
    /** Bytes; sent over IPC as Uint8Array. */
    data: Uint8Array;
}

export interface ComposeData {
    accountId: string;
    to: string;
    cc: string;
    bcc: string;
    subject: string;
    html: string;
    text: string;
    plain: boolean;
    attachments: OutgoingAttachment[];
    inReplyTo: string;
    references: string[];
    /** Existing draft being edited (provider id), if any. */
    draftId: string | null;
}

export type ComposeMode = "new" | "reply" | "reply-all" | "forward" | "draft";

export interface ComposeInit {
    mode: ComposeMode;
    data: ComposeData;
    accounts: Array<Pick<AccountInfo, "id" | "email" | "name" | "kind">>;
}

// ------------------------------------------------------------------ helpers

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

export const isEmail = (s: string): boolean => EMAIL_RE.test(s.trim());

export const formatAddress = (a: Address): string => (a.name ? `${a.name} <${a.address}>` : a.address);

export const displayName = (a: Address | undefined): string => (a ? a.name || a.address : "");

/**
 * Split a recipient field ("Ann <a@x.com>, b@y.org; Bob Smith <c@z.net>") into addresses.
 * Returns the parsed list and any parts that are not valid addresses.
 */
export const parseRecipients = (input: string): {list: Address[]; invalid: string[]} => {
    const list: Address[] = [];
    const invalid: string[] = [];
    const parts: string[] = [];
    let cur = "";
    let quoted = false;
    let angle = false;
    for (const ch of input) {
        if (ch === '"') quoted = !quoted;
        else if (ch === "<") angle = true;
        else if (ch === ">") angle = false;
        if ((ch === "," || ch === ";") && !quoted && !angle) {
            parts.push(cur);
            cur = "";
        } else cur += ch;
    }
    parts.push(cur);
    for (const raw of parts) {
        const p = raw.trim();
        if (!p) continue;
        const m = /^(.*)<([^>]+)>\s*$/.exec(p);
        const address = (m ? m[2]! : p).trim();
        const name = m ? m[1]!.trim().replace(/^"(.*)"$/, "$1").trim() : "";
        if (isEmail(address)) list.push({name, address});
        else invalid.push(p);
    }
    return {list, invalid};
};

export const recipientsToString = (list: Address[]): string => list.map(formatAddress).join(", ");

/** "Re: Re: Hello" → "Re: Hello"; adds the prefix once. */
export const prefixSubject = (prefix: "Re" | "Fwd", subject: string): string => {
    const stripped = subject.replace(/^\s*((re|fw|fwd|aw|wg|sv|antw)\s*(\[\d+\])?\s*:\s*)+/i, "").trim();
    return `${prefix}: ${stripped}`;
};
