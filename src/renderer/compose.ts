/** Compose window: new message, reply, forward or draft. */

import type {ShellTheme, ShellToast} from "../shared/ipc.js";
import {parseRecipients, type ComposeData, type ComposeInit, type OutgoingAttachment} from "../shared/mail.js";
import {COMPOSE_FONTS, COMPOSE_SIZES, composeFont, type Prefs} from "../shared/prefs.js";
import {applyThemeVars, availableFonts, bridge, errorText, fontLabel, formatBytes, h, icon, iconButton, invoke, modal, promptText} from "./dom.js";
import {setIcon, type IconName} from "./icons.js";

const page = document.getElementById("page") as HTMLElement;
const MAX_TOTAL = 25 * 1024 * 1024;
const AUTOSAVE_MS = 90_000;

let init: ComposeInit | null = null;
let data: ComposeData;
let attachments: OutgoingAttachment[] = [];
let dirty = false;
let busy = false;
let autosave: ReturnType<typeof setTimeout> | null = null;
/** Font and size of the whole message (ids from COMPOSE_FONTS, points); empty: the recipient's mail program decides. */
let msgFont = "";
let msgSize = 0;

const toast = (t: ShellToast): void => {
    const host = document.getElementById("toasts") as HTMLElement;
    const ic = h("span", {class: "t-icon"});
    setIcon(ic, t.kind === "success" ? "check" : t.kind === "error" ? "error" : t.kind === "warning" ? "warning" : "info");
    const el = h("div", {class: `toast ${t.kind}`}, ic, h("div", {class: "t-msg"}, t.message), iconButton("close", "Dismiss", () => el.remove()));
    host.append(el);
    setTimeout(() => el.remove(), t.kind === "error" ? 10000 : 6000);
};

// ------------------------------------------------------------------ elements

const from = h("select", {"aria-label": "From"}) as HTMLSelectElement;
const to = h("input", {type: "text", "aria-label": "To", autocomplete: "off", spellcheck: "false"}) as HTMLInputElement;
const cc = h("input", {type: "text", "aria-label": "Cc", autocomplete: "off", spellcheck: "false"}) as HTMLInputElement;
const bcc = h("input", {type: "text", "aria-label": "Bcc", autocomplete: "off", spellcheck: "false"}) as HTMLInputElement;
const subject = h("input", {type: "text", "aria-label": "Subject"}) as HTMLInputElement;
const editor = h("div", {class: "editor", contenteditable: "true", role: "textbox", "aria-multiline": "true", "aria-label": "Message"}) as HTMLDivElement;
const plain = h("textarea", {class: "plain-editor", "aria-label": "Message"}) as HTMLTextAreaElement;
const body = h("div", {class: "c-body"});
const attList = h("div", {class: "c-atts"});
const status = h("span", {class: "status"});
const ccRow = h("div", {class: "c-row", hidden: true}, h("label", null, "Cc"), cc);
const bccRow = h("div", {class: "c-row", hidden: true}, h("label", null, "Bcc"), bcc);
const sendBtn = h("button", {class: "btn primary", title: "Send (Ctrl+Enter)"}, icon("send"), "Send") as HTMLButtonElement;
const plainBtn = h("button", {class: "btn ghost", title: "Switch between formatted and plain text"}, "Plain text") as HTMLButtonElement;

/**
 * Copy quoted HTML into the editor without anything executable (the page's CSP blocks scripts as well).
 * A draft saved here comes wrapped in the message's font: that becomes the font setting again.
 */
