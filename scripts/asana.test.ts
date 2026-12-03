import { expect, test } from "bun:test";
import { branchFor, changeText, linksFor, projectOf, startChoice, statusChoices, taskPrompt, detectFields, inSprint, pointsText, rowOf, shapeFields, shapeTask, tasksFor, toneOf } from "../defaults/mods/asana/shape.js";

const settings = [
  { custom_field: { gid: "F1", name: "Story Points", resource_subtype: "number" } },
  { custom_field: { gid: "F2", name: "Priority", resource_subtype: "enum", enum_options: [{ gid: "P1", name: "High", color: "red" }, { gid: "P2", name: "Low", color: "blue", enabled: false }] } },
  { custom_field: { gid: "F3", name: "Status", resource_subtype: "enum", enum_options: [{ gid: "S1", name: "In progress", color: "yellow" }, { gid: "S2", name: "In review", color: "purple" }] } },
  { custom_field: { gid: "F4", name: "Sprint", type: "enum", enum_options: [{ gid: "X1", name: "Sprint 41" }, { gid: "X2", name: "Sprint 42" }] } },
  { custom_field: null },
];

const node = (over: Record<string, unknown> = {}) => ({
  gid: "T1", name: "Fix login", permalink_url: "https://app.asana.com/1/9/project/B/task/T1", notes: "It times out.", due_on: "2026-12-10", assignee: { gid: "ME" },
  memberships: [{ project: { gid: "B" }, section: { gid: "SEC2", name: "Doing" } }, { project: { gid: "OTHER" }, section: { gid: "SEC9", name: "Later" } }],
  custom_fields: [{ gid: "F1", name: "Story Points", resource_subtype: "number", number_value: 5, display_value: "5" },
    { gid: "F2", name: "Priority", resource_subtype: "enum", enum_value: { gid: "P1", name: "High", color: "red" } },
    { gid: "F3", name: "Status", resource_subtype: "enum", enum_value: { gid: "S1", name: "In progress", color: "yellow" } },
    { gid: "F4", name: "Sprint", resource_subtype: "enum", enum_value: { gid: "X2", name: "Sprint 42" } }],
  ...over,
});

test("a project's fields are shaped and the rows' fields guessed by name and kind", () => {
  const fields = shapeFields(settings);
  expect(fields.map((f) => [f.gid, f.kind, f.options.length])).toEqual([["F1", "number", 0], ["F2", "enum", 1], ["F3", "enum", 2], ["F4", "enum", 2]]);
  expect(detectFields(fields)).toEqual({ points: "F1", priority: "F2", status: "F3" });
  expect(detectFields([{ gid: "N", name: "Budget", kind: "number", options: [] }, { gid: "E", name: "Team", kind: "enum", options: [] }])).toEqual({ points: null, priority: null, status: "sections" });
  expect(detectFields([{ gid: "N", name: "Estimate (days)", kind: "number", options: [] }]).points).toBe("N");
  // Story points kept as a choice field, and a status field with a suffix.
  expect(detectFields([{ gid: "P", name: "Story Points", kind: "enum", options: [] }, { gid: "S", name: "Status (PD)", kind: "enum", options: [] }])).toEqual({ points: "P", priority: null, status: "S" });
  const chosen = shapeTask({ gid: "T8", custom_fields: [{ gid: "F1", name: "Story Points", resource_subtype: "enum", enum_value: { gid: "O3", name: "3" } }] })!;
  expect(rowOf(chosen, { gid: "B", fields: { points: "F1", priority: null, status: null } }).points).toBe(3);
});

test("a task is shaped with its places and field values", () => {
  const task = shapeTask(node())!;
  expect(task).toMatchObject({ gid: "T1", name: "Fix login", assignee: "ME", due: "2026-12-10" });
  expect(task.places).toEqual([{ project: "B", section: { gid: "SEC2", name: "Doing" } }, { project: "OTHER", section: { gid: "SEC9", name: "Later" } }]);
  expect(task.fields.F1.number).toBe(5);
  expect(task.fields.F2.option).toEqual({ gid: "P1", name: "High", color: "red" });
  expect(shapeTask({})).toBeNull();
  expect(shapeTask({ gid: "T2" })).toMatchObject({ assignee: null, places: [], fields: {} });
});

test("the current sprint is the whole board, a section, or a field's value", () => {
  const task = shapeTask(node())!;
  expect(inSprint(task, { gid: "B" })).toBe(true);
  expect(inSprint(task, { gid: "B", sprint: { kind: "section", gid: "SEC2" } })).toBe(true);
  expect(inSprint(task, { gid: "B", sprint: { kind: "section", gid: "SEC9" } })).toBe(false); // that section is another board's
  expect(inSprint(task, { gid: "B", sprint: { kind: "field", gid: "F4", option: "X2" } })).toBe(true);
  expect(inSprint(task, { gid: "B", sprint: { kind: "field", gid: "F4", option: "X1" } })).toBe(false);
  const others = shapeTask(node({ gid: "T2", assignee: { gid: "ANA" } }))!, later = shapeTask(node({ gid: "T3", memberships: [{ project: { gid: "B" }, section: { gid: "SEC1", name: "Backlog" } }] }))!;
  const board = { gid: "B", sprint: { kind: "section", gid: "SEC2" } };
  expect(tasksFor([task, others, later], board, "ME").map((t) => t.gid)).toEqual(["T1"]);
  expect(tasksFor([task, others, later], board, "ME", true).map((t) => t.gid)).toEqual(["T1", "T3"]);
});

