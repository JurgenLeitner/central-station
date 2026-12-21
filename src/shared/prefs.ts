/**
 * Application preferences: schema, defaults and sanitisation.
 *
 * Preferences contain no credentials and no mail. Every value read from disk
 * or received over IPC goes through `sanitizePrefs`, so a corrupted or hostile
 * file can never inject arbitrary values (for example CSS) into the UI.
 */

import {DEFAULT_DARK_THEME, DEFAULT_LIGHT_THEME, isAccentValue, isThemeId, parseHex, type ThemeId} from "./themes.js";

export type ThemeChoice = "system" | ThemeId;
export type Density = "compact" | "comfortable" | "spacious";
export type SelectionStyle = "tint" | "fill" | "outline";
export type UnreadStyle = "bold" | "accent" | "tint";
export type ReadStyle = "muted" | "plain";
export type AttachmentView = "window" | "inline";
export type DownloadMode = "ask" | "folder";

export interface Prefs {
    version: 1;
    appearance: {
        theme: ThemeChoice;
        lightTheme: ThemeId;
        darkTheme: ThemeId;
        /** null = theme default, "#rrggbb" = custom colour, "preset:<Name>" = curated accent. */
        accent: string | null;
        density: Density;
        /** Interface zoom factor, 0.8–1.5. */
        uiScale: number;
        selectionStyle: SelectionStyle;
        unreadStyle: UnreadStyle;
        readStyle: ReadStyle;
        reduceMotion: boolean;
    };
    layout: {
        /** Column widths in CSS pixels. */
        accountsWidth: number;
        listWidth: number;
        /** Accounts whose folder list is expanded in the sidebar. */
        expanded: string[];
    };
    reading: {
        /** "ask": remote images are blocked until you allow them; "always": load them (through Central Station, without cookies). */
        remoteImages: "ask" | "always";
        /** Mark a message as read after it has been shown for this many seconds; -1 = never automatically. */
        markReadAfter: number;
        /** Senders whose remote images are always loaded (lower-case addresses). */
        trustedSenders: string[];
        /** Show dates as "12 Dec 2026" instead of "Yesterday" / weekday names. */
        actualDates: boolean;
        /** Where attachments from the preview column open: their own window, or the column itself. */
        attachmentView: AttachmentView;
    };
    notifications: {
        enabled: boolean;
        unreadBadge: boolean;
        /** Show the sender and subject in notifications (otherwise only the account). */
        showDetails: boolean;
    };
    sync: {
        /** Minutes between background checks. */
        intervalMinutes: number;
    };
    tray: {
        enabled: boolean;
        closeToTray: boolean;
        minimizeToTray: boolean;
        startMinimized: boolean;
    };
    startup: {
        launchAtLogin: boolean;
    };
    updates: {
        /** Check GitHub for a newer release at every start (asks before installing). */
        checkOnStart: boolean;
        /** Version the user chose to skip. */
        skipped: string;
    };
    downloads: {
        mode: DownloadMode;
        folder: string;
    };
    storage: {
        /** Soft allowance for all application data, in MB. */
        allowanceMB: number;
        /** Encrypted header cache (message lists) budget, in MB. */
        headerCacheMB: number;
        autoCleanup: boolean;
    };
    writing: {
        /** Id from COMPOSE_FONTS for new messages, replies and forwards; "" = the recipient's mail program decides. */
        font: string;
        /** Size in points from COMPOSE_SIZES; 0 = the recipient's mail program decides. */
        size: number;
    };
    privacy: {
        spellcheck: boolean;
        /** Ids from SPELL_LANGUAGES. English is always included. */
        spellLanguages: string[];
    };
    window: {
        bounds: {x: number; y: number; width: number; height: number} | null;
        maximized: boolean;
        /** Linux only: use the native window frame instead of the integrated title bar (restart required). */
        nativeFrame: boolean;
    };
}