const setEditorHtml = (html: string): void => {
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
    const wrap = doc.body.firstElementChild;
    if (wrap?.classList.contains("cs-body") && doc.body.children.length === 1 && !doc.body.textContent?.replace(wrap.textContent ?? "", "").trim()) {
        // Saved drafts come back cleaned, without the data- attributes: then the style says it.
        const style = wrap.getAttribute("style") ?? "";
        const family = /font-family:\s*['"]?([^,'";]+)/i.exec(style)?.[1]?.trim().toLowerCase();
        msgFont = composeFont(wrap.getAttribute("data-font") ?? "")?.id ?? COMPOSE_FONTS.find((f) => f.label.toLowerCase() === family)?.id ?? "";
        const size = Number(wrap.getAttribute("data-size") || /font-size:\s*(\d+)pt/i.exec(style)?.[1]);
        msgSize = (COMPOSE_SIZES as readonly number[]).includes(size) ? size : 0;
        doc.body.replaceChildren(...wrap.childNodes);
    }
    doc.querySelectorAll("script, iframe, object, embed, form, input, button, textarea, select, link, meta, base, style").forEach((n) => n.remove());
    doc.querySelectorAll("*").forEach((el) => {
        for (const a of [...el.attributes]) {
            if (/^on/i.test(a.name) || ((a.name === "href" || a.name === "src") && /^\s*(javascript|vbscript):/i.test(a.value))) el.removeAttribute(a.name);
        }
    });
    editor.replaceChildren(...[...doc.body.childNodes].map((n) => document.importNode(n, true)));
};

const markDirty = (): void => {
    if (!dirty) {
        dirty = true;
        void invoke("compose:state", true);
    }
    status.textContent = "";
    if (autosave) clearTimeout(autosave);
    autosave = setTimeout(() => void save(true), AUTOSAVE_MS);
};

for (const el of [to, cc, bcc, subject, editor, plain]) el.addEventListener("input", markDirty);
from.addEventListener("change", markDirty);
for (const el of [to, cc, bcc]) el.addEventListener("blur", () => el.classList.toggle("invalid", parseRecipients(el.value).invalid.length > 0));
subject.addEventListener("input", () => (document.title = subject.value || "New message"));

// ------------------------------------------------------------------ formatting

const exec = (cmd: string, value?: string) => {
    editor.focus();
    document.execCommand(cmd, false, value);
    markDirty();
};

const tool = (name: IconName, title: string, run: () => void): HTMLButtonElement => {
    const b = iconButton(name, title, run);
    b.addEventListener("mousedown", (e) => e.preventDefault());
    return b;
};

const link = async (): Promise<void> => {
    const sel = window.getSelection();
    const range = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    const url = await promptText("Insert link", "Web address", "https://");
    if (!url || !/^(https?:|mailto:)/i.test(url.trim())) return;
    editor.focus();
    if (range && sel) {
        sel.removeAllRanges();
        sel.addRange(range);
    }
    if (range && !range.collapsed) exec("createLink", url.trim());
    else exec("insertHTML", `<a href="${url.trim().replace(/"/g, "&quot;")}">${url.trim().replace(/</g, "&lt;")}</a>`);
};

// ------------------------------------------------------------------ fonts

const fontSel = h("select", {class: "c-font", "aria-label": "Font", title: "Font: for the selected text, or for the whole message when nothing is selected"}) as HTMLSelectElement;
const sizeSel = h("select", {class: "c-size", "aria-label": "Text size", title: "Text size: for the selected text, or for the whole message when nothing is selected"}) as HTMLSelectElement;
/** The text selected in the editor when a picker was opened (opening it moves the focus away). */
let pickedRange: Range | null = null;

const fillPickers = (): void => {
    fontSel.replaceChildren(
        h("option", {value: ""}, "Default font"),
        ...availableFonts().map((f) => {
            const o = h("option", {value: f.id}, fontLabel(f));
            o.style.fontFamily = f.stack;
            return o;
        }),
    );
    sizeSel.replaceChildren(h("option", {value: ""}, "Default size"), ...COMPOSE_SIZES.map((n) => h("option", {value: String(n)}, `${n} pt`)));
};

const showMessageFont = (): void => {
    editor.style.fontFamily = composeFont(msgFont)?.stack ?? "";
    editor.style.fontSize = msgSize ? `${msgSize}pt` : "";
    // A font the computer no longer has (a draft from elsewhere) is still kept for sending.
    if (msgFont && ![...fontSel.options].some((o) => o.value === msgFont)) fontSel.append(h("option", {value: msgFont}, composeFont(msgFont)?.label ?? msgFont));
    fontSel.value = msgFont;
    sizeSel.value = msgSize ? String(msgSize) : "";
};

for (const sel of [fontSel, sizeSel]) {
    sel.addEventListener("focus", () => {
        const s = window.getSelection();
        const r = s && s.rangeCount ? s.getRangeAt(0) : null;
        pickedRange = r && !r.collapsed && editor.contains(r.commonAncestorContainer) ? r.cloneRange() : null;
    });
}

/** Run a formatting command on the text that was selected before the picker took the focus. */
const onPicked = (cmd: string, value: string): void => {
    if (!pickedRange) return;
    editor.focus();
    const s = window.getSelection();
    s?.removeAllRanges();
    s?.addRange(pickedRange);
    document.execCommand("styleWithCSS", false, "false");
    document.execCommand(cmd, false, value);
    pickedRange = null;
    markDirty();
};

fontSel.addEventListener("change", () => {
    const f = composeFont(fontSel.value);
    if (pickedRange) {
        if (f) onPicked("fontName", f.stack);
    } else {
        msgFont = f ? f.id : "";
        markDirty();
    }
    showMessageFont();
});

sizeSel.addEventListener("change", () => {
    const n = Number(sizeSel.value);
    if (pickedRange) {
        if (n) {
            // The command only knows sizes 1 to 7: mark with 7, then give those the size in points.
            onPicked("fontSize", "7");
            editor.querySelectorAll<HTMLElement>('font[size="7"]').forEach((el) => {
                el.removeAttribute("size");
                el.style.fontSize = `${n}pt`;
            });
        }
    } else {
        msgSize = n || 0;
        markDirty();
    }
    showMessageFont();
});

/** The message as sent: wrapped in its font and size, which recipients see if they have the font (with look-alikes otherwise). */
const messageHtml = (): string => {
    const f = composeFont(msgFont);
    if (!f && !msgSize) return editor.innerHTML;
    const style = [f ? `font-family: ${f.stack}` : "", msgSize ? `font-size: ${msgSize}pt` : ""].filter(Boolean).join("; ");
    return `<div class="cs-body" data-font="${f ? f.id : ""}" data-size="${msgSize || ""}" style="${style}">${editor.innerHTML}</div>`;
};

const formatTools = h(
    "span",
    {style: {display: "contents"}},
    fontSel,
    sizeSel,
    h("span", {class: "sep"}),
    tool("bold", "Bold (Ctrl+B)", () => exec("bold")),
    tool("italic", "Italic (Ctrl+I)", () => exec("italic")),
    tool("underline", "Underline (Ctrl+U)", () => exec("underline")),
    h("span", {class: "sep"}),
    tool("list", "Bulleted list", () => exec("insertUnorderedList")),
    tool("quote", "Quote", () => exec("formatBlock", "blockquote")),
    tool("link", "Insert link", () => void link()),
    tool("clearFormat", "Clear formatting", () => exec("removeFormat")),
);

const setPlain = async (on: boolean): Promise<void> => {
    if (on === data.plain) return;
    if (on) {
        if (editor.innerHTML.trim() && /<(b|i|u|a|ul|ol|blockquote|img|table|strong|em)\b/i.test(editor.innerHTML)) {
            const r = await modal("Switch to plain text?", "Formatting, links and pictures in the message are removed.", [
                {label: "Cancel", value: "no"},
                {label: "Switch", value: "yes", primary: true},
            ]);
            if (r !== "yes") return;
        }
        plain.value = editor.innerText.replace(/\n{3,}/g, "\n\n");
    } else {
        setEditorHtml(plain.value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>"));
    }
    data.plain = on;
    showEditor();
    markDirty();
};

const showEditor = (): void => {
    body.replaceChildren(data.plain ? plain : editor);
    formatTools.hidden = data.plain;
    formatTools.style.display = data.plain ? "none" : "contents";
    plainBtn.textContent = data.plain ? "Formatted text" : "Plain text";
};
plainBtn.addEventListener("click", () => void setPlain(!data.plain));

// ------------------------------------------------------------------ attachments

const totalSize = (): number => attachments.reduce((n, a) => n + a.data.byteLength, 0);

const renderAttachments = (): void => {
    attList.replaceChildren(
        ...attachments.map((a, i) =>
            h(
                "div",
                {class: "att", title: a.name},
                icon("file"),
                h("span", {class: "a-name"}, a.name),
                h("span", {class: "a-size"}, formatBytes(a.data.byteLength)),
                iconButton("close", "Remove", () => {
                    attachments.splice(i, 1);
                    renderAttachments();
                    markDirty();
                }),
            ),
        ),
    );
};

const addFiles = (files: OutgoingAttachment[]): void => {
    for (const f of files) {
        if (totalSize() + f.data.byteLength > MAX_TOTAL) {
            toast({kind: "warning", message: `${f.name} was not added: attachments are limited to ${formatBytes(MAX_TOTAL)} in total, what most providers accept.`});
            continue;
        }
        attachments.push(f);
    }
    renderAttachments();
    markDirty();
};

const pick = async (): Promise<void> => {
    try {
        addFiles(await invoke<OutgoingAttachment[]>("compose:pick-files"));
    } catch (e) {
        toast({kind: "error", message: errorText(e)});
    }
};

let dropHint: HTMLElement | null = null;
document.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    if (!dropHint) {
        dropHint = h("div", {class: "drop-hint"}, "Drop files to attach them");
        body.append(dropHint);
    }
});
document.addEventListener("dragleave", (e) => {
    if (e.relatedTarget === null) {
        dropHint?.remove();
        dropHint = null;
    }
});
document.addEventListener("drop", (e) => {
    dropHint?.remove();
    dropHint = null;
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    void Promise.all(files.slice(0, 50).map(async (f) => ({name: f.name, mime: f.type, data: new Uint8Array(await f.arrayBuffer())}))).then(addFiles);
});

