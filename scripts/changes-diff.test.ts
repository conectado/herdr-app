import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

// The panel's own functions, cut from its source as changes.test.ts does.
const source = await readFile(new URL("../defaults/mods/changes/main.js", import.meta.url), "utf8");
const { diffRows, markLine, structureOf, tokensOf, pieces } = new Function(`${source.slice(source.indexOf("const untab ="), source.indexOf("\nexport default class"))}; return { diffRows, markLine, structureOf, tokensOf, pieces };`)();

const json = JSON.stringify({ language: "Rust", status: "changed", chunks: [[
  { lhs: { line_number: 1, changes: [{ start: 12, end: 13 }] }, rhs: { line_number: 1, changes: [{ start: 12, end: 13 }] } },
  { rhs: { line_number: 2, changes: [{ start: 4, end: 7 }, { start: 8, end: 9 }, { start: 12, end: 13 }] } },
]] });

test("difftastic's JSON becomes the changed spans of each side's lines", () => {
  const s = structureOf(json);
  expect(s.language).toBe("Rust");
  expect(s.lhs.get(1)).toEqual([[12, 13]]);
  expect(s.rhs.get(2)).toEqual([[4, 7], [8, 9], [12, 13]]);
  // Plain text is compared by lines: nothing better than the diff itself.
  expect(structureOf(JSON.stringify({ language: "Text", status: "changed", chunks: [] }))).toBeNull();
  expect(structureOf("fatal: nope")).toBeNull();
  expect(structureOf(JSON.stringify({ status: "unchanged" }))).toBeNull();
});

test("spans are byte offsets: tabs and wide characters move them", () => {
  expect(markLine("    let x = 2;", [[12, 13]])).toEqual({ text: "    let x = 2;", marks: [[12, 13]] });
  // A tab pads to the next 4-column stop; é is two bytes.
  expect(markLine("a\tb é y", [[7, 8]])).toEqual({ text: "a   b é y", marks: [[8, 9]] });
  // Spans with only blanks between them are one.
  expect(markLine("    let y = 3;", [[4, 7], [8, 9], [12, 13]]).marks).toEqual([[4, 9], [12, 13]]);
  expect(markLine("x", [[5, 9]]).marks).toEqual([]);
});

test("changed rows carry their spans, and are quiet where only layout changed", () => {
  const lines = ["@@ -1,3 +1,4 @@", "-fn  main() {", "+fn main() {", "-    let x = 1;", "+    let x = 2;", "+    let y = 3;", " }"];
  const rows = diffRows(lines, structureOf(json));
  expect(rows[1]).toEqual({ kind: "-", number: 1, text: "fn  main() {", quiet: true });
  expect(rows[2]).toEqual({ kind: "+", number: 1, text: "fn main() {", quiet: true });
  expect(rows[3]).toEqual({ kind: "-", number: 2, text: "    let x = 1;", marks: [[12, 13]] });
  expect(rows[5]).toEqual({ kind: "+", number: 3, text: "    let y = 3;", marks: [[4, 9], [12, 13]] });
  expect(rows[6]).toEqual({ kind: " ", number: 4, text: "}" });
  // Without difftastic the rows are as before.
  expect(diffRows(lines)[3]).toEqual({ kind: "-", number: 2, text: "    let x = 1;" });
});

test("lines carry their syntax, in the columns they are drawn at", () => {
  // A tab before the keyword: columns move with it.
  expect(tokensOf("\tlet x = 1;", [[1, 4, "keyword"], [9, 10, "number"]])).toEqual([[4, 7, "keyword"], [12, 13, "number"]]);
  expect(tokensOf("x", [[5, 9, "string"]])).toBeNull(); // spans of another version of the line
  const syntax = { old: [[], [[4, 7, "keyword"]]], new: [[], [[4, 7, "keyword"]], [[0, 7, "comment"]]] };
  const rows = diffRows(["@@ -1,2 +1,3 @@", " fn main() {", "-    let x = 1;", "+    let x = 2;", "+// note"], null, syntax);
  expect(rows[1]).toEqual({ kind: " ", number: 1, text: "fn main() {" });
  expect(rows[2]).toEqual({ kind: "-", number: 2, text: "    let x = 1;", tokens: [[4, 7, "keyword"]] });
  expect(rows[4]).toEqual({ kind: "+", number: 3, text: "// note", tokens: [[0, 7, "comment"]] });
});

test("a row is cut where its color or its mark changes", () => {
  expect(pieces("    let x = 2;", [[4, 7, "keyword"], [12, 13, "number"]], [[12, 13]])).toEqual([
    { text: "    ", name: null, lit: false }, { text: "let", name: "keyword", lit: false }, { text: " x = ", name: null, lit: false },
    { text: "2", name: "number", lit: true }, { text: ";", name: null, lit: false }]);
  expect(pieces("plain", null, null)).toEqual([{ text: "plain", name: null, lit: false }]);
  // A mark across two colors stays lit on both.
  expect(pieces("ab", [[0, 1, "keyword"]], [[0, 2]])).toEqual([{ text: "a", name: "keyword", lit: true }, { text: "b", name: null, lit: true }]);
});

test("a file difftastic gave up parsing is compared by lines: the plain diff", () => {
  expect(structureOf(JSON.stringify({ language: "Text (2 Rust parse errors, exceeded DFT_PARSE_ERROR_LIMIT)", status: "changed", chunks: [] }))).toBeNull();
});
