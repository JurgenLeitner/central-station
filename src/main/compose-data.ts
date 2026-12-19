/** Prepare the compose form for new messages, replies, forwards, drafts and mailto: links. */

import {formatAddress, prefixSubject, recipientsToString, type Address, type ComposeData, type ComposeMode} from "../shared/mail.js";
import type {ParsedMessage} from "./mime.js";

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const dateLine = (ms: number): string =>
    ms ? new Date(ms).toLocaleString("en-GB", {weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit"}) : "";

const signatureHtml = (sig: string): string => (sig.trim() ? `<p><br></p><div class="cs-signature">-- <br>${esc(sig).replace(/\n/g, "<br>")}</div>` : "");
const signatureText = (sig: string): string => (sig.trim() ? `\n\n-- \n${sig}` : "");

export const emptyCompose = (accountId: string): ComposeData => ({
    accountId,
    to: "",
    cc: "",
    bcc: "",
    subject: "",
    html: "",
    text: "",
    plain: false,
    attachments: [],
    inReplyTo: "",
    references: [],
    draftId: null,
});

export const newMessage = (accountId: string, signature: string): ComposeData => ({...emptyCompose(accountId), html: `<p><br></p>${signatureHtml(signature)}`, text: signatureText(signature)});

const withoutSelf = (list: Address[], self: string): Address[] => {
    const seen = new Set<string>();
    return list.filter((a) => {
        const k = a.address.toLowerCase();
        if (k === self.toLowerCase() || seen.has(k)) return false;
        seen.add(k);
        return true;
    });
};

const quoteText = (text: string): string =>
    text
        .split(/\r?\n/)
        .map((l) => `> ${l}`)
        .join("\n");

export const replyData = (mode: Exclude<ComposeMode, "new" | "draft">, accountId: string, selfEmail: string, signature: string, msg: ParsedMessage): ComposeData => {
    const base = emptyCompose(accountId);
    const from = msg.from[0] ? formatAddress(msg.from[0]) : "";
    if (mode === "forward") {
        const header = [
            "---------- Forwarded message ----------",
            `From: ${from}`,
            `Date: ${dateLine(msg.date)}`,
            `Subject: ${msg.subject}`,
            `To: ${recipientsToString(msg.to)}`,
            ...(msg.cc.length ? [`Cc: ${recipientsToString(msg.cc)}`] : []),
        ];
        return {
            ...base,
            subject: prefixSubject("Fwd", msg.subject),
            html: `<p><br></p>${signatureHtml(signature)}<p><br></p><div class="cs-forward">${header.map(esc).join("<br>")}<br><br>${msg.quoteHtml}</div>`,
            text: `${signatureText(signature)}\n\n${header.join("\n")}\n\n${msg.text}`,
            attachments: msg.attachments.filter((a) => !a.inline).map((a) => ({name: a.name, mime: a.mime, data: new Uint8Array(a.content)})),
        };
    }
    const replyTo = msg.replyTo.length ? msg.replyTo : msg.from;
    let to: Address[] = replyTo;
    let cc: Address[] = [];
    if (mode === "reply-all") {
        to = withoutSelf([...replyTo, ...msg.to], selfEmail);
        if (!to.length) to = replyTo;
        const toSet = new Set(to.map((a) => a.address.toLowerCase()));
        cc = withoutSelf(msg.cc, selfEmail).filter((a) => !toSet.has(a.address.toLowerCase()));
    }
    const intro = `On ${dateLine(msg.date)}, ${from} wrote:`;
    return {
        ...base,
        to: recipientsToString(to),
        cc: recipientsToString(cc),
        subject: prefixSubject("Re", msg.subject),
        html: `<p><br></p>${signatureHtml(signature)}<p><br></p><p>${esc(intro)}</p><blockquote type="cite">${msg.quoteHtml}</blockquote>`,
        text: `${signatureText(signature)}\n\n${intro}\n${quoteText(msg.text)}`,
        inReplyTo: msg.messageId,
        references: [...msg.references, ...(msg.messageId ? [msg.messageId] : [])].slice(-20),
    };
};

export const draftData = (accountId: string, draftId: string, msg: ParsedMessage): ComposeData => ({
    accountId,
    to: recipientsToString(msg.to),
    cc: recipientsToString(msg.cc),
    bcc: recipientsToString(msg.bcc),
    subject: msg.subject,
    html: msg.quoteHtml,
    text: msg.text,
    plain: !msg.html,
    attachments: msg.attachments.filter((a) => !a.inline).map((a) => ({name: a.name, mime: a.mime, data: new Uint8Array(a.content)})),
    inReplyTo: msg.inReplyTo,
    references: msg.references,
    draftId,
});

/** mailto:a@b.c?subject=..&body=..&cc=.. Exported for tests. */
export const mailtoData = (accountId: string, signature: string, url: string): ComposeData => {
    const d = newMessage(accountId, signature);
    let u: URL;
    try {
        u = new URL(url);
    } catch {
        return d;
    }
    const to = decodeURIComponent(u.pathname || "");
    const p = u.searchParams;
    const body = p.get("body") ?? "";
    return {
        ...d,
        to: [to, p.get("to") ?? ""].filter(Boolean).join(", "),
        cc: p.get("cc") ?? "",
        bcc: p.get("bcc") ?? "",
        subject: p.get("subject") ?? "",
        html: body ? `<p>${esc(body).replace(/\n/g, "<br>")}</p>${signatureHtml(signature)}` : d.html,
        text: body ? `${body}${signatureText(signature)}` : d.text,
    };
};
