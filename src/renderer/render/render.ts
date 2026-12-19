/**
 * Central Station attachment render frame (cstation://render).
 *
 * Runs on its own origin inside the viewer window, with no bridge to the main
 * process. It receives attachment bytes by postMessage and renders them locally
 * with bundled libraries. Network access is impossible (CSP + the viewer
 * session blocks every request), document scripts and macros never run, and
 * links are only ever handed to the viewer, which asks before opening them.
 */

import type {FileKind, PreviewFileMeta, RenderCommand, RenderEvent, ViewerTheme} from "../../shared/viewer.js";

const VIEWER = "cstation://viewer";
const SELF = "cstation://render";
const VENDOR = `${SELF}/vendor`;

const root = document.getElementById("root") as HTMLDivElement;
const send = (ev: RenderEvent): void => window.parent.postMessage(ev, VIEWER);

interface Renderer {
    zoom?(action: "in" | "out" | "reset" | "fit"): void;
    page?(n: number): void;
    find?(query: string, backwards: boolean, again: boolean): void;
    clearFind?(): void;
    markup?(show: boolean): void;
    destroy(): void;
}

let active: Renderer | null = null;
let loadSeq = 0;
const objectUrls: string[] = [];

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
};

const blobUrl = (data: BlobPart, type: string): string => {
    const u = URL.createObjectURL(new Blob([data], {type}));
    objectUrls.push(u);
    return u;
};

const releaseAll = (): void => {
    try {
        active?.destroy();
    } catch {
        /* ignore */
    }
    active = null;
    for (const u of objectUrls.splice(0)) URL.revokeObjectURL(u);
    root.replaceChildren();
    root.className = "root";
    root.scrollTop = 0;
    for (const s of document.querySelectorAll("style[data-docx]")) s.remove();
    CSS.highlights?.clear();
};

// ------------------------------------------------------------------ links

