/**
 * Safe display of message bodies.
 *
 *  - HTML is cleaned with sanitize-html (no scripts, frames, forms, objects,
 *    event handlers or javascript: links).
 *  - The result is served from cstation://mail/<random id> with a Content
 *    Security Policy that forbids every network request and every script; the
 *    page is shown in a sandboxed iframe without script permission.
 *  - Remote images are removed unless the user allows them. When allowed, Central
 *    Station downloads them itself (no cookies, no referrer) and embeds them as
 *    data: URLs, so the message page still never touches the network.
 *  - Pages live in memory only and are dropped when no longer shown.
 */

import crypto from "node:crypto";
import sanitizeHtml from "sanitize-html";

import type {ParsedMessage} from "./mime.js";
import type {Fetcher} from "./providers/types.js";

export const MAIL_CSP = [
    "default-src 'none'",
    "img-src data:",
    "style-src 'unsafe-inline'",
    "font-src data:",
    "media-src 'none'",
    "script-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors cstation://app",
].join("; ");

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_REMOTE_IMAGES = 60;

const ALLOWED_TAGS = [
    ...sanitizeHtml.defaults.allowedTags,
    "img", "style", "center", "font", "span", "div", "u", "s", "strike", "small", "big", "sub", "sup", "hr", "br", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "colgroup", "col",
].filter((t) => !["script", "iframe", "object", "embed", "form", "input", "button", "textarea", "select", "link", "meta", "base", "svg", "math"].includes(t));

const COMMON_ATTRS = ["style", "class", "align", "valign", "width", "height", "bgcolor", "color", "dir", "border", "cellpadding", "cellspacing", "colspan", "rowspan", "face", "size", "title", "lang", "role", "background"];

export interface CleanResult {
    html: string;
    blocked: number;
    remote: string[];
}

/** Clean an e-mail's HTML. Remote images are listed (for optional loading) and removed. Exported for tests. */
export const cleanHtml = (input: string, allowRemote: boolean): CleanResult => {
    const remote: string[] = [];
    let blocked = 0;
    const html = sanitizeHtml(input, {
        allowedTags: ALLOWED_TAGS,
        allowVulnerableTags: true, // <style> is needed for e-mail layout; the page's CSP blocks all loading
        allowedAttributes: {
            "*": COMMON_ATTRS,
            a: ["href", "name", "target", "rel", ...COMMON_ATTRS],
            img: ["src", "alt", "width", "height", "data-remote", ...COMMON_ATTRS],
            td: [...COMMON_ATTRS, "nowrap"],
            th: [...COMMON_ATTRS, "nowrap", "scope"],
            ol: ["start", "type"],
            font: ["color", "face", "size"],
        },
        allowedSchemes: ["http", "https", "mailto", "tel"],
        allowedSchemesByTag: {img: ["data", "http", "https"]},
        allowProtocolRelative: false,
        disallowedTagsMode: "discard",
        nonTextTags: ["script", "textarea", "option", "noscript", "title", "head"],
        parseStyleAttributes: false,
        transformTags: {
            a: (tagName, attribs) => {
                const out: Record<string, string> = {...attribs};
                if (out["href"]) {
                    out["target"] = "_blank";
                    out["rel"] = "noopener noreferrer";
                    out["title"] = out["href"].slice(0, 400);
                }
                return {tagName, attribs: out};
            },
            img: (tagName, attribs) => {
                const out: Record<string, string> = {...attribs};
                const src = (out["src"] ?? "").trim();
                if (/^https?:/i.test(src)) {
                    if (allowRemote && remote.length < MAX_REMOTE_IMAGES) {
                        out["data-remote"] = String(remote.length);
                        remote.push(src);
                    } else blocked++;
                    delete out["src"];
                } else if (src && !/^data:image\/(png|jpe?g|gif|webp|bmp);base64,/i.test(src)) {
                    delete out["src"];
                }
                delete out["background"];
                return {tagName, attribs: out};
            },
            "*": (tagName, attribs) => {
                const out: Record<string, string> = {...attribs};
                if (out["background"]) {
                    delete out["background"];
                    blocked++;
                }
                return {tagName, attribs: out};
            },
        },
    });
    return {html, blocked, remote};
};

