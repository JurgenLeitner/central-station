/**
 * PowerPoint preview: draws each slide from the file's own XML.
 *
 * Shapes are drawn as SVG (preset and custom geometry, fills, outlines, dashes,
 * arrowheads, rotation and flips), text as HTML on top, with colours resolved
 * through the presentation's theme and colour map. Slide master and layout
 * graphics, backgrounds, pictures, tables, charts (from the data cached in the
 * file) and SmartArt (from its stored drawing) are included. Nothing is fetched:
 * pictures come from the file itself, and no embedded code or OLE object runs.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const SVG = "http://www.w3.org/2000/svg";
export const SLIDE_W = 960;

type Files = Record<string, Uint8Array<ArrayBuffer>>;
interface Rel {
    target: string;
    type: string;
}
interface Box {
    x: number;
    y: number;
    w: number;
    h: number;
}

const kids = (e: Element | null | undefined, local: string): Element[] => (e ? [...e.children].filter((c) => c.localName === local) : []);
const kid = (e: Element | null | undefined, local: string): Element | undefined => (e ? [...e.children].find((c) => c.localName === local) : undefined);
const desc = (e: Element | null | undefined, local: string): Element | undefined => (e ? ([...e.getElementsByTagNameNS("*", local)][0] as Element | undefined) : undefined);
const path = (e: Element | null | undefined, ...locals: string[]): Element | undefined => {
    let cur: Element | undefined = e ?? undefined;
    for (const l of locals) cur = kid(cur, l);
    return cur;
};
const num = (v: string | null | undefined, d = 0): number => {
    if (v === null || v === undefined || v === "") return d;
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
};
const svgEl = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] => {
    const e = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    return e;
};
const html = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
};
let uid = 0;
const nextId = (p: string): string => `${p}${++uid}`;

// ------------------------------------------------------------------ colour

const hex2 = (n: number): string => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, "0");
interface Rgba {
    r: number;
    g: number;
    b: number;
    a: number;
}
const parseHex = (h: string): Rgba | null => (/^[0-9a-f]{6}$/i.test(h) ? {r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1} : null);
export const css = (c: Rgba): string => (c.a < 0.999 ? `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${Math.round(c.a * 1000) / 1000})` : `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`);
const toHsl = ({r, g, b}: Rgba): [number, number, number] => {
    const R = r / 255;
    const G = g / 255;
    const B = b / 255;
    const max = Math.max(R, G, B);
    const min = Math.min(R, G, B);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
    return [h / 6, s, l];
};
const fromHsl = (h: number, s: number, l: number, a: number): Rgba => {
    if (s === 0) return {r: l * 255, g: l * 255, b: l * 255, a};
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const f = (t: number) => {
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        if (t < 1 / 6) return p + (q - p) * 6 * t;
        if (t < 1 / 2) return q;
        if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
        return p;
    };
    return {r: f(h + 1 / 3) * 255, g: f(h) * 255, b: f(h - 1 / 3) * 255, a};
};
const PRESET: Record<string, string> = {black: "000000", white: "FFFFFF", red: "FF0000", green: "008000", blue: "0000FF", yellow: "FFFF00", gray: "808080", grey: "808080", darkGray: "A9A9A9", lightGray: "D3D3D3", orange: "FFA500", navy: "000080", silver: "C0C0C0", maroon: "800000", purple: "800080", teal: "008080"};
const COLOR_TAGS = new Set(["srgbClr", "schemeClr", "sysClr", "prstClr", "scrgbClr", "hslClr"]);

interface Theme {
    colors: Record<string, string>;
    major: string;
    minor: string;
    fills: Element[];
    lines: Element[];
    bgFills: Element[];
}
interface Ctx {
    theme: Theme;
    map: Record<string, string>;
}

const resolveColorEl = (c: Element | undefined, ctx: Ctx, ph?: Rgba | null): Rgba | null => {
    if (!c) return null;
    let base: Rgba | null = null;
    switch (c.localName) {
        case "srgbClr":
            base = parseHex(c.getAttribute("val") ?? "");
            break;
        case "sysClr":
            base = parseHex(c.getAttribute("lastClr") ?? "") ?? (c.getAttribute("val") === "window" ? parseHex("FFFFFF") : parseHex("000000"));
            break;
        case "prstClr":
            base = parseHex(PRESET[c.getAttribute("val") ?? ""] ?? "");
            break;
        case "scrgbClr":
            base = {r: (num(c.getAttribute("r")) / 100000) * 255, g: (num(c.getAttribute("g")) / 100000) * 255, b: (num(c.getAttribute("b")) / 100000) * 255, a: 1};
            break;
        case "hslClr":
            base = fromHsl(num(c.getAttribute("hue")) / 21600000, num(c.getAttribute("sat")) / 100000, num(c.getAttribute("lum")) / 100000, 1);
            break;
        case "schemeClr": {
            const v = c.getAttribute("val") ?? "";
            if (v === "phClr") base = ph ? {...ph} : null;
            else {
                const key = ctx.map[v] ?? v;
                base = parseHex(ctx.theme.colors[key] ?? "");
            }
            break;
        }
    }
    if (!base) return null;
    let col = {...base};
    for (const m of [...c.children]) {
        const val = num(m.getAttribute("val")) / 100000;
        switch (m.localName) {
            case "alpha":
                col.a = val;
                break;
            case "alphaMod":
                col.a *= val;
                break;
            case "tint":
                col = {r: col.r + (255 - col.r) * (1 - val), g: col.g + (255 - col.g) * (1 - val), b: col.b + (255 - col.b) * (1 - val), a: col.a};
                break;
            case "shade":
                col = {r: col.r * val, g: col.g * val, b: col.b * val, a: col.a};
                break;
            case "lumMod":
            case "lumOff":
            case "satMod":
            case "hueOff": {
                const [h, s, l] = toHsl(col);
                if (m.localName === "lumMod") col = fromHsl(h, s, Math.min(1, l * val), col.a);
                else if (m.localName === "lumOff") col = fromHsl(h, s, Math.min(1, Math.max(0, l + val)), col.a);
                else if (m.localName === "satMod") col = fromHsl(h, Math.min(1, s * val), l, col.a);
                else col = fromHsl((h + num(m.getAttribute("val")) / 21600000 + 1) % 1, s, l, col.a);
                break;
            }
        }
    }
    return col;
};
/** First colour child of an element (solidFill, fgClr, a style reference, …). */
const colorIn = (parent: Element | undefined, ctx: Ctx, ph?: Rgba | null): Rgba | null => resolveColorEl(parent ? [...parent.children].find((c) => COLOR_TAGS.has(c.localName)) : undefined, ctx, ph);

const parseTheme = (doc: Document | null): Theme => {
    const t: Theme = {colors: {}, major: "Calibri Light", minor: "Calibri", fills: [], lines: [], bgFills: []};
    if (!doc) {
        Object.assign(t.colors, {dk1: "000000", lt1: "FFFFFF", dk2: "44546A", lt2: "E7E6E6", accent1: "4472C4", accent2: "ED7D31", accent3: "A5A5A5", accent4: "FFC000", accent5: "5B9BD5", accent6: "70AD47", hlink: "0563C1", folHlink: "954F72"});
        return t;
    }
    const scheme = desc(doc.documentElement, "clrScheme");
    for (const c of scheme ? [...scheme.children] : []) {
        const v = [...c.children][0];
        if (!v) continue;
        t.colors[c.localName] = v.localName === "sysClr" ? (v.getAttribute("lastClr") ?? (v.getAttribute("val") === "window" ? "FFFFFF" : "000000")) : (v.getAttribute("val") ?? "000000");
    }
    t.major = path(desc(doc.documentElement, "majorFont"), "latin")?.getAttribute("typeface") || t.major;
    t.minor = path(desc(doc.documentElement, "minorFont"), "latin")?.getAttribute("typeface") || t.minor;
    t.fills = [...(desc(doc.documentElement, "fillStyleLst")?.children ?? [])];
    t.lines = [...(desc(doc.documentElement, "lnStyleLst")?.children ?? [])];
    t.bgFills = [...(desc(doc.documentElement, "bgFillStyleLst")?.children ?? [])];
    return t;
};

// ------------------------------------------------------------------ paint

type Paint = {kind: "none"} | {kind: "color"; c: Rgba} | {kind: "grad"; stops: {pos: number; c: Rgba}[]; angle: number; radial: boolean} | {kind: "image"; url: string};

const paintFrom = (fill: Element | undefined, ctx: Ctx, ph: Rgba | null, image: (e: Element) => string | null, groupFill: Paint | null): Paint | null => {
    if (!fill) return null;
    switch (fill.localName) {
        case "noFill":
            return {kind: "none"};
        case "solidFill": {
            const c = colorIn(fill, ctx, ph);
            return c ? {kind: "color", c} : null;
        }
        case "gradFill": {
            const stops = kids(kid(fill, "gsLst"), "gs")
                .map((gs) => ({pos: num(gs.getAttribute("pos")) / 100000, c: colorIn(gs, ctx, ph)}))
                .filter((s): s is {pos: number; c: Rgba} => !!s.c)
                .sort((a, b) => a.pos - b.pos);
            if (!stops.length) return null;
            const lin = kid(fill, "lin");
            return {kind: "grad", stops, angle: lin ? num(lin.getAttribute("ang")) / 60000 : 90, radial: !lin && !!kid(fill, "path")};
        }
        case "pattFill": {
            const c = colorIn(kid(fill, "fgClr"), ctx, ph) ?? colorIn(kid(fill, "bgClr"), ctx, ph);
            return c ? {kind: "color", c} : null;
        }
        case "blipFill": {
            const url = image(fill);
            return url ? {kind: "image", url} : null;
        }
        case "grpFill":
            return groupFill;
    }
    return null;
};
const FILL_TAGS = new Set(["noFill", "solidFill", "gradFill", "pattFill", "blipFill", "grpFill"]);
const fillChild = (e: Element | undefined): Element | undefined => (e ? [...e.children].find((c) => FILL_TAGS.has(c.localName)) : undefined);

/** A style-matrix reference (fillRef / bgRef idx) resolved through the theme. */
const themeFill = (ref: Element | undefined, ctx: Ctx, image: (e: Element) => string | null): Paint | null => {
    if (!ref) return null;
    const idx = num(ref.getAttribute("idx"));
    if (idx === 0) return {kind: "none"};
    const ph = colorIn(ref, ctx);
    const list = idx >= 1000 ? ctx.theme.bgFills : ctx.theme.fills;
    const style = list[(idx >= 1000 ? idx - 1000 : idx) - 1];
    return paintFrom(style, ctx, ph, image, null) ?? (ph ? {kind: "color", c: ph} : null);
};

const paintCss = (p: Paint | null): string | null => {
    if (!p || p.kind === "none") return null;
    if (p.kind === "color") return css(p.c);
    if (p.kind === "image") return `url("${p.url}") center / cover no-repeat`;
    const stops = p.stops.map((s) => `${css(s.c)} ${Math.round(s.pos * 100)}%`).join(", ");
    return p.radial ? `radial-gradient(circle, ${stops})` : `linear-gradient(${p.angle + 90}deg, ${stops})`;
};
const mainColor = (p: Paint | null): string | null => (!p || p.kind === "none" || p.kind === "image" ? null : p.kind === "color" ? css(p.c) : css(p.stops[Math.floor(p.stops.length / 2)]!.c));

// ------------------------------------------------------------------ geometry

interface Geom {
    d: string;
    /** Open paths (lines, connectors, arcs) take arrowheads and no fill. */
    open: boolean;
}

const adjOf = (geom: Element | undefined): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const gd of kids(kid(geom, "avLst"), "gd")) {
        const m = (gd.getAttribute("fmla") ?? "").match(/^val\s+(-?\d+)/);
        if (m) out[gd.getAttribute("name") ?? ""] = Number(m[1]);
    }
    return out;
};

