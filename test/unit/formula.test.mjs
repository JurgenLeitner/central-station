// Unit tests for the Excel preview's formula evaluator (compiled renderer module in dist/).
import assert from "node:assert/strict";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {test} from "node:test";

const XLSX = await import(pathToFileURL(path.resolve(import.meta.dirname, "..", "..", "third_party", "xlsx", "xlsx.mjs")).href);
const dist = path.resolve(import.meta.dirname, "..", "..", "dist");
const {FormulaEngine} = await import(pathToFileURL(path.join(dist, "ui", "renderer", "render", "formula.js")).href);

/** A workbook (dense, as the viewer reads it) from rows of values; strings starting with "=" are formulas without results. */
const book = (sheets) => {
    const wb = {SheetNames: Object.keys(sheets), Sheets: {}};
    for (const [name, rows] of Object.entries(sheets)) {
        wb.Sheets[name] = {"!data": rows.map((r) => r.map((v) => (v === null ? undefined : typeof v === "string" && v.startsWith("=") ? {t: "z", f: v.slice(1)} : {t: typeof v === "number" ? "n" : typeof v === "boolean" ? "b" : "s", v})))};
    }
    return wb;
};
const calc = (sheets) => {
    const wb = book(sheets);
    const n = new FormulaEngine(wb, (f, v) => XLSX.SSF.format(f, v)).fillMissing();
    return {wb, n, at: (s, r, c) => wb.Sheets[s]["!data"][r][c]};
};

test("formulas: arithmetic, precedence, percent, concatenation and comparisons", () => {
    const {at, n} = calc({S: [[2, 3, "=A1+B1*2", "=(A1+B1)*2", "=-A1^2", "=50%*A1", '="a"&A1&"b"', "=A1<B1", '=A1="2"', "=2^3^2"]]});
    assert.equal(n, 8);
    assert.deepEqual([2, 3, 4, 5, 6, 7, 8, 9].map((c) => at("S", 0, c).v), [8, 10, 4, 1, "a2b", true, false, 64]);
});

test("formulas: SUM / AVERAGE / COUNT family skip text and blanks in ranges", () => {
    const {at} = calc({S: [[1, "x", null, 4, true], ["=SUM(A1:E1)", "=AVERAGE(A1:E1)", "=COUNT(A1:E1)", "=COUNTA(A1:E1)", "=COUNTBLANK(A1:E1)", "=MAX(A1:E1)", "=MIN(A1:E1)", "=PRODUCT(A1:E1)"]]});
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((c) => at("S", 1, c).v), [5, 2.5, 2, 4, 1, 4, 1, 4]);
});

test("formulas: SUMIF(S), COUNTIF(S), AVERAGEIF with operators and wildcards", () => {
    const rows = [
        ["North", 10, "a"],
        ["South", 20, "b"],
        ["North", 30, "b"],
        ["Northeast", 40, "a"],
        ['=SUMIF(A1:A4,"North",B1:B4)', '=COUNTIF(B1:B4,">15")', '=SUMIF(A1:A4,"North*",B1:B4)', '=SUMIFS(B1:B4,A1:A4,"North",C1:C4,"b")', '=COUNTIFS(A1:A4,"<>South",B1:B4,">=30")', '=AVERAGEIF(C1:C4,"a",B1:B4)'],
    ];
    const {at} = calc({S: rows});
    assert.deepEqual([0, 1, 2, 3, 4, 5].map((c) => at("S", 4, c).v), [40, 3, 80, 30, 2, 25]);
});

test("formulas: lookups (VLOOKUP exact and approximate, INDEX/MATCH, XLOOKUP, HLOOKUP)", () => {
    const {at} = calc({
        S: [
            [0, "F"],
            [50, "C"],
            [70, "B"],
            [90, "A"],
            ["=VLOOKUP(75,A1:B4,2)", "=VLOOKUP(70,A1:B4,2,FALSE)", "=INDEX(B1:B4,MATCH(90,A1:A4,0))", '=XLOOKUP("B",B1:B4,A1:A4)', '=XLOOKUP("Z",B1:B4,A1:A4,"none")', "=HLOOKUP(50,A2:B2,2,FALSE)", "=VLOOKUP(5,A1:B4,3,FALSE)", "=MATCH(55,A1:A4)"],
        ],
    });
    assert.deepEqual([0, 1, 2, 3, 4, 6, 7].map((c) => at("S", 4, c).v), ["B", "B", "A", 70, "none", "#REF!", 2]);
    assert.equal(at("S", 4, 5).v, "#REF!", "HLOOKUP row index outside a one-row table");
});

