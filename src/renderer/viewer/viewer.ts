/**
 * Attachment viewer window chrome: toolbar, attachment list, find bar, notices.
 *
 * The attachment itself is rendered by an isolated frame on a different origin
 * (cstation://render). This page passes it the bytes with postMessage and never
 * inserts attachment content into its own document (only the file name, as text).
 */

import {formatSize, RENDER_ORIGIN, type PreviewFileMeta, type RenderCommand, type RenderEvent, type ViewerState, type ViewerTheme} from "../../shared/viewer.js";
import {localiseTitles} from "../../shared/keys.js";
import {h} from "../dom.js";
import {setIcon, type IconName} from "../icons.js";

interface ViewerBridge {
    invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
    on: (channel: string, listener: (payload: unknown) => void) => () => void;
}
const bridge = (window as unknown as {csViewer: ViewerBridge}).csViewer;
const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> => bridge.invoke(channel, ...args) as Promise<T>;

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const iframe = $<HTMLIFrameElement>("render");
const overlay = $("overlay");
const notice = $("notice");

const KIND_ICON: Record<string, IconName> = {archive: "folder", audio: "file", video: "file"};
const FINDABLE = new Set(["pdf", "docx", "sheet", "csv", "pptx", "text", "html"]);
const ZOOMABLE = new Set(["pdf", "docx", "sheet", "csv", "pptx", "text", "html", "image", "archive"]);

let state: ViewerState | null = null;
let theme: ViewerTheme | null = null;
let renderReady = false;
let pendingCommand: {cmd: RenderCommand; transfer: Transferable[]} | null = null;
let shownSeq = -1;
let current: PreviewFileMeta | null = null;
let rendered = false;
let filesOpen = false;
let pages = 0;
let markupShown = true;

// ------------------------------------------------------------------ render frame

// The frame may have loaded (and said "ready") before this script ran: ask again.
const ping = (): void => iframe.contentWindow?.postMessage({type: "ping"} satisfies RenderCommand, RENDER_ORIGIN);
iframe.addEventListener("load", ping);
queueMicrotask(ping);

const post = (cmd: RenderCommand, transfer: Transferable[] = []): void => {
    if (!renderReady || !iframe.contentWindow) {
        if (cmd.type === "load" || cmd.type === "unload") pendingCommand = {cmd, transfer};
        return;
    }
    iframe.contentWindow.postMessage(cmd, RENDER_ORIGIN, transfer);
};

window.addEventListener("message", (e: MessageEvent) => {
    if (e.origin !== RENDER_ORIGIN || e.source !== iframe.contentWindow) return;
    const ev = e.data as RenderEvent;
    switch (ev?.type) {
        case "ready":
            if (renderReady) break;
            renderReady = true;
            if (theme) post({type: "theme", theme});
            if (pendingCommand) {
                const p = pendingCommand;
                pendingCommand = null;
                post(p.cmd, p.transfer);
            }
            break;
        case "rendered":
            rendered = true;
            pages = ev.pages;
            hideOverlay();
            updateTools();
            if (ev.note) showNotice(ev.note, "info");
            break;
        case "failed":
            rendered = false;
            showProblem(ev.message);
            break;
        case "zoom":
            $("zoom-label").textContent = ev.label;
            break;
        case "page":
            pages = ev.pages;
            ($("page-input") as HTMLInputElement).value = String(ev.page);
            $("page-count").textContent = `/ ${ev.pages}`;
            updateTools();
            break;
        case "find":
            $("find-count").textContent = ($("find-input") as HTMLInputElement).value ? (ev.matches ? `${ev.current} of ${ev.matches}` : "No matches") : "";
            break;
        case "link":
            void invoke("viewer:open-link", String(ev.href));
            break;
        case "markup":
            markupShown = ev.shown;
            $("btn-markup").hidden = !ev.available;
            $("btn-markup").setAttribute("aria-pressed", String(ev.shown));
            break;
    }
});

// ------------------------------------------------------------------ chrome

const icon = (name: IconName): HTMLElement => {
    const s = h("span");
    setIcon(s, name);
    return (s.firstElementChild as HTMLElement) ?? s;
};

const setBtn = (id: string, name: IconName, label?: string): void => {
    const b = $(id);
    b.replaceChildren(icon(name));
    if (label) b.append(h("span", {class: "label"}, label));
};

