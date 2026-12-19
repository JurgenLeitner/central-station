/**
 * Attachment viewer: shared types and file-type rules.
 * Used by the main process (what to allow), the viewer window and the
 * isolated render frame (how to render).
 */

export type FileKind =
    | "pdf"
    | "docx"
    | "sheet"
    | "csv"
    | "pptx"
    | "image"
    | "text"
    | "html"
    | "audio"
    | "video"
    | "archive"
    | "unsupported";

export interface PreviewFileMeta {
    name: string;
    mime: string;
    size: number;
    kind: FileKind;
    /** Human label, e.g. "PDF document". */
    typeLabel: string;
    /** Executables and scripts: never opened externally from the viewer. */
    dangerous: boolean;
}

export interface PreviewSibling {
    index: number;
    name: string;
    /** Size as a label (e.g. "1.2 MB"); informational only. */
    sizeLabel: string;
}

export type ViewerStatus = "loading" | "ready" | "error";

export interface ViewerState {
    /** Increments whenever a different file is loaded into the window. */
    seq: number;
    status: ViewerStatus;
    message: string;
    file: PreviewFileMeta | null;
    siblings: PreviewSibling[];
    currentIndex: number;
    /** The e-mail these attachments belong to is still open in Central Station, so siblings can be fetched. */
    canSwitch: boolean;
    /** The file was opened in an external application during this preview. */
    openedExternally: boolean;
    /** Shown inside the preview column of the main window instead of a window of its own. */
    embedded: boolean;
}

export interface ViewerTheme {
    mode: "light" | "dark";
    vars: Record<string, string>;
}

/** Messages from the viewer window to the render frame. */
export type RenderCommand =
    | {type: "load"; meta: PreviewFileMeta; data: ArrayBuffer; theme: ViewerTheme}
    | {type: "theme"; theme: ViewerTheme}
    | {type: "zoom"; action: "in" | "out" | "reset" | "fit"}
    | {type: "page"; page: number}
    | {type: "find"; query: string; backwards: boolean; again: boolean}
    | {type: "find-clear"}
    /** Word: show or hide tracked changes and comments. */
    | {type: "markup"; show: boolean}
    | {type: "unload"}
    /** Ask the frame to (re)announce itself; avoids a start-up race. */
    | {type: "ping"};

/** Messages from the render frame back to the viewer window. */
export type RenderEvent =
    | {type: "ready"}
    | {type: "rendered"; pages: number; note: string | null}
    | {type: "failed"; message: string}
    | {type: "zoom"; label: string}
    | {type: "page"; page: number; pages: number}
    | {type: "find"; matches: number; current: number}
    | {type: "link"; href: string}
    /** Word: whether the document has tracked changes or comments, and whether they are shown. */
    | {type: "markup"; available: boolean; shown: boolean}
    | {type: "key"; key: string; ctrl: boolean; shift: boolean; alt: boolean};

export const VIEWER_ORIGIN = "cstation://viewer";
export const RENDER_ORIGIN = "cstation://render";

/** In-memory size limit for one previewed file. */
export const MAX_PREVIEW_BYTES = 200 * 1024 * 1024;