// ------------------------------------------------------------------ send / save

const collect = (): ComposeData => ({
    ...data,
    accountId: from.value,
    to: to.value.trim(),
    cc: cc.value.trim(),
    bcc: bcc.value.trim(),
    subject: subject.value,
    html: data.plain ? "" : messageHtml(),
    text: data.plain ? plain.value : editor.innerText,
    attachments,
});

const setBusy = (on: boolean, text = ""): void => {
    busy = on;
    sendBtn.disabled = on;
    status.textContent = text;
};

const save = async (auto = false): Promise<boolean> => {
    if (busy || (auto && !dirty)) return false;
    setBusy(true, "Saving draft…");
    try {
        const id = await invoke<string | null>("compose:save", collect());
        data.draftId = id ?? data.draftId;
        dirty = false;
        setBusy(false, `Draft saved at ${new Date().toLocaleTimeString("en-GB", {hour: "2-digit", minute: "2-digit"})}`);
        return true;
    } catch (e) {
        setBusy(false, "");
        toast({kind: "error", message: `Could not save the draft: ${errorText(e)}`});
        return false;
    }
};

const send = async (): Promise<void> => {
    if (busy) return;
    const lists = [to, cc, bcc].map((el) => parseRecipients(el.value));
    const invalid = lists.flatMap((l) => l.invalid);
    if (invalid.length) {
        toast({kind: "error", message: `Check these addresses: ${invalid.join(", ")}`});
        return;
    }
    if (!lists.some((l) => l.list.length)) {
        toast({kind: "error", message: "Add at least one recipient."});
        to.focus();
        return;
    }
    if (!subject.value.trim()) {
        const r = await modal("Send without a subject?", "This message has no subject.", [
            {label: "Cancel", value: "no"},
            {label: "Send anyway", value: "yes", primary: true},
        ]);
        if (r !== "yes") return subject.focus();
    }
    const text = (data.plain ? plain.value : editor.innerText).toLowerCase();
    if (!attachments.length && /\b(attached|attachment|enclosed)\b/.test(text.split(/\n-- \n/)[0] ?? "")) {
        const r = await modal("Forgot an attachment?", "The message mentions an attachment, but nothing is attached.", [
            {label: "Attach files", value: "attach"},
            {label: "Send anyway", value: "yes", primary: true},
        ]);
        if (r === "attach") return void pick();
        if (r !== "yes") return;
    }
    if (autosave) clearTimeout(autosave);
    setBusy(true, "Sending…");
    try {
        await invoke("compose:send", collect());
        // The main process closes this window when the message has gone.
    } catch (e) {
        setBusy(false, "");
        toast({kind: "error", message: `Not sent: ${errorText(e)}`});
    }
};

