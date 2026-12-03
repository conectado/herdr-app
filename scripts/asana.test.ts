import { expect, test } from "bun:test";
import { detectFields, inSprint, pointsText, rowOf, shapeFields, shapeTask, tasksFor, toneOf } from "../defaults/mods/asana/shape.js";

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