test("formulas: IF / IFERROR / IFS / AND / OR / NOT and error values", () => {
    const {at} = calc({S: [[5, 0, '=IF(A1>3,"big","small")', "=IFERROR(A1/B1,-1)", "=A1/B1", '=IFS(A1<3,"lo",A1<10,"mid")', "=AND(A1>1,B1=0)", "=OR(A1<1,B1>1)", "=NOT(A1)", "=ISERROR(A1/B1)", "=NOSUCHFUNCTION(1)"]]});
    assert.deepEqual([2, 3, 4, 5, 6, 7, 8, 9, 10].map((c) => at("S", 0, c).v), ["big", -1, "#DIV/0!", "mid", true, false, false, true, "#NAME?"]);
    assert.equal(at("S", 0, 4).t, "e");
});

test("formulas: text functions and TEXT with number formats", () => {
    const {at} = calc({S: [["  Hello   World ", 1234.5, '=TRIM(A1)', "=LEN(TRIM(A1))", '=UPPER(LEFT(TRIM(A1),5))', '=MID(TRIM(A1),7,3)', '=SUBSTITUTE(TRIM(A1),"World","there")', '=TEXT(B1,"#,##0.00")', '=TEXT(B1,"0%")', '=CONCAT("x",B1)', '=FIND("W",TRIM(A1))', '=PROPER("hELLO wORLD")']]});
    assert.deepEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((c) => at("S", 0, c).v), ["Hello World", 11, "HELLO", "Wor", "Hello there", "1,234.50", "123450%", "x1234.5", 7, "Hello World"]);
});

test("formulas: dates use Excel serial numbers and the cell's number format", () => {
    const wb = book({S: [["=DATE(2026,12,18)", "=YEAR(A1)", "=MONTH(A1)", "=DAY(A1)", "=EOMONTH(A1,1)", "=EDATE(A1,-1)", "=WEEKDAY(A1)"]]});
    wb.Sheets.S["!data"][0][0].z = "dd/mm/yyyy";
    wb.Sheets.S["!data"][0][4].z = "yyyy-mm-dd";
    new FormulaEngine(wb, (f, v) => XLSX.SSF.format(f, v)).fillMissing();
    const row = wb.Sheets.S["!data"][0];
    assert.equal(row[0].v, 46374);
    assert.equal(row[0].w, "18/12/2026");
    assert.deepEqual([row[1].v, row[2].v, row[3].v], [2026, 12, 18]);
    assert.equal(row[4].w, "2027-01-31");
    assert.equal(row[5].v, 46344);
    assert.equal(row[6].v, 6, "18 Dec 2026 is a Friday");
});

test("formulas: other sheets, quoted sheet names, whole columns and chains of missing results", () => {
    const {at} = calc({
        Data: [[1, "=A1*10"], [2, "=A2*10"], [3, "=B1+B2"]],
        "My Sheet": [["=SUM(Data!B:B)", "='My Sheet'!A1/2", "=Data!B3"]],
    });
    assert.equal(at("My Sheet", 0, 0).v, 60);
    assert.equal(at("My Sheet", 0, 1).v, 30);
    assert.equal(at("My Sheet", 0, 2).v, 30);
});

test("formulas: stored results are kept and circular references give an error", () => {
    const wb = book({S: [[1, "=A1+1", "=D1", "=C1"]]});
    wb.Sheets.S["!data"][0][1] = {t: "n", f: "A1+1", v: 99, w: "99"};
    const n = new FormulaEngine(wb, (f, v) => XLSX.SSF.format(f, v)).fillMissing();
    assert.equal(wb.Sheets.S["!data"][0][1].v, 99, "a stored result is never recalculated");
    assert.equal(n, 2);
    assert.equal(wb.Sheets.S["!data"][0][2].v, "#REF!");
});

test("formulas: SUMPRODUCT, ROUND variants, MOD and financial functions", () => {
    const {at} = calc({S: [[1, 2, 3], [4, 5, 6], ["=SUMPRODUCT(A1:C1,A2:C2)", "=ROUND(2.345,2)", "=ROUNDUP(2.341,2)", "=ROUNDDOWN(-2.349,2)", "=MOD(-7,3)", "=ROUND(PMT(0.05/12,360,200000),2)", "=INT(-2.5)"]]});
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((c) => at("S", 2, c).v), [32, 2.35, 2.35, -2.34, 2, -1073.64, -3]);
});
