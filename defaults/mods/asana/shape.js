// What Asana's answers become, and which tasks a board shows. Nothing here
// talks to the app or the network, so tests load it directly.

// A custom field's kind: Asana's `resource_subtype`, else its older `type`.
const kindOf = (field) => field?.resource_subtype ?? field?.type ?? null;

// A project's custom fields from its settings: [{ gid, name, kind, options: [{ gid, name, color }] }].
export function shapeFields(settings) {
  return (settings ?? []).map((s) => s?.custom_field).filter((f) => f?.gid).map((f) => ({
    gid: f.gid, name: f.name ?? "", kind: kindOf(f),
    options: (f.enum_options ?? []).filter((o) => o?.gid && o.enabled !== false).map((o) => ({ gid: o.gid, name: o.name ?? "", color: o.color ?? null })),
  }));
}

// The fields a board's rows show, guessed by name and kind: story points are a
// number (or, on some boards, a choice whose options are the numbers), priority
// and status are choices. null where nothing looks like it; status "sections"
// means the board's columns are the status.
const POINTS = /story\s*points?|^points?$|estimat|^sp$|effort|size/i;
export function detectFields(fields) {
  const find = (kind, pattern) => fields.find((f) => f.kind === kind && pattern.test(f.name))?.gid ?? null;
  return {
    points: find("number", POINTS) ?? find("enum", POINTS),
    priority: find("enum", /priorit/i),
    status: find("enum", /^status\b|task\s*status|progress|stage|state/i) ?? "sections",
  };
}

// One task: { gid, name, url, notes, due, assignee, places: [{ project, section: { gid, name } }],
// fields: { [field gid]: { name, kind, number, option: { gid, name, color }, text } } }.
export function shapeTask(node) {
  if (!node?.gid) return null;
  const fields = {};
  for (const f of node.custom_fields ?? []) {
    if (!f?.gid) continue;
    fields[f.gid] = { name: f.name ?? "", kind: kindOf(f), number: typeof f.number_value === "number" ? f.number_value : null,
      option: f.enum_value?.gid ? { gid: f.enum_value.gid, name: f.enum_value.name ?? "", color: f.enum_value.color ?? null } : null,
      text: f.display_value ?? f.text_value ?? null };
  }
  return {
    gid: node.gid, name: node.name ?? "", url: node.permalink_url ?? null, notes: node.notes ?? "", due: node.due_on ?? null,
    assignee: node.assignee?.gid ?? null,
    places: (node.memberships ?? []).filter((m) => m?.project?.gid).map((m) => ({ project: m.project.gid, section: m.section?.gid ? { gid: m.section.gid, name: m.section.name ?? "" } : null })),
    fields,
  };
}

// Whether a task is in a board's current sprint: `sprint` is { kind: "all" },
// { kind: "section", gid } or { kind: "field", gid, option }.
export function inSprint(task, board) {
  const sprint = board.sprint ?? { kind: "all" };
  if (sprint.kind === "section") return task.places.some((p) => p.project === board.gid && p.section?.gid === sprint.gid);
  if (sprint.kind === "field") return task.fields[sprint.gid]?.option?.gid === sprint.option;
  return true;
}

// A board's tasks for one person: theirs, in the sprint unless `all`.
export function tasksFor(tasks, board, me, all = false) {
  return tasks.filter((t) => t.assignee === me && (all || inSprint(t, board)));
}

// A task's story points from its field: the number, or the number a chosen option is named ("3", "3 pts").
function pointsOf(field) {
  if (!field) return null;
  if (field.number !== null) return field.number;
  const named = parseFloat(field.option?.name ?? field.text ?? "");
  return Number.isFinite(named) ? named : null;
}