const polygon = (pts: [number, number][]): string => `M${pts.map(([x, y]) => `${r2(x)} ${r2(y)}`).join(" L")} Z`;
const r2 = (n: number): number => Math.round(n * 100) / 100;
const ellipsePath = (cx: number, cy: number, rx: number, ry: number): string => `M${r2(cx - rx)} ${r2(cy)} A${r2(rx)} ${r2(ry)} 0 1 0 ${r2(cx + rx)} ${r2(cy)} A${r2(rx)} ${r2(ry)} 0 1 0 ${r2(cx - rx)} ${r2(cy)} Z`;
const roundRectPath = (w: number, h: number, r: number): string => {
    const k = Math.max(0, Math.min(r, w / 2, h / 2));
    return `M${r2(k)} 0 H${r2(w - k)} A${r2(k)} ${r2(k)} 0 0 1 ${r2(w)} ${r2(k)} V${r2(h - k)} A${r2(k)} ${r2(k)} 0 0 1 ${r2(w - k)} ${r2(h)} H${r2(k)} A${r2(k)} ${r2(k)} 0 0 1 0 ${r2(h - k)} V${r2(k)} A${r2(k)} ${r2(k)} 0 0 1 ${r2(k)} 0 Z`;
};
const star = (w: number, h: number, n: number, inner: number): string => {
    const pts: [number, number][] = [];
    for (let i = 0; i < n * 2; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / n;
        const rr = i % 2 ? inner : 1;
        pts.push([w / 2 + (w / 2) * rr * Math.cos(a), h / 2 + (h / 2) * rr * Math.sin(a)]);
    }
    return polygon(pts);
};
const regular = (w: number, h: number, n: number, rot = -Math.PI / 2): string => {
    const pts: [number, number][] = [];
    for (let i = 0; i < n; i++) {
        const a = rot + (i * 2 * Math.PI) / n;
        pts.push([w / 2 + (w / 2) * Math.cos(a), h / 2 + (h / 2) * Math.sin(a)]);
    }
    return polygon(pts);
};

/** Preset geometries, sized w × h, with the file's adjust values (in 1/100000). */
export const presetGeom = (name: string, w: number, h: number, av: Record<string, number> = {}): Geom => {
    const ss = Math.min(w, h);
    const a = (k: string, d: number) => av[k] ?? d;
    switch (name) {
        case "line":
        case "straightConnector1":
            return {d: `M0 0 L${r2(w)} ${r2(h)}`, open: true};
        case "bentConnector2":
            return {d: `M0 0 L${r2(w)} 0 L${r2(w)} ${r2(h)}`, open: true};
        case "bentConnector3": {
            const x = (w * a("adj1", 50000)) / 100000;
            return {d: `M0 0 L${r2(x)} 0 L${r2(x)} ${r2(h)} L${r2(w)} ${r2(h)}`, open: true};
        }
        case "bentConnector4": {
            const x = (w * a("adj1", 50000)) / 100000;
            const y = (h * a("adj2", 50000)) / 100000;
            return {d: `M0 0 L${r2(x)} 0 L${r2(x)} ${r2(y)} L${r2(w)} ${r2(y)} L${r2(w)} ${r2(h)}`, open: true};
        }
        case "bentConnector5": {
            const x1 = (w * a("adj1", 50000)) / 100000;
            const y = (h * a("adj2", 50000)) / 100000;
            const x2 = (w * a("adj3", 50000)) / 100000;
            return {d: `M0 0 L${r2(x1)} 0 L${r2(x1)} ${r2(y)} L${r2(x2)} ${r2(y)} L${r2(x2)} ${r2(h)} L${r2(w)} ${r2(h)}`, open: true};
        }
        case "curvedConnector2":
            return {d: `M0 0 C${r2(w)} 0 ${r2(w)} 0 ${r2(w)} ${r2(h)}`, open: true};
        case "curvedConnector3":
        case "curvedConnector4":
        case "curvedConnector5": {
            const x = (w * a("adj1", 50000)) / 100000;
            return {d: `M0 0 C${r2(x)} 0 ${r2(x)} ${r2(h)} ${r2(w)} ${r2(h)}`, open: true};
        }
        case "arc": {
            const st = (a("adj1", 16200000) / 60000) * (Math.PI / 180);
            const en = (a("adj2", 0) / 60000) * (Math.PI / 180);
            const rx = w / 2;
            const ry = h / 2;
            const p = (t: number): [number, number] => [rx + rx * Math.cos(t), ry + ry * Math.sin(t)];
            let sweep = en - st;
            if (sweep <= 0) sweep += 2 * Math.PI;
            const [x1, y1] = p(st);
            const [x2, y2] = p(st + sweep);
            return {d: `M${r2(x1)} ${r2(y1)} A${r2(rx)} ${r2(ry)} 0 ${sweep > Math.PI ? 1 : 0} 1 ${r2(x2)} ${r2(y2)}`, open: true};
        }
        case "leftBracket":
            return {d: `M${r2(w)} 0 Q0 0 0 ${r2(h * 0.1)} L0 ${r2(h * 0.9)} Q0 ${r2(h)} ${r2(w)} ${r2(h)}`, open: true};
        case "rightBracket":
            return {d: `M0 0 Q${r2(w)} 0 ${r2(w)} ${r2(h * 0.1)} L${r2(w)} ${r2(h * 0.9)} Q${r2(w)} ${r2(h)} 0 ${r2(h)}`, open: true};
        case "leftBrace":
            return {d: `M${r2(w)} 0 Q${r2(w / 2)} 0 ${r2(w / 2)} ${r2(h * 0.1)} L${r2(w / 2)} ${r2(h * 0.4)} Q${r2(w / 2)} ${r2(h / 2)} 0 ${r2(h / 2)} Q${r2(w / 2)} ${r2(h / 2)} ${r2(w / 2)} ${r2(h * 0.6)} L${r2(w / 2)} ${r2(h * 0.9)} Q${r2(w / 2)} ${r2(h)} ${r2(w)} ${r2(h)}`, open: true};
        case "rightBrace":
            return {d: `M0 0 Q${r2(w / 2)} 0 ${r2(w / 2)} ${r2(h * 0.1)} L${r2(w / 2)} ${r2(h * 0.4)} Q${r2(w / 2)} ${r2(h / 2)} ${r2(w)} ${r2(h / 2)} Q${r2(w / 2)} ${r2(h / 2)} ${r2(w / 2)} ${r2(h * 0.6)} L${r2(w / 2)} ${r2(h * 0.9)} Q${r2(w / 2)} ${r2(h)} 0 ${r2(h)}`, open: true};
        case "roundRect":
        case "flowChartAlternateProcess":
            return {d: roundRectPath(w, h, (ss * a("adj", 16667)) / 100000), open: false};
        case "round2SameRect":
        case "round1Rect":
        case "snip1Rect":
        case "snip2SameRect":
        case "snipRoundRect":
            return {d: roundRectPath(w, h, (ss * a("adj1", a("adj", 16667))) / 100000), open: false};
        case "flowChartTerminator":
            return {d: roundRectPath(w, h, ss / 2), open: false};
        case "ellipse":
        case "flowChartConnector":
        case "circle":
        case "cloud":
        case "cloudCallout":
        case "donut":
        case "noSmoking":
        case "smileyFace":
            return {d: ellipsePath(w / 2, h / 2, w / 2, h / 2), open: false};
        case "triangle":
        case "flowChartExtract": {
            const x = (w * a("adj", 50000)) / 100000;
            return {d: polygon([[x, 0], [w, h], [0, h]]), open: false};
        }
        case "flowChartMerge":
            return {d: polygon([[0, 0], [w, 0], [w / 2, h]]), open: false};
        case "rtTriangle":
            return {d: polygon([[0, 0], [w, h], [0, h]]), open: false};
        case "diamond":
        case "flowChartDecision":
            return {d: polygon([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]), open: false};
        case "parallelogram":
        case "flowChartInputOutput": {
            const o = name === "parallelogram" ? (ss * a("adj", 25000)) / 100000 : w / 5;
            return {d: polygon([[o, 0], [w, 0], [w - o, h], [0, h]]), open: false};
        }
        case "trapezoid":
        case "flowChartManualOperation": {
            const o = name === "trapezoid" ? (ss * a("adj", 25000)) / 100000 : w / 5;
            return {d: polygon([[o, 0], [w - o, 0], [w, h], [0, h]]), open: false};
        }
        case "pentagon":
            return {d: regular(w, h, 5), open: false};
        case "hexagon": {
            const o = (ss * a("adj", 25000)) / 100000;
            return {d: polygon([[o, 0], [w - o, 0], [w, h / 2], [w - o, h], [o, h], [0, h / 2]]), open: false};
        }
        case "heptagon":
            return {d: regular(w, h, 7), open: false};
        case "octagon": {
            const o = (ss * a("adj", 29289)) / 100000;
            return {d: polygon([[o, 0], [w - o, 0], [w, o], [w, h - o], [w - o, h], [o, h], [0, h - o], [0, o]]), open: false};
        }
        case "decagon":
            return {d: regular(w, h, 10), open: false};
        case "dodecagon":
            return {d: regular(w, h, 12), open: false};
        case "homePlate":
        case "flowChartOffpageConnector": {
            const o = name === "homePlate" ? (ss * a("adj", 50000)) / 100000 : 0;
            return name === "homePlate" ? {d: polygon([[0, 0], [w - o, 0], [w, h / 2], [w - o, h], [0, h]]), open: false} : {d: polygon([[0, 0], [w, 0], [w, h * 0.8], [w / 2, h], [0, h * 0.8]]), open: false};
        }
        case "chevron": {
            const o = (ss * a("adj", 50000)) / 100000;
            return {d: polygon([[0, 0], [w - o, 0], [w, h / 2], [w - o, h], [0, h], [o, h / 2]]), open: false};
        }
        case "rightArrow":
        case "leftArrow": {
            const t = (h * a("adj1", 50000)) / 100000;
            const hl = (ss * a("adj2", 50000)) / 100000;
            const y1 = (h - t) / 2;
            const y2 = y1 + t;
            const pts: [number, number][] = [[0, y1], [w - hl, y1], [w - hl, 0], [w, h / 2], [w - hl, h], [w - hl, y2], [0, y2]];
            return {d: polygon(name === "leftArrow" ? pts.map(([x, y]) => [w - x, y]) : pts), open: false};
        }
        case "upArrow":
        case "downArrow": {
            const t = (w * a("adj1", 50000)) / 100000;
            const hl = (ss * a("adj2", 50000)) / 100000;
            const x1 = (w - t) / 2;
            const x2 = x1 + t;
            const pts: [number, number][] = [[x1, h], [x1, hl], [0, hl], [w / 2, 0], [w, hl], [x2, hl], [x2, h]];
            return {d: polygon(name === "downArrow" ? pts.map(([x, y]) => [x, h - y]) : pts), open: false};
        }
        case "leftRightArrow": {
            const t = (h * a("adj1", 50000)) / 100000;
            const hl = (ss * a("adj2", 50000)) / 100000;
            const y1 = (h - t) / 2;
            const y2 = y1 + t;
            return {d: polygon([[0, h / 2], [hl, 0], [hl, y1], [w - hl, y1], [w - hl, 0], [w, h / 2], [w - hl, h], [w - hl, y2], [hl, y2], [hl, h]]), open: false};
        }
        case "upDownArrow": {
            const t = (w * a("adj1", 50000)) / 100000;
            const hl = (ss * a("adj2", 50000)) / 100000;
            const x1 = (w - t) / 2;
            const x2 = x1 + t;
            return {d: polygon([[w / 2, 0], [w, hl], [x2, hl], [x2, h - hl], [w, h - hl], [w / 2, h], [0, h - hl], [x1, h - hl], [x1, hl], [0, hl]]), open: false};
        }
        case "notchedRightArrow":
        case "stripedRightArrow": {
            const t = (h * a("adj1", 50000)) / 100000;
            const hl = (ss * a("adj2", 50000)) / 100000;
            const y1 = (h - t) / 2;
            const y2 = y1 + t;
            return {d: polygon([[0, y1], [w - hl, y1], [w - hl, 0], [w, h / 2], [w - hl, h], [w - hl, y2], [0, y2], ...(name === "notchedRightArrow" ? ([[hl / 2, h / 2]] as [number, number][]) : [])]), open: false};
        }
        case "plus":
        case "mathPlus": {
            const o = (ss * a("adj", 25000)) / 100000;
            return {d: polygon([[o, 0], [w - o, 0], [w - o, o], [w, o], [w, h - o], [w - o, h - o], [w - o, h], [o, h], [o, h - o], [0, h - o], [0, o], [o, o]]), open: false};
        }
        case "star4":
            return {d: star(w, h, 4, 0.38), open: false};
        case "star5":
            return {d: star(w, h, 5, 0.38), open: false};
        case "star6":
            return {d: star(w, h, 6, 0.5), open: false};
        case "star7":
        case "star8":
        case "star10":
        case "star12":
        case "star16":
        case "star24":
        case "star32":
            return {d: star(w, h, Number(name.slice(4)), 0.75), open: false};
        case "can":
        case "flowChartMagneticDisk": {
            const ry = (ss * a("adj", 25000)) / 200000;
            return {d: `M0 ${r2(ry)} A${r2(w / 2)} ${r2(ry)} 0 0 1 ${r2(w)} ${r2(ry)} V${r2(h - ry)} A${r2(w / 2)} ${r2(ry)} 0 0 1 0 ${r2(h - ry)} Z M0 ${r2(ry)} A${r2(w / 2)} ${r2(ry)} 0 0 0 ${r2(w)} ${r2(ry)}`, open: false};
        }
        case "flowChartDocument":
            return {d: `M0 0 H${r2(w)} V${r2(h * 0.83)} C${r2(w * 0.7)} ${r2(h * 0.6)} ${r2(w * 0.3)} ${r2(h * 1.1)} 0 ${r2(h * 0.9)} Z`, open: false};
        case "flowChartPredefinedProcess":
            return {d: `M0 0 H${r2(w)} V${r2(h)} H0 Z M${r2(w / 8)} 0 V${r2(h)} M${r2((w * 7) / 8)} 0 V${r2(h)}`, open: false};
        case "frame": {
            const o = (ss * a("adj1", 12500)) / 100000;
            return {d: `M0 0 H${r2(w)} V${r2(h)} H0 Z M${r2(o)} ${r2(o)} V${r2(h - o)} H${r2(w - o)} V${r2(o)} Z`, open: false};
        }
        case "wedgeRectCallout":
        case "wedgeRoundRectCallout":
        case "wedgeEllipseCallout": {
            const tx = w / 2 + (w * a("adj1", -20833)) / 100000;
            const ty = h / 2 + (h * a("adj2", 62500)) / 100000;
            const body = name === "wedgeEllipseCallout" ? ellipsePath(w / 2, h / 2, w / 2, h / 2) : name === "wedgeRoundRectCallout" ? roundRectPath(w, h, ss / 6) : polygon([[0, 0], [w, 0], [w, h], [0, h]]);
            const bx = Math.max(w * 0.2, Math.min(w * 0.8, tx));
            const by = Math.max(h * 0.2, Math.min(h * 0.8, ty));
            const tail = Math.abs(ty - h / 2) / h > Math.abs(tx - w / 2) / w ? polygon([[bx - w * 0.08, h / 2], [tx, ty], [bx + w * 0.08, h / 2]]) : polygon([[w / 2, by - h * 0.08], [tx, ty], [w / 2, by + h * 0.08]]);
            return {d: `${body} ${tail}`, open: false};
        }
        default:
            return {d: `M0 0 H${r2(w)} V${r2(h)} H0 Z`, open: false};
    }
};

