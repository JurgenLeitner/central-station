/** What every mail provider (Gmail API, IMAP) offers the rest of the app. */

import type {AllFolderCounts, FilterId, FolderId, MessageSummary, OtherSection, SectionId} from "../../shared/mail.js";

export interface RawPage {
    items: MessageSummary[];
    next: string | null;
    total: number | null;
    /** The section this page was limited to; absent when the server has no sections (the whole folder is listed). */
    section?: SectionId;
}

export interface SectionState {
    /** Unread messages in Primary. */
    primaryUnread: number;
    /** Sections that hold mail, with their newest message. */
    others: Partial<Record<OtherSection, {newest: string; unread: boolean}>>;
}

export interface OutgoingMessage {
    /** Complete RFC 5322 message, built by mime.ts. */
    raw: Buffer;
    /** Envelope recipients (to + cc + bcc). */
    recipients: string[];
    from: string;
}

export interface MailProvider {
    /** Check the connection and credentials. Throws AuthError when the user must sign in again. */
    verify(): Promise<void>;
    counts(): Promise<AllFolderCounts>;
    /** `filter` applies on top of everything else. `section` limits the Inbox to one Gmail section; ignored when searching and by servers without sections. */
    list(folder: FolderId, cursor: string | null, query: string, section?: SectionId, filter?: FilterId): Promise<RawPage>;
    /** Gmail's inbox sections, or null when the server has none. */
    sections(): Promise<SectionState | null>;
    /** The complete message source (RFC 822). */
    fetchRaw(folder: FolderId, id: string): Promise<Buffer>;
    setUnread(folder: FolderId, ids: string[], unread: boolean): Promise<void>;
    setStarred(folder: FolderId, ids: string[], starred: boolean): Promise<void>;
    trash(folder: FolderId, ids: string[]): Promise<void>;
    restore(ids: string[]): Promise<void>;
    deleteForever(folder: FolderId, ids: string[]): Promise<void>;
    emptyTrash(): Promise<void>;
    send(msg: OutgoingMessage): Promise<void>;
    /** Create or replace a draft; returns the new draft's message id in the Drafts folder. */
    saveDraft(raw: Buffer, previous: string | null): Promise<string>;
    deleteDraft(id: string): Promise<void>;
    /** Returns true when something new arrived in the Inbox since the last call. */
    poll(): Promise<{newInbox: MessageSummary[]}>;
    /** Called when new mail may have arrived (IMAP IDLE). */
    onChange?: (folder: FolderId | null) => void;
    close(): Promise<void>;
}

export class AuthError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "AuthError";
    }
}

export class ProviderError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ProviderError";
    }
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