const discard = async (): Promise<void> => {
    if (dirty || data.draftId) {
        const r = await modal("Discard this message?", data.draftId ? "The saved draft is deleted as well." : "What you have written is lost.", [
            {label: "Cancel", value: "no"},
            {label: "Discard", value: "yes", danger: true},
        ]);
        if (r !== "yes") return;
    }
    if (autosave) clearTimeout(autosave);
    dirty = false;
    await invoke("compose:state", false);
    await invoke("compose:discard", data.accountId, data.draftId).catch((e) => toast({kind: "error", message: errorText(e)}));
};

sendBtn.addEventListener("click", () => void send());

document.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === "Enter") {
        e.preventDefault();
        void send();
    } else if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save();
    } else if (mod && e.key.toLowerCase() === "k" && !data.plain) {
        e.preventDefault();
        void link();
    }
});

// ------------------------------------------------------------------ start

const build = (i: ComposeInit, prefs: Prefs | null): void => {
    data = {...i.data};
    msgFont = prefs?.writing.font ?? "";
    msgSize = prefs?.writing.size ?? 0;
    fillPickers();
    attachments = [...i.data.attachments];
    for (const a of i.accounts) {
        if (a.kind === "web") continue;
        from.append(h("option", {value: a.id}, a.name ? `${a.name} <${a.email}>` : a.email));
    }
    from.value = data.accountId;
    to.value = data.to;
    cc.value = data.cc;
    bcc.value = data.bcc;
    subject.value = data.subject;
    ccRow.hidden = !data.cc;
    bccRow.hidden = !data.bcc;
    if (data.plain) plain.value = data.text;
    else setEditorHtml(data.html);
    document.title = data.subject || "New message";

    const showCc = h("button", {class: "btn ghost", hidden: !ccRow.hidden, on: {click: () => ((ccRow.hidden = false), (showCc.hidden = true), cc.focus())}}, "Cc");
    const showBcc = h("button", {class: "btn ghost", hidden: !bccRow.hidden, on: {click: () => ((bccRow.hidden = false), (showBcc.hidden = true), bcc.focus())}}, "Bcc");

    page.replaceChildren(
        h(
            "div",
            {class: "compose-head"},
            h("div", {class: "c-row"}, h("label", null, "From"), from),
            h("div", {class: "c-row"}, h("label", null, "To"), to, showCc, showBcc),
            ccRow,
            bccRow,
            h("div", {class: "c-row"}, h("label", null, "Subject"), subject),
        ),
        h("div", {class: "c-tools"}, formatTools, h("span", {class: "spacer"}), plainBtn),
        body,
        attList,
        h(
            "div",
            {class: "c-foot"},
            sendBtn,
            h("button", {class: "btn ghost", title: "Attach files", on: {click: () => void pick()}}, icon("paperclip"), "Attach"),
            status,
            h("button", {class: "btn ghost", title: "Save draft (Ctrl+S)", on: {click: () => void save()}}, "Save draft"),
            iconButton("trash", "Discard", () => void discard()),
        ),
    );
    showEditor();
    showMessageFont();
    renderAttachments();
    // Cursor where you start typing: To for new messages and forwards, the body for replies.
    if (!to.value) to.focus();
    else if (!subject.value) subject.focus();
    else if (data.plain) {
        plain.focus();
        plain.setSelectionRange(0, 0);
    } else {
        editor.focus();
        const r = document.createRange();
        r.setStart(editor, 0);
        r.collapse(true);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(r);
    }
};

const b = bridge();
b.on("shell:theme", (p) => applyThemeVars(p as ShellTheme));
b.on("shell:toast", (p) => toast(p as ShellToast));
b.on("compose:command", (cmd) => {
    if (cmd === "save-and-close") {
        void save().then((ok) => {
            if (ok) void invoke("window:close");
            else void invoke("compose:state", true);
        });
    }
});

void (async () => {
    const [i, prefs] = await Promise.all([invoke<ComposeInit | null>("compose:init"), invoke<Prefs>("prefs:get").catch(() => null)]);
    init = i;
    if (!init) {
        page.replaceChildren(h("div", {class: "reader-empty"}, "This message could not be opened."));
        return;
    }
    build(init, prefs);
})();