/** Custom geometry (a:custGeom) scaled to w × h. Guide formulas other than plain numbers are not evaluated. */
const customGeom = (cg: Element, w: number, h: number): Geom | null => {
    const parts: string[] = [];
    let open = true;
    let any = false;
    for (const p of kids(kid(cg, "pathLst"), "path")) {
        const pw = num(p.getAttribute("w"), 0) || w;
        const ph = num(p.getAttribute("h"), 0) || h;
        const sx = pw ? w / pw : 1;
        const sy = ph ? h / ph : 1;
        const pt = (e: Element | undefined): [number, number] | null => {
            const x = e?.getAttribute("x");
            const y = e?.getAttribute("y");
            if (x === null || y === null || x === undefined || y === undefined || !/^-?\d+(\.\d+)?$/.test(x) || !/^-?\d+(\.\d+)?$/.test(y)) return null;
            return [Number(x) * sx, Number(y) * sy];
        };
        let cur: [number, number] = [0, 0];
        for (const c of [...p.children]) {
            const pts = kids(c, "pt").map(pt);
            if (pts.some((q) => !q)) return null;
            const P = pts as [number, number][];
            switch (c.localName) {
                case "moveTo":
                    cur = P[0]!;
                    parts.push(`M${r2(cur[0])} ${r2(cur[1])}`);
                    break;
                case "lnTo":
                    cur = P[0]!;
                    parts.push(`L${r2(cur[0])} ${r2(cur[1])}`);
                    break;
                case "cubicBezTo":
                    cur = P[2]!;
                    parts.push(`C${P.map(([x, y]) => `${r2(x)} ${r2(y)}`).join(" ")}`);
                    break;
                case "quadBezTo":
                    cur = P[1]!;
                    parts.push(`Q${P.map(([x, y]) => `${r2(x)} ${r2(y)}`).join(" ")}`);
                    break;
                case "arcTo": {
                    const wr = num(c.getAttribute("wR")) * sx;
                    const hr = num(c.getAttribute("hR")) * sy;
                    const st = (num(c.getAttribute("stAng")) / 60000) * (Math.PI / 180);
                    const sw = (num(c.getAttribute("swAng")) / 60000) * (Math.PI / 180);
                    const cx = cur[0] - wr * Math.cos(st);
                    const cy = cur[1] - hr * Math.sin(st);
                    const end: [number, number] = [cx + wr * Math.cos(st + sw), cy + hr * Math.sin(st + sw)];
                    parts.push(`A${r2(wr)} ${r2(hr)} 0 ${Math.abs(sw) > Math.PI ? 1 : 0} ${sw > 0 ? 1 : 0} ${r2(end[0])} ${r2(end[1])}`);
                    cur = end;
                    break;
                }
                case "close":
                    parts.push("Z");
                    open = false;
                    break;
            }
            any = true;
        }
        if (p.getAttribute("fill") !== "none" && parts.includes("Z")) open = false;
    }
    return any ? {d: parts.join(" "), open} : null;
};

// ------------------------------------------------------------------ lines and arrowheads

interface Stroke {
    color: string;
    width: number;
    dash: string | null;
    head: Element | undefined;
    tail: Element | undefined;
}

const DASH: Record<string, number[]> = {dash: [4, 3], sysDash: [3, 1], sysDot: [1, 1], sysDashDot: [3, 1, 1, 1], sysDashDotDot: [3, 1, 1, 1, 1, 1], dot: [1, 3], dashDot: [4, 3, 1, 3], lgDash: [8, 3], lgDashDot: [8, 3, 1, 3], lgDashDotDot: [8, 3, 1, 3, 1, 3]};
const END_SIZE: Record<string, number> = {sm: 2, med: 3, lg: 5};

const addMarker = (defs: SVGDefsElement, end: Element, color: string, width: number, minPx: number): string | null => {
    const type = end.getAttribute("type") ?? "none";
    if (type === "none") return null;
    const base = Math.max(width, minPx);
    const L = base * (END_SIZE[end.getAttribute("len") ?? "med"] ?? 3);
    const W = base * (END_SIZE[end.getAttribute("w") ?? "med"] ?? 3);
    const id = nextId("cs-arrow-");
    const m = svgEl("marker", {id, viewBox: `0 0 ${r2(L)} ${r2(W)}`, markerWidth: r2(L), markerHeight: r2(W), refY: r2(W / 2), orient: "auto-start-reverse", markerUnits: "userSpaceOnUse", overflow: "visible"});
    let shape: SVGElement;
    switch (type) {
        case "stealth":
            m.setAttribute("refX", String(r2(L)));
            shape = svgEl("path", {d: `M0 0 L${r2(L)} ${r2(W / 2)} L0 ${r2(W)} L${r2(L * 0.3)} ${r2(W / 2)} Z`, fill: color});
            break;
        case "arrow":
            m.setAttribute("refX", String(r2(L - width / 2)));
            shape = svgEl("path", {d: `M0 0 L${r2(L)} ${r2(W / 2)} L0 ${r2(W)}`, fill: "none", stroke: color, "stroke-width": r2(width), "stroke-linejoin": "miter"});
            break;
        case "diamond":
            m.setAttribute("refX", String(r2(L / 2)));
            shape = svgEl("path", {d: `M0 ${r2(W / 2)} L${r2(L / 2)} 0 L${r2(L)} ${r2(W / 2)} L${r2(L / 2)} ${r2(W)} Z`, fill: color});
            break;
        case "oval":
            m.setAttribute("refX", String(r2(L / 2)));
            shape = svgEl("ellipse", {cx: r2(L / 2), cy: r2(W / 2), rx: r2(L / 2), ry: r2(W / 2), fill: color});
            break;
        default:
            m.setAttribute("refX", String(r2(L)));
            shape = svgEl("path", {d: `M0 0 L${r2(L)} ${r2(W / 2)} L0 ${r2(W)} Z`, fill: color});
    }
    m.append(shape);
    defs.append(m);
    return `url(#${id})`;
};

// ------------------------------------------------------------------ deck

export interface Deck {
    container: HTMLElement;
    slides: HTMLElement[];
    width: number;
    notes: string[];
}