export const STORAGE_ALLOWANCE_PRESETS_MB = [50, 100, 250] as const;
export const HEADER_CACHE_PRESETS_MB = [10, 25, 50] as const;
export const MIN_ALLOWANCE_MB = 50;
export const MAX_ALLOWANCE_MB = 4096;
/** Spell checker languages and the engine's codes for them. */
export const SPELL_LANGUAGES = [
    {id: "en", label: "English", codes: ["en-US", "en-GB"]},
    {id: "ru", label: "Russian", codes: ["ru"]},
    {id: "fr", label: "French", codes: ["fr"]},
    {id: "es", label: "Spanish", codes: ["es"]},
    {id: "de", label: "German", codes: ["de"]},
];
export const SYNC_INTERVALS = [1, 2, 5, 15] as const;

export interface ComposeFont {
    id: string;
    label: string;
    /** What sent mail asks for, with look-alikes for recipients who lack the font. Single quotes: it goes into a style attribute. */
    stack: string;
    /** Comes with Central Station, so it always shows while writing. */
    bundled?: boolean;
    /** Has no Russian letters: those show in a fallback font. */
    noCyrillic?: boolean;
}

/** Fonts offered when writing. Others than the bundled ones are offered only when installed on the computer. */
export const COMPOSE_FONTS: ComposeFont[] = [
    {id: "inter", label: "Inter", stack: "Inter, Arial, sans-serif", bundled: true},
    {id: "albert-sans", label: "Albert Sans", stack: "'Albert Sans', Arial, sans-serif", bundled: true, noCyrillic: true},
    {id: "hanken-grotesk", label: "Hanken Grotesk", stack: "'Hanken Grotesk', Arial, sans-serif", bundled: true, noCyrillic: true},
    {id: "aptos", label: "Aptos", stack: "Aptos, Calibri, Arial, sans-serif"},
    {id: "calibri", label: "Calibri", stack: "Calibri, Carlito, Arial, sans-serif"},
    {id: "arial", label: "Arial", stack: "Arial, Helvetica, 'Liberation Sans', sans-serif"},
    {id: "segoe-ui", label: "Segoe UI", stack: "'Segoe UI', Arial, sans-serif"},
    {id: "verdana", label: "Verdana", stack: "Verdana, Geneva, sans-serif"},
    {id: "tahoma", label: "Tahoma", stack: "Tahoma, Verdana, sans-serif"},
    {id: "trebuchet", label: "Trebuchet MS", stack: "'Trebuchet MS', Arial, sans-serif"},
    {id: "noto-sans", label: "Noto Sans", stack: "'Noto Sans', Arial, sans-serif"},
    {id: "dejavu-sans", label: "DejaVu Sans", stack: "'DejaVu Sans', Verdana, sans-serif"},
    {id: "liberation-sans", label: "Liberation Sans", stack: "'Liberation Sans', Arial, sans-serif"},
    {id: "georgia", label: "Georgia", stack: "Georgia, 'Times New Roman', serif"},
    {id: "cambria", label: "Cambria", stack: "Cambria, Georgia, serif"},
    {id: "times", label: "Times New Roman", stack: "'Times New Roman', Times, 'Liberation Serif', serif"},
    {id: "courier", label: "Courier New", stack: "'Courier New', Courier, 'Liberation Mono', monospace"},
];
/** Text sizes in points, as in most mail programs. */
export const COMPOSE_SIZES = [9, 10, 11, 12, 14, 16, 18, 24] as const;
export const composeFont = (id: string): ComposeFont | undefined => COMPOSE_FONTS.find((f) => f.id === id);

export const defaultPrefs = (): Prefs => ({
    version: 1,
    appearance: {
        theme: DEFAULT_LIGHT_THEME,
        lightTheme: DEFAULT_LIGHT_THEME,
        darkTheme: DEFAULT_DARK_THEME,
        accent: null,
        density: "comfortable",
        uiScale: 1,
        selectionStyle: "tint",
        unreadStyle: "accent",
        readStyle: "muted",
        reduceMotion: false,
    },
    layout: {
        accountsWidth: 248,
        listWidth: 400,
        expanded: [],
    },
    reading: {
        remoteImages: "ask",
        markReadAfter: 1,
        trustedSenders: [],
        actualDates: false,
        attachmentView: "window",
    },
    notifications: {
        enabled: true,
        unreadBadge: true,
        showDetails: true,
    },
    sync: {
        intervalMinutes: 1,
    },
    tray: {
        enabled: true,
        closeToTray: false,
        minimizeToTray: false,
        startMinimized: false,
    },
    startup: {
        launchAtLogin: false,
    },
    updates: {
        checkOnStart: true,
        skipped: "",
    },
    downloads: {
        mode: "ask",
        folder: "",
    },
    storage: {
        allowanceMB: 100,
        headerCacheMB: 50,
        autoCleanup: true,
    },
    writing: {
        font: "",
        size: 0,
    },
    privacy: {
        spellcheck: true,
        spellLanguages: ["en"],
    },
    window: {
        bounds: null,
        maximized: false,
        nativeFrame: false,
    },
});

