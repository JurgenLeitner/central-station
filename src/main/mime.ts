/** Building outgoing messages and parsing incoming ones. Everything happens in memory. */

import crypto from "node:crypto";
import MailComposer from "nodemailer/lib/mail-composer";
import {simpleParser, type AddressObject, type ParsedMail} from "mailparser";

import {parseRecipients, type Address, type ComposeData} from "../shared/mail.js";

const toAddresses = (v: AddressObject | AddressObject[] | undefined): Address[] => {
    const list = Array.isArray(v) ? v : v ? [v] : [];
    const out: Address[] = [];
    const walk = (a: {name: string; address?: string; group?: Array<{name: string; address?: string}>}) => {
        if (a.group) a.group.forEach(walk);
        else if (a.address) out.push({name: a.name ?? "", address: a.address});
    };
    for (const o of list) o.value.forEach(walk);
    return out;
};

/** Picture type from the file's first bytes, because senders often label pictures wrongly. */
export const imageType = (b: Buffer): string | null => {
    const head = b.subarray(0, 12).toString("latin1");
    if (head.startsWith("\x89PNG")) return "image/png";
    if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
    if (/^GIF8[79]a/.test(head)) return "image/gif";
    if (/^RIFF[\s\S]{4}WEBP/.test(head)) return "image/webp";
    if (/^[\s\S]{4}ftypavi[fs]/.test(head)) return "image/avif";
    if (head.startsWith("BM")) return "image/bmp";
    if (head.startsWith("\0\0\x01\0")) return "image/x-icon";
    return null;
};

/** "cid:" references vary in capitals, encoding and brackets between mail programs. */
const cidKey = (s: string): string => {
    let out = s.replace(/&amp;/g, "&");
    try {
        out = decodeURIComponent(out);
    } catch {
        /* a stray % */
    }
    return out.trim().replace(/^<|>$/g, "").toLowerCase();
};

/** Put pictures that were sent inside the message into its HTML. Returns the ids that were used. */
const embedPictures = (html: string, parts: Array<{contentId?: string; content: Buffer}>): {html: string; used: Set<string>} => {
    const byId = new Map(parts.filter((a) => a.contentId).map((a) => [cidKey(a.contentId!), a.content]));
    const used = new Set<string>();
    const out = html.replace(/\bcid:([^'"\s<>)]{1,256})/gi, (whole, ref: string) => {
        const id = cidKey(ref);
        const content = byId.get(id);
        const type = content && imageType(content);
        if (!content || !type) return whole;
        used.add(id);
        return `data:${type};base64,${content.toString("base64")}`;
    });
    return {html: out, used};
};

export interface ParsedMessage {
    from: Address[];
    to: Address[];
    cc: Address[];
    bcc: Address[];
    replyTo: Address[];
    subject: string;
    date: number;
    messageId: string;
    references: string[];
    inReplyTo: string;
    html: string | null;
    text: string;
    textAsHtml: string;
    /** Sanitised HTML for quoting (filled by MailService). */
    quoteHtml: string;
    attachments: Array<{name: string; mime: string; size: number; inline: boolean; content: Buffer; contentId: string}>;
}

export const parseMessage = async (raw: Buffer): Promise<ParsedMessage> => {
    const p: ParsedMail = await simpleParser(raw, {keepCidLinks: true});
    const body = typeof p.html === "string" ? embedPictures(p.html, p.attachments) : null;
    const refs = Array.isArray(p.references) ? p.references : p.references ? p.references.split(/\s+/) : [];
    let n = 0;
    return {
        from: toAddresses(p.from),
        to: toAddresses(p.to),
        cc: toAddresses(p.cc),
        bcc: toAddresses(p.bcc),
        replyTo: toAddresses(p.replyTo),
        subject: p.subject ?? "",
        date: p.date ? p.date.getTime() : 0,
        messageId: p.messageId ?? "",
        references: refs.filter(Boolean),
        inReplyTo: p.inReplyTo ?? "",
        html: body?.html ?? null,
        text: p.text ?? "",
        textAsHtml: p.textAsHtml ?? "",
        quoteHtml: "",
        attachments: p.attachments.map((a) => {
            n++;
            // Already visible in the body: not listed as an attachment, unless the sender marked it as one.
            const shown = !!a.contentId && !!body?.used.has(cidKey(a.contentId));
            const inline = a.contentType.startsWith("image/") && (a.contentDisposition === "inline" ? !!a.related || shown : shown && a.contentDisposition !== "attachment");
            return {
                name: (a.filename || `attachment-${n}${a.contentType === "message/rfc822" ? ".eml" : ""}`).replace(/[\u0000-\u001f]/g, ""),
                mime: a.contentType || "application/octet-stream",
                size: a.size ?? a.content.length,
                inline,
                content: a.content,
                contentId: a.contentId ?? "",
            };
        }),
    };
};

export interface BuiltMessage {
    raw: Buffer;
    recipients: string[];
}

/**
 * Build an RFC 5322 message from the compose form. Drafts always keep the Bcc header. Sent mail
 * keeps it only with `keepBcc`, for Gmail: its API has no envelope, so it reads the recipients from
 * the headers and removes Bcc itself before delivery. SMTP must never get the header.
 */
export const buildMessage = async (data: ComposeData, from: Address, forDraft: boolean, keepBcc = forDraft): Promise<BuiltMessage> => {
    const to = parseRecipients(data.to);
    const cc = parseRecipients(data.cc);
    const bcc = parseRecipients(data.bcc);
    const bad = [...to.invalid, ...cc.invalid, ...bcc.invalid];
    if (bad.length && !forDraft) throw new Error(`Check these addresses: ${bad.slice(0, 3).join(", ")}`);
    const recipients = [...to.list, ...cc.list, ...bcc.list].map((a) => a.address);
    if (!recipients.length && !forDraft) throw new Error("Add at least one recipient.");
    const domain = from.address.split("@")[1] || "localhost";
    const composer = new MailComposer({
        from: {name: from.name, address: from.address},
        to: to.list.map((a) => ({name: a.name, address: a.address})),
        cc: cc.list.map((a) => ({name: a.name, address: a.address})),
        bcc: bcc.list.map((a) => ({name: a.name, address: a.address})),
        subject: data.subject,
        ...(data.plain ? {text: data.text} : {html: data.html, text: data.text}),
        attachments: data.attachments.map((a) => ({filename: a.name, contentType: a.mime || undefined, content: Buffer.from(a.data)})),
        ...(data.inReplyTo ? {inReplyTo: data.inReplyTo} : {}),
        ...(data.references.length ? {references: data.references} : {}),
        date: new Date(),
        messageId: `<${crypto.randomUUID()}@${domain}>`,
        headers: {"X-Mailer": undefined as unknown as string},
    } as never);
    const node = composer.compile();
    (node as unknown as {keepBcc: boolean}).keepBcc = keepBcc;
    const raw = await node.build();
    return {raw, recipients};
};
