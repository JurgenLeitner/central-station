/**
 * A small spreadsheet formula evaluator for the Excel preview.
 *
 * Excel stores each formula's last result in the file, and the preview shows those.
 * Files written by other programs often store the formula only; this fills in those
 * results so the sheet is not left with blanks. It is a plain interpreter over the
 * workbook's own cells: no `eval`, no external links, no macros, no network. Functions
 * it does not know give #NAME? as Excel would for an unknown function.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

export interface FormulaCell {
    t?: string;
    v?: unknown;
    f?: string;
    F?: string;
    w?: string;
    z?: string | number;
}

class XlError {
    constructor(readonly code: string) {}
    toString(): string {
        return this.code;
    }
}
const ERR = {
    div0: new XlError("#DIV/0!"),
    na: new XlError("#N/A"),
    name: new XlError("#NAME?"),
    num: new XlError("#NUM!"),
    ref: new XlError("#REF!"),
    value: new XlError("#VALUE!"),
    nul: new XlError("#NULL!"),
};
const ERRORS = new Map(Object.values(ERR).map((e) => [e.code, e]));

type Scalar = number | string | boolean | XlError | null;
/** A rectangular block of values (a range or an array constant). */
class Grid {
    constructor(readonly rows: Scalar[][]) {}
    get h(): number {
        return this.rows.length;
    }
    get w(): number {
        return this.rows[0]?.length ?? 0;
    }
    flat(): Scalar[] {
        return this.rows.flat();
    }
    at(r: number, c: number): Scalar {
        return this.rows[r]?.[c] ?? null;
    }
}
type Value = Scalar | Grid;

// ------------------------------------------------------------------ tokens

type Tok =
    | {k: "num"; v: number}
    | {k: "str"; v: string}
    | {k: "bool"; v: boolean}
    | {k: "err"; v: XlError}
    | {k: "ref"; sheet: string | null; a: string; b: string | null}
    | {k: "name"; v: string}
    | {k: "func"; v: string}
    | {k: "op"; v: string}
    | {k: "("}
    | {k: ")"}
    | {k: ","}
    | {k: "{"}
    | {k: "}"}
    | {k: ";"};

