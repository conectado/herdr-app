import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

// The panel's own functions, cut from its source as changes.test.ts does.
const source = await readFile(new URL("../defaults/mods/changes/main.js", import.meta.url), "utf8");
const { diffRows, markLine, structureOf } = new Function(`${source.slice(source.indexOf("const untab ="), source.indexOf("\nexport default class"))}; return { diffRows, markLine, structureOf };`)();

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