/** Links never navigate this frame; the viewer asks the user before opening them in a browser. */
const guardLinks = (doc: Document): void => {
    doc.addEventListener(
        "click",
        (e) => {
            const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
            if (!a) return;
            const raw = a.getAttribute("href") ?? "";
            if (raw.startsWith("#")) {
                e.preventDefault();
                const id = decodeURIComponent(raw.slice(1));
                (doc.getElementById(id) ?? doc.getElementsByName(id)[0])?.scrollIntoView({block: "start"});
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            if (/^(https?:|mailto:)/i.test(a.href)) send({type: "link", href: a.href});
        },
        true,
    );
    doc.addEventListener("auxclick", (e) => {
        if ((e.target as Element | null)?.closest?.("a[href]")) e.preventDefault();
    });
    doc.addEventListener("submit", (e) => e.preventDefault(), true);
    doc.addEventListener("dragstart", (e) => e.preventDefault());
};
guardLinks(document);

// ------------------------------------------------------------------ zoom & find helpers

const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const stepZoom = (current: number, dir: 1 | -1): number => {
    if (dir > 0) return ZOOMS.find((z) => z > current + 0.001) ?? ZOOMS[ZOOMS.length - 1]!;
    return [...ZOOMS].reverse().find((z) => z < current - 0.001) ?? ZOOMS[0]!;
};
const pct = (z: number): string => `${Math.round(z * 100)}%`;

/** CSS `zoom` on a content element, for text-like renderers. */
const cssZoom = (target: () => HTMLElement | null, fit: () => number = () => 1) => {
    let z = 1;
    const apply = () => {
        const t = target();
        if (t) t.style.setProperty("zoom", String(z));
        send({type: "zoom", label: pct(z)});
    };
    return {
        zoom(action: "in" | "out" | "reset" | "fit") {
            z = action === "in" ? stepZoom(z, 1) : action === "out" ? stepZoom(z, -1) : action === "fit" ? fit() : 1;
            apply();
        },
        init() {
            apply();
        },
        set(v: number) {
            z = v;
            apply();
        },
    };
};

/** Find with CSS Custom Highlights (no DOM changes) across one or more documents. */
class TextFinder {
    private ranges: Range[] = [];
    private index = -1;
    private query = "";

    constructor(private readonly scopes: () => Array<{doc: Document; node: Node}>) {}

    find(query: string, backwards: boolean, again: boolean): void {
        if (!again || query !== this.query) {
            this.query = query;
            this.ranges = this.collect(query.toLocaleLowerCase());
            this.index = this.ranges.length ? (backwards ? this.ranges.length - 1 : 0) : -1;
        } else if (this.ranges.length) {
            this.index = (this.index + (backwards ? -1 : 1) + this.ranges.length) % this.ranges.length;
        }
        this.paint();
        send({type: "find", matches: this.ranges.length, current: this.index + 1});
    }

    clear(): void {
        this.ranges = [];
        this.index = -1;
        this.query = "";
        for (const {doc} of this.scopes()) doc.defaultView?.CSS?.highlights?.clear();
    }

    private collect(q: string): Range[] {
        const out: Range[] = [];
        if (!q) return out;
        for (const {doc, node} of this.scopes()) {
            const walker = doc.createTreeWalker(node, NodeFilter.SHOW_TEXT, {
                acceptNode: (n) => {
                    const p = n.parentElement;
                    if (!p || p.closest("script,style,noscript")) return NodeFilter.FILTER_REJECT;
                    return NodeFilter.FILTER_ACCEPT;
                },
            });
            for (let n = walker.nextNode(); n && out.length < 20000; n = walker.nextNode()) {
                const text = (n.nodeValue ?? "").toLocaleLowerCase();
                for (let i = text.indexOf(q); i >= 0 && out.length < 20000; i = text.indexOf(q, i + q.length)) {
                    const r = doc.createRange();
                    r.setStart(n, i);
                    r.setEnd(n, i + q.length);
                    out.push(r);
                }
            }
        }
        return out;
    }

    private paint(): void {
        const byDoc = new Map<Document, Range[]>();
        for (const r of this.ranges) {
            const d = r.startContainer.ownerDocument!;
            byDoc.set(d, [...(byDoc.get(d) ?? []), r]);
        }
        for (const {doc} of this.scopes()) {
            const reg = doc.defaultView?.CSS?.highlights;
            if (!reg) continue;
            reg.clear();
            const list = byDoc.get(doc);
            if (list?.length) reg.set("cs-find", new (doc.defaultView as typeof window).Highlight(...list));
        }
        const cur = this.ranges[this.index];
        if (cur) {
            const d = cur.startContainer.ownerDocument!;
            d.defaultView?.CSS?.highlights?.set("cs-find-current", new (d.defaultView as typeof window).Highlight(cur));
            cur.startContainer.parentElement?.scrollIntoView({block: "center", inline: "nearest"});
        }
    }
}

const simpleFinder = (node: () => Node | null) => {
    const f = new TextFinder(() => {
        const n = node();
        return n ? [{doc: document, node: n}] : [];
    });
    return {find: (q: string, b: boolean, a: boolean) => f.find(q, b, a), clearFind: () => f.clear()};
};

// ------------------------------------------------------------------ text decoding

const decodeText = (data: ArrayBuffer): string => {
    const bytes = new Uint8Array(data);
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
    try {
        return new TextDecoder("utf-8", {fatal: true, ignoreBOM: false}).decode(bytes);
    } catch {
        return new TextDecoder("windows-1252").decode(bytes);
    }
};

const MAX_TEXT_CHARS = 8 * 1024 * 1024;

// ------------------------------------------------------------------ renderers

const renderText = (meta: PreviewFileMeta, data: ArrayBuffer): {r: Renderer; pages: number; note: string | null} => {
    let text = decodeText(data);
    let note: string | null = null;
    if (/\.json$/i.test(meta.name) && text.length < 4 * 1024 * 1024) {
        try {
            text = JSON.stringify(JSON.parse(text), null, 2);
        } catch {
            /* show as-is */
        }
    }
    if (text.length > MAX_TEXT_CHARS) {
        text = text.slice(0, MAX_TEXT_CHARS);
        note = "Very long file: showing the first 8 million characters. Download it to see everything.";
    }
    const pre = el("pre", "text", text);
    root.append(pre);
    const z = cssZoom(() => pre);
    z.init();
    return {r: {zoom: z.zoom, ...simpleFinder(() => pre), destroy() {}}, pages: 1, note};
};

/** RFC 4180-style parser with delimiter detection. */
const parseDelimited = (text: string, hint: string): string[][] => {
    const sample = text.slice(0, 20000);
    const count = (d: string) => sample.split("\n").slice(0, 20).reduce((a, l) => a + l.split(d).length - 1, 0);
    const delim = hint === "tsv" ? "\t" : ([",", ";", "\t", "|"].map((d) => [d, count(d)] as const).sort((a, b) => b[1] - a[1])[0]?.[0] ?? ",");
    const rows: string[][] = [];
    let row: string[] = [];
    let field = "";
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i]!;
        if (quoted) {
            if (c === '"') {
                if (text[i + 1] === '"') {
                    field += '"';
                    i++;
                } else quoted = false;
            } else field += c;
        } else if (c === '"' && field === "") quoted = true;
        else if (c === delim) {
            row.push(field);
            field = "";
        } else if (c === "\n" || c === "\r") {
            if (c === "\r" && text[i + 1] === "\n") i++;
            row.push(field);
            rows.push(row);
            row = [];
            field = "";
            if (rows.length >= 200000) break;
        } else field += c;
    }
    if (field !== "" || row.length) {
        row.push(field);
        rows.push(row);
    }
    return rows;
};

const colName = (i: number): string => {
    let s = "";
    for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
};

const MAX_ROWS = 10000;
const MAX_COLS = 300;
const NUMERIC = /^[-+]?[\d\s.,]*\d([.,]\d+)?%?$/;

interface Merge {s: {r: number; c: number}; e: {r: number; c: number}}