const applyTheme = (t: ViewerTheme): void => {
    theme = t;
    const root = document.documentElement;
    for (const [k, v] of Object.entries(t.vars)) root.style.setProperty(k, v);
    root.dataset["mode"] = t.mode;
    post({type: "theme", theme: t});
};

const showOverlay = (content: Node): void => {
    overlay.replaceChildren(content);
    overlay.classList.add("show");
};
const hideOverlay = (): void => {
    overlay.classList.remove("show");
    overlay.replaceChildren();
};

const showNotice = (text: string, kind: "info" | "warn", actionLabel?: string, onAction?: () => void): void => {
    notice.replaceChildren(icon(kind === "warn" ? "warning" : "info"), h("span", null, text));
    if (actionLabel && onAction) notice.append(h("button", {class: "btn", on: {click: onAction}}, actionLabel));
    notice.append(h("button", {class: "icon-btn", title: "Dismiss", "aria-label": "Dismiss", on: {click: () => (notice.hidden = true)}}, icon("close")));
    notice.className = `notice ${kind === "warn" ? "warn" : ""}`;
    notice.hidden = false;
};

const loadingView = (message: string): Node => h("div", {class: "status"}, h("div", {class: "spinner", role: "progressbar", "aria-label": "Loading"}), h("div", null, message));

const actionButtons = (meta: PreviewFileMeta | null): Node => {
    const row = h("div", {class: "row"});
    row.append(h("button", {class: "btn primary", on: {click: () => void download()}}, icon("download"), "Download…"));
    if (meta && !meta.dangerous) row.append(h("button", {class: "btn", on: {click: () => confirmExternal()}}, icon("external"), "Open in another app…"));
    return row;
};

/** Shown for formats Central Station does not render, and when rendering fails. */
const showProblem = (reason: string): void => {
    const meta = current;
    const card = h(
        "div",
        {class: "card"},
        h("div", {class: "big-icon"}, icon(meta?.dangerous ? "warning" : "file")),
        h("h2", null, meta?.name ?? "Attachment"),
        h("p", null, meta ? `${meta.typeLabel} · ${formatSize(meta.size)}` : ""),
        h("p", null, reason),
        meta?.dangerous
            ? h("div", {class: "warning"}, "This is a program, script or shortcut. Central Station never runs or opens these. Download it only if you trust the sender and know what it is.")
            : h("div", {class: "warning"}, "Opening in another app saves a temporary copy for that app. Other apps may keep their own copies, recent-file lists or caches, which Central Station cannot remove."),
        actionButtons(meta),
    );
    showOverlay(card);
};

const showError = (message: string): void => {
    showOverlay(h("div", {class: "card"}, h("div", {class: "big-icon"}, icon("warning")), h("h2", null, "Couldn't open the attachment"), h("p", null, message)));
};

const updateTools = (): void => {
    const kind = current?.kind ?? "";
    const ok = rendered && !!current;
    $("grp-zoom").hidden = !(ok && ZOOMABLE.has(kind));
    $("grp-page").hidden = !(ok && pages > 1);
    $("btn-find").hidden = !(ok && FINDABLE.has(kind));
    if ($("btn-find").hidden) closeFind();
    ($("btn-download") as HTMLButtonElement).disabled = !current;
    $("btn-external").hidden = !current || current.dangerous || current.kind === "unsupported";
};

const renderHeader = (): void => {
    const meta = current;
    $("file-name").textContent = meta?.name ?? (state?.status === "error" ? "Attachment" : "Loading…");
    $("file-name").title = meta?.name ?? "";
    $("file-meta").textContent = meta ? `${meta.typeLabel} · ${formatSize(meta.size)}` : "";
    const fileIcon = $("file-icon");
    fileIcon.replaceChildren(icon(meta ? (KIND_ICON[meta.kind] ?? "file") : "file"));
};

const renderFiles = (): void => {
    const s = state;
    const multiple = !!s && s.siblings.length > 1;
    const btn = $("btn-files");
    btn.hidden = !multiple;
    if (!multiple) {
        $("files").hidden = true;
        return;
    }
    btn.setAttribute("aria-expanded", String(filesOpen));
    btn.title = `Attachments in this e-mail (${s.siblings.length})`;
    $("files").hidden = !filesOpen;
    $("files-head").textContent = `Attachments (${s.siblings.length})`;
    $("files-list").replaceChildren(
        ...s.siblings.map((f) =>
            h(
                "li",
                null,
                h(
                    "button",
                    {
                        "aria-current": String(f.index === s.currentIndex),
                        disabled: !s.canSwitch && f.index !== s.currentIndex,
                        title: f.name,
                        on: {click: () => void invoke("viewer:switch", f.index)},
                    },
                    h("span", {class: "n"}, f.name),
                    h("span", {class: "s"}, f.sizeLabel),
                ),
            ),
        ),
    );
    const note = $("files-note");
    note.hidden = s.canSwitch;
    note.textContent = "Open the e-mail in Central Station again to view its other attachments.";
};

