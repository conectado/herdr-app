// Code colored by syntax, for the diffs this mod draws itself.
import { highlight } from "herdr";

// The theme color of each kind of syntax; what isn't listed keeps the text's own.
export const SYNTAX = { comment: "dim", keyword: "ansi5", string: "ansi2", "string.escape": "ansi6", number: "ansi3", boolean: "ansi3", constant: "ansi3", function: "ansi4", type: "ansi6", operator: "muted", punctuation: "muted" };

// A file's text as syntax spans per line, by its extension (else its name: Makefile); null when the language isn't known.
export function colorsOf(path, text) {
  if (typeof text !== "string" || !text) return null;
  const name = path.split("/").at(-1), ext = name.includes(".") ? name.split(".").at(-1) : name;
  try { return highlight(ext, text) ?? highlight(name, text); } catch { return null; }
}