const buildGrid = (rows: string[][], merges: Merge[] = [], headerRow = false): {table: HTMLTableElement; truncated: boolean} => {
    const nRows = Math.min(rows.length, MAX_ROWS);
    const nCols = Math.min(Math.max(0, ...rows.slice(0, nRows).map((r) => r.length)), MAX_COLS);
    const truncated = rows.length > MAX_ROWS || rows.some((r) => r.length > MAX_COLS);
    const covered = new Set<string>();
    const spans = new Map<string, {rs: number; cs: number}>();
    for (const m of merges) {
        if (m.s.r >= nRows || m.s.c >= nCols) continue;
        spans.set(`${m.s.r}:${m.s.c}`, {rs: Math.min(m.e.r, nRows - 1) - m.s.r + 1, cs: Math.min(m.e.c, nCols - 1) - m.s.c + 1});
        for (let r = m.s.r; r <= Math.min(m.e.r, nRows - 1); r++) for (let c = m.s.c; c <= Math.min(m.e.c, nCols - 1); c++) if (r !== m.s.r || c !== m.s.c) covered.add(`${r}:${c}`);
    }
    const table = el("table", `grid${headerRow ? " header-row" : ""}`);
    const head = el("thead");
    const hr = el("tr");
    hr.append(el("th"));
    for (let c = 0; c < nCols; c++) hr.append(el("th", undefined, colName(c)));
    head.append(hr);
    const body = el("tbody");
    for (let r = 0; r < nRows; r++) {
        const tr = el("tr");
        tr.append(el("th", undefined, String(r + 1)));
        const row = rows[r] ?? [];
        for (let c = 0; c < nCols; c++) {
            const key = `${r}:${c}`;
            if (covered.has(key)) continue;
            const v = row[c] ?? "";
            const td = el("td", v && NUMERIC.test(v.trim()) ? "num" : undefined, v);
            const sp = spans.get(key);
            if (sp) {
                if (sp.rs > 1) td.rowSpan = sp.rs;
                if (sp.cs > 1) td.colSpan = sp.cs;
            }
            tr.append(td);
        }
        body.append(tr);
    }
    table.append(head, body);
    return {table, truncated};
};

const renderCsv = (meta: PreviewFileMeta, data: ArrayBuffer): {r: Renderer; pages: number; note: string | null} => {
    const rows = parseDelimited(decodeText(data), meta.name.toLowerCase().endsWith(".tsv") ? "tsv" : "");
    const wrap = el("div", "sheet-wrap no-tabs");
    const {table, truncated} = buildGrid(rows, [], true);
    wrap.append(table);
    root.append(wrap);
    root.classList.add("no-scroll");
    const z = cssZoom(() => table);
    z.init();
    return {r: {zoom: z.zoom, ...simpleFinder(() => table), destroy() {}}, pages: 1, note: truncated ? `Large table: showing the first ${MAX_ROWS.toLocaleString()} rows and ${MAX_COLS} columns.` : null};
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const importVendor = (path: string): Promise<Any> => import(/* webpackIgnore: true */ `${VENDOR}/${path}`);
const loadScript = (path: string): Promise<void> =>
    new Promise((resolve, reject) => {
        if (document.querySelector(`script[data-src="${path}"]`)) return resolve();
        const s = document.createElement("script");
        s.src = `${VENDOR}/${path}`;
        s.dataset["src"] = path;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error(`Could not load ${path}`));
        document.head.append(s);
    });
const loadCss = (path: string): void => {
    if (document.querySelector(`link[data-href="${path}"]`)) return;
    const l = document.createElement("link");
    l.rel = "stylesheet";
    l.href = `${VENDOR}/${path}`;
    l.dataset["href"] = path;
    document.head.append(l);
};

const renderSheet = async (_meta: PreviewFileMeta, data: ArrayBuffer): Promise<{r: Renderer; pages: number; note: string | null}> => {
    const XLSX = (await importVendor("xlsx/xlsx.mjs")).default;
    // Stored values are shown as they are. Formulas are read only to fill in results the file
    // does not contain (see formula.ts); no macros (VBA) are read and no external links are followed.
    // nodim: size each sheet from its cells, not from the file's stated size (some exporters state too small an area).
    const wb = XLSX.read(new Uint8Array(data), {type: "array", dense: true, nodim: true, cellNF: true, cellFormula: true, cellHTML: false, cellStyles: false, bookVBA: false, sheetStubs: true, WTF: false});
    const {FormulaEngine} = await import("./formula.js");
    const calculated = new FormulaEngine(wb, (fmt, v) => XLSX.SSF.format(fmt, v)).fillMissing();
    const names: string[] = wb.SheetNames ?? [];
    const hidden: boolean[] = names.map((_n: string, i: number) => !!wb.Workbook?.Sheets?.[i]?.Hidden);
    const wrap = el("div", "sheet-wrap");
    const tabs = el("div", "tabs");
    tabs.setAttribute("role", "tablist");
    root.append(wrap, tabs);
    root.classList.add("no-scroll");
    let current = 0;
    let table: HTMLTableElement | null = null;
    let truncatedNote: string | null = null;
    const z = cssZoom(() => table);
    const finder = simpleFinder(() => table);
    const show = (i: number) => {
        current = Math.max(0, Math.min(names.length - 1, i));
        const ws = wb.Sheets[names[current]!];
        const rows: string[][] = ws ? XLSX.utils.sheet_to_json(ws, {header: 1, raw: false, defval: "", blankrows: true}) : [];
        const built = buildGrid(rows.map((r) => r.map((v) => String(v ?? ""))), ws?.["!merges"] ?? []);
        table = built.table;
        truncatedNote = built.truncated ? `Large sheet: showing the first ${MAX_ROWS.toLocaleString()} rows and ${MAX_COLS} columns.` : null;
        wrap.replaceChildren(table);
        wrap.scrollTop = 0;
        wrap.scrollLeft = 0;
        for (const [j, b] of [...tabs.children].entries()) b.setAttribute("aria-selected", String(j === current));
        finder.clearFind();
        z.zoom("reset");
        send({type: "page", page: current + 1, pages: names.length});
    };
    names.forEach((n, i) => {
        const b = el("button", undefined, hidden[i] ? `${n} (hidden)` : n);
        b.setAttribute("role", "tab");
        b.addEventListener("click", () => show(i));
        tabs.append(b);
    });
    show(0);
    return {
        r: {zoom: z.zoom, page: (n) => show(n - 1), ...finder, destroy() {}},
        pages: names.length,
        note:
            [
                truncatedNote,
                calculated ? `${calculated.toLocaleString()} formula result${calculated === 1 ? " was" : "s were"} not stored in this file and ${calculated === 1 ? "was" : "were"} calculated by Central Station; they may differ from Excel for unusual functions.` : null,
            ]
                .filter(Boolean)
                .join(" ") || null,
    };
};

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
/** Word's usual reviewer colours, one per author in order of appearance. */
const AUTHOR_COLOURS = ["#c0392b", "#2463b0", "#1e8449", "#8e44ad", "#b9770e", "#117a8b", "#a93268", "#5d6d7e"];