// ------------------------------------------------------------------ state

const applyState = async (s: ViewerState): Promise<void> => {
    const prev = state;
    state = s;
    if (prev === null && s.siblings.length > 1 && window.innerWidth > 900) filesOpen = true;
    $("btn-fullscreen").hidden = s.embedded;
    renderFiles();
    if (s.status === "loading") {
        if (!current) {
            renderHeader();
            showOverlay(loadingView(s.message));
        } else {
            showNotice(s.message, "info");
        }
        return;
    }
    if (s.status === "error") {
        if (!current || !rendered) {
            current = s.file ?? current;
            renderHeader();
            showError(s.message);
        } else {
            showNotice(s.message, "warn");
        }
        updateTools();
        return;
    }
    if (s.message) showNotice(s.message, "info");
    else if (prev?.status === "loading") notice.hidden = true;
    if (s.seq === shownSeq) return;
    shownSeq = s.seq;
    const file = await invoke<{meta: PreviewFileMeta; seq: number; data: Uint8Array} | null>("viewer:file");
    if (!file || file.seq !== state.seq) return;
    current = file.meta;
    document.title = `${file.meta.name} — Central Station Viewer`;
    rendered = false;
    pages = 0;
    renderHeader();
    updateTools();
    if (file.meta.kind === "unsupported") {
        post({type: "unload"});
        showProblem("Central Station can't show this type of file. You can download it, or open it in another app on your computer.");
        return;
    }
    showOverlay(loadingView(`Opening ${file.meta.name}…`));
    // Hand the bytes to the render frame and keep no copy here.
    const data = file.data.buffer.slice(file.data.byteOffset, file.data.byteOffset + file.data.byteLength) as ArrayBuffer;
    $("btn-markup").hidden = true;
    post({type: "load", meta: file.meta, data, theme: theme!}, [data]);
};

// ------------------------------------------------------------------ actions

const download = async (): Promise<void> => {
    if (!current) return;
    try {
        const saved = await invoke<string | null>("viewer:download");
        if (saved) showNotice(`Saved to ${saved}`, "info", "Show in folder", () => void invoke("viewer:reveal", saved));
    } catch {
        showNotice("The file could not be saved.", "warn");
    }
};

const closeModal = (): void => {
    const m = $("modal");
    m.hidden = true;
    m.replaceChildren();
};

const confirmExternal = (): void => {
    const meta = current;
    if (!meta || meta.dangerous) return;
    const macro = /macro-enabled/.test(meta.typeLabel);
    const m = $("modal");
    const ok = h("button", {class: "btn primary", on: {click: () => void openExternal()}}, "Open");
    m.replaceChildren(
        h(
            "div",
            {class: "card", role: "dialog", "aria-modal": "true", "aria-labelledby": "ext-title"},
            h("h2", {id: "ext-title"}, "Open in another app?"),
            h("p", null, `Central Station will save a temporary copy of “${meta.name}” in its private temporary folder and ask your computer to open it with the app registered for this type of file.`),
            h(
                "div",
                {class: "warning"},
                "The other app is outside Central Station's control: it may keep its own copies, recent-file lists, thumbnails or caches. ",
                macro ? "This file can contain macros; whether they run depends on that app's settings. " : "",
                "Central Station deletes its temporary copy when you close this viewer (or, if the app still has it open, when Central Station quits or next starts).",
            ),
            h("div", {class: "row"}, h("button", {class: "btn", on: {click: closeModal}}, "Cancel"), ok),
        ),
    );
    m.hidden = false;
    ok.focus();
};

const openExternal = async (): Promise<void> => {
    closeModal();
    try {
        await invoke("viewer:open-external");
        showNotice("Opened in another app. Its temporary copy is deleted when you close this viewer.", "info");
    } catch (e) {
        showNotice(`Couldn't open it in another app: ${String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, "")}`, "warn");
    }
};

// ------------------------------------------------------------------ find