type Plain = Record<string, unknown>;
const isObj = (v: unknown): v is Plain => typeof v === "object" && v !== null && !Array.isArray(v);
const bool = (v: unknown, d: boolean): boolean => (typeof v === "boolean" ? v : d);
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], d: T): T =>
    typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : d;
const num = (v: unknown, d: number, min: number, max: number): number =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d;
const section = (v: unknown): Plain => (isObj(v) ? v : {});

const sanitizeBounds = (v: unknown): Prefs["window"]["bounds"] => {
    if (!isObj(v)) return null;
    const {x, y, width, height} = v;
    if ([x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n))) {
        return {
            x: Math.round(x as number),
            y: Math.round(y as number),
            width: Math.max(640, Math.round(width as number)),
            height: Math.max(420, Math.round(height as number)),
        };
    }
    return null;
};

const sanitizeFolder = (v: unknown): string => {
    if (typeof v !== "string") return "";
    const s = v.trim();
    if (!s || /[\u0000-\u001f]/.test(s) || s.length > 1024) return "";
    if (!(/^[a-zA-Z]:[\\/]/.test(s) || s.startsWith("/"))) return "";
    return s;
};

const stringList = (v: unknown, max: number, test: (s: string) => boolean): string[] =>
    Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === "string" && s.length < 320 && test(s)))].slice(0, max) : [];