test("a row shows points, priority and status from the board's chosen fields", () => {
  const task = shapeTask(node())!;
  expect(rowOf(task, { gid: "B", fields: { points: "F1", priority: "F2", status: "F3" } })).toEqual({ points: 5, priority: { name: "High", color: "red" }, status: { name: "In progress", color: "yellow" } });
  expect(rowOf(task, { gid: "B", fields: { points: null, priority: null, status: "sections" } })).toEqual({ points: null, priority: null, status: { name: "Doing", color: null } });
  expect(rowOf(shapeTask({ gid: "T9" })!, { gid: "B", fields: { points: "F1", priority: "F2", status: "F3" } })).toEqual({ points: null, priority: null, status: null });
  expect(toneOf("red")).toBe("ansi1");
  expect(toneOf("none")).toBe("muted");
  expect(pointsText(3)).toBe("3");
  expect(pointsText(0.5)).toBe("0.5");
  expect(pointsText(null)).toBe("");
});

test("starting a task: its branch name, the status that means begun, and the prompt", () => {
  expect(branchFor("Fix the login timeout on slow networks!")).toBe("fix-the-login-timeout-on-slow-networks");
  expect(branchFor("Árbol: réplica (v2)")).toBe("arbol-replica-v2");
  expect(branchFor("a".repeat(30) + " " + "b".repeat(30)).length).toBeLessThanOrEqual(48);
  expect(branchFor("")).toBe("");
  const board = { gid: "B", name: "Client apps", fields: { points: "F1", priority: "F2", status: "F3" },
    options: { sections: [{ gid: "SEC1", name: "Backlog" }, { gid: "SEC2", name: "Doing" }], enums: [{ gid: "F3", name: "Status", options: [{ gid: "S1", name: "To do", color: "none" }, { gid: "S2", name: "In Progress", color: "yellow" }] }] } };
  expect(statusChoices(board)).toEqual([{ name: "To do", color: "none", op: { kind: "field", field: "F3", option: "S1" } }, { name: "In Progress", color: "yellow", op: { kind: "field", field: "F3", option: "S2" } }]);
  expect(startChoice(statusChoices(board))!.op).toEqual({ kind: "field", field: "F3", option: "S2" });
  const bySection = { ...board, fields: { ...board.fields, status: "sections" } };
  expect(statusChoices(bySection).map((c) => c.op)).toEqual([{ kind: "section", section: "SEC1" }, { kind: "section", section: "SEC2" }]);
  expect(startChoice(statusChoices(bySection))!.name).toBe("Doing");
  expect(startChoice([{ name: "Later", color: null, op: {} }])).toBeNull();
  expect(statusChoices({ gid: "B", fields: { status: "F9" } })).toEqual([]);

  const prompt = taskPrompt(shapeTask(node())!, board);
  expect(prompt).toContain("Fix login (5 story points, priority High, due 2026-12-10)");
  expect(prompt).toContain("https://app.asana.com/1/9/project/B/task/T1");
  expect(prompt).toContain("It times out.");
  expect(prompt).toContain("Wait for me before implementing");
  expect(taskPrompt(shapeTask({ gid: "T", name: "Bare" })!, board, false)).toContain("(It has no description.)");
  expect(changeText({ name: "Fix login", to: "In Progress" })).toBe("Fix login: status → In Progress");
});

test("a task is tied to a project's branch, and a checkout to its repository's project", () => {
  const links = [{ task: "T1", board: "B", project: "alpha", branch: "fix-login" }, { task: "T2", board: "B", project: "alpha", branch: "fix-login" }, { task: "T3", board: "B", project: "beta", branch: "fix-login" }];
  expect(linksFor(links, "alpha", "fix-login").map((l) => l.task)).toEqual(["T1", "T2"]);
  expect(linksFor(links, "alpha", "main")).toEqual([]);
  expect(linksFor(undefined, "alpha", "main")).toEqual([]);
  expect(projectOf("/home/me/repos/alpha/.git", "/home/me/repos")).toBe("alpha");
  expect(projectOf("/home/me/repos/multi/a/.git", "/home/me/repos")).toBe("multi");
  expect(projectOf("/elsewhere/alpha/.git", "/home/me/repos")).toBeNull();
  expect(projectOf(null, "/home/me/repos")).toBeNull();
});