interface DocxChange {
    author: string;
    date: string;
}

/**
 * Prepare a Word file for the preview: moved text (which the renderer would drop) becomes
 * an insertion / deletion, and each change is tagged so its author can be shown. Only the
 * in-memory copy changes; nothing is written anywhere.
 */
const prepareDocx = async (data: ArrayBuffer): Promise<{blob: Blob; changes: Map<string, DocxChange>; comments: number}> => {
    const fflate = await importVendor("fflate/browser.js");
    const files: Record<string, Uint8Array> = fflate.unzipSync(new Uint8Array(data));
    const changes = new Map<string, DocxChange>();
    const td = new TextDecoder();
    const te = new TextEncoder();
    let n = 0;
    for (const name of Object.keys(files)) {
        if (!/^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(name)) continue;
        const doc = new DOMParser().parseFromString(td.decode(files[name]), "application/xml");
        if (doc.getElementsByTagName("parsererror").length) continue;
        let touched = false;
        for (const [from, to] of [["moveFrom", "del"], ["moveTo", "ins"]] as const) {
            for (const m of [...doc.getElementsByTagNameNS(W_NS, from)]) {
                if (m.parentElement?.localName === "rPr") continue;
                const repl = doc.createElementNS(W_NS, `w:${to}`);
                for (const a of [...m.attributes]) repl.setAttributeNS(a.namespaceURI, a.name, a.value);
                while (m.firstChild) repl.appendChild(m.firstChild);
                m.replaceWith(repl);
                if (to === "del") {
                    for (const t of [...repl.getElementsByTagNameNS(W_NS, "t")]) {
                        const d = doc.createElementNS(W_NS, "w:delText");
                        d.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
                        d.textContent = t.textContent;
                        t.replaceWith(d);
                    }
                }
                touched = true;
            }
        }
        for (const tag of ["ins", "del"]) {
            for (const e of [...doc.getElementsByTagNameNS(W_NS, tag)]) {
                if (e.parentElement?.localName === "rPr") continue;
                const key = `cs-${n++}`;
                changes.set(key, {author: e.getAttributeNS(W_NS, "author") ?? "", date: e.getAttributeNS(W_NS, "date") ?? ""});
                e.setAttributeNS(W_NS, "w:date", key);
                touched = true;
            }
        }
        if (touched) files[name] = te.encode(new XMLSerializer().serializeToString(doc));
    }
    let comments = 0;
    if (files["word/comments.xml"]) {
        const c = new DOMParser().parseFromString(td.decode(files["word/comments.xml"]), "application/xml");
        comments = c.getElementsByTagNameNS(W_NS, "comment").length;
    }
    return {blob: new Blob([fflate.zipSync(files) as Uint8Array<ArrayBuffer>]), changes, comments};
};

