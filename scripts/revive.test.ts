import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

// The tab bar's own functions, cut from the source: it imports the app.
const source = (await readFile(new URL("../defaults/mods/sheet-tabs/revive.js", import.meta.url), "utf8")).replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
const { reviveStep, reviveCommand } = new Function(`${source}; return { reviveStep, reviveCommand };`)();

const term = (address: string, pid: number | null, key: string, more = {}) => ({ address, pid, state: "live", labels: { "herdr.space": "sp1" }, program: { key }, ...more });

test("a terminal running Claude Code is noted, with its session while it is the same process", () => {
  const first = reviveStep({}, [term("t1", 10, "claude", { foreground: { pid: 11 } }), term("t2", 20, "shell")]);
  expect(first).toEqual({ next: { t1: { pid: 10, at: 11, session: null } }, lost: [] });
  // Typed into the pane's shell: the terminal is a shell with Claude Code in front.
  expect(reviveStep({}, [term("t3", 30, "shell", { foreground: { pid: 31, name: ".claude-wrapped" } })]).next).toEqual({ t3: { pid: 30, at: 31, session: null } });
  const noted = { t1: { pid: 10, at: 11, session: "abc" } };
  expect(reviveStep(noted, [term("t1", 10, "claude", { foreground: { pid: 11 } })]).next.t1.session).toBe("abc");
});

test("a noted terminal that comes back as a new shell is lost; quitting Claude Code is not", () => {
  const noted = { t1: { pid: 10, at: 11, session: "abc" } };
  // After a reboot: the same address, another process, a shell.
  expect(reviveStep(noted, [term("t1", 99, "shell")])).toEqual({ next: {}, lost: [{ address: "t1", session: "abc" }] });
  // Quit by hand: the same shell stays, and it is forgotten.
  expect(reviveStep(noted, [term("t1", 10, "shell")])).toEqual({ next: {}, lost: [] });
  // Still coming back (no process yet): kept for the next look. Closed: forgotten.
  expect(reviveStep(noted, [term("t1", null, "shell")])).toEqual({ next: noted, lost: [] });
  expect(reviveStep(noted, [])).toEqual({ next: {}, lost: [] });
  // Other machines' terminals and ones without a pane are left alone.
  expect(reviveStep({ "box/t1": { pid: 1 } }, [term("box/t1", 2, "shell")]).lost).toEqual([]);
});

test("the session is resumed by its id, else the folder's last one", () => {
  expect(reviveCommand(["claude"], "abc-1")).toBe("claude --resume abc-1");
  expect(reviveCommand(["/opt/my tools/claude"], null)).toBe("'/opt/my tools/claude' --continue");
});
