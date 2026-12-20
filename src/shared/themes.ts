/**
 * Central Station design tokens: the single source of truth for every colour used by the
 * application UI, the message reader and the attachment viewer.
 *
 * Each theme defines semantic roles, not component colours. `theme-vars.ts`
 * maps them onto the `--c-*` CSS variables of every page.
 */

export type ThemeMode = "light" | "dark";

export interface ThemeTokens {
    /** Window chrome / title bar. */
    chrome: string;
    /** Folder and navigation sidebar. */
    sidebar: string;
    /** Message list background (and read items). */
    list: string;
    /** Unread item background in the list. */
    listUnread: string;
    /** Reading pane and main content surfaces. */
    reader: string;
    /** Menus, popovers, modals, composer. */
    elevated: string;
    /** Subtle fills: hover areas, search field, chips. */
    weak: string;
    /** Stronger fills: pressed states, avatars, dividers with weight. */
    strong: string;
    text: string;
    textWeak: string;
    textHint: string;
    textDisabled: string;
    border: string;
    borderWeak: string;
    /** Default accent; the user may override it. */
    accent: string;
    /** Text/icon colour placed on top of the accent. */
    accentText: string;
    danger: string;
    warning: string;
    success: string;
    info: string;
    star: string;
    markBg: string;
    markText: string;
    shadow: string; // "r g b" triplet for rgb(var() / alpha)
}

export interface ThemeDefinition {
    id: ThemeId;
    name: string;
    mode: ThemeMode;
    description: string;
    tokens: ThemeTokens;
}

export const THEME_IDS = ["warm-light", "neutral-light", "sage-light", "soft-dark", "graphite-dark", "evergreen-dark"] as const;
export type ThemeId = (typeof THEME_IDS)[number];

export const THEMES: Record<ThemeId, ThemeDefinition> = {
    "warm-light": {
        id: "warm-light",
        name: "Linen",
        mode: "light",
        description: "Warm light — paper tones with a terracotta accent.",
        tokens: {
            chrome: "#efe9e0",
            sidebar: "#efe9e0",
            list: "#f6f2eb",
            listUnread: "#fffcf7",
            reader: "#fffcf7",
            elevated: "#ffffff",
            weak: "#ebe5db",
            strong: "#e0d8cc",
            text: "#2a2521",
            textWeak: "#675f57",
            textHint: "#958c82",
            textDisabled: "#c2b9ae",
            border: "#d9d0c3",
            borderWeak: "#e7e0d5",
            accent: "#a64f2a",
            accentText: "#ffffff",
            danger: "#b83b2a",
            warning: "#b77a12",
            success: "#3c7f52",
            info: "#2f6f98",
            star: "#d0901c",
            markBg: "#f6dd9b",
            markText: "#2a2521",
            shadow: "74 54 32",
        },
    },
    "neutral-light": {
        id: "neutral-light",
        name: "Porcelain",
        mode: "light",
        description: "Neutral light — cool greys with a quiet indigo accent.",
        tokens: {
            chrome: "#eceef2",
            sidebar: "#eceef2",
            list: "#f5f6f8",
            listUnread: "#ffffff",
            reader: "#ffffff",
            elevated: "#ffffff",
            weak: "#e8ebef",
            strong: "#dde1e7",
            text: "#1b1f25",
            textWeak: "#565e6a",
            textHint: "#878e99",
            textDisabled: "#bcc1c9",
            border: "#d5d9e0",
            borderWeak: "#e3e6eb",
            accent: "#3e58b0",
            accentText: "#ffffff",
            danger: "#c03a3a",
            warning: "#b5760e",
            success: "#2e7d4f",
            info: "#2b6ea6",
            star: "#d4930f",
            markBg: "#fde68a",
            markText: "#1b1f25",
            shadow: "24 32 48",
        },
    },
    "sage-light": {
        id: "sage-light",
        name: "Sage",
        mode: "light",
        description: "Soft green-grey light theme with a botanical accent.",
        tokens: {
            chrome: "#e7ece6",
            sidebar: "#e7ece6",
            list: "#f2f5f0",
            listUnread: "#fcfdfb",
            reader: "#fcfdfb",
            elevated: "#ffffff",
            weak: "#e3e9e1",
            strong: "#d6ded3",
            text: "#1f2620",
            textWeak: "#56625a",
            textHint: "#87928a",
            textDisabled: "#b9c2bb",
            border: "#cfd8cd",
            borderWeak: "#dfe5dc",
            accent: "#3f7351",
            accentText: "#ffffff",
            danger: "#b5432f",
            warning: "#a8770f",
            success: "#2f7a49",
            info: "#2f6c8f",
            star: "#c98c12",
            markBg: "#efe39a",
            markText: "#1f2620",
            shadow: "30 48 34",
        },
    },
    "soft-dark": {
        id: "soft-dark",
        name: "Dusk",
        mode: "dark",
        description: "Soft dark — warm charcoal with a sand accent, gentle on the eyes.",
        tokens: {
            chrome: "#1d1b19",
            sidebar: "#1d1b19",
            list: "#232120",
            listUnread: "#2a2826",
            reader: "#282624",
            elevated: "#312e2b",
            weak: "#2e2b28",
            strong: "#3a3632",
            text: "#ebe5dd",
            textWeak: "#b0a79c",
            textHint: "#857c72",
            textDisabled: "#5b5650",
            border: "#3b3732",
            borderWeak: "#312e2a",
            accent: "#d9a06a",
            accentText: "#1d1914",
            danger: "#e0796a",
            warning: "#dcae5c",
            success: "#7fbf8e",
            info: "#7fb0d6",
            star: "#e3b04f",
            markBg: "#7a5f22",
            markText: "#fff6e0",
            shadow: "0 0 0",
        },
    },
    "graphite-dark": {
        id: "graphite-dark",
        name: "Graphite",
        mode: "dark",
        description: "Graphite dark — neutral near-black with a cool blue accent.",
        tokens: {
            chrome: "#141618",
            sidebar: "#141618",
            list: "#191c1f",
            listUnread: "#1f2326",
            reader: "#1d2023",
            elevated: "#24282c",
            weak: "#22262a",
            strong: "#2d3237",
            text: "#e5e7ea",
            textWeak: "#a3a9b1",
            textHint: "#727982",
            textDisabled: "#4b5159",
            border: "#2e3338",
            borderWeak: "#25292e",
            accent: "#7ea6f2",
            accentText: "#0d1420",
            danger: "#ef7c7c",
            warning: "#e2b25e",
            success: "#72c49a",
            info: "#76b4e6",
            star: "#e5b84f",
            markBg: "#5d5120",
            markText: "#fff8d6",
            shadow: "0 0 0",
        },
    },
    "evergreen-dark": {
        id: "evergreen-dark",
        name: "Evergreen",
        mode: "dark",
        description: "Deep green-tinted dark theme with a mint accent.",
        tokens: {
            chrome: "#121815",
            sidebar: "#121815",
            list: "#161e1a",
            listUnread: "#1c2520",
            reader: "#1a221e",
            elevated: "#212b26",
            weak: "#1f2823",
            strong: "#29342e",
            text: "#e1ebe5",
            textWeak: "#9fb0a6",
            textHint: "#6f8077",
            textDisabled: "#47534c",
            border: "#2a3530",
            borderWeak: "#222c27",
            accent: "#7cc9a0",
            accentText: "#0c1912",
            danger: "#ee8174",
            warning: "#dcb460",
            success: "#7cc9a0",
            info: "#7ab3d9",
            star: "#e2bb55",
            markBg: "#4f5a22",
            markText: "#f6fbdc",
            shadow: "0 0 0",
        },
    },
};