const renderDocx = async (_meta: PreviewFileMeta, data: ArrayBuffer): Promise<{r: Renderer; pages: number; note: string | null}> => {
    await loadScript("jszip/jszip.min.js");
    await loadScript("docx-preview/docx-preview.min.js");
    const docx = (window as Any).docx;
    const prepared = await prepareDocx(data);
    const host = el("div", "docx-host");
    const styles = el("div");
    root.append(host);
    await docx.renderAsync(prepared.blob, host, styles, {
        className: "docx",
        inWrapper: true,
        ignoreWidth: false,
        ignoreHeight: false,
        ignoreFonts: false,
        breakPages: true,
        renderHeaders: true,
        renderFooters: true,
        renderFootnotes: true,
        renderEndnotes: true,
        renderComments: true,
        renderChanges: true,
        useBase64URL: true,
        experimental: false,
        trimXmlDeclaration: true,
        debug: false,
    });
    for (const s of styles.querySelectorAll("style")) {
        s.dataset["docx"] = "1";
        document.head.append(s);
    }
    // Tracked changes: author colour and a tooltip ("Inserted by …, date").
    const authors: string[] = [];
    let changeCount = 0;
    for (const e of host.querySelectorAll<HTMLElement>("ins[datetime], del[datetime]")) {
        const c = prepared.changes.get(e.getAttribute("datetime") ?? "");
        if (!c) continue;
        changeCount++;
        let i = authors.indexOf(c.author);
        if (i < 0) i = authors.push(c.author) - 1;
        e.style.setProperty("--chg", AUTHOR_COLOURS[i % AUTHOR_COLOURS.length]!);
        const when = c.date && !Number.isNaN(Date.parse(c.date)) ? new Date(c.date).toLocaleString() : "";
        e.title = `${e.localName === "ins" ? "Inserted" : "Deleted"}${c.author ? ` by ${c.author}` : ""}${when ? `, ${when}` : ""}`;
        if (c.date) e.setAttribute("datetime", c.date);
        else e.removeAttribute("datetime");
    }
    // Comments: numbered markers; the comment opens on hover or click.
    let commentNo = 0;
    for (const ref of host.querySelectorAll<HTMLElement>(".docx-comment-ref")) {
        ref.textContent = String(++commentNo);
        ref.tabIndex = 0;
        ref.setAttribute("role", "button");
        ref.addEventListener("click", () => ref.classList.toggle("pinned"));
    }
    const available = changeCount > 0 || commentNo > 0;
    const highlights = (CSS as Any).highlights as Map<string, unknown> | undefined;
    const commentHighlight = highlights?.get("docx-comments");
    let shown = available;
    const setMarkup = (show: boolean) => {
        shown = show && available;
        host.classList.toggle("markup-off", !shown);
        if (highlights && commentHighlight) {
            if (shown) highlights.set("docx-comments", commentHighlight);
            else highlights.delete("docx-comments");
        }
        send({type: "markup", available, shown});
    };
    setMarkup(true);

    const sections = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>("section.docx")];
    const wrapper = () => host.querySelector<HTMLElement>(".docx-wrapper");
    const z = cssZoom(wrapper, () => {
        const page = sections()[0];
        if (!page) return 1;
        const w = page.offsetWidth + 48;
        return Math.max(0.25, Math.min(3, (root.clientWidth - 8) / w));
    });
    z.init();
    const onScroll = () => {
        const list = sections();
        const mid = root.scrollTop + root.clientHeight / 3;
        let idx = 0;
        list.forEach((s, i) => {
            if (s.offsetTop * Number(wrapper()?.style.zoom || 1) <= mid) idx = i;
        });
        send({type: "page", page: idx + 1, pages: list.length});
    };
    root.addEventListener("scroll", onScroll, {passive: true});
    const pages = sections().length;
    send({type: "page", page: 1, pages});
    const parts: string[] = [];
    if (changeCount) parts.push(`${changeCount} tracked change${changeCount === 1 ? "" : "s"}${authors.length > 1 ? ` by ${authors.length} people` : ""}`);
    if (commentNo) parts.push(`${commentNo} comment${commentNo === 1 ? "" : "s"}`);
    return {
        r: {
            zoom: z.zoom,
            page: (n) => sections()[Math.max(0, Math.min(pages - 1, n - 1))]?.scrollIntoView({block: "start"}),
            ...simpleFinder(() => host),
            markup: setMarkup,
            destroy: () => {
                root.removeEventListener("scroll", onScroll);
                highlights?.delete("docx-comments");
            },
        },
        pages,
        note: parts.length
            ? `This document has ${parts.join(" and ")}; use Markup to show or hide them. Layout is approximate and macros never run.`
            : "Word preview: layout is approximate and macros never run.",
    };
};

// ---- PowerPoint: see pptx.ts.

const renderPptx = async (_meta: PreviewFileMeta, data: ArrayBuffer): Promise<{r: Renderer; pages: number; note: string | null}> => {
    const fflate = await importVendor("fflate/browser.js");
    const files: Record<string, Uint8Array<ArrayBuffer>> = fflate.unzipSync(new Uint8Array(data), {
        filter: (f: {name: string; originalSize: number}) => f.name.startsWith("ppt/") && f.originalSize < 64 * 1024 * 1024,
    });
    const {buildDeck, SLIDE_W} = await import("./pptx.js");
    const deck = buildDeck(files, (d, type) => blobUrl(d, type));
    const container = deck.container;
    const slideEls = deck.slides;
    root.append(container);
    const z = cssZoom(() => container, () => Math.max(0.25, Math.min(3, (root.clientWidth - 56) / SLIDE_W)));
    z.zoom("fit");
    const onScroll = () => {
        const mid = root.scrollTop + root.clientHeight / 3;
        const zf = Number(container.style.zoom || 1);
        let idx = 0;
        slideEls.forEach((s, i) => {
            if (s.offsetTop * zf <= mid) idx = i;
        });
        send({type: "page", page: idx + 1, pages: slideEls.length});
    };
    root.addEventListener("scroll", onScroll, {passive: true});
    send({type: "page", page: 1, pages: slideEls.length});
    return {
        r: {
            zoom: z.zoom,
            page: (n) => slideEls[Math.max(0, Math.min(slideEls.length - 1, n - 1))]?.scrollIntoView({block: "start"}),
            ...simpleFinder(() => container),
            destroy: () => root.removeEventListener("scroll", onScroll),
        },
        pages: slideEls.length,
        note: ["PowerPoint preview: close to the original, but fonts, effects and some layouts may differ; animations and embedded media are not shown.", ...deck.notes].join(" "),
    };
};