// What a row says of a task on a board: { points, priority: { name, color }, status: { name, color } }, each null when unset.
export function rowOf(task, board) {
  const fields = board.fields ?? {};
  const section = task.places.find((p) => p.project === board.gid)?.section ?? null;
  const pick = (gid) => (gid && task.fields[gid]?.option ? { name: task.fields[gid].option.name, color: task.fields[gid].option.color } : null);
  return {
    points: fields.points ? pointsOf(task.fields[fields.points]) : null,
    priority: pick(fields.priority),
    status: fields.status === "sections" || !fields.status ? (section ? { name: section.name, color: null } : null) : pick(fields.status),
  };
}

// Asana's color names as the theme's: a few hues, the rest muted.
const TONES = { red: "ansi1", "hot-pink": "ansi1", orange: "ansi3", "yellow-orange": "ansi3", yellow: "ansi3", "yellow-green": "ansi2", green: "ansi2",
  "blue-green": "ansi6", aqua: "ansi6", blue: "ansi4", indigo: "ansi4", purple: "ansi5", magenta: "ansi5", pink: "ansi5" };
export const toneOf = (color) => TONES[color] ?? "muted";

// A number of points as people write it: 3, 0.5, never 3.0.
export const pointsText = (n) => (n === null || n === undefined ? "" : String(Math.round(n * 100) / 100));

// A branch name from a task's name: lower case words joined by dashes, at most 48 characters.
export function branchFor(name) {
  const words = (name ?? "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return words.length <= 48 ? words : words.slice(0, 48).replace(/-[^-]*$/, "") || words.slice(0, 48);
}

// What a task's status can be set to on a board: [{ name, color, op }], `op` being the
// change to ask of Asana ({ kind: "field", field, option } or { kind: "section", section }).
// `board.options` is what the board had when it was set up: { sections, enums }.
export function statusChoices(board) {
  const status = board.fields?.status, known = board.options ?? { sections: [], enums: [] };
  if (!status || status === "sections") return known.sections.map((s) => ({ name: s.name, color: null, op: { kind: "section", section: s.gid } }));
  return (known.enums.find((f) => f.gid === status)?.options ?? []).map((o) => ({ name: o.name, color: o.color, op: { kind: "field", field: status, option: o.gid } }));
}

// The choice that means work has begun, for a task that is started; null when none reads like it.
export const startChoice = (choices) => choices.find((c) => /in[ -]?progress|doing|started|working|wip|in[ -]?dev/i.test(c.name)) ?? null;

// A task tied to a branch: { task, board, project, branch }. The tasks a space
// is on are the links of its project and branch.
export const linksFor = (links, project, branch) => (links ?? []).filter((l) => l.project === project && l.branch === branch);

// The project a checkout belongs to: the first folder under the projects root
// of its repository (`common`: git's common dir, the main checkout's .git, so
// a worktree anywhere belongs to its repo's project). null outside the root.
export function projectOf(common, root) {
  if (!common || !root || !common.startsWith(`${root}/`)) return null;
  return common.slice(root.length + 1).split("/")[0] || null;
}

// What is put before Claude when a task is started (or brought to it): the
// task, and that it is talked through before anything is written.
export function taskPrompt(task, board, starting = true) {
  const at = rowOf(task, board);
  const facts = [at.points !== null ? `${pointsText(at.points)} story points` : null, at.priority ? `priority ${at.priority.name}` : null, task.due ? `due ${task.due}` : null].filter(Boolean).join(", ");
  const head = starting ? `We are starting this task from the board "${board.name}", on this branch, which was just made for it.` : `This is a task from the board "${board.name}" that I want us to look at here.`;
  return `${head}\n\n${task.name}${facts ? ` (${facts})` : ""}\n${task.url ?? ""}\n\n${task.notes.trim() || "(It has no description.)"}\n\n`
    + "Don't write anything yet. Read what it touches in the codebase, then tell me how you understand it, what is unclear, and how you would approach it (the options, if there are several). Wait for me before implementing. Do not commit or push.";
}

// A waiting change, in words: "Fix login: status → In progress".
export const changeText = (change) => `${change.name}: status → ${change.to}`;