const EXT: Record<string, [FileKind, string, string]> = {
    pdf: ["pdf", "PDF document", "application/pdf"],
    docx: ["docx", "Word document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    docm: ["docx", "Word document (macro-enabled; macros never run)", "application/vnd.ms-word.document.macroEnabled.12"],
    dotx: ["docx", "Word template", "application/vnd.openxmlformats-officedocument.wordprocessingml.template"],
    xlsx: ["sheet", "Excel workbook", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    xlsm: ["sheet", "Excel workbook (macro-enabled; macros never run)", "application/vnd.ms-excel.sheet.macroEnabled.12"],
    xls: ["sheet", "Excel 97–2003 workbook", "application/vnd.ms-excel"],
    xlsb: ["sheet", "Excel binary workbook", "application/vnd.ms-excel.sheet.binary.macroEnabled.12"],
    ods: ["sheet", "OpenDocument spreadsheet", "application/vnd.oasis.opendocument.spreadsheet"],
    numbers: ["sheet", "Numbers spreadsheet", "application/vnd.apple.numbers"],
    csv: ["csv", "CSV table", "text/csv"],
    tsv: ["csv", "Tab-separated table", "text/tab-separated-values"],
    pptx: ["pptx", "PowerPoint presentation", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    pptm: ["pptx", "PowerPoint presentation (macro-enabled; macros never run)", "application/vnd.ms-powerpoint.presentation.macroEnabled.12"],
    ppsx: ["pptx", "PowerPoint show", "application/vnd.openxmlformats-officedocument.presentationml.slideshow"],
    png: ["image", "PNG image", "image/png"],
    jpg: ["image", "JPEG image", "image/jpeg"],
    jpeg: ["image", "JPEG image", "image/jpeg"],
    jfif: ["image", "JPEG image", "image/jpeg"],
    gif: ["image", "GIF image", "image/gif"],
    webp: ["image", "WebP image", "image/webp"],
    avif: ["image", "AVIF image", "image/avif"],
    bmp: ["image", "Bitmap image", "image/bmp"],
    ico: ["image", "Icon", "image/x-icon"],
    svg: ["image", "SVG image (shown as a picture; scripts never run)", "image/svg+xml"],
    txt: ["text", "Plain text", "text/plain"],
    text: ["text", "Plain text", "text/plain"],
    log: ["text", "Log file", "text/plain"],
    md: ["text", "Markdown", "text/markdown"],
    markdown: ["text", "Markdown", "text/markdown"],
    json: ["text", "JSON", "application/json"],
    xml: ["text", "XML", "application/xml"],
    yaml: ["text", "YAML", "text/yaml"],
    yml: ["text", "YAML", "text/yaml"],
    ini: ["text", "Settings file", "text/plain"],
    cfg: ["text", "Settings file", "text/plain"],
    conf: ["text", "Settings file", "text/plain"],
    toml: ["text", "TOML", "text/plain"],
    ics: ["text", "Calendar file", "text/calendar"],
    vcf: ["text", "Contact card", "text/vcard"],
    eml: ["text", "E-mail message (source)", "message/rfc822"],
    rtf: ["text", "Rich text (source)", "application/rtf"],
    css: ["text", "Stylesheet (source)", "text/css"],
    sql: ["text", "SQL (source)", "text/plain"],
    c: ["text", "C source", "text/plain"],
    h: ["text", "C header", "text/plain"],
    cpp: ["text", "C++ source", "text/plain"],
    cs: ["text", "C# source", "text/plain"],
    java: ["text", "Java source", "text/plain"],
    kt: ["text", "Kotlin source", "text/plain"],
    go: ["text", "Go source", "text/plain"],
    rs: ["text", "Rust source", "text/plain"],
    rb: ["text", "Ruby source", "text/plain"],
    php: ["text", "PHP source", "text/plain"],
    ts: ["text", "TypeScript source", "text/plain"],
    tsx: ["text", "TypeScript source", "text/plain"],
    jsx: ["text", "JavaScript source", "text/plain"],
    swift: ["text", "Swift source", "text/plain"],
    html: ["html", "HTML page (scripts and remote content blocked)", "text/html"],
    htm: ["html", "HTML page (scripts and remote content blocked)", "text/html"],
    mp3: ["audio", "MP3 audio", "audio/mpeg"],
    m4a: ["audio", "M4A audio", "audio/mp4"],
    aac: ["audio", "AAC audio", "audio/aac"],
    wav: ["audio", "WAV audio", "audio/wav"],
    ogg: ["audio", "Ogg audio", "audio/ogg"],
    oga: ["audio", "Ogg audio", "audio/ogg"],
    opus: ["audio", "Opus audio", "audio/ogg"],
    flac: ["audio", "FLAC audio", "audio/flac"],
    weba: ["audio", "WebM audio", "audio/webm"],
    mp4: ["video", "MP4 video", "video/mp4"],
    m4v: ["video", "MP4 video", "video/mp4"],
    webm: ["video", "WebM video", "video/webm"],
    ogv: ["video", "Ogg video", "video/ogg"],
    mov: ["video", "QuickTime video", "video/quicktime"],
    zip: ["archive", "ZIP archive", "application/zip"],
    tar: ["archive", "TAR archive", "application/x-tar"],
    tgz: ["archive", "Compressed TAR archive", "application/gzip"],
    gz: ["archive", "Gzip-compressed file", "application/gzip"],
};

/**
 * Executables, scripts, installers and shortcuts. Previewing them as text or an
 * archive listing is safe; opening them in another application is not offered.
 */
const DANGEROUS = new Set(
    (
        "exe msi msix msixbundle appx appxbundle com scr pif cpl dll sys drv ocx bat cmd ps1 psm1 psd1 vbs vbe js jse mjs cjs wsf wsh wsc hta " +
        "jar class lnk url scf inf reg msc gadget application appref-ms vsto xll xla xlam ppam iso img vhd vhdx dmg pkg app sh bash zsh " +
        "run bin appimage deb rpm apk ipa py pyw pl desktop chm library-ms settingcontent-ms diagcab"
    ).split(" "),
);

export const extensionOf = (name: string): string => {
    const m = /\.([a-z0-9]{1,16})$/i.exec(name.trim());
    return m ? m[1]!.toLowerCase() : "";
};

/** A name safe to show and to use as a file name (no paths, no control characters). */
export const cleanFileName = (raw: string): string => {
    const base = raw.split(/[\\/]/).pop() ?? "";
    const cleaned = base
        .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "")
        .replace(/[<>:"|?*]/g, "_")
        .replace(/^[.\s]+/, "")
        .trim()
        .slice(0, 200);
    return cleaned || "attachment";
};

export const describeFile = (rawName: string, rawMime: string, size: number): PreviewFileMeta => {
    const name = cleanFileName(rawName);
    const ext = extensionOf(name);
    const mime = (rawMime || "").toLowerCase().split(";")[0]!.trim();
    let entry = EXT[ext];
    if (!entry) {
        // Fall back on the MIME type the message declares.
        if (mime === "application/pdf") entry = EXT["pdf"];
        else if (/^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(mime)) entry = ["image", "Image", mime];
        else if (/^audio\//.test(mime)) entry = ["audio", "Audio", mime];
        else if (/^video\//.test(mime)) entry = ["video", "Video", mime];
        else if (/^text\/plain$/.test(mime)) entry = EXT["txt"];
    }
    const dangerous = DANGEROUS.has(ext);
    if (dangerous && ext === "js") entry = ["text", "JavaScript source (never run)", "text/plain"];
    if (dangerous && (ext === "py" || ext === "pyw" || ext === "sh" || ext === "bash" || ext === "zsh" || ext === "pl" || ext === "ps1" || ext === "bat" || ext === "cmd" || ext === "vbs" || ext === "reg" || ext === "inf" || ext === "desktop" || ext === "url")) {
        entry = ["text", "Script or settings file (shown as text, never run)", "text/plain"];
    }
    if (entry) return {name, mime: entry[2], size, kind: entry[0], typeLabel: entry[1], dangerous};
    return {
        name,
        mime: mime || "application/octet-stream",
        size,
        kind: "unsupported",
        typeLabel: dangerous ? "Program or installer" : ext ? `${ext.toUpperCase()} file` : "File",
        dangerous,
    };
};

export const formatSize = (n: number): string => {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};