const renderImage = (meta: PreviewFileMeta, data: ArrayBuffer): Promise<{r: Renderer; pages: number; note: string | null}> =>
    new Promise((resolve, reject) => {
        const stage = el("div", "image-stage");
        const img = el("img");
        img.alt = meta.name;
        img.decoding = "async";
        img.draggable = false;
        stage.append(img);
        root.append(stage);
        let z = 1;
        let fitZ = 1;
        const apply = () => {
            img.style.width = `${img.naturalWidth * z}px`;
            img.style.height = `${img.naturalHeight * z}px`;
            send({type: "zoom", label: pct(z)});
        };
        const fit = () => Math.min(1, (root.clientWidth - 48) / Math.max(1, img.naturalWidth), (root.clientHeight - 48) / Math.max(1, img.naturalHeight));
        img.onload = () => {
            fitZ = fit();
            z = fitZ;
            apply();
            resolve({
                r: {
                    zoom(action) {
                        z = action === "in" ? stepZoom(z, 1) : action === "out" ? stepZoom(z, -1) : action === "fit" ? fit() : 1;
                        apply();
                    },
                    destroy() {
                        img.removeAttribute("src");
                    },
                },
                pages: 1,
                note: `${img.naturalWidth} × ${img.naturalHeight} pixels`,
            });
        };
        img.onerror = () => reject(new Error("This image could not be decoded. It may be damaged or in a format Central Station can't display."));
        img.src = blobUrl(data, meta.mime);
    });

const renderMedia = (meta: PreviewFileMeta, data: ArrayBuffer, kind: "audio" | "video"): Promise<{r: Renderer; pages: number; note: string | null}> =>
    new Promise((resolve, reject) => {
        const stage = el("div", "media-stage");
        const media = el(kind);
        media.controls = true;
        media.preload = "metadata";
        media.setAttribute("controlslist", "nodownload noremoteplayback");
        media.disableRemotePlayback = true;
        stage.append(media);
        root.append(stage);
        root.classList.add("no-scroll");
        media.onloadedmetadata = () =>
            resolve({
                r: {
                    destroy() {
                        media.pause();
                        media.removeAttribute("src");
                        media.load();
                    },
                },
                pages: 1,
                note: null,
            });
        media.onerror = () => reject(new Error(`This ${kind} format can't be played here. Download it to play it in another app.`));
        media.src = blobUrl(data, meta.mime);
    });

interface Entry {name: string; size: number; packed: number | null}

const tarEntries = (bytes: Uint8Array): Entry[] => {
    const out: Entry[] = [];
    const td = new TextDecoder();
    const str = (o: number, n: number) => td.decode(bytes.subarray(o, o + n)).replace(/\0.*$/s, "");
    let pos = 0;
    let longName: string | null = null;
    while (pos + 512 <= bytes.length && out.length < 20000) {
        const name = str(pos, 100);
        if (!name) break;
        const size = parseInt(str(pos + 124, 12).trim() || "0", 8) || 0;
        const type = String.fromCharCode(bytes[pos + 156] ?? 48);
        const prefix = str(pos + 257, 6) === "ustar" ? str(pos + 345, 155) : "";
        if (type === "L") {
            longName = td.decode(bytes.subarray(pos + 512, pos + 512 + size)).replace(/\0.*$/s, "");
        } else if (type !== "x" && type !== "g") {
            out.push({name: longName ?? (prefix ? `${prefix}/${name}` : name), size, packed: null});
            longName = null;
        }
        pos += 512 + Math.ceil(size / 512) * 512;
    }
    return out;
};

const renderArchive = async (meta: PreviewFileMeta, data: ArrayBuffer): Promise<{r: Renderer; pages: number; note: string | null}> => {
    const fflate = await importVendor("fflate/browser.js");
    let bytes = new Uint8Array(data);
    let entries: Entry[] = [];
    let label = "Archive";
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
        label = "ZIP archive";
        // List only: the filter returns false, so nothing is decompressed.
        fflate.unzipSync(bytes, {
            filter: (f: {name: string; size: number; originalSize: number}) => {
                if (entries.length < 20000) entries.push({name: f.name, size: f.originalSize, packed: f.size});
                return false;
            },
        });
    } else {
        if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
            bytes = fflate.gunzipSync(bytes);
            label = "Compressed archive";
        }
        const magic = new TextDecoder().decode(bytes.subarray(257, 262));
        if (magic === "ustar" || /\.(tar|tgz|tar\.gz)$/i.test(meta.name)) {
            entries = tarEntries(bytes);
            label = label === "Archive" ? "TAR archive" : "Compressed TAR archive";
        } else {
            entries = [{name: meta.name.replace(/\.gz$/i, ""), size: bytes.length, packed: data.byteLength}];
            label = "Gzip-compressed file";
        }
    }
    const files = entries.filter((e) => !e.name.endsWith("/"));
    const total = files.reduce((a, e) => a + e.size, 0);
    const box = el("div", "archive");
    box.append(el("h2", undefined, `${label}: ${files.length.toLocaleString()} file${files.length === 1 ? "" : "s"}`));
    box.append(el("p", undefined, `${fmt(total)} when extracted. Contents are listed only — nothing is extracted, opened or run.`));
    const table = el("table");
    const head = el("tr");
    head.append(el("th", undefined, "Name"), el("th", undefined, "Size"), el("th", undefined, "Packed"));
    const thead = el("thead");
    thead.append(head);
    const tbody = el("tbody");
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const tr = el("tr");
        const dir = e.name.endsWith("/");
        tr.append(el("td", dir ? "dir" : undefined, e.name), el("td", "n", dir ? "" : fmt(e.size)), el("td", "n", e.packed === null || dir ? "" : fmt(e.packed)));
        tbody.append(tr);
    }
    table.append(thead, tbody);
    box.append(table);
    root.append(box);
    const z = cssZoom(() => box);
    z.init();
    return {r: {zoom: z.zoom, ...simpleFinder(() => table), destroy() {}}, pages: 1, note: null};
};