const findInput = $<HTMLInputElement>("find-input");
const openFind = (): void => {
    if ($("btn-find").hidden) return;
    $("findbar").hidden = false;
    findInput.focus();
    findInput.select();
};
const closeFind = (): void => {
    if ($("findbar").hidden) return;
    $("findbar").hidden = true;
    $("find-count").textContent = "";
    post({type: "find-clear"});
};
const find = (backwards: boolean, again: boolean): void => {
    const q = findInput.value;
    if (!q) {
        post({type: "find-clear"});
        $("find-count").textContent = "";
        return;
    }
    post({type: "find", query: q, backwards, again});
};
let findTimer: number | undefined;
findInput.addEventListener("input", () => {
    window.clearTimeout(findTimer);
    findTimer = window.setTimeout(() => find(false, false), 180);
});
findInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
        e.preventDefault();
        find(e.shiftKey, true);
    } else if (e.key === "Escape") {
        e.preventDefault();
        closeFind();
    }
});

// ------------------------------------------------------------------ wiring

setBtn("btn-files", "paperclip");
setBtn("btn-prev", "chevronLeft");
setBtn("btn-next", "chevronRight");
setBtn("btn-zoom-out", "zoomOut");
setBtn("btn-zoom-in", "zoomIn");
setBtn("btn-fit", "fit");
setBtn("btn-find", "search");
setBtn("btn-markup", "markup", "Markup");
setBtn("btn-fullscreen", "fullscreen");
setBtn("btn-external", "external", "Open in app");
setBtn("btn-download", "download", "Download");
setBtn("btn-find-prev", "chevronUp");
setBtn("btn-find-next", "chevronDown");
setBtn("btn-find-close", "close");
$("find-icon").replaceChildren(icon("search"));

$("btn-files").addEventListener("click", () => {
    filesOpen = !filesOpen;
    renderFiles();
});
$("btn-prev").addEventListener("click", () => post({type: "page", page: Number(($("page-input") as HTMLInputElement).value) - 1}));
$("btn-next").addEventListener("click", () => post({type: "page", page: Number(($("page-input") as HTMLInputElement).value) + 1}));
$("page-input").addEventListener("change", () => post({type: "page", page: Number(($("page-input") as HTMLInputElement).value)}));
$("btn-zoom-out").addEventListener("click", () => post({type: "zoom", action: "out"}));
$("btn-zoom-in").addEventListener("click", () => post({type: "zoom", action: "in"}));
$("zoom-label").addEventListener("click", () => post({type: "zoom", action: "reset"}));
$("btn-fit").addEventListener("click", () => post({type: "zoom", action: "fit"}));
$("btn-markup").addEventListener("click", () => post({type: "markup", show: !markupShown}));
$("btn-find").addEventListener("click", () => ($("findbar").hidden ? openFind() : closeFind()));
$("btn-find-prev").addEventListener("click", () => find(true, true));
$("btn-find-next").addEventListener("click", () => find(false, true));
$("btn-find-close").addEventListener("click", closeFind);
$("btn-fullscreen").addEventListener("click", () => void invoke("viewer:fullscreen"));
$("btn-download").addEventListener("click", () => void download());
$("btn-external").addEventListener("click", confirmExternal);
$("modal").addEventListener("click", (e) => {
    if (e.target === $("modal")) closeModal();
});
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("modal").hidden) closeModal();
});
window.addEventListener("resize", () => {
    document.documentElement.dataset["fullscreen"] = String(window.innerHeight === screen.height);
});

bridge.on("viewer:state", (p) => void applyState(p as ViewerState));
bridge.on("viewer:theme", (p) => applyTheme(p as ViewerTheme));
bridge.on("viewer:key", (p) => {
    switch (p) {
        case "find":
            openFind();
            break;
        case "find-next":
            find(false, true);
            break;
        case "find-prev":
            find(true, true);
            break;
        case "zoom-in":
            post({type: "zoom", action: "in"});
            break;
        case "zoom-out":
            post({type: "zoom", action: "out"});
            break;
        case "zoom-reset":
            post({type: "zoom", action: "reset"});
            break;
        case "download":
            void download();
            break;
    }
});

void invoke<{state: ViewerState; theme: ViewerTheme; platform: string}>("viewer:init").then(({state: s, theme: t, platform}) => {
    document.documentElement.dataset["platform"] = platform;
    localiseTitles(document, platform);
    applyTheme(t);
    renderHeader();
    void applyState(s);
});