export const DEFAULT_LIGHT_THEME: ThemeId = "neutral-light";
export const DEFAULT_DARK_THEME: ThemeId = "soft-dark";

/** Curated accent presets that harmonise with every theme. */
export const ACCENT_PRESETS: ReadonlyArray<{name: string; light: string; dark: string}> = [
    {name: "Theme default", light: "", dark: ""},
    {name: "Terracotta", light: "#a64f2a", dark: "#e09a72"},
    {name: "Indigo", light: "#3e58b0", dark: "#8fa6f0"},
    {name: "Teal", light: "#1f7270", dark: "#6cc4c0"},
    {name: "Forest", light: "#3f7351", dark: "#7cc9a0"},
    {name: "Plum", light: "#7a3f86", dark: "#c99bd6"},
    {name: "Slate", light: "#4a5568", dark: "#a9b4c6"},
    {name: "Amber", light: "#9a6510", dark: "#dcae5c"},
];

export const isThemeId = (value: unknown): value is ThemeId =>
    typeof value === "string" && (THEME_IDS as readonly string[]).includes(value);

/** Parse a #rrggbb colour. Returns null for anything else (no named colours, no CSS functions). */
export const parseHex = (value: string): [number, number, number] | null => {
    const m = /^#([0-9a-f]{6})$/i.exec(value.trim());
    if (!m) return null;
    const n = parseInt(m[1]!, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

const channel = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
};

export const relativeLuminance = (hex: string): number => {
    const rgb = parseHex(hex);
    if (!rgb) return 0;
    return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
};

export const contrastRatio = (a: string, b: string): number => {
    const la = relativeLuminance(a);
    const lb = relativeLuminance(b);
    const [hi, lo] = la > lb ? [la, lb] : [lb, la];
    return (hi + 0.05) / (lo + 0.05);
};

/** Pick a readable text colour for a custom accent. */
export const accentTextFor = (accent: string): string =>
    contrastRatio(accent, "#ffffff") >= contrastRatio(accent, "#111111") ? "#ffffff" : "#111111";

/**
 * Accent preference values: null (theme default), "#rrggbb" (custom colour),
 * or "preset:<Name>" (a curated accent with separate light/dark variants).
 */
export const isAccentValue = (value: unknown): value is string =>
    typeof value === "string" &&
    (parseHex(value) !== null || (value.startsWith("preset:") && ACCENT_PRESETS.some((p) => p.light && `preset:${p.name}` === value)));

/** Resolve the effective tokens for a theme with an optional accent preference. */
export const resolveTokens = (themeId: ThemeId, accentPref: string | null): ThemeTokens => {
    const theme = THEMES[themeId];
    const base = theme.tokens;
    let accent: string | null = null;
    if (accentPref?.startsWith("preset:")) {
        const preset = ACCENT_PRESETS.find((p) => `preset:${p.name}` === accentPref);
        if (preset && preset.light) accent = theme.mode === "dark" ? preset.dark : preset.light;
    } else if (accentPref && parseHex(accentPref)) {
        accent = accentPref.toLowerCase();
    }
    return accent ? {...base, accent, accentText: accentTextFor(accent)} : {...base};
};