/** Fetch remote images (no cookies, no referrer) and turn them into data: URLs. */
export const inlineRemoteImages = async (html: string, remote: string[], fetcher: Fetcher): Promise<string> => {
    const results = await Promise.all(
        remote.map(async (url) => {
            try {
                const ctl = new AbortController();
                const timer = setTimeout(() => ctl.abort(), 12_000);
                const res = await fetcher(url, {signal: ctl.signal, credentials: "omit", referrerPolicy: "no-referrer", headers: {accept: "image/*"}} as RequestInit);
                clearTimeout(timer);
                const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
                if (!res.ok || !/^image\/(png|jpeg|gif|webp|bmp|x-icon|vnd\.microsoft\.icon)$/.test(type)) return null;
                const buf = Buffer.from(await res.arrayBuffer());
                if (buf.length > MAX_IMAGE_BYTES) return null;
                return `data:${type};base64,${buf.toString("base64")}`;
            } catch {
                return null;
            }
        }),
    );
    return html.replace(/data-remote="(\d+)"/g, (_m, i: string) => {
        const data = results[Number(i)];
        return data ? `src="${data}"` : "";
    });
};

const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface BodyTheme {
    text: string;
    background: string;
    link: string;
    mode: "light" | "dark";
}

/** Wrap a cleaned body into the complete page served to the iframe. */
export const pageFor = (body: string, isHtml: boolean, theme: BodyTheme): string => {
    // HTML e-mails are designed for a light page; keep them on "paper". Plain text follows the theme.
    const bg = isHtml ? "#ffffff" : theme.background;
    const fg = isHtml ? "#1f1f1f" : theme.text;
    const link = isHtml ? "#1a56c4" : theme.link;
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="${isHtml ? "light" : theme.mode}"><meta name="referrer" content="no-referrer"><style>
html{background:${bg}}
body{margin:0;padding:20px 24px;color:${fg};font:14px/1.55 "Segoe UI",system-ui,"Noto Sans",sans-serif;overflow-wrap:anywhere;word-break:break-word}
a{color:${link}}
img{max-width:100%;height:auto}
pre,code{white-space:pre-wrap}
blockquote{margin:0 0 0 4px;padding-left:12px;border-left:3px solid ${isHtml ? "#d0d0d0" : theme.link}55}
.cs-text{white-space:normal}
table{max-width:100%}
</style></head><body>${isHtml ? body : `<div class="cs-text">${body}</div>`}</body></html>`;
};

export interface RenderedBody {
    page: string;
    blocked: number;
    quoteHtml: string;
}

export const renderBody = async (msg: ParsedMessage, allowRemote: boolean, theme: BodyTheme, fetcher: Fetcher): Promise<RenderedBody> => {
    if (msg.html) {
        const clean = cleanHtml(msg.html, allowRemote);
        const body = allowRemote && clean.remote.length ? await inlineRemoteImages(clean.html, clean.remote, fetcher) : clean.html;
        // For quoting: same cleaning, never with remote images.
        const quote = allowRemote ? cleanHtml(msg.html, false).html : clean.html;
        return {page: pageFor(body, true, theme), blocked: clean.blocked, quoteHtml: quote.replace(/<style[\s\S]*?<\/style>/gi, "")};
    }
    const textHtml = msg.textAsHtml ? cleanHtml(msg.textAsHtml, false).html : `<p>${escapeHtml(msg.text).replace(/\n/g, "<br>")}</p>`;
    return {page: pageFor(textHtml, false, theme), blocked: 0, quoteHtml: textHtml};
};

/** In-memory store of rendered pages, served via cstation://mail/<id>. */
export class MailPages {
    private readonly pages = new Map<string, {html: string; at: number}>();
    private static readonly MAX = 40;

    put(html: string): string {
        const id = crypto.randomUUID();
        this.pages.set(id, {html, at: Date.now()});
        if (this.pages.size > MailPages.MAX) {
            const oldest = [...this.pages.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, this.pages.size - MailPages.MAX);
            for (const [k] of oldest) this.pages.delete(k);
        }
        return id;
    }

    get(id: string): string | null {
        return this.pages.get(id)?.html ?? null;
    }

    bytes(): number {
        let n = 0;
        for (const p of this.pages.values()) n += p.html.length * 2;
        return n;
    }

    clear(): void {
        this.pages.clear();
    }
}