export const buildDeck = (files: Files, blobUrl: (data: Uint8Array<ArrayBuffer>, type: string) => string): Deck => {
    const td = new TextDecoder();
    const xmlCache = new Map<string, Document | null>();
    const xml = (p: string | undefined): Document | null => {
        if (!p || !files[p]) return null;
        if (!xmlCache.has(p)) {
            const d = new DOMParser().parseFromString(td.decode(files[p]), "application/xml");
            xmlCache.set(p, d.getElementsByTagName("parsererror").length ? null : d);
        }
        return xmlCache.get(p) ?? null;
    };
    const relCache = new Map<string, Map<string, Rel>>();
    const relsOf = (p: string): Map<string, Rel> => {
        const hit = relCache.get(p);
        if (hit) return hit;
        const dir = p.slice(0, p.lastIndexOf("/"));
        const name = p.slice(p.lastIndexOf("/") + 1);
        const doc = xml(`${dir}/_rels/${name}.rels`);
        const map = new Map<string, Rel>();
        for (const r of doc?.getElementsByTagName("Relationship") ?? []) {
            if (r.getAttribute("TargetMode") === "External") continue;
            const target = r.getAttribute("Target") ?? "";
            const parts = (target.startsWith("/") ? target.slice(1) : `${dir}/${target}`).split("/");
            const norm: string[] = [];
            for (const s of parts) s === ".." ? norm.pop() : s !== "." && norm.push(s);
            map.set(r.getAttribute("Id") ?? "", {target: norm.join("/"), type: r.getAttribute("Type") ?? ""});
        }
        relCache.set(p, map);
        return map;
    };
    const relByType = (p: string, t: string): string | undefined => [...relsOf(p).values()].find((r) => r.type.endsWith(`/${t}`))?.target;
    const notes: string[] = [];
    const noteOnce = (s: string) => {
        if (!notes.includes(s)) notes.push(s);
    };

    const MIME: Record<string, string> = {png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", webp: "image/webp", svg: "image/svg+xml", tif: "image/tiff", tiff: "image/tiff"};
    const imageUrls = new Map<string, string | null>();
    const imageFor = (owner: string) => (blipParent: Element): string | null => {
        const blip = desc(blipParent, "blip");
        const rid = blip?.getAttributeNS(NS_R, "embed");
        const target = rid ? relsOf(owner).get(rid)?.target : undefined;
        if (!target || !files[target]) return null;
        if (imageUrls.has(target)) return imageUrls.get(target)!;
        const ext = target.split(".").pop()?.toLowerCase() ?? "";
        const mime = MIME[ext];
        const url = mime ? blobUrl(files[target]!, mime) : null;
        if (!mime) noteOnce(`Some pictures (${ext.toUpperCase()}) can't be shown here.`);
        imageUrls.set(target, url);
        return url;
    };

    const pres = xml("ppt/presentation.xml");
    const sz = desc(pres?.documentElement, "sldSz");
    const cx = num(sz?.getAttribute("cx"), 12192000);
    const cy = num(sz?.getAttribute("cy"), 6858000);
    const k = SLIDE_W / cx; // px per EMU
    const scale = SLIDE_W / (cx / 9525);
    const slideH = Math.round(cy * k);
    const ptPx = (pt: number) => pt * (96 / 72) * scale;
    const presDefaults = desc(pres?.documentElement, "defaultTextStyle");
    const presRels = relsOf("ppt/presentation.xml");
    const slidePaths = [...(desc(pres?.documentElement, "sldIdLst")?.children ?? [])]
        .map((s) => presRels.get(s.getAttributeNS(NS_R, "id") ?? "")?.target ?? "")
        .filter((p) => !!files[p]);

    // ---------------------------------------------------------- text

    interface TextOpts {
        ctx: Ctx;
        /** lstStyle-like elements, most specific first (lvlNpPr children). */
        chain: (Element | undefined)[];
        fontRef: Rgba | null;
        bodyPr: (Element | undefined)[];
        forceColor?: string | null;
        forceBold?: boolean;
        noBullets?: boolean;
    }
    const lvlProp = <T>(chain: (Element | undefined)[], lvl: number, get: (p: Element) => T | null | undefined): T | null => {
        for (const st of chain) {
            const p = kid(st, `lvl${lvl + 1}pPr`) ?? (st?.localName?.endsWith("pPr") ? st : undefined);
            if (!p) continue;
            const v = get(p);
            if (v !== null && v !== undefined) return v;
        }
        return null;
    };
    const fontFamily = (face: string | null | undefined, ctx: Ctx): string | null => {
        if (!face) return null;
        const f = face.startsWith("+mj") ? ctx.theme.major : face.startsWith("+mn") ? ctx.theme.minor : face;
        return `"${f.replace(/"/g, "")}", Carlito, Calibri, "Segoe UI", Arial, sans-serif`;
    };
    const bodyAttr = (chain: (Element | undefined)[], name: string): string | null => {
        for (const b of chain) {
            const v = b?.getAttribute(name);
            if (v !== null && v !== undefined) return v;
        }
        return null;
    };

    const renderText = (body: Element, o: TextOpts): HTMLElement => {
        const bodyChain = [kid(body, "bodyPr"), ...o.bodyPr];
        const box = html("div", "txt");
        const anchor = bodyAttr(bodyChain, "anchor");
        box.style.justifyContent = anchor === "ctr" ? "center" : anchor === "b" ? "flex-end" : "flex-start";
        const ins = (n: string, d: number) => num(bodyAttr(bodyChain, n), d) * k;
        box.style.padding = `${ins("tIns", 45720)}px ${ins("rIns", 91440)}px ${ins("bIns", 45720)}px ${ins("lIns", 91440)}px`;
        if (bodyAttr(bodyChain, "wrap") === "none") box.style.whiteSpace = "nowrap";
        const vert = bodyAttr(bodyChain, "vert");
        if (vert === "vert" || vert === "eaVert") box.style.writingMode = "vertical-rl";
        else if (vert === "vert270") {
            box.style.writingMode = "vertical-rl";
            box.style.transform = "rotate(180deg)";
        }
        const autofit = desc(kid(body, "bodyPr"), "normAutofit");
        const fontScale = autofit ? num(autofit.getAttribute("fontScale"), 100000) / 100000 : 1;
        const lnReduce = autofit ? num(autofit.getAttribute("lnSpcReduction"), 0) / 100000 : 0;
        const chain = [kid(body, "lstStyle"), ...o.chain, presDefaults];
        const counters: number[] = [];
        for (const p of kids(body, "p")) {
            const pPr = kid(p, "pPr");
            const lvl = num(pPr?.getAttribute("lvl"), 0);
            const pc = [pPr, ...chain];
            const para = html("p");
            const algn = lvlProp(pc, lvl, (e) => e.getAttribute("algn"));
            para.style.textAlign = algn === "ctr" ? "center" : algn === "r" ? "right" : algn === "just" || algn === "dist" ? "justify" : "left";
            const marL = lvlProp(pc, lvl, (e) => e.getAttribute("marL"));
            const indent = lvlProp(pc, lvl, (e) => e.getAttribute("indent"));
            para.style.paddingLeft = `${num(marL) * k}px`;
            para.style.textIndent = `${num(indent) * k}px`;
            const spc = (tag: string) => lvlProp(pc, lvl, (e) => path(e, tag, "spcPts")?.getAttribute("val") ?? null);
            const sb = spc("spcBef");
            const sa = spc("spcAft");
            if (sb) para.style.marginTop = `${ptPx(num(sb) / 100)}px`;
            if (sa) para.style.marginBottom = `${ptPx(num(sa) / 100)}px`;
            const ls = lvlProp(pc, lvl, (e) => path(e, "lnSpc", "spcPct")?.getAttribute("val") ?? null);
            const lineFactor = (ls ? num(ls) / 100000 : 1) * (1 - lnReduce);
            para.style.lineHeight = String(Math.max(0.6, 1.2 * lineFactor));
            const def = (get: (r: Element) => string | null | undefined) => lvlProp(pc, lvl, (e) => {
                const d = kid(e, "defRPr");
                return d ? get(d) : null;
            });
            const colorFrom = (list: (Element | undefined)[]) =>
                lvlProp(list, lvl, (e) => {
                    const d = kid(e, "defRPr");
                    const f = d ? kid(d, "solidFill") : undefined;
                    return f ? colorIn(f, o.ctx) : null;
                });
            // The shape's own list style beats its style's font colour, which beats the layout / master styles.
            const ownColor = colorFrom([pPr, kid(body, "lstStyle")]);
            const restColor = colorFrom([...o.chain, presDefaults]);
            let maxSize = 0;
            let any = false;
            const runs = [...p.children].filter((r) => r.localName === "r" || r.localName === "fld" || r.localName === "br");
            for (const r of runs) {
                if (r.localName === "br") {
                    para.append(html("br"));
                    continue;
                }
                const t = kid(r, "t")?.textContent ?? "";
                if (!t) continue;
                any = true;
                const rPr = kid(r, "rPr");
                const span = html("span", undefined, t);
                const size = num(rPr?.getAttribute("sz") ?? def((d) => d.getAttribute("sz")), 1800) / 100;
                maxSize = Math.max(maxSize, size);
                span.style.fontSize = `${ptPx(size * fontScale)}px`;
                const bold = rPr?.getAttribute("b") ?? def((d) => d.getAttribute("b"));
                if (bold === "1" || bold === "true" || o.forceBold) span.style.fontWeight = "700";
                const it = rPr?.getAttribute("i") ?? def((d) => d.getAttribute("i"));
                if (it === "1" || it === "true") span.style.fontStyle = "italic";
                const u = rPr?.getAttribute("u") ?? def((d) => d.getAttribute("u"));
                const st = rPr?.getAttribute("strike") ?? def((d) => d.getAttribute("strike"));
                const deco = [u && u !== "none" ? "underline" : "", st && st !== "noStrike" ? "line-through" : ""].filter(Boolean).join(" ");
                if (deco) span.style.textDecoration = deco;
                const base = num(rPr?.getAttribute("baseline"), 0);
                if (base) {
                    span.style.verticalAlign = base > 0 ? "super" : "sub";
                    span.style.fontSize = `${ptPx(size * fontScale * 0.7)}px`;
                }
                const cap = rPr?.getAttribute("cap") ?? def((d) => d.getAttribute("cap"));
                if (cap === "all") span.style.textTransform = "uppercase";
                else if (cap === "small") span.style.fontVariant = "small-caps";
                const runFill = kid(rPr, "solidFill");
                const c = (runFill ? colorIn(runFill, o.ctx) : null) ?? (kid(rPr, "gradFill") ? colorIn(desc(kid(rPr, "gradFill"), "gs"), o.ctx) : null);
                const fallback = ownColor ?? o.fontRef ?? restColor;
                const color = c ? css(c) : (o.forceColor ?? (fallback ? css(fallback) : null));
                if (color) span.style.color = color;
                const hl = kid(rPr, "highlight");
                if (hl) {
                    const h = colorIn(hl, o.ctx);
                    if (h) span.style.background = css(h);
                }
                const face = kid(rPr, "latin")?.getAttribute("typeface") ?? def((d) => kid(d, "latin")?.getAttribute("typeface"));
                const fam = fontFamily(face, o.ctx);
                if (fam) span.style.fontFamily = fam;
                para.append(span);
            }
            const endSize = num(kid(p, "endParaRPr")?.getAttribute("sz") ?? def((d) => d.getAttribute("sz")), 1800) / 100;
            const fs = (maxSize || endSize) * fontScale;
            para.style.fontSize = `${ptPx(fs)}px`;
            if (!any) {
                para.append("\u00a0");
            } else if (!o.noBullets) {
                const none = lvlProp(pc, lvl, (e) => (kid(e, "buNone") ? "none" : kid(e, "buChar") ? "char" : kid(e, "buAutoNum") ? "num" : null));
                if (none === "char" || none === "num") {
                    let mark: string;
                    if (none === "char") mark = lvlProp(pc, lvl, (e) => kid(e, "buChar")?.getAttribute("char") ?? null) ?? "•";
                    else {
                        counters.length = lvl + 1;
                        counters[lvl] = (counters[lvl] ?? 0) + 1;
                        const scheme = lvlProp(pc, lvl, (e) => kid(e, "buAutoNum")?.getAttribute("type") ?? null) ?? "arabicPeriod";
                        const n = counters[lvl]!;
                        mark = scheme.startsWith("alphaLc") ? `${String.fromCharCode(96 + ((n - 1) % 26) + 1)}.` : scheme.startsWith("alphaUc") ? `${String.fromCharCode(64 + ((n - 1) % 26) + 1)}.` : scheme.startsWith("romanLc") ? `${["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"][(n - 1) % 10]}.` : scheme.includes("ParenR") ? `${n})` : `${n}.`;
                    }
                    if (/^[\uf000-\uf0ff]$/.test(mark)) mark = "•";
                    const b = html("span", "bullet", mark);
                    const firstColor = (para.firstElementChild as HTMLElement | null)?.style.color;
                    if (firstColor) b.style.color = firstColor;
                    b.style.display = "inline-block";
                    b.style.minWidth = `${Math.max(0, -num(indent) * k)}px`;
                    b.style.textIndent = "0";
                    para.prepend(b);
                }
            } else {
                counters.length = 0;
            }
            box.append(para);
        }
        return box;
    };

    // ---------------------------------------------------------- shapes

    interface Layer {
        owner: string;
        ctx: Ctx;
        /** Placeholder lookup for position, text styles and body properties (layout, then master). */
        phSources: Document[];
        masterTx: Element | undefined;
        skipPlaceholders: boolean;
    }
    const phKeyOf = (sp: Element): {type: string; idx: string} | null => {
        const ph = desc(kid(sp, "nvSpPr") ?? kid(sp, "nvPicPr") ?? kid(sp, "nvGraphicFramePr"), "ph");
        if (!ph) return null;
        return {type: ph.getAttribute("type") ?? "body", idx: ph.getAttribute("idx") ?? ""};
    };
    const findPh = (doc: Document, key: {type: string; idx: string}): Element | undefined => {
        const all = [...doc.getElementsByTagNameNS("*", "sp")].filter((sp) => phKeyOf(sp));
        const sameType = (t: string) => (key.type === "body" || key.type === "obj" ? ["body", "obj"].includes(t) : key.type === "ctrTitle" ? ["ctrTitle", "title"].includes(t) : key.type === "subTitle" ? ["subTitle", "body"].includes(t) : t === key.type);
        return (
            (key.idx ? all.find((sp) => phKeyOf(sp)!.idx === key.idx) : undefined) ??
            all.find((sp) => phKeyOf(sp)!.type === key.type) ??
            all.find((sp) => sameType(phKeyOf(sp)!.type))
        );
    };
    const xfrmBox = (x: Element | undefined): (Box & {rot: number; flipH: boolean; flipV: boolean}) | null => {
        const off = kid(x, "off");
        const ext = kid(x, "ext");
        if (!off || !ext) return null;
        return {x: num(off.getAttribute("x")), y: num(off.getAttribute("y")), w: num(ext.getAttribute("cx")), h: num(ext.getAttribute("cy")), rot: num(x?.getAttribute("rot")) / 60000, flipH: x?.getAttribute("flipH") === "1", flipV: x?.getAttribute("flipV") === "1"};
    };

    const drawShape = (
        target: HTMLElement,
        shape: Element,
        layer: Layer,
        group: (b: Box) => Box,
        groupFill: Paint | null,
    ): void => {
        const {ctx} = layer;
        const image = imageFor(layer.owner);
        const spPr = kid(shape, "spPr");
        const style = kid(shape, "style");
        const key = phKeyOf(shape);
        const phEls = key ? layer.phSources.map((d) => findPh(d, key)).filter((e): e is Element => !!e) : [];
        let xf = xfrmBox(kid(spPr, "xfrm"));
        for (const ph of phEls) xf ??= xfrmBox(kid(kid(ph, "spPr"), "xfrm"));
        if (!xf) return;
        const b = group(xf);
        const w = b.w * k;
        const h = b.h * k;
        const node = html("div", "shp");
        node.style.left = `${b.x * k}px`;
        node.style.top = `${b.y * k}px`;
        node.style.width = `${w}px`;
        node.style.height = `${h}px`;
        if (xf.rot) node.style.transform = `rotate(${xf.rot}deg)`;

        // Geometry: own, else a placeholder's (rare), else a rectangle.
        const prst = kid(spPr, "prstGeom") ?? phEls.map((p) => kid(kid(p, "spPr"), "prstGeom")).find(Boolean);
        const cust = kid(spPr, "custGeom");
        const geomName = prst?.getAttribute("prst") ?? (cust ? "custom" : "rect");
        const geom = (cust ? customGeom(cust, w, h) : null) ?? presetGeom(geomName, w, h, adjOf(prst));

        // Fill and line, falling back to the shape style (theme matrix) as PowerPoint does.
        const ownFill = fillChild(spPr);
        let fill = paintFrom(ownFill, ctx, null, image, groupFill);
        if (!ownFill) {
            for (const ph of phEls) fill ??= paintFrom(fillChild(kid(ph, "spPr")), ctx, null, image, groupFill);
            fill ??= themeFill(kid(style, "fillRef"), ctx, image);
        }
        if (geom.open) fill = null;
        const stroke = ((): Stroke | null => {
            const ln = kid(spPr, "ln") ?? phEls.map((p) => kid(kid(p, "spPr"), "ln")).find(Boolean);
            const lnRef = kid(style, "lnRef");
            const refIdx = num(lnRef?.getAttribute("idx"), 0);
            const themeLn = refIdx > 0 ? ctx.theme.lines[refIdx - 1] : undefined;
            const refColor = lnRef ? colorIn(lnRef, ctx) : null;
            const lnFill = fillChild(ln);
            let color: string | null | undefined;
            if (lnFill?.localName === "noFill") return null;
            if (lnFill) color = mainColor(paintFrom(lnFill, ctx, refColor, image, groupFill));
            if (color === undefined || color === null) {
                if (!themeLn && !ln) return null;
                const tf = fillChild(themeLn);
                if (tf?.localName === "noFill") return null;
                color = mainColor(paintFrom(tf, ctx, refColor, image, null)) ?? (refColor ? css(refColor) : null);
                if (!color) {
                    if (!ln) return null;
                    color = css(refColor ?? parseHex(ctx.theme.colors[ctx.map["tx1"] ?? "dk1"] ?? "000000")!);
                }
            }
            const wEmu = num(ln?.getAttribute("w") ?? themeLn?.getAttribute("w"), 9525);
            const dashName = kid(ln, "prstDash")?.getAttribute("val") ?? kid(themeLn, "prstDash")?.getAttribute("val") ?? "solid";
            const width = Math.max(0.5, wEmu * k);
            const pattern = DASH[dashName];
            return {color, width, dash: pattern ? pattern.map((n) => r2(n * width)).join(" ") : null, head: kid(ln, "headEnd") ?? kid(themeLn, "headEnd"), tail: kid(ln, "tailEnd") ?? kid(themeLn, "tailEnd")};
        })();

        if (fill?.kind !== "none" || stroke) {
            // A zero-height (horizontal) or zero-width line still needs a drawable canvas.
            const svg = svgEl("svg", {width: r2(Math.max(w, 1)), height: r2(Math.max(h, 1)), overflow: "visible", class: "geom"});
            const defs = svgEl("defs");
            svg.append(defs);
            const g = svgEl("g");
            const flips: string[] = [];
            if (xf.flipH) flips.push(`translate(${r2(w)} 0) scale(-1 1)`);
            if (xf.flipV) flips.push(`translate(0 ${r2(h)}) scale(1 -1)`);
            if (flips.length) g.setAttribute("transform", flips.join(" "));
            const p = svgEl("path", {d: geom.d, "data-kind": geom.open ? "line" : "shape", "data-geom": geomName});
            let fillAttr = "none";
            if (fill && fill.kind === "color") fillAttr = css(fill.c);
            else if (fill && fill.kind === "grad") {
                const id = nextId("cs-grad-");
                const grad = fill.radial ? svgEl("radialGradient", {id}) : svgEl("linearGradient", {id, gradientTransform: `rotate(${r2(fill.angle)} 0.5 0.5)`});
                for (const s of fill.stops) grad.append(svgEl("stop", {offset: `${r2(s.pos * 100)}%`, "stop-color": css({...s.c, a: 1}), "stop-opacity": r2(s.c.a)}));
                defs.append(grad);
                fillAttr = `url(#${id})`;
            } else if (fill && fill.kind === "image") {
                const id = nextId("cs-img-");
                const pat = svgEl("pattern", {id, patternUnits: "userSpaceOnUse", width: r2(w), height: r2(h)});
                pat.append(svgEl("image", {href: fill.url, width: r2(w), height: r2(h), preserveAspectRatio: "xMidYMid slice"}));
                defs.append(pat);
                fillAttr = `url(#${id})`;
            }
            p.setAttribute("fill", fillAttr);
            p.setAttribute("fill-rule", "evenodd");
            const base = mainColor(fill);
            if (base) p.setAttribute("data-color", base);
            if (stroke) {
                p.setAttribute("stroke", stroke.color);
                p.setAttribute("stroke-width", String(r2(stroke.width)));
                p.setAttribute("stroke-linejoin", "round");
                if (stroke.dash) p.setAttribute("stroke-dasharray", stroke.dash);
                if (geom.open) {
                    const minPx = 0.75 * (96 / 72) * scale * 1.6;
                    const ms = stroke.head ? addMarker(defs, stroke.head, stroke.color, stroke.width, minPx) : null;
                    const me = stroke.tail ? addMarker(defs, stroke.tail, stroke.color, stroke.width, minPx) : null;
                    if (ms) p.setAttribute("marker-start", ms);
                    if (me) p.setAttribute("marker-end", me);
                }
            } else p.setAttribute("stroke", "none");
            g.append(p);
            svg.append(g);
            node.append(svg);
        }

        const body = kid(shape, "txBody");
        if (body && [...body.getElementsByTagNameNS("*", "t")].some((t) => t.textContent)) {
            const fontRef = kid(style, "fontRef");
            const fontRefColor = fontRef ? colorIn(fontRef, ctx) : null;
            const phType = key?.type ?? "";
            const masterStyle = !key ? kid(layer.masterTx, "otherStyle") : phType === "title" || phType === "ctrTitle" ? kid(layer.masterTx, "titleStyle") : ["body", "obj", "subTitle", ""].includes(phType) ? kid(layer.masterTx, "bodyStyle") : kid(layer.masterTx, "otherStyle");
            const chain = [...phEls.map((e) => kid(kid(e, "txBody"), "lstStyle")), masterStyle];
            const txt = renderText(body, {
                ctx,
                chain,
                fontRef: fontRefColor,
                bodyPr: phEls.map((e) => kid(kid(e, "txBody"), "bodyPr")),
                noBullets: !key && !chain.some((c) => c && desc(c, "buChar")),
            });
            // Shape text is laid out in txXfrm (SmartArt) or the shape box.
            const txXfrm = xfrmBox(kid(shape, "txXfrm"));
            if (txXfrm) {
                const tb = group(txXfrm);
                txt.style.position = "absolute";
                txt.style.left = `${(tb.x - b.x) * k}px`;
                txt.style.top = `${(tb.y - b.y) * k}px`;
                txt.style.width = `${tb.w * k}px`;
                txt.style.height = `${tb.h * k}px`;
            }
            if (phType === "title" || phType === "ctrTitle") txt.dataset["title"] = "1";
            node.append(txt);
        }
        if (!node.childNodes.length) return;
        target.append(node);
    };

    const drawPicture = (target: HTMLElement, pic: Element, layer: Layer, group: (b: Box) => Box): void => {
        const spPr = kid(pic, "spPr");
        const key = phKeyOf(pic);
        let xf = xfrmBox(kid(spPr, "xfrm"));
        if (!xf && key) for (const d of layer.phSources) xf ??= xfrmBox(kid(kid(findPh(d, key), "spPr"), "xfrm"));
        if (!xf) return;
        const b = group(xf);
        const node = html("div", "shp pic");
        node.style.left = `${b.x * k}px`;
        node.style.top = `${b.y * k}px`;
        node.style.width = `${b.w * k}px`;
        node.style.height = `${b.h * k}px`;
        const t: string[] = [];
        if (xf.rot) t.push(`rotate(${xf.rot}deg)`);
        if (xf.flipH) t.push("scaleX(-1)");
        if (xf.flipV) t.push("scaleY(-1)");
        if (t.length) node.style.transform = t.join(" ");
        const blipFill = kid(pic, "blipFill");
        const url = blipFill ? imageFor(layer.owner)(blipFill) : null;
        if (url) {
            const img = html("img");
            img.alt = "";
            img.src = url;
            const src = kid(blipFill, "srcRect");
            const l = num(src?.getAttribute("l")) / 100000;
            const r = num(src?.getAttribute("r")) / 100000;
            const tp = num(src?.getAttribute("t")) / 100000;
            const bt = num(src?.getAttribute("b")) / 100000;
            if (l || r || tp || bt) {
                img.style.position = "absolute";
                img.style.width = `${100 / Math.max(0.01, 1 - l - r)}%`;
                img.style.height = `${100 / Math.max(0.01, 1 - tp - bt)}%`;
                img.style.left = `${(-l / Math.max(0.01, 1 - l - r)) * 100}%`;
                img.style.top = `${(-tp / Math.max(0.01, 1 - tp - bt)) * 100}%`;
                img.style.maxWidth = "none";
            }
            node.append(img);
            const prst = kid(spPr, "prstGeom")?.getAttribute("prst");
            if (prst && prst !== "rect") node.style.clipPath = `path("${presetGeom(prst, b.w * k, b.h * k, adjOf(kid(spPr, "prstGeom"))).d}")`;
        } else {
            node.classList.add("missing");
            node.append(html("span", undefined, "Picture not shown"));
        }
        target.append(node);
    };

    const drawTable = (target: HTMLElement, frame: Element, tbl: Element, layer: Layer, group: (b: Box) => Box): void => {
        const xf = xfrmBox(kid(frame, "xfrm"));
        if (!xf) return;
        const b = group(xf);
        const {ctx} = layer;
        const node = html("div", "shp tbl");
        node.style.left = `${b.x * k}px`;
        node.style.top = `${b.y * k}px`;
        node.style.width = `${b.w * k}px`;
        const tblPr = kid(tbl, "tblPr");
        const flag = (n: string) => tblPr?.getAttribute(n) === "1";
        // Table style: the file's own definition when present, else Office's default (Medium Style 2, accent 1).
        const styleId = desc(tblPr, "tableStyleId")?.textContent?.trim();
        const styles = xml("ppt/tableStyles.xml");
        const def = styleId && styles ? [...styles.getElementsByTagNameNS("*", "tblStyle")].find((s) => s.getAttribute("styleId") === styleId) : undefined;
        const partFill = (part: string): string | null => {
            if (!def) return null;
            const tcStyle = kid(kid(def, part), "tcStyle");
            const f = kid(kid(tcStyle, "fill"), "solidFill");
            const c = f ? colorIn(f, ctx) : colorIn(kid(tcStyle, "fillRef"), ctx);
            return c ? css(c) : null;
        };
        const partText = (part: string): {color: string | null; bold: boolean} => {
            const tx = kid(kid(def, part), "tcTxStyle");
            const c = tx ? colorIn(tx, ctx) : null;
            return {color: c ? css(c) : null, bold: tx?.getAttribute("b") === "on"};
        };
        const accent = parseHex(ctx.theme.colors[ctx.map["accent1"] ?? "accent1"] ?? "4472C4")!;
        const tint = (t: number) => css({r: accent.r + (255 - accent.r) * (1 - t), g: accent.g + (255 - accent.g) * (1 - t), b: accent.b + (255 - accent.b) * (1 - t), a: 1});
        const builtin = !def;
        const table = html("table");
        const cols = kids(kid(tbl, "tblGrid"), "gridCol").map((c) => num(c.getAttribute("w")) * k);
        const colgroup = html("colgroup");
        for (const w of cols) {
            const c = html("col");
            c.style.width = `${w}px`;
            colgroup.append(c);
        }
        table.append(colgroup);
        const rows = kids(tbl, "tr");
        rows.forEach((tr, ri) => {
            const row = html("tr");
            row.style.height = `${num(tr.getAttribute("h")) * k}px`;
            const header = flag("firstRow") && ri === 0;
            const lastRow = flag("lastRow") && ri === rows.length - 1;
            const band = flag("bandRow") && !header && !lastRow ? ((ri - (flag("firstRow") ? 1 : 0)) % 2 === 0 ? "band1H" : "band2H") : null;
            kids(tr, "tc").forEach((tc, ci) => {
                if (tc.getAttribute("hMerge") === "1" || tc.getAttribute("vMerge") === "1") return;
                const td = html("td");
                const span = num(tc.getAttribute("gridSpan"), 1);
                const rspan = num(tc.getAttribute("rowSpan"), 1);
                if (span > 1) td.colSpan = span;
                if (rspan > 1) td.rowSpan = rspan;
                const tcPr = kid(tc, "tcPr");
                const firstCol = flag("firstCol") && ci === 0;
                const part = header ? "firstRow" : lastRow ? "lastRow" : firstCol ? "firstCol" : band;
                let bg = mainColor(paintFrom(fillChild(tcPr), ctx, null, imageFor(layer.owner), null));
                const ownNoFill = fillChild(tcPr)?.localName === "noFill";
                if (!bg && !ownNoFill) bg = (part ? partFill(part) : null) ?? partFill("wholeTbl") ?? (builtin ? (header || lastRow ? css(accent) : band === "band1H" ? tint(0.4) : tint(0.2)) : null);
                if (bg) td.style.background = bg;
                for (const [side, tag] of [["Left", "lnL"], ["Right", "lnR"], ["Top", "lnT"], ["Bottom", "lnB"]] as const) {
                    const ln = kid(tcPr, tag);
                    const lf = fillChild(ln);
                    if (ln && lf?.localName !== "noFill") {
                        const c = mainColor(paintFrom(lf, ctx, null, () => null, null));
                        if (c) td.style[`border${side}`] = `${Math.max(0.5, num(ln.getAttribute("w"), 12700) * k)}px solid ${c}`;
                    } else if (builtin && !ln) td.style[`border${side}`] = `${Math.max(0.5, 12700 * k)}px solid #fff`;
                }
                const pt = part ? partText(part) : {color: null, bold: false};
                const whole = partText("wholeTbl");
                const txtColor = pt.color ?? whole.color ?? (builtin && (header || lastRow) ? css(parseHex(ctx.theme.colors[ctx.map["bg1"] ?? "lt1"] ?? "FFFFFF")!) : null);
                const anchor = tcPr?.getAttribute("anchor");
                td.style.verticalAlign = anchor === "ctr" ? "middle" : anchor === "b" ? "bottom" : "top";
                const mar = (n: string, d: number) => num(tcPr?.getAttribute(n), d) * k;
                td.style.padding = `${mar("marT", 45720)}px ${mar("marR", 91440)}px ${mar("marB", 45720)}px ${mar("marL", 91440)}px`;
                const body = kid(tc, "txBody");
                if (body) {
                    const t = renderText(body, {ctx, chain: [kid(layer.masterTx, "otherStyle")], fontRef: null, bodyPr: [], forceColor: txtColor, forceBold: pt.bold || (builtin && header), noBullets: true});
                    t.style.padding = "0";
                    td.append(t);
                }
                row.append(td);
            });
            table.append(row);
        });
        node.append(table);
        target.append(node);
    };

    // ---------------------------------------------------------- charts

    const drawChart = (target: HTMLElement, frame: Element, chartPath: string, layer: Layer, group: (b: Box) => Box): void => {
        const xf = xfrmBox(kid(frame, "xfrm"));
        const doc = xml(chartPath);
        if (!xf || !doc) return;
        const b = group(xf);
        const node = html("div", "shp");
        node.style.left = `${b.x * k}px`;
        node.style.top = `${b.y * k}px`;
        node.style.width = `${b.w * k}px`;
        node.style.height = `${b.h * k}px`;
        node.append(renderChart(doc, b.w * k, b.h * k, layer.ctx));
        target.append(node);
    };

    const renderChart = (doc: Document, W: number, H: number, ctx: Ctx): SVGSVGElement => {
        const svg = svgEl("svg", {width: r2(W), height: r2(H), viewBox: `0 0 ${r2(W)} ${r2(H)}`, class: "chart"});
        const chart = desc(doc.documentElement, "chart");
        const plot = kid(chart, "plotArea");
        const space = doc.documentElement;
        const baseSz = num(desc(kid(space, "txPr"), "defRPr")?.getAttribute("sz"), 1200) / 100;
        const font = ptPx(baseSz);
        const textCol = css(parseHex(ctx.theme.colors[ctx.map["tx1"] ?? "dk1"] ?? "000000")!);
        const accents = ["accent1", "accent2", "accent3", "accent4", "accent5", "accent6"].map((a) => parseHex(ctx.theme.colors[ctx.map[a] ?? a] ?? "4472C4")!);
        const autoColor = (i: number): string => {
            const c = accents[i % 6]!;
            const round = Math.floor(i / 6);
            return css(round ? {r: c.r * (1 - 0.25 * round), g: c.g * (1 - 0.25 * round), b: c.b * (1 - 0.25 * round), a: 1} : c);
        };
        const types = plot ? [...plot.children].filter((c) => /Chart$/.test(c.localName)) : [];
        if (!types.length) return svg;
        const textOf = (e: Element | undefined): string => (e ? [...e.getElementsByTagNameNS("*", "t")].map((t) => t.textContent ?? "").join("") || [...e.getElementsByTagNameNS("*", "v")].map((t) => t.textContent ?? "").join("") : "");
        const pts = (cache: Element | undefined): Map<number, string> => {
            const m = new Map<number, string>();
            for (const p of cache ? [...cache.getElementsByTagNameNS("*", "pt")] : []) m.set(num(p.getAttribute("idx")), kid(p, "v")?.textContent ?? "");
            return m;
        };
        const cacheIn = (e: Element | undefined) => desc(e, "strCache") ?? desc(e, "numCache") ?? desc(e, "lvl");
        interface Series {
            name: string;
            cats: string[];
            vals: (number | null)[];
            xs?: (number | null)[];
            color: string;
            line: string | null;
            pointColors: (string | null)[];
            marker: boolean;
        }
        let si = 0;
        const parseSeries = (type: Element): Series[] =>
            kids(type, "ser").map((ser) => {
                const valEl = kid(ser, "val") ?? kid(ser, "yVal");
                const catEl = kid(ser, "cat") ?? kid(ser, "xVal");
                const vm = pts(cacheIn(valEl));
                const cm = pts(cacheIn(catEl));
                const count = num(desc(cacheIn(valEl), "ptCount")?.getAttribute("val"), Math.max(0, ...[...vm.keys()].map((x) => x + 1)));
                const vals = Array.from({length: count}, (_, i) => (vm.has(i) && vm.get(i) !== "" ? Number(vm.get(i)) : null));
                const cats = Array.from({length: count}, (_, i) => cm.get(i) ?? String(i + 1));
                const spPr = kid(ser, "spPr");
                const own = mainColor(paintFrom(fillChild(spPr), ctx, null, () => null, null));
                const lnOwn = mainColor(paintFrom(fillChild(kid(spPr, "ln")), ctx, null, () => null, null));
                const idx = num(kid(ser, "idx")?.getAttribute("val"), si);
                si++;
                const pointColors: (string | null)[] = [];
                for (const dpt of kids(ser, "dPt")) pointColors[num(kid(dpt, "idx")?.getAttribute("val"))] = mainColor(paintFrom(fillChild(kid(dpt, "spPr")), ctx, null, () => null, null));
                const marker = kid(kid(ser, "marker"), "symbol")?.getAttribute("val");
                return {
                    name: textOf(kid(ser, "tx")) || `Series ${idx + 1}`,
                    cats,
                    vals,
                    xs: kid(ser, "xVal") ? cats.map((c) => (c === "" ? null : Number(c))) : undefined,
                    color: own ?? lnOwn ?? autoColor(idx),
                    line: lnOwn,
                    pointColors,
                    marker: marker ? marker !== "none" : type.localName === "lineChart" || type.localName === "scatterChart",
                };
            });
        const main = types[0]!;
        const kind = main.localName.replace(/3D/, "");
        const series = types.flatMap((t) => parseSeries(t));
        const isPie = kind === "pieChart" || kind === "doughnutChart" || kind === "ofPieChart";
        const vary = isPie || kid(main, "varyColors")?.getAttribute("val") === "1";

        // Title and legend.
        let top = font * 0.6;
        const titleEl = kid(chart, "title");
        const autoDeleted = kid(chart, "autoTitleDeleted")?.getAttribute("val") === "1";
        const title = titleEl ? textOf(desc(titleEl, "tx")) || (series.length === 1 ? series[0]!.name : "Chart Title") : !autoDeleted && series.length === 1 ? series[0]!.name : "";
        if (title) {
            const t = svgEl("text", {x: r2(W / 2), y: r2(top + font * 1.3), "text-anchor": "middle", "font-size": r2(font * 1.4), fill: textCol, class: "title"});
            t.textContent = title;
            svg.append(t);
            top += font * 2.2;
        }
        const legendEl = kid(chart, "legend");
        const legendPos = kid(legendEl, "legendPos")?.getAttribute("val") ?? "r";
        const entries: {label: string; color: string}[] = isPie ? (series[0]?.cats ?? []).map((c, i) => ({label: c, color: series[0]!.pointColors[i] ?? autoColor(i)})) : series.map((s) => ({label: s.name, color: s.color}));
        let left = font;
        let right = W - font;
        let bottom = H - font * 0.6;
        if (legendEl && entries.length) {
            const lg = svgEl("g", {class: "legend"});
            const sw = font * 0.8;
            if (legendPos === "r" || legendPos === "l") {
                const widest = Math.max(...entries.map((e) => e.label.length)) * font * 0.55 + sw + font;
                const x0 = legendPos === "r" ? W - widest : font * 0.5;
                const y0 = (top + bottom) / 2 - (entries.length * font * 1.4) / 2;
                entries.forEach((e, i) => {
                    lg.append(svgEl("rect", {x: r2(x0), y: r2(y0 + i * font * 1.4), width: r2(sw), height: r2(sw), fill: e.color}));
                    const t = svgEl("text", {x: r2(x0 + sw + font * 0.4), y: r2(y0 + i * font * 1.4 + sw * 0.9), "font-size": r2(font), fill: textCol});
                    t.textContent = e.label;
                    lg.append(t);
                });
                if (legendPos === "r") right = x0 - font * 0.5;
                else left = x0 + widest;
            } else {
                const widths = entries.map((e) => e.label.length * font * 0.55 + sw + font * 1.4);
                const total = widths.reduce((a, b2) => a + b2, 0);
                let x = Math.max(font, (W - total) / 2);
                const y = legendPos === "t" ? top + font * 0.2 : H - font * 1.6;
                entries.forEach((e, i) => {
                    lg.append(svgEl("rect", {x: r2(x), y: r2(y), width: r2(sw), height: r2(sw), fill: e.color}));
                    const t = svgEl("text", {x: r2(x + sw + font * 0.4), y: r2(y + sw * 0.9), "font-size": r2(font), fill: textCol});
                    t.textContent = e.label;
                    lg.append(t);
                    x += widths[i]!;
                });
                if (legendPos === "t") top += font * 1.8;
                else bottom = H - font * 2.2;
            }
            svg.append(lg);
        }

        if (isPie) {
            const s = series[0];
            if (!s) return svg;
            const total = s.vals.reduce<number>((a, v) => a + Math.max(0, v ?? 0), 0) || 1;
            const R = Math.max(4, Math.min(right - left, bottom - top) / 2 - font * 0.3);
            const cxp = (left + right) / 2;
            const cyp = (top + bottom) / 2;
            const hole = kind === "doughnutChart" ? num(desc(main, "holeSize")?.getAttribute("val"), 50) / 100 : 0;
            let ang = (num(desc(main, "firstSliceAng")?.getAttribute("val"), 0) * Math.PI) / 180 - Math.PI / 2;
            s.vals.forEach((v, i) => {
                const frac = Math.max(0, v ?? 0) / total;
                if (frac <= 0) return;
                const a2 = ang + frac * 2 * Math.PI;
                const large = frac > 0.5 ? 1 : 0;
                const p = (a: number, rr: number) => `${r2(cxp + rr * Math.cos(a))} ${r2(cyp + rr * Math.sin(a))}`;
                const d =
                    frac >= 0.9999
                        ? `${ellipsePath(cxp, cyp, R, R)}${hole ? ` ${ellipsePath(cxp, cyp, R * hole, R * hole)}` : ""}`
                        : hole
                          ? `M${p(ang, R)} A${r2(R)} ${r2(R)} 0 ${large} 1 ${p(a2, R)} L${p(a2, R * hole)} A${r2(R * hole)} ${r2(R * hole)} 0 ${large} 0 ${p(ang, R * hole)} Z`
                          : `M${r2(cxp)} ${r2(cyp)} L${p(ang, R)} A${r2(R)} ${r2(R)} 0 ${large} 1 ${p(a2, R)} Z`;
                svg.append(svgEl("path", {d, fill: s.pointColors[i] ?? autoColor(i), stroke: "#fff", "stroke-width": r2(Math.max(0.5, font * 0.08)), "fill-rule": "evenodd", "data-kind": "slice"}));
                ang = a2;
            });
            return svg;
        }

        // Axes.
        const barDir = kid(main, "barDir")?.getAttribute("val") ?? "col";
        const horizontal = kind === "barChart" && barDir === "bar";
        const grouping = kid(main, "grouping")?.getAttribute("val") ?? "clustered";
        const stacked = grouping === "stacked" || grouping === "percentStacked";
        const percent = grouping === "percentStacked";
        const cats = series[0]?.cats ?? [];
        const n = cats.length;
        let lo = 0;
        let hi = 0;
        if (stacked && kind !== "lineChart" && kind !== "scatterChart") {
            for (let i = 0; i < n; i++) {
                let pos = 0;
                let neg = 0;
                for (const s of series) {
                    const v = s.vals[i] ?? 0;
                    if (v >= 0) pos += v;
                    else neg += v;
                }
                if (percent) {
                    hi = 1;
                    lo = Math.min(lo, neg < 0 ? -1 : 0);
                } else {
                    hi = Math.max(hi, pos);
                    lo = Math.min(lo, neg);
                }
            }
        } else {
            for (const s of series) for (const v of s.vals) if (v !== null) {
                hi = Math.max(hi, v);
                lo = Math.min(lo, v);
            }
        }
        const valAx = kid(plot, "valAx");
        const scaling = kid(valAx, "scaling");
        const minSet = kid(scaling, "min")?.getAttribute("val");
        const maxSet = kid(scaling, "max")?.getAttribute("val");
        const span = hi - lo || Math.abs(hi) || 1;
        const rough = span / 5;
        const mag = 10 ** Math.floor(Math.log10(rough));
        const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= rough) ?? 10 * mag;
        let vmin = minSet !== undefined && minSet !== null ? Number(minSet) : Math.floor(lo / step) * step;
        let vmax = maxSet !== undefined && maxSet !== null ? Number(maxSet) : Math.ceil(hi / step) * step;
        if (vmax <= vmin) vmax = vmin + step;
        if (lo >= 0 && vmin < 0) vmin = 0;
        const fmtCode = kid(valAx, "numFmt")?.getAttribute("formatCode") ?? "General";
        const fmt = (v: number): string => (percent || /%/.test(fmtCode) ? `${Math.round(v * 100)}%` : Math.abs(v) >= 1000 ? v.toLocaleString(undefined, {maximumFractionDigits: 1}) : String(Math.round(v * 100) / 100));
        const labelW = Math.max(fmt(vmin).length, fmt(vmax).length) * font * 0.6 + font * 0.5;
        const catDeleted = kid(kid(plot, "catAx"), "delete")?.getAttribute("val") === "1";
        const valDeleted = kid(valAx, "delete")?.getAttribute("val") === "1";
        const px0 = left + (horizontal ? Math.max(...cats.map((c) => c.length), 1) * font * 0.55 + font * 0.5 : valDeleted ? 0 : labelW);
        const px1 = right;
        const py0 = top + font * 0.5;
        const py1 = bottom - (horizontal ? (valDeleted ? 0 : font * 1.6) : catDeleted ? 0 : font * 1.6);
        if (px1 - px0 < 10 || py1 - py0 < 10) return svg;
        const vPos = (v: number): number => (horizontal ? px0 + ((v - vmin) / (vmax - vmin)) * (px1 - px0) : py1 - ((v - vmin) / (vmax - vmin)) * (py1 - py0));
        const grid = svgEl("g", {class: "axes"});
        const gridCol = "#d9d9d9";
        const hasGrid = !!kid(valAx, "majorGridlines") || !valAx;
        for (let v = vmin, guard = 0; v <= vmax + step / 1e6 && guard < 50; v += step, guard++) {
            const p = vPos(v);
            if (hasGrid) grid.append(horizontal ? svgEl("line", {x1: r2(p), y1: r2(py0), x2: r2(p), y2: r2(py1), stroke: gridCol, "stroke-width": 1}) : svgEl("line", {x1: r2(px0), y1: r2(p), x2: r2(px1), y2: r2(p), stroke: gridCol, "stroke-width": 1}));
            if (!valDeleted) {
                const t = svgEl("text", horizontal ? {x: r2(p), y: r2(py1 + font * 1.2), "text-anchor": "middle", "font-size": r2(font), fill: "#595959"} : {x: r2(px0 - font * 0.4), y: r2(p + font * 0.35), "text-anchor": "end", "font-size": r2(font), fill: "#595959"});
                t.textContent = fmt(v);
                grid.append(t);
            }
        }
        const zero = vPos(Math.max(vmin, Math.min(vmax, 0)));
        grid.append(horizontal ? svgEl("line", {x1: r2(zero), y1: r2(py0), x2: r2(zero), y2: r2(py1), stroke: "#bfbfbf", "stroke-width": 1}) : svgEl("line", {x1: r2(px0), y1: r2(zero), x2: r2(px1), y2: r2(zero), stroke: "#bfbfbf", "stroke-width": 1}));
        svg.append(grid);
        const band = (horizontal ? py1 - py0 : px1 - px0) / Math.max(1, n);
        const catPos = (i: number) => (horizontal ? py0 + band * (i + 0.5) : px0 + band * (i + 0.5));
        if (!catDeleted) {
            cats.forEach((c, i) => {
                const t = svgEl("text", horizontal ? {x: r2(px0 - font * 0.4), y: r2(catPos(i) + font * 0.35), "text-anchor": "end", "font-size": r2(font), fill: "#595959"} : {x: r2(catPos(i)), y: r2(py1 + font * 1.2), "text-anchor": "middle", "font-size": r2(font), fill: "#595959"});
                t.textContent = c;
                svg.append(t);
            });
        }

        // Data.
        const plotG = svgEl("g", {class: "data"});
        const scatter = kind === "scatterChart";
        let xmin = 0;
        let xmax = 1;
        if (scatter) {
            const xs = series.flatMap((s) => s.xs ?? []).filter((x): x is number => x !== null && Number.isFinite(x));
            xmin = Math.min(...xs, 0);
            xmax = Math.max(...xs, 1);
        }
        const xPos = (i: number, s: Series): number => (scatter ? px0 + (((s.xs?.[i] ?? i) - xmin) / (xmax - xmin || 1)) * (px1 - px0) : catPos(i));
        for (const t of types) {
            const tk = t.localName.replace(/3D/, "");
            const ser = parseSeries(t);
            si -= ser.length;
            if (tk === "barChart") {
                const gap = num(kid(t, "gapWidth")?.getAttribute("val"), 150) / 100;
                const inner = band / (1 + gap);
                const each = stacked ? inner : inner / Math.max(1, ser.length);
                const totals = cats.map((_, i) => ser.reduce((a, s) => a + Math.abs(s.vals[i] ?? 0), 0) || 1);
                const pos = cats.map(() => 0);
                const neg = cats.map(() => 0);
                ser.forEach((s, j) => {
                    s.vals.forEach((raw, i) => {
                        if (raw === null) return;
                        const v = percent ? raw / totals[i]! : raw;
                        let a0: number;
                        let a1: number;
                        if (stacked) {
                            if (v >= 0) {
                                a0 = pos[i]!;
                                pos[i]! += v;
                                a1 = pos[i]!;
                            } else {
                                a0 = neg[i]!;
                                neg[i]! += v;
                                a1 = neg[i]!;
                            }
                        } else {
                            a0 = 0;
                            a1 = v;
                        }
                        const c0 = catPos(i) - inner / 2 + (stacked ? 0 : j * each);
                        const p0 = vPos(Math.max(vmin, Math.min(vmax, a0)));
                        const p1 = vPos(Math.max(vmin, Math.min(vmax, a1)));
                        const fill = (vary && ser.length === 1 ? (s.pointColors[i] ?? autoColor(i)) : (s.pointColors[i] ?? s.color));
                        plotG.append(svgEl("rect", horizontal ? {x: r2(Math.min(p0, p1)), y: r2(c0), width: r2(Math.abs(p1 - p0)), height: r2(each * 0.98), fill, "data-kind": "bar"} : {x: r2(c0), y: r2(Math.min(p0, p1)), width: r2(each * 0.98), height: r2(Math.abs(p1 - p0)), fill, "data-kind": "bar"}));
                    });
                });
            } else if (tk === "lineChart" || tk === "scatterChart" || tk === "radarChart") {
                const acc = cats.map(() => 0);
                ser.forEach((s) => {
                    const ptsXY: [number, number][] = [];
                    s.vals.forEach((v, i) => {
                        if (v === null) return;
                        const val = stacked ? (acc[i]! += v) : v;
                        ptsXY.push([xPos(i, s), vPos(val)]);
                    });
                    const noLine = tk === "scatterChart" && /marker$/i.test(kid(t, "scatterStyle")?.getAttribute("val") ?? "") && !s.line;
                    if (ptsXY.length > 1 && !noLine) plotG.append(svgEl("path", {d: `M${ptsXY.map(([x, y]) => `${r2(x)} ${r2(y)}`).join(" L")}`, fill: "none", stroke: s.line ?? s.color, "stroke-width": r2(Math.max(1.5, font * 0.18)), "stroke-linejoin": "round", "data-kind": "series-line"}));
                    if (s.marker) for (const [x, y] of ptsXY) plotG.append(svgEl("circle", {cx: r2(x), cy: r2(y), r: r2(Math.max(2, font * 0.3)), fill: s.color, "data-kind": "point"}));
                });
            } else if (tk === "areaChart") {
                const acc = cats.map(() => 0);
                ser.forEach((s) => {
                    const upper: [number, number][] = [];
                    const lower: [number, number][] = [];
                    s.vals.forEach((v, i) => {
                        const base = stacked ? acc[i]! : 0;
                        const val = base + (v ?? 0);
                        if (stacked) acc[i] = val;
                        upper.push([catPos(i), vPos(val)]);
                        lower.unshift([catPos(i), vPos(base)]);
                    });
                    if (upper.length) plotG.append(svgEl("path", {d: polygon([...upper, ...lower]), fill: s.color, "fill-opacity": 0.85, "data-kind": "area"}));
                });
            }
        }
        svg.append(plotG);
        return svg;
    };

    // ---------------------------------------------------------- walking shape trees

    const walk = (target: HTMLElement, tree: Element, layer: Layer, group: (b: Box) => Box, groupFill: Paint | null): void => {
        for (let shape of [...tree.children]) {
            if (shape.localName === "AlternateContent") {
                const pick = kid(shape, "Fallback") ?? kid(shape, "Choice");
                if (pick) walk(target, pick, layer, group, groupFill);
                continue;
            }
            const cNvPr = desc(shape, "cNvPr");
            if (cNvPr?.getAttribute("hidden") === "1") continue;
            const name = shape.localName;
            if (layer.skipPlaceholders && (name === "sp" || name === "pic") && phKeyOf(shape)) continue;
            if (name === "sp" || name === "cxnSp") drawShape(target, shape, layer, group, groupFill);
            else if (name === "pic") drawPicture(target, shape, layer, group);
            else if (name === "graphicFrame") {
                const data = desc(shape, "graphicData");
                const uri = data?.getAttribute("uri") ?? "";
                const tbl = kid(data, "tbl");
                if (tbl) drawTable(target, shape, tbl, layer, group);
                else if (uri.endsWith("/chart")) {
                    const rid = desc(data, "chart")?.getAttributeNS(NS_R, "id");
                    const p = rid ? relsOf(layer.owner).get(rid)?.target : undefined;
                    if (p) drawChart(target, shape, p, layer, group);
                } else if (uri.endsWith("/diagram")) {
                    // SmartArt: PowerPoint stores the drawn result; use it.
                    const dm = desc(data, "relIds")?.getAttributeNS(NS_R, "dm");
                    const dataPath = dm ? relsOf(layer.owner).get(dm)?.target : undefined;
                    const ext = dataPath ? desc(xml(dataPath)?.documentElement, "dataModelExt") : undefined;
                    const drawingRel = ext?.getAttribute("relId");
                    const drawingPath = (drawingRel ? relsOf(layer.owner).get(drawingRel)?.target : undefined) ?? relByType(layer.owner, "diagramDrawing");
                    const tree2 = desc(xml(drawingPath)?.documentElement, "spTree");
                    const fx = xfrmBox(kid(shape, "xfrm"));
                    if (tree2 && fx && drawingPath) {
                        const inner = (bx: Box): Box => group({x: fx.x + bx.x, y: fx.y + bx.y, w: bx.w, h: bx.h});
                        walk(target, tree2, {...layer, owner: drawingPath, skipPlaceholders: false}, inner, null);
                    } else noteOnce("Some SmartArt graphics can't be shown here.");
                } else if (/ole|package/i.test(uri)) {
                    const fallback = desc(shape, "pic");
                    if (fallback) drawPicture(target, fallback, layer, (bx) => group(bx));
                }
            } else if (name === "grpSp") {
                const grpSpPr = kid(shape, "grpSpPr");
                const gx = kid(grpSpPr, "xfrm");
                const off = kid(gx, "off");
                const ext = kid(gx, "ext");
                const chOff = kid(gx, "chOff");
                const chExt = kid(gx, "chExt");
                const gf = paintFrom(fillChild(grpSpPr), layer.ctx, null, imageFor(layer.owner), groupFill);
                if (off && ext && chOff && chExt && num(chExt.getAttribute("cx")) && num(chExt.getAttribute("cy"))) {
                    const sx = num(ext.getAttribute("cx")) / num(chExt.getAttribute("cx"));
                    const sy = num(ext.getAttribute("cy")) / num(chExt.getAttribute("cy"));
                    const inner = (bx: Box): Box =>
                        group({
                            x: num(off.getAttribute("x")) + (bx.x - num(chOff.getAttribute("x"))) * sx,
                            y: num(off.getAttribute("y")) + (bx.y - num(chOff.getAttribute("y"))) * sy,
                            w: bx.w * sx,
                            h: bx.h * sy,
                        });
                    walk(target, shape, layer, inner, gf);
                } else walk(target, shape, layer, group, gf);
            }
            shape = shape as Element;
        }
    };

    // ---------------------------------------------------------- slides

    const themeCache = new Map<string, Theme>();
    const container = html("div", "slides");
    const slides: HTMLElement[] = [];
    const clrMapOf = (doc: Document | null): Record<string, string> | null => {
        const m = desc(doc?.documentElement, "clrMap") ?? desc(desc(doc?.documentElement, "clrMapOvr"), "overrideClrMapping");
        if (!m) return null;
        const out: Record<string, string> = {};
        for (const a of [...m.attributes]) out[a.name] = a.value;
        return out;
    };

    for (const [i, sp] of slidePaths.entries()) {
        const doc = xml(sp);
        if (!doc) continue;
        const layoutPath = relByType(sp, "slideLayout");
        const layoutDoc = xml(layoutPath);
        const masterPath = layoutPath ? relByType(layoutPath, "slideMaster") : undefined;
        const masterDoc = xml(masterPath);
        const themePath = masterPath ? relByType(masterPath, "theme") : undefined;
        if (themePath && !themeCache.has(themePath)) themeCache.set(themePath, parseTheme(xml(themePath)));
        const theme = (themePath ? themeCache.get(themePath) : undefined) ?? parseTheme(null);
        const masterMap = clrMapOf(masterDoc) ?? {bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2"};
        const layoutMap = layoutDoc ? {...masterMap, ...(desc(desc(layoutDoc.documentElement, "clrMapOvr"), "overrideClrMapping") ? clrMapOf(layoutDoc) : {})} : masterMap;
        const slideMap = {...layoutMap, ...(desc(desc(doc.documentElement, "clrMapOvr"), "overrideClrMapping") ? clrMapOf(doc) : {})};
        const masterTx = desc(masterDoc?.documentElement, "txStyles");

        const slide = html("div", "slide");
        slide.style.width = `${SLIDE_W}px`;
        slide.style.height = `${slideH}px`;
        slide.style.fontFamily = `"${theme.minor}", Carlito, Calibri, "Segoe UI", Arial, sans-serif`;
        const slideCtx: Ctx = {theme, map: slideMap};
        slide.style.color = css(parseHex(theme.colors[slideMap["tx1"] ?? "dk1"] ?? "000000")!);

        // Background: slide, else layout, else master.
        for (const [d, owner, map] of [[doc, sp, slideMap], [layoutDoc, layoutPath, layoutMap], [masterDoc, masterPath, masterMap]] as const) {
            const bg = desc(desc(d?.documentElement, "cSld"), "bg");
            if (!bg || !owner) continue;
            const ctx: Ctx = {theme, map};
            const bgPr = kid(bg, "bgPr");
            const p = bgPr ? paintFrom(fillChild(bgPr), ctx, null, imageFor(owner), null) : themeFill(kid(bg, "bgRef"), ctx, imageFor(owner));
            const cssBg = paintCss(p);
            if (cssBg) slide.style.background = cssBg;
            break;
        }
        if (!slide.style.background) slide.style.background = css(parseHex(theme.colors[slideMap["bg1"] ?? "lt1"] ?? "FFFFFF")!);

        const showMaster = (d: Document | null) => d?.documentElement.getAttribute("showMasterSp") !== "0";
        if (masterDoc && masterPath && showMaster(doc) && showMaster(layoutDoc)) {
            const tree = desc(masterDoc.documentElement, "spTree");
            if (tree) walk(slide, tree, {owner: masterPath, ctx: {theme, map: masterMap}, phSources: [], masterTx, skipPlaceholders: true}, (b) => b, null);
        }
        if (layoutDoc && layoutPath && showMaster(doc)) {
            const tree = desc(layoutDoc.documentElement, "spTree");
            if (tree) walk(slide, tree, {owner: layoutPath, ctx: {theme, map: layoutMap}, phSources: masterDoc ? [masterDoc] : [], masterTx, skipPlaceholders: true}, (b) => b, null);
        }
        const tree = desc(doc.documentElement, "spTree");
        if (tree) walk(slide, tree, {owner: sp, ctx: slideCtx, phSources: [layoutDoc, masterDoc].filter((d): d is Document => !!d), masterTx, skipPlaceholders: false}, (b) => b, null);
        container.append(html("div", "slide-label", `Slide ${i + 1}`), slide);
        slides.push(slide);
    }
    return {container, slides, width: SLIDE_W, notes};
};