export const sanitizePrefs = (input: unknown): Prefs => {
    const d = defaultPrefs();
    const root = section(input);
    const a = section(root["appearance"]);
    const l = section(root["layout"]);
    const r = section(root["reading"]);
    const n = section(root["notifications"]);
    const sy = section(root["sync"]);
    const t = section(root["tray"]);
    const s = section(root["startup"]);
    const u = section(root["updates"]);
    const dl = section(root["downloads"]);
    const st = section(root["storage"]);
    const wr = section(root["writing"]);
    const p = section(root["privacy"]);
    const w = section(root["window"]);

    const theme: ThemeChoice = a["theme"] === "system" || isThemeId(a["theme"]) ? (a["theme"] as ThemeChoice) : d.appearance.theme;
    const accent = isAccentValue(a["accent"]) ? (parseHex(a["accent"]) ? a["accent"].toLowerCase() : a["accent"]) : null;
    const allowance = Math.round(num(st["allowanceMB"], d.storage.allowanceMB, MIN_ALLOWANCE_MB, MAX_ALLOWANCE_MB));

    return {
        version: 1,
        appearance: {
            theme,
            lightTheme: isThemeId(a["lightTheme"]) ? a["lightTheme"] : d.appearance.lightTheme,
            darkTheme: isThemeId(a["darkTheme"]) ? a["darkTheme"] : d.appearance.darkTheme,
            accent,
            density: oneOf(a["density"], ["compact", "comfortable", "spacious"] as const, d.appearance.density),
            uiScale: Math.round(num(a["uiScale"], d.appearance.uiScale, 0.8, 1.5) * 100) / 100,
            selectionStyle: oneOf(a["selectionStyle"], ["tint", "fill", "outline"] as const, d.appearance.selectionStyle),
            unreadStyle: oneOf(a["unreadStyle"], ["bold", "accent", "tint"] as const, d.appearance.unreadStyle),
            readStyle: oneOf(a["readStyle"], ["muted", "plain"] as const, d.appearance.readStyle),
            reduceMotion: bool(a["reduceMotion"], d.appearance.reduceMotion),
        },
        layout: {
            accountsWidth: Math.round(num(l["accountsWidth"], d.layout.accountsWidth, 180, 420)),
            listWidth: Math.round(num(l["listWidth"], d.layout.listWidth, 260, 900)),
            expanded: stringList(l["expanded"], 200, (x) => /^[a-z0-9-]{4,64}$/.test(x)),
        },
        reading: {
            remoteImages: oneOf(r["remoteImages"], ["ask", "always"] as const, d.reading.remoteImages),
            markReadAfter: [-1, 0, 1, 3].includes(r["markReadAfter"] as number) ? (r["markReadAfter"] as number) : d.reading.markReadAfter,
            trustedSenders: stringList(r["trustedSenders"], 2000, (x) => /^[^\s@]+@[^\s@]+$/.test(x)).map((x) => x.toLowerCase()),
            actualDates: bool(r["actualDates"], d.reading.actualDates),
            attachmentView: oneOf(r["attachmentView"], ["window", "inline"] as const, d.reading.attachmentView),
        },
        notifications: {
            enabled: bool(n["enabled"], d.notifications.enabled),
            unreadBadge: bool(n["unreadBadge"], d.notifications.unreadBadge),
            showDetails: bool(n["showDetails"], d.notifications.showDetails),
        },
        sync: {
            intervalMinutes: [1, 2, 5, 15].includes(sy["intervalMinutes"] as number) ? (sy["intervalMinutes"] as number) : d.sync.intervalMinutes,
        },
        tray: {
            enabled: bool(t["enabled"], d.tray.enabled),
            closeToTray: bool(t["closeToTray"], d.tray.closeToTray),
            minimizeToTray: bool(t["minimizeToTray"], d.tray.minimizeToTray),
            startMinimized: bool(t["startMinimized"], d.tray.startMinimized),
        },
        startup: {
            launchAtLogin: bool(s["launchAtLogin"], d.startup.launchAtLogin),
        },
        updates: {
            checkOnStart: bool(u["checkOnStart"], d.updates.checkOnStart),
            skipped: typeof u["skipped"] === "string" && /^\d+\.\d+\.\d+$/.test(u["skipped"]) ? u["skipped"] : "",
        },
        downloads: {
            mode: oneOf(dl["mode"], ["ask", "folder"] as const, d.downloads.mode),
            folder: sanitizeFolder(dl["folder"]),
        },
        storage: {
            allowanceMB: allowance,
            headerCacheMB: Math.round(num(st["headerCacheMB"], d.storage.headerCacheMB, 5, Math.max(5, Math.floor(allowance / 2)))),
            autoCleanup: bool(st["autoCleanup"], d.storage.autoCleanup),
        },
        writing: {
            font: typeof wr["font"] === "string" && composeFont(wr["font"]) ? wr["font"] : "",
            size: (COMPOSE_SIZES as readonly number[]).includes(wr["size"] as number) ? (wr["size"] as number) : 0,
        },
        privacy: {
            spellcheck: bool(p["spellcheck"], d.privacy.spellcheck),
            spellLanguages: SPELL_LANGUAGES.map((x) => x.id).filter((id) => id === "en" || (Array.isArray(p["spellLanguages"]) && p["spellLanguages"].includes(id))),
        },
        window: {
            bounds: sanitizeBounds(w["bounds"]),
            maximized: bool(w["maximized"], d.window.maximized),
            nativeFrame: bool(w["nativeFrame"], d.window.nativeFrame),
        },
    };
};

/** Deep-merge a partial patch onto current prefs, then sanitise. Arrays are replaced, not merged. */
export const mergePrefs = (current: Prefs, patch: unknown): Prefs => {
    const merge = (base: unknown, over: unknown): unknown => {
        if (!isObj(base) || !isObj(over)) return over === undefined ? base : over;
        const out: Plain = {...base};
        for (const [k, v] of Object.entries(over)) {
            if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
            out[k] = merge(base[k], v);
        }
        return out;
    };
    return sanitizePrefs(merge(current, patch));
};

/** Chromium HTTP cache budget (MB) derived from the allowance. Only website accounts use it. */
export const httpCacheBudgetMB = (allowanceMB: number): number => Math.round(Math.min(128, Math.max(8, allowanceMB * 0.25)));