const CELL = /^\$?[A-Za-z]{1,3}\$?\d{1,7}/;
const COLS = /^\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}(?![\w(])/;
const ROWS = /^\$?\d{1,7}:\$?\d{1,7}(?![\w.])/;

const tokenize = (src: string): Tok[] => {
    const out: Tok[] = [];
    let i = 0;
    const s = src.startsWith("=") ? src.slice(1) : src;
    const refAfterSheet = (sheet: string | null): boolean => {
        const rest = s.slice(i);
        let m = rest.match(COLS) ?? rest.match(ROWS);
        if (m) {
            const [a, b] = m[0].split(":");
            out.push({k: "ref", sheet, a: a!, b: b!});
            i += m[0].length;
            return true;
        }
        m = rest.match(CELL);
        if (m && !/^[\w(]/.test(rest.slice(m[0].length))) {
            i += m[0].length;
            let b: string | null = null;
            const r2 = s.slice(i).match(/^:(?:'[^']+'!|[A-Za-z_][\w.]*!)?(\$?[A-Za-z]{1,3}\$?\d{1,7})/);
            if (r2) {
                b = r2[1]!;
                i += r2[0].length;
            }
            out.push({k: "ref", sheet, a: m[0], b});
            return true;
        }
        return false;
    };
    while (i < s.length) {
        const c = s[i]!;
        if (c === " " || c === "\n" || c === "\r" || c === "\t") {
            i++;
            continue;
        }
        if (c === '"') {
            let v = "";
            i++;
            while (i < s.length) {
                if (s[i] === '"') {
                    if (s[i + 1] === '"') {
                        v += '"';
                        i += 2;
                        continue;
                    }
                    break;
                }
                v += s[i++];
            }
            i++;
            out.push({k: "str", v});
            continue;
        }
        if (c === "'") {
            const end = s.indexOf("'!", i + 1);
            if (end < 0) throw ERR.ref;
            const sheet = s.slice(i + 1, end).replace(/''/g, "'");
            i = end + 2;
            if (!refAfterSheet(sheet)) throw ERR.ref;
            continue;
        }
        if (c === "#") {
            const m = s.slice(i).match(/^#(DIV\/0!|N\/A|NAME\?|NUM!|REF!|VALUE!|NULL!)/);
            if (!m) throw ERR.value;
            out.push({k: "err", v: ERRORS.get(m[0])!});
            i += m[0].length;
            continue;
        }
        if (/[0-9.]/.test(c)) {
            if (refAfterSheet(null)) continue;
            const m = s.slice(i).match(/^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/);
            if (!m) throw ERR.value;
            out.push({k: "num", v: Number(m[0])});
            i += m[0].length;
            continue;
        }
        if (/[A-Za-z_$\\]/.test(c)) {
            const sheetM = s.slice(i).match(/^([A-Za-z_\\][\w.]*)!/);
            if (sheetM) {
                i += sheetM[0].length;
                if (!refAfterSheet(sheetM[1]!)) throw ERR.ref;
                continue;
            }
            if (refAfterSheet(null)) continue;
            const m = s.slice(i).match(/^[A-Za-z_\\][\w.]*/);
            if (!m) throw ERR.name;
            i += m[0].length;
            const word = m[0];
            if (s[i] === "(") out.push({k: "func", v: word.toUpperCase().replace(/^_XLFN\.|^_XLWS\./, "")});
            else if (/^(TRUE|FALSE)$/i.test(word)) out.push({k: "bool", v: word.toUpperCase() === "TRUE"});
            else out.push({k: "name", v: word});
            continue;
        }
        const two = s.slice(i, i + 2);
        if (two === "<=" || two === ">=" || two === "<>") {
            out.push({k: "op", v: two});
            i += 2;
            continue;
        }
        if ("+-*/^&=<>%".includes(c)) {
            out.push({k: "op", v: c});
            i++;
            continue;
        }
        if (c === "(" || c === ")" || c === "," || c === "{" || c === "}" || c === ";") {
            out.push({k: c} as Tok);
            i++;
            continue;
        }
        throw ERR.value;
    }
    return out;
};

// ------------------------------------------------------------------ parser

type Node =
    | {t: "lit"; v: Scalar}
    | {t: "arr"; v: Grid}
    | {t: "ref"; sheet: string | null; a: string; b: string | null}
    | {t: "name"; v: string}
    | {t: "call"; f: string; args: Node[]}
    | {t: "un"; op: string; x: Node}
    | {t: "bin"; op: string; l: Node; r: Node}
    | {t: "pct"; x: Node}
    | {t: "empty"};

const PREC: Record<string, number> = {"=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "&": 2, "+": 3, "-": 3, "*": 4, "/": 4, "^": 5};

const parse = (toks: Tok[]): Node => {
    let p = 0;
    const peek = () => toks[p];
    const take = () => toks[p++];
    const expr = (min: number): Node => {
        let left = unary();
        for (;;) {
            const t = peek();
            if (!t || t.k !== "op" || t.v === "%") break;
            const prec = PREC[t.v];
            if (prec === undefined || prec < min) break;
            take();
            // All of Excel's binary operators group left to right (2^3^2 is 64).
            const right = expr(prec + 1);
            left = {t: "bin", op: t.v, l: left, r: right};
        }
        return left;
    };
    const unary = (): Node => {
        const t = peek();
        if (t && t.k === "op" && (t.v === "-" || t.v === "+")) {
            take();
            return {t: "un", op: t.v, x: unary()};
        }
        let x = primary();
        while (peek()?.k === "op" && (peek() as {v: string}).v === "%") {
            take();
            x = {t: "pct", x};
        }
        return x;
    };
    const primary = (): Node => {
        const t = take();
        if (!t) throw ERR.value;
        switch (t.k) {
            case "num":
            case "str":
            case "bool":
            case "err":
                return {t: "lit", v: t.v};
            case "ref":
                return {t: "ref", sheet: t.sheet, a: t.a, b: t.b};
            case "name":
                return {t: "name", v: t.v};
            case "(": {
                const e = expr(0);
                if (take()?.k !== ")") throw ERR.value;
                return e;
            }
            case "{": {
                const rows: Scalar[][] = [[]];
                for (;;) {
                    const n = take();
                    if (!n) throw ERR.value;
                    if (n.k === "}") break;
                    if (n.k === ",") continue;
                    if (n.k === ";") {
                        rows.push([]);
                        continue;
                    }
                    if (n.k === "op" && n.v === "-" && peek()?.k === "num") {
                        rows[rows.length - 1]!.push(-(take() as {v: number}).v);
                        continue;
                    }
                    if (n.k === "num" || n.k === "str" || n.k === "bool" || n.k === "err") rows[rows.length - 1]!.push(n.v);
                    else throw ERR.value;
                }
                return {t: "arr", v: new Grid(rows)};
            }
            case "func": {
                if (take()?.k !== "(") throw ERR.value;
                const args: Node[] = [];
                if (peek()?.k === ")") {
                    take();
                    return {t: "call", f: t.v, args};
                }
                for (;;) {
                    if (peek()?.k === "," || peek()?.k === ")") args.push({t: "empty"});
                    else args.push(expr(0));
                    const n = take();
                    if (n?.k === ")") break;
                    if (n?.k !== ",") throw ERR.value;
                }
                return {t: "call", f: t.v, args};
            }
            default:
                throw ERR.value;
        }
    };
    const root = expr(0);
    if (p !== toks.length) throw ERR.value;
    return root;
};

// ------------------------------------------------------------------ helpers

const colIndex = (letters: string): number => {
    let n = 0;
    for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
};
const parseCell = (ref: string): {r: number; c: number} => {
    const m = ref.replace(/\$/g, "").match(/^([A-Za-z]+)(\d+)$/);
    if (!m) throw ERR.ref;
    return {r: Number(m[2]) - 1, c: colIndex(m[1]!)};
};

const isErr = (v: unknown): v is XlError => v instanceof XlError;
const firstOf = (v: Value): Scalar => (v instanceof Grid ? v.at(0, 0) : v);

const toNum = (v: Value): number => {
    const s = firstOf(v);
    if (isErr(s)) throw s;
    if (s === null || s === "") return 0;
    if (typeof s === "number") return s;
    if (typeof s === "boolean") return s ? 1 : 0;
    const t = s.trim().replace(/,/g, "");
    if (/%$/.test(t) && !Number.isNaN(Number(t.slice(0, -1)))) return Number(t.slice(0, -1)) / 100;
    const n = Number(t);
    if (t === "" || Number.isNaN(n)) throw ERR.value;
    return n;
};
const toStr = (v: Value): string => {
    const s = firstOf(v);
    if (isErr(s)) throw s;
    if (s === null) return "";
    if (typeof s === "boolean") return s ? "TRUE" : "FALSE";
    if (typeof s === "number") return fmtGeneral(s);
    return s;
};
const toBool = (v: Value): boolean => {
    const s = firstOf(v);
    if (isErr(s)) throw s;
    if (typeof s === "boolean") return s;
    if (s === null) return false;
    if (typeof s === "number") return s !== 0;
    if (/^true$/i.test(s)) return true;
    if (/^false$/i.test(s)) return false;
    throw ERR.value;
};
const fmtGeneral = (n: number): string => {
    if (Number.isInteger(n)) return String(n);
    const r = Number(n.toPrecision(15));
    return String(r);
};

/** Numbers among the arguments, as SUM / AVERAGE / MIN / MAX see them (text and blanks in ranges ignored). */
const numbersOf = (args: Value[]): number[] => {
    const out: number[] = [];
    for (const a of args) {
        if (a instanceof Grid) {
            for (const v of a.flat()) {
                if (isErr(v)) throw v;
                if (typeof v === "number") out.push(v);
            }
        } else {
            if (isErr(a)) throw a;
            if (a === null) continue;
            out.push(toNum(a));
        }
    }
    return out;
};
const flatAll = (args: Value[]): Scalar[] => args.flatMap((a) => (a instanceof Grid ? a.flat() : [a]));

const compare = (a: Scalar, b: Scalar): number => {
    const rank = (v: Scalar) => (typeof v === "number" || v === null ? 0 : typeof v === "string" ? 1 : 2);
    const x = a === null ? (typeof b === "string" ? "" : typeof b === "boolean" ? false : 0) : a;
    const y = b === null ? (typeof a === "string" ? "" : typeof a === "boolean" ? false : 0) : b;
    if (rank(x) !== rank(y)) return rank(x) - rank(y);
    if (typeof x === "string" && typeof y === "string") return x.toLowerCase() < y.toLowerCase() ? -1 : x.toLowerCase() > y.toLowerCase() ? 1 : 0;
    return (x as number) < (y as number) ? -1 : (x as number) > (y as number) ? 1 : 0;
};

/** Criteria as in SUMIF / COUNTIF: ">5", "<>x", "=abc", "a*", or a plain value. */
const criterion = (crit: Scalar): ((v: Scalar) => boolean) => {
    if (typeof crit === "number" || typeof crit === "boolean") return (v) => v === crit || (typeof v === "string" && v !== "" && Number(v) === crit);
    const s = crit === null ? "" : String(crit);
    const m = s.match(/^(<=|>=|<>|=|<|>)?(.*)$/s)!;
    const op = m[1] ?? "=";
    const raw = m[2]!;
    const num = raw.trim() !== "" && !Number.isNaN(Number(raw)) ? Number(raw) : null;
    const wild = /[*?]/.test(raw) ? new RegExp(`^${raw.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/~\*/g, "\u0001").replace(/~\?/g, "\u0002").replace(/\*/g, ".*").replace(/\?/g, ".").replace(/\u0001/g, "\\*").replace(/\u0002/g, "\\?")}$`, "is") : null;
    return (v) => {
        if (isErr(v)) return false;
        if (num !== null && (typeof v === "number" || (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))))) {
            const x = Number(v);
            switch (op) {
                case "=":
                    return x === num;
                case "<>":
                    return x !== num;
                case "<":
                    return x < num;
                case ">":
                    return x > num;
                case "<=":
                    return x <= num;
                case ">=":
                    return x >= num;
            }
        }
        const text = v === null ? "" : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : String(v);
        if (op === "=" || op === "<>") {
            const eq = wild ? wild.test(text) : raw === "" ? v === null || v === "" : text.toLowerCase() === raw.toLowerCase();
            return op === "=" ? eq : !eq;
        }
        if (num !== null || typeof v !== "string") return false;
        const c = text.toLowerCase().localeCompare(raw.toLowerCase());
        return op === "<" ? c < 0 : op === ">" ? c > 0 : op === "<=" ? c <= 0 : c >= 0;
    };
};

// Dates: Excel serial numbers (1900 date system, with Excel's 29 Feb 1900).
const EPOCH = Date.UTC(1899, 11, 30);
const DAY = 86400000;
const serialOf = (y: number, m: number, d: number): number => {
    const t = Date.UTC(y, m - 1, d);
    let s = (t - EPOCH) / DAY;
    if (s < 61) s -= 1;
    return s;
};
const dateOf = (serial: number): Date => {
    let s = Math.floor(serial);
    if (s < 61) s += 1;
    return new Date(EPOCH + s * DAY);
};

const round = (x: number, digits: number, mode: "half" | "up" | "down"): number => {
    const f = 10 ** digits;
    const v = x * f;
    const r = mode === "half" ? Math.sign(v) * Math.round(Math.abs(v) + 1e-9) : mode === "up" ? Math.sign(v) * Math.ceil(Math.abs(v) - 1e-9) : Math.sign(v) * Math.floor(Math.abs(v) + 1e-9);
    return r / f;
};

// ------------------------------------------------------------------ evaluator

export interface WorkbookLike {
    SheetNames: string[];
    Sheets: Record<string, Any>;
    Workbook?: {Names?: {Name: string; Ref: string; Sheet?: number}[]};
}

export class FormulaEngine {
    private readonly visiting = new Set<string>();
    private readonly cache = new Map<string, Scalar>();
    calculated = 0;

    constructor(
        private readonly wb: WorkbookLike,
        private readonly format: (fmt: string | number, v: number) => string,
    ) {}

    /** Fill in every formula cell that has no stored result. */
    fillMissing(): number {
        for (const name of this.wb.SheetNames) {
            const data: (FormulaCell | undefined)[][] | undefined = this.wb.Sheets[name]?.["!data"];
            if (!data) continue;
            for (let r = 0; r < data.length; r++) {
                const row = data[r];
                if (!row) continue;
                for (let c = 0; c < row.length; c++) {
                    const cell = row[c];
                    if (cell?.f && (cell.v === undefined || cell.t === "z")) this.cellValue(name, r, c);
                }
            }
        }
        return this.calculated;
    }

    private cellValue(sheet: string, r: number, c: number): Scalar {
        const key = `${sheet}!${r}:${c}`;
        const cached = this.cache.get(key);
        if (cached !== undefined) return cached;
        const cell: FormulaCell | undefined = this.wb.Sheets[sheet]?.["!data"]?.[r]?.[c];
        if (!cell) return null;
        if (!(cell.f && (cell.v === undefined || cell.t === "z"))) return this.stored(cell);
        if (this.visiting.has(key)) return ERR.ref;
        this.visiting.add(key);
        let v: Scalar;
        try {
            v = firstOf(this.evaluate(cell.f, sheet));
        } catch (e) {
            v = isErr(e) ? e : ERR.value;
        }
        this.visiting.delete(key);
        this.cache.set(key, v);
        this.store(cell, v);
        return v;
    }

    private stored(cell: FormulaCell): Scalar {
        if (cell.t === "e") return ERRORS.get(String(cell.w ?? "")) ?? ERR.value;
        if (cell.t === "d" && cell.v instanceof Date) return (cell.v.getTime() - EPOCH) / DAY;
        const v = cell.v;
        if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") return v;
        return null;
    }

    private store(cell: FormulaCell, v: Scalar): void {
        this.calculated++;
        if (isErr(v)) {
            cell.t = "e";
            cell.v = v.code;
            cell.w = v.code;
        } else if (typeof v === "number") {
            cell.t = "n";
            cell.v = v;
            const z = cell.z ?? "General";
            try {
                cell.w = z === "General" || z === 0 ? fmtGeneral(v) : this.format(z, v);
            } catch {
                cell.w = fmtGeneral(v);
            }
        } else if (typeof v === "boolean") {
            cell.t = "b";
            cell.v = v;
            cell.w = v ? "TRUE" : "FALSE";
        } else {
            cell.t = "s";
            cell.v = v ?? "";
            cell.w = v ?? "";
        }
    }

    private evaluate(formula: string, sheet: string): Value {
        return this.ev(parse(tokenize(formula)), sheet);
    }

    private range(sheet: string, a: string, b: string | null): Grid {
        const data: unknown[][] | undefined = this.wb.Sheets[sheet]?.["!data"];
        if (!this.wb.Sheets[sheet]) throw ERR.ref;
        let r1: number, c1: number, r2: number, c2: number;
        const cols = /^\$?[A-Za-z]+$/;
        const rows = /^\$?\d+$/;
        const maxR = Math.max(0, (data?.length ?? 1) - 1);
        const maxC = Math.max(0, ...(data ?? []).map((row) => (Array.isArray(row) ? row.length - 1 : 0)));
        if (b && cols.test(a) && cols.test(b)) {
            c1 = colIndex(a.replace(/\$/g, ""));
            c2 = colIndex(b.replace(/\$/g, ""));
            r1 = 0;
            r2 = maxR;
        } else if (b && rows.test(a) && rows.test(b)) {
            r1 = Number(a.replace(/\$/g, "")) - 1;
            r2 = Number(b.replace(/\$/g, "")) - 1;
            c1 = 0;
            c2 = maxC;
        } else {
            const p = parseCell(a);
            const q = b ? parseCell(b) : p;
            r1 = p.r;
            c1 = p.c;
            r2 = q.r;
            c2 = q.c;
        }
        if (r1 > r2) [r1, r2] = [r2, r1];
        if (c1 > c2) [c1, c2] = [c2, c1];
        if ((r2 - r1 + 1) * (c2 - c1 + 1) > 2_000_000) throw ERR.num;
        const out: Scalar[][] = [];
        for (let r = r1; r <= r2; r++) {
            const row: Scalar[] = [];
            for (let c = c1; c <= c2; c++) row.push(this.cellValue(sheet, r, c));
            out.push(row);
        }
        return new Grid(out);
    }

    private ev(n: Node, sheet: string): Value {
        switch (n.t) {
            case "lit":
                return n.v;
            case "arr":
                return n.v;
            case "empty":
                return null;
            case "ref": {
                const sh = n.sheet ?? sheet;
                const g = this.range(sh, n.a, n.b);
                return n.b ? g : g.at(0, 0);
            }
            case "name": {
                const def = this.wb.Workbook?.Names?.find((x) => x.Name.toLowerCase() === n.v.toLowerCase() && (x.Sheet === undefined || this.wb.SheetNames[x.Sheet] === sheet));
                if (!def) throw ERR.name;
                return this.evaluate(def.Ref, sheet);
            }
            case "un": {
                const x = toNum(this.ev(n.x, sheet));
                return n.op === "-" ? -x : x;
            }
            case "pct":
                return toNum(this.ev(n.x, sheet)) / 100;
            case "bin":
                return this.binary(n.op, this.ev(n.l, sheet), this.ev(n.r, sheet));
            case "call":
                return this.call(n.f, n.args, sheet);
        }
    }

    private binary(op: string, l: Value, r: Value): Value {
        if (l instanceof Grid || r instanceof Grid) {
            const L = l instanceof Grid ? l : null;
            const R = r instanceof Grid ? r : null;
            const h = Math.max(L?.h ?? 1, R?.h ?? 1);
            const w = Math.max(L?.w ?? 1, R?.w ?? 1);
            const rows: Scalar[][] = [];
            for (let i = 0; i < h; i++) {
                const row: Scalar[] = [];
                for (let j = 0; j < w; j++) {
                    const a = L ? L.at(L.h === 1 ? 0 : i, L.w === 1 ? 0 : j) : (l as Scalar);
                    const b = R ? R.at(R.h === 1 ? 0 : i, R.w === 1 ? 0 : j) : (r as Scalar);
                    try {
                        row.push(firstOf(this.binary(op, a, b)));
                    } catch (e) {
                        row.push(isErr(e) ? e : ERR.value);
                    }
                }
                rows.push(row);
            }
            return new Grid(rows);
        }
        if (isErr(l)) throw l;
        if (isErr(r)) throw r;
        switch (op) {
            case "+":
                return toNum(l) + toNum(r);
            case "-":
                return toNum(l) - toNum(r);
            case "*":
                return toNum(l) * toNum(r);
            case "/": {
                const d = toNum(r);
                if (d === 0) throw ERR.div0;
                return toNum(l) / d;
            }
            case "^":
                return toNum(l) ** toNum(r);
            case "&":
                return toStr(l) + toStr(r);
            case "=":
                return compare(l, r) === 0;
            case "<>":
                return compare(l, r) !== 0;
            case "<":
                return compare(l, r) < 0;
            case ">":
                return compare(l, r) > 0;
            case "<=":
                return compare(l, r) <= 0;
            case ">=":
                return compare(l, r) >= 0;
        }
        throw ERR.value;
    }

    private call(f: string, argNodes: Node[], sheet: string): Value {
        // Functions that must not evaluate every argument up front.
        switch (f) {
            case "IF": {
                const c = toBool(this.ev(argNodes[0] ?? {t: "empty"}, sheet));
                const pick = c ? argNodes[1] : argNodes[2];
                if (!pick) return c ? true : false;
                return pick.t === "empty" ? 0 : this.ev(pick, sheet);
            }
            case "IFERROR":
            case "IFNA": {
                try {
                    const v = this.ev(argNodes[0]!, sheet);
                    const s = firstOf(v);
                    if (isErr(s) && (f === "IFERROR" || s === ERR.na)) return this.ev(argNodes[1] ?? {t: "empty"}, sheet);
                    return v;
                } catch (e) {
                    if (isErr(e) && (f === "IFERROR" || e === ERR.na)) return this.ev(argNodes[1] ?? {t: "empty"}, sheet);
                    throw e;
                }
            }
            case "IFS": {
                for (let i = 0; i + 1 < argNodes.length; i += 2) if (toBool(this.ev(argNodes[i]!, sheet))) return this.ev(argNodes[i + 1]!, sheet);
                throw ERR.na;
            }
            case "ISERROR":
            case "ISERR":
            case "ISNA": {
                try {
                    const s = firstOf(this.ev(argNodes[0]!, sheet));
                    return isErr(s) && (f !== "ISNA" || s === ERR.na) && (f !== "ISERR" || s !== ERR.na);
                } catch (e) {
                    return isErr(e) && (f !== "ISNA" || e === ERR.na) && (f !== "ISERR" || e !== ERR.na);
                }
            }
            case "ROW":
            case "COLUMN": {
                const a = argNodes[0];
                if (!a || a.t !== "ref") throw ERR.value;
                const p = parseCell(a.a);
                return f === "ROW" ? p.r + 1 : p.c + 1;
            }
        }
        const args = argNodes.map((a) => this.ev(a, sheet));
        const num = (i: number, d?: number): number => (args[i] === undefined || (args[i] === null && d !== undefined) ? (d ?? 0) : toNum(args[i]!));
        const str = (i: number, d = ""): string => (args[i] === undefined ? d : toStr(args[i]!));
        const grid = (i: number): Grid => {
            const a = args[i];
            return a instanceof Grid ? a : new Grid([[(a ?? null) as Scalar]]);
        };
        switch (f) {
            case "SUM":
                return numbersOf(args).reduce((a, b) => a + b, 0);
            case "PRODUCT":
                return numbersOf(args).reduce((a, b) => a * b, 1);
            case "AVERAGE": {
                const n = numbersOf(args);
                if (!n.length) throw ERR.div0;
                return n.reduce((a, b) => a + b, 0) / n.length;
            }
            case "MIN": {
                const n = numbersOf(args);
                return n.length ? Math.min(...n) : 0;
            }
            case "MAX": {
                const n = numbersOf(args);
                return n.length ? Math.max(...n) : 0;
            }
            case "MEDIAN": {
                const n = numbersOf(args).sort((a, b) => a - b);
                if (!n.length) throw ERR.num;
                const m = Math.floor(n.length / 2);
                return n.length % 2 ? n[m]! : (n[m - 1]! + n[m]!) / 2;
            }
            case "STDEV":
            case "STDEV.S":
            case "STDEV.P":
            case "STDEVP":
            case "VAR":
            case "VAR.S":
            case "VAR.P":
            case "VARP": {
                const n = numbersOf(args);
                const pop = /P$/.test(f);
                if (n.length < (pop ? 1 : 2)) throw ERR.div0;
                const mean = n.reduce((a, b) => a + b, 0) / n.length;
                const v = n.reduce((a, b) => a + (b - mean) ** 2, 0) / (n.length - (pop ? 0 : 1));
                return f.startsWith("VAR") ? v : Math.sqrt(v);
            }
            case "COUNT":
                return flatAll(args).filter((v) => typeof v === "number").length;
            case "COUNTA":
                return flatAll(args).filter((v) => v !== null && v !== "").length;
            case "COUNTBLANK":
                return flatAll(args).filter((v) => v === null || v === "").length;
            case "SUMPRODUCT": {
                const gs = args.map((_, i) => grid(i));
                const len = gs[0]?.flat().length ?? 0;
                if (gs.some((g) => g.flat().length !== len)) throw ERR.value;
                let total = 0;
                for (let i = 0; i < len; i++) total += gs.reduce((p, g) => p * (typeof g.flat()[i] === "number" ? (g.flat()[i] as number) : typeof g.flat()[i] === "boolean" ? Number(g.flat()[i]) : 0), 1);
                return total;
            }
            case "SUMIF":
            case "AVERAGEIF":
            case "COUNTIF": {
                const range = grid(0).flat();
                const test = criterion(firstOf(args[1] ?? null));
                const vals = f === "COUNTIF" ? range : args[2] !== undefined ? grid(2).flat() : range;
                let sum = 0;
                let count = 0;
                range.forEach((v, i) => {
                    if (!test(v)) return;
                    count++;
                    const x = vals[i];
                    if (typeof x === "number") sum += x;
                });
                if (f === "COUNTIF") return count;
                if (f === "SUMIF") return sum;
                const nums = range.map((v, i) => (test(v) && typeof vals[i] === "number" ? (vals[i] as number) : null)).filter((x): x is number => x !== null);
                if (!nums.length) throw ERR.div0;
                return nums.reduce((a, b) => a + b, 0) / nums.length;
            }
            case "SUMIFS":
            case "COUNTIFS":
            case "AVERAGEIFS":
            case "MAXIFS":
            case "MINIFS": {
                const hasTarget = f !== "COUNTIFS";
                const target = hasTarget ? grid(0).flat() : null;
                const start = hasTarget ? 1 : 0;
                const tests: [Scalar[], (v: Scalar) => boolean][] = [];
                for (let i = start; i + 1 < args.length; i += 2) tests.push([grid(i).flat(), criterion(firstOf(args[i + 1]!))]);
                const n = target?.length ?? tests[0]?.[0].length ?? 0;
                const hits: number[] = [];
                let count = 0;
                for (let i = 0; i < n; i++) {
                    if (!tests.every(([vals, t]) => t(vals[i] ?? null))) continue;
                    count++;
                    const x = target?.[i];
                    if (typeof x === "number") hits.push(x);
                }
                if (f === "COUNTIFS") return count;
                if (f === "SUMIFS") return hits.reduce((a, b) => a + b, 0);
                if (f === "MAXIFS") return hits.length ? Math.max(...hits) : 0;
                if (f === "MINIFS") return hits.length ? Math.min(...hits) : 0;
                if (!hits.length) throw ERR.div0;
                return hits.reduce((a, b) => a + b, 0) / hits.length;
            }
            case "AND":
            case "OR":
            case "XOR": {
                const bools = flatAll(args)
                    .filter((v) => v !== null && typeof v !== "string")
                    .map((v) => toBool(v));
                if (!bools.length) throw ERR.value;
                return f === "AND" ? bools.every(Boolean) : f === "OR" ? bools.some(Boolean) : bools.filter(Boolean).length % 2 === 1;
            }
            case "NOT":
                return !toBool(args[0] ?? null);
            case "TRUE":
                return true;
            case "FALSE":
                return false;
            case "NA":
                throw ERR.na;
            case "CHOOSE": {
                const i = Math.trunc(num(0));
                if (i < 1 || i >= args.length) throw ERR.value;
                return args[i]!;
            }
            case "SWITCH": {
                const v = firstOf(args[0] ?? null);
                let i = 1;
                for (; i + 1 < args.length; i += 2) if (compare(v, firstOf(args[i]!)) === 0) return args[i + 1]!;
                if (i < args.length) return args[i]!;
                throw ERR.na;
            }
            case "ABS":
                return Math.abs(num(0));
            case "SIGN":
                return Math.sign(num(0));
            case "INT":
                return Math.floor(num(0));
            case "TRUNC":
                return round(num(0), num(1, 0), "down");
            case "ROUND":
                return round(num(0), num(1, 0), "half");
            case "ROUNDUP":
                return round(num(0), num(1, 0), "up");
            case "ROUNDDOWN":
                return round(num(0), num(1, 0), "down");
            case "MROUND": {
                const m = num(1);
                return m === 0 ? 0 : round(num(0) / m, 0, "half") * m;
            }
            case "CEILING":
            case "CEILING.MATH": {
                const s = num(1, 1) || 1;
                return Math.ceil(num(0) / s - 1e-12) * s;
            }
            case "FLOOR":
            case "FLOOR.MATH": {
                const s = num(1, 1) || 1;
                return Math.floor(num(0) / s + 1e-12) * s;
            }
            case "MOD": {
                const d = num(1);
                if (d === 0) throw ERR.div0;
                const n = num(0);
                return n - d * Math.floor(n / d);
            }
            case "POWER":
                return num(0) ** num(1);
            case "SQRT": {
                const n = num(0);
                if (n < 0) throw ERR.num;
                return Math.sqrt(n);
            }
            case "EXP":
                return Math.exp(num(0));
            case "LN":
                return Math.log(num(0));
            case "LOG":
                return Math.log(num(0)) / Math.log(num(1, 10));
            case "LOG10":
                return Math.log10(num(0));
            case "PI":
                return Math.PI;
            case "LEN":
                return str(0).length;
            case "LEFT":
                return str(0).slice(0, Math.max(0, num(1, 1)));
            case "RIGHT": {
                const n = Math.max(0, num(1, 1));
                return n ? str(0).slice(-n) : "";
            }
            case "MID":
                return str(0).slice(Math.max(0, num(1) - 1), Math.max(0, num(1) - 1) + Math.max(0, num(2)));
            case "UPPER":
                return str(0).toUpperCase();
            case "LOWER":
                return str(0).toLowerCase();
            case "PROPER":
                return str(0).toLowerCase().replace(/(^|[^a-z])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase());
            case "TRIM":
                return str(0).trim().replace(/ {2,}/g, " ");
            case "CONCATENATE":
            case "CONCAT":
                return flatAll(args).map((v) => toStr(v)).join("");
            case "TEXTJOIN": {
                const sep = str(0);
                const skip = toBool(args[1] ?? false);
                return flatAll(args.slice(2))
                    .map((v) => toStr(v))
                    .filter((v) => !skip || v !== "")
                    .join(sep);
            }
            case "REPT":
                return str(0).repeat(Math.max(0, Math.min(32767, num(1))));
            case "SUBSTITUTE": {
                const text = str(0);
                const from = str(1);
                const to = str(2);
                if (!from) return text;
                if (args[3] === undefined) return text.split(from).join(to);
                const nth = num(3);
                let idx = -1;
                for (let k = 0; k < nth; k++) {
                    idx = text.indexOf(from, idx + 1);
                    if (idx < 0) return text;
                }
                return text.slice(0, idx) + to + text.slice(idx + from.length);
            }
            case "REPLACE": {
                const t = str(0);
                const s0 = num(1) - 1;
                return t.slice(0, s0) + str(3) + t.slice(s0 + num(2));
            }
            case "FIND":
            case "SEARCH": {
                const hay = str(1);
                const start = num(2, 1) - 1;
                const i = f === "FIND" ? hay.indexOf(str(0), start) : hay.toLowerCase().indexOf(str(0).toLowerCase(), start);
                if (i < 0) throw ERR.value;
                return i + 1;
            }
            case "EXACT":
                return str(0) === str(1);
            case "VALUE":
                return toNum(str(0));
            case "N": {
                const v = firstOf(args[0] ?? null);
                return typeof v === "number" ? v : typeof v === "boolean" ? Number(v) : 0;
            }
            case "T": {
                const v = firstOf(args[0] ?? null);
                return typeof v === "string" ? v : "";
            }
            case "TEXT": {
                const v = firstOf(args[0] ?? null);
                const fmt = str(1);
                if (typeof v !== "number") return toStr(v);
                return this.format(fmt, v);
            }
            case "FIXED": {
                const d = num(1, 2);
                const s = round(num(0), d, "half").toFixed(Math.max(0, d));
                return toBool(args[2] ?? false) ? s : s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
            }
            case "ISBLANK":
                return firstOf(args[0] ?? null) === null;
            case "ISNUMBER":
                return typeof firstOf(args[0] ?? null) === "number";
            case "ISTEXT":
                return typeof firstOf(args[0] ?? null) === "string";
            case "ISLOGICAL":
                return typeof firstOf(args[0] ?? null) === "boolean";
            case "ISEVEN":
                return Math.trunc(num(0)) % 2 === 0;
            case "ISODD":
                return Math.abs(Math.trunc(num(0)) % 2) === 1;
            case "DATE":
                return serialOf(num(0) < 1900 ? num(0) + 1900 : num(0), num(1), num(2));
            case "TODAY": {
                const d = new Date();
                return serialOf(d.getFullYear(), d.getMonth() + 1, d.getDate());
            }
            case "NOW": {
                const d = new Date();
                return serialOf(d.getFullYear(), d.getMonth() + 1, d.getDate()) + (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400;
            }
            case "YEAR":
                return dateOf(num(0)).getUTCFullYear();
            case "MONTH":
                return dateOf(num(0)).getUTCMonth() + 1;
            case "DAY":
                return dateOf(num(0)).getUTCDate();
            case "WEEKDAY": {
                const wd = dateOf(num(0)).getUTCDay();
                const type = num(1, 1);
                return type === 2 ? ((wd + 6) % 7) + 1 : type === 3 ? (wd + 6) % 7 : wd + 1;
            }
            case "HOUR":
                return Math.floor(((num(0) % 1) * 24) + 1e-9);
            case "MINUTE":
                return Math.floor((((num(0) * 24) % 1) * 60) + 1e-9);
            case "EDATE":
            case "EOMONTH": {
                const d = dateOf(num(0));
                const m = d.getUTCMonth() + Math.trunc(num(1));
                if (f === "EDATE") return serialOf(d.getUTCFullYear(), m + 1, d.getUTCDate());
                return serialOf(d.getUTCFullYear(), m + 2, 0);
            }
            case "DATEDIF": {
                const a = dateOf(num(0));
                const b = dateOf(num(1));
                const unit = str(2).toUpperCase();
                if (unit === "D") return Math.round((b.getTime() - a.getTime()) / DAY);
                let months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
                if (b.getUTCDate() < a.getUTCDate()) months--;
                if (unit === "M") return months;
                if (unit === "Y") return Math.floor(months / 12);
                throw ERR.num;
            }
            case "DAYS":
                return Math.round(num(0) - num(1));
            case "NETWORKDAYS": {
                let a = Math.floor(num(0));
                let b = Math.floor(num(1));
                const sign = a <= b ? 1 : -1;
                if (sign < 0) [a, b] = [b, a];
                let n = 0;
                for (let s = a; s <= b; s++) {
                    const wd = dateOf(s).getUTCDay();
                    if (wd !== 0 && wd !== 6) n++;
                }
                return n * sign;
            }
            case "VLOOKUP":
            case "HLOOKUP": {
                const key = firstOf(args[0] ?? null);
                const table = grid(1);
                const idx = Math.trunc(num(2)) - 1;
                const approx = args[3] === undefined ? true : toBool(args[3]);
                if (idx < 0) throw ERR.value;
                if (idx >= (f === "VLOOKUP" ? table.w : table.h)) throw ERR.ref;
                const keys = f === "VLOOKUP" ? table.rows.map((r) => r[0] ?? null) : table.rows[0] ?? [];
                const pos = this.lookup(key, keys, approx ? 1 : 0);
                return f === "VLOOKUP" ? table.at(pos, idx) : table.at(idx, pos);
            }
            case "LOOKUP": {
                const key = firstOf(args[0] ?? null);
                const look = grid(1);
                const keys = look.h === 1 ? look.rows[0]! : look.rows.map((r) => r[0] ?? null);
                const pos = this.lookup(key, keys, 1);
                const res = args[2] !== undefined ? grid(2).flat() : look.h === 1 ? look.rows[look.h - 1]! : look.rows.map((r) => r[r.length - 1] ?? null);
                return res[pos] ?? null;
            }
            case "MATCH": {
                const key = firstOf(args[0] ?? null);
                const keys = grid(1).flat();
                const type = args[2] === undefined ? 1 : Math.sign(num(2));
                return this.lookup(key, keys, type) + 1;
            }
            case "XMATCH": {
                const key = firstOf(args[0] ?? null);
                return this.lookup(key, grid(1).flat(), 0) + 1;
            }
            case "INDEX": {
                const g = grid(0);
                let r = Math.trunc(num(1, 0));
                let c = Math.trunc(num(2, 0));
                if (g.h === 1 && args[2] === undefined) {
                    c = r;
                    r = 1;
                }
                if (r === 0 && c === 0) return g;
                if (r < 0 || c < 0 || r > g.h || c > g.w) throw ERR.ref;
                if (r === 0) return new Grid(g.rows.map((row) => [row[c - 1] ?? null]));
                if (c === 0) return new Grid([g.rows[r - 1]!]);
                return g.at(r - 1, c - 1);
            }
            case "XLOOKUP": {
                const key = firstOf(args[0] ?? null);
                const keys = grid(1).flat();
                const res = grid(2);
                let pos: number;
                try {
                    pos = this.lookup(key, keys, 0);
                } catch (e) {
                    if (e === ERR.na && args[3] !== undefined && args[3] !== null) return args[3];
                    throw e;
                }
                return res.h === 1 ? res.at(0, pos) : res.w === 1 ? res.at(pos, 0) : new Grid([res.rows[pos]!]);
            }
            case "ROWS":
                return grid(0).h;
            case "COLUMNS":
                return grid(0).w;
            case "LARGE":
            case "SMALL": {
                const n = numbersOf([args[0]!]).sort((a, b) => (f === "LARGE" ? b - a : a - b));
                const k = Math.trunc(num(1));
                if (k < 1 || k > n.length) throw ERR.num;
                return n[k - 1]!;
            }
            case "RANK":
            case "RANK.EQ": {
                const x = num(0);
                const n = numbersOf([args[1]!]);
                const asc = args[2] !== undefined && num(2) !== 0;
                if (!n.includes(x)) throw ERR.na;
                return n.filter((v) => (asc ? v < x : v > x)).length + 1;
            }
            case "PMT": {
                const rate = num(0);
                const nper = num(1);
                const pv = num(2);
                const fv = num(3, 0);
                const type = num(4, 0);
                if (rate === 0) return -(pv + fv) / nper;
                const p = (1 + rate) ** nper;
                return (-(rate * (pv * p + fv))) / ((1 + rate * type) * (p - 1));
            }
            case "FV": {
                const rate = num(0);
                const nper = num(1);
                const pmt = num(2);
                const pv = num(3, 0);
                const type = num(4, 0);
                if (rate === 0) return -(pv + pmt * nper);
                const p = (1 + rate) ** nper;
                return -(pv * p + (pmt * (1 + rate * type) * (p - 1)) / rate);
            }
            case "NPV": {
                const rate = num(0);
                return numbersOf(args.slice(1)).reduce((acc, v, i) => acc + v / (1 + rate) ** (i + 1), 0);
            }
        }
        throw ERR.name;
    }

    /** Position of key in keys: type 0 exact (wildcards for text), 1 largest ≤ key (sorted ascending), -1 smallest ≥ key. */
    private lookup(key: Scalar, keys: Scalar[], type: number): number {
        if (type === 0) {
            const test = typeof key === "string" && /[*?]/.test(key) ? criterion(`=${key}`) : (v: Scalar) => v !== null && compare(v, key) === 0;
            const i = keys.findIndex((v) => test(v));
            if (i < 0) throw ERR.na;
            return i;
        }
        let best = -1;
        for (let i = 0; i < keys.length; i++) {
            const v = keys[i] ?? null;
            if (v === null || typeof v !== typeof key) continue;
            const c = compare(v, key);
            if (type > 0 ? c <= 0 : c >= 0) best = i;
            else if (type > 0) break;
        }
        if (best < 0) throw ERR.na;
        return best;
    }
}