const fmt = (n: number): string => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);

/** HTML attachments: sanitised, shown in a script-less frame with no remote content. */
const renderHtml = (_meta: PreviewFileMeta, data: ArrayBuffer): Promise<{r: Renderer; pages: number; note: string | null}> =>
    new Promise((resolve) => {
        const parsed = new DOMParser().parseFromString(decodeText(data), "text/html");
        let blocked = 0;
        for (const n of parsed.querySelectorAll("script,iframe,frame,frameset,object,embed,applet,link,meta,base,form,portal,noscript")) n.remove();
        for (const n of parsed.querySelectorAll("*")) {
            for (const a of [...n.attributes]) {
                const v = a.value.trim().toLowerCase();
                if (a.name.startsWith("on") || ((a.name === "href" || a.name === "src" || a.name === "action" || a.name === "xlink:href" || a.name === "formaction") && v.startsWith("javascript:"))) n.removeAttribute(a.name);
                else if ((a.name === "src" || a.name === "srcset" || a.name === "poster" || a.name === "background") && !v.startsWith("data:")) {
                    n.removeAttribute(a.name);
                    blocked++;
                }
            }
        }
        const csp = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";
        const frame = el("iframe", "html-doc");
        // allow-same-origin without allow-scripts: no script can run in the document,
        // while this frame can still search it and intercept link clicks.
        frame.setAttribute("sandbox", "allow-same-origin");
        frame.setAttribute("referrerpolicy", "no-referrer");
        frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>::highlight(cs-find){background:#ffe08a}::highlight(cs-find-current){background:#ffb02e}</style></head><body>${parsed.body?.innerHTML ?? ""}</body></html>`;
        root.append(frame);
        root.classList.add("no-scroll");
        frame.onload = () => {
            const doc = frame.contentDocument;
            if (doc) guardLinks(doc);
            const finder = new TextFinder(() => (frame.contentDocument?.body ? [{doc: frame.contentDocument, node: frame.contentDocument.body}] : []));
            const z = cssZoom(() => frame.contentDocument?.body ?? null);
            z.init();
            resolve({
                r: {zoom: z.zoom, find: (q, b, a) => finder.find(q, b, a), clearFind: () => finder.clear(), destroy() {}},
                pages: 1,
                note: `HTML shown without scripts or forms${blocked ? `; ${blocked} remote image${blocked === 1 ? "" : "s"} or resource${blocked === 1 ? "" : "s"} blocked` : ""}.`,
            });
        };
    });

// ---- PDF (pdf.js; no scripting, no XFA, no eval)

const renderPdf = async (_meta: PreviewFileMeta, data: ArrayBuffer, seq: number): Promise<{r: Renderer; pages: number; note: string | null}> => {
    const pdfjs = await importVendor("pdfjs/pdf.min.mjs");
    (globalThis as Any).pdfjsLib = pdfjs;
    pdfjs.GlobalWorkerOptions.workerSrc = `${VENDOR}/pdfjs/pdf.worker.min.mjs`;
    const viewerLib = await importVendor("pdfjs/pdf_viewer.mjs");
    loadCss("pdfjs/pdf_viewer.css");

    const container = el("div", "pdf-container");
    const viewerDiv = el("div", "pdfViewer");
    container.append(viewerDiv);
    root.append(container);
    root.classList.add("no-scroll");

    const eventBus = new viewerLib.EventBus();
    const linkService = new viewerLib.PDFLinkService({eventBus, externalLinkTarget: 0, externalLinkRel: "noopener noreferrer nofollow", ignoreDestinationZoom: true});
    const findController = new viewerLib.PDFFindController({eventBus, linkService});
    const viewer = new viewerLib.PDFViewer({
        container,
        viewer: viewerDiv,
        eventBus,
        linkService,
        findController,
        textLayerMode: 1,
        annotationMode: pdfjs.AnnotationMode.ENABLE,
        annotationEditorMode: pdfjs.AnnotationEditorType?.DISABLE ?? -1,
        removePageBorders: true,
        enableHWA: false,
    });
    linkService.setViewer(viewer);

    const task = pdfjs.getDocument({
        data: new Uint8Array(data),
        cMapUrl: `${VENDOR}/pdfjs/cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${VENDOR}/pdfjs/standard_fonts/`,
        wasmUrl: `${VENDOR}/pdfjs/wasm/`,
        iccUrl: `${VENDOR}/pdfjs/iccs/`,
        enableXfa: false,
        disableAutoFetch: true,
        disableStream: true,
        disableFontFace: false,
        useSystemFonts: false,
        stopAtErrors: false,
    });
    task.onPassword = (update: (pw: string) => void, reason: number) => {
        const wrap = el("div", "password");
        const form = el("form");
        const label = el("label", undefined, "This PDF is protected. Enter its password:");
        const input = el("input");
        input.type = "password";
        input.autocomplete = "off";
        const btn = el("button", undefined, "Open");
        btn.type = "submit";
        form.append(label, input, btn);
        if (reason === 2) form.append(el("div", "err", "That password is not correct."));
        wrap.append(form);
        root.append(wrap);
        hideBusy();
        form.addEventListener("submit", (e) => {
            e.preventDefault();
            wrap.remove();
            update(input.value);
        });
        input.focus();
    };
    const doc = await task.promise;
    if (seq !== loadSeq) {
        void task.destroy();
        throw new Error("superseded");
    }
    await new Promise<void>((resolve) => {
        eventBus.on("pagesinit", () => {
            viewer.currentScaleValue = "page-width";
            resolve();
        });
        viewer.setDocument(doc);
        linkService.setDocument(doc, null);
    });
    eventBus.on("pagechanging", (e: {pageNumber: number}) => send({type: "page", page: e.pageNumber, pages: doc.numPages}));
    eventBus.on("scalechanging", (e: {scale: number}) => send({type: "zoom", label: pct(e.scale)}));
    let lastCount = 0;
    eventBus.on("updatefindmatchescount", (e: {matchesCount: {current: number; total: number}}) => {
        lastCount = e.matchesCount.total;
        send({type: "find", matches: e.matchesCount.total, current: e.matchesCount.current});
    });
    eventBus.on("updatefindcontrolstate", (e: {state: number; matchesCount?: {current: number; total: number}}) => {
        if (e.matchesCount) send({type: "find", matches: e.matchesCount.total, current: e.matchesCount.current});
        else if (e.state === 1) send({type: "find", matches: 0, current: 0});
        else if (lastCount === 0 && e.state !== 3) send({type: "find", matches: 0, current: 0});
    });
    send({type: "page", page: 1, pages: doc.numPages});
    send({type: "zoom", label: pct(viewer.currentScale)});
    return {
        r: {
            zoom(action) {
                if (action === "in") viewer.increaseScale();
                else if (action === "out") viewer.decreaseScale();
                else if (action === "fit") viewer.currentScaleValue = "page-fit";
                else viewer.currentScaleValue = "1";
            },
            page(n) {
                viewer.currentPageNumber = Math.max(1, Math.min(doc.numPages, Math.round(n) || 1));
            },
            find(query, backwards, again) {
                eventBus.dispatch("find", {source: null, type: again ? "again" : "", query, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: backwards, matchDiacritics: false});
            },
            clearFind() {
                eventBus.dispatch("findbarclose", {source: null});
            },
            destroy() {
                try {
                    viewer.setDocument(null);
                    linkService.setDocument(null);
                } catch {
                    /* ignore */
                }
                void doc.destroy();
                void task.destroy();
            },
        },
        pages: doc.numPages,
        note: null,
    };
};

// ------------------------------------------------------------------ dispatch

const hideBusy = (): void => send({type: "rendered", pages: 0, note: null});

const RENDERERS: Record<Exclude<FileKind, "unsupported">, (m: PreviewFileMeta, d: ArrayBuffer, seq: number) => Promise<{r: Renderer; pages: number; note: string | null}> | {r: Renderer; pages: number; note: string | null}> = {
    pdf: renderPdf,
    docx: renderDocx,
    sheet: renderSheet,
    csv: renderCsv,
    pptx: renderPptx,
    image: renderImage,
    text: renderText,
    html: renderHtml,
    audio: (m, d) => renderMedia(m, d, "audio"),
    video: (m, d) => renderMedia(m, d, "video"),
    archive: renderArchive,
};

const applyTheme = (t: ViewerTheme): void => {
    const r = document.documentElement;
    for (const [k, v] of Object.entries(t.vars)) r.style.setProperty(k, v);
    r.dataset["mode"] = t.mode;
};

const load = async (meta: PreviewFileMeta, data: ArrayBuffer): Promise<void> => {
    releaseAll();
    const seq = ++loadSeq;
    if (meta.kind === "unsupported") return;
    try {
        const out = await RENDERERS[meta.kind](meta, data, seq);
        if (seq !== loadSeq) {
            out.r.destroy();
            return;
        }
        active = out.r;
        send({type: "rendered", pages: out.pages, note: out.note});
    } catch (e) {
        if (seq !== loadSeq || (e as Error).message === "superseded") return;
        const name = (e as {name?: string}).name;
        const msg =
            name === "PasswordException"
                ? "This PDF is protected with a password."
                : name === "InvalidPDFException"
                  ? "This PDF is damaged or not really a PDF."
                  : (e as Error).message && !/^[A-Z][a-zA-Z]+Error$/.test((e as Error).message)
                    ? (e as Error).message
                    : "Central Station could not display this file. It may be damaged or use features the viewer does not support.";
        releaseAll();
        send({type: "failed", message: msg});
    }
};

window.addEventListener("message", (e: MessageEvent) => {
    if (e.origin !== VIEWER || e.source !== window.parent) return;
    const cmd = e.data as RenderCommand;
    switch (cmd?.type) {
        case "load":
            applyTheme(cmd.theme);
            void load(cmd.meta, cmd.data);
            break;
        case "ping":
            send({type: "ready"});
            break;
        case "unload":
            loadSeq++;
            releaseAll();
            break;
        case "theme":
            applyTheme(cmd.theme);
            break;
        case "zoom":
            active?.zoom?.(cmd.action);
            break;
        case "page":
            if (Number.isFinite(cmd.page)) active?.page?.(cmd.page);
            break;
        case "find":
            active?.find?.(cmd.query.slice(0, 500), cmd.backwards, cmd.again);
            break;
        case "find-clear":
            active?.clearFind?.();
            break;
        case "markup":
            active?.markup?.(!!cmd.show);
            break;
    }
});

send({type: "ready"});
