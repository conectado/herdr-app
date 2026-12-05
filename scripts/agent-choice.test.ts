import { expect, test } from "bun:test";
import { readFileSync } from "fs";
import { CLAUDE, pickAgent, sessionIn, withAgent } from "../defaults/mods/projects/agent.js";

const known = [
  { key: "claude", name: "Claude Code", run: ["claude"], installed: true },
  { key: "other", name: "Other", run: ["other", "--tui"], installed: true },
  { key: "absent", name: "Absent", run: ["absent"], installed: false },
];

test("Claude Code is started unless settings.json names another agent", () => {
  expect(pickAgent(known, null, null).chosen.key).toBe("claude");
  expect(pickAgent(known, "{ not json", null).chosen.key).toBe("claude");
  expect(pickAgent(known, '{"agent":"other"}', null).chosen).toEqual({ key: "other", name: "Other", run: ["other", "--tui"], typed: false });
  expect(pickAgent(known, '{"agent":"gone"}', null).chosen.key).toBe("claude");
  expect(pickAgent([], '{"agent":"gone"}', null).chosen).toEqual(CLAUDE);
});

test("the list holds installed agents, and the named one even when it is not", () => {
  expect(pickAgent(known, null, null).list.map((a) => a.key)).toEqual(["claude", "other"]);
  expect(pickAgent(known, '{"agent":"absent"}', null).list.map((a) => a.key)).toEqual(["claude", "other", "absent"]);
});

test("programs.json says which agent has its first message typed", () => {
  const programs = '{"programs":{"other":{"task":"type"},"claude":{"task":"argument"}}}';
  expect(pickAgent(known, null, programs).list.map((a) => a.typed)).toEqual([false, true]);
  expect(pickAgent(known, null, '{"programs":[]}').list.map((a) => a.typed)).toEqual([false, false]);
});

test("picking an agent keeps the rest of settings.json and never overwrites a broken file", () => {
  expect(JSON.parse(withAgent('{"zoom":1.2,"sounds":{"enabled":true}}', "other")!)).toEqual({ zoom: 1.2, sounds: { enabled: true }, agent: "other" });
  expect(JSON.parse(withAgent('{"zoom":1.2,"agent":"other"}', "claude")!)).toEqual({ zoom: 1.2 });
  expect(JSON.parse(withAgent(null, "other")!)).toEqual({ agent: "other" });
  expect(withAgent('{"zoom":', "other")).toBeNull();
  expect(withAgent("[]", "other")).toBeNull();
});

test("a space's session is the chosen agent's, also when it reports no status", () => {
  const other = { key: "other", name: "Other", run: ["other"], typed: true };
  const spaces = [{ id: "s1", tabs: [{ id: "a" }, { id: "b" }] }, { id: "s2", tabs: [{ id: "c" }] }];
  const reporting = [{ address: "t1", space: "s1", program: { key: "claude", name: "Claude Code" } }, { address: "t9", space: "s2", program: { key: "claude", name: "Claude Code" } }];
  const panes = [{ terminal: "t1", tab: "a", program: { key: "claude" } }, { terminal: "t2", tab: "b", program: { key: "other", name: "Other" } }, { terminal: null, tab: "b", program: { key: "other" } }];
  expect(sessionIn("s1", other, reporting, panes, spaces)).toEqual({ address: "t2", name: "Other" });
  expect(sessionIn("s1", CLAUDE, reporting, panes, spaces)).toEqual({ address: "t1", name: "Claude Code" });
  expect(sessionIn("s2", other, reporting, panes, spaces)).toEqual({ address: "t9", name: "Claude Code" });
  expect(sessionIn("s3", other, reporting, panes, spaces)).toBeNull();
});

test("the mods that start agents keep the same copy of the agent files", () => {
  for (const file of ["agent.js", "agent-ui.js"]) {
    const [first, ...rest] = ["projects", "asana", "review"].map((mod) => readFileSync(`${import.meta.dir}/../defaults/mods/${mod}/${file}`, "utf8"));
    for (const copy of rest) expect(copy).toBe(first);
  }
});
