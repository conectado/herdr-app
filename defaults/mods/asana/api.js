// Asana, with the person's own token: the first line of
// ~/.config/herdr-app/asana-token (a second line names another API address,
// for a test server). An Asana personal access token can do whatever the
// person can; the app only asks what is written here, and agents get no token.
import { appHome, readTextFile, exec } from "herdr";
import * as fs from "fs/promises";
import { shapeFields, shapeTask } from "./shape.js";

export const TOKEN_FILE = "asana-token";
const API = "https://app.asana.com/api/1.0";

// { token, api }, or null without a token.
export async function access() {
  const raw = await readTextFile(`${appHome()}/${TOKEN_FILE}`);
  const [token, api] = (raw ?? "").split("\n").map((line) => line.trim());
  return token ? { token, api: (api || API).replace(/\/+$/, "") } : null;
}

// Keeps the token, readable by the person only; a test server's address on the second line stays.
export async function saveToken(token) {
  const path = `${appHome()}/${TOKEN_FILE}`;
  const api = ((await readTextFile(path)) ?? "").split("\n")[1]?.trim();
  await fs.writeFile(path, `${token.trim()}\n${api ? `${api}\n` : ""}`);
  await exec("chmod", ["600", path]);
}

// Why Asana didn't answer, for the person: `setup` when the token is the problem.
export class AsanaError extends Error {
  constructor(message, setup = false) {
    super(message);
    this.setup = setup;
  }
}

async function call(to, path, options = {}) {
  let response;
  try {
    response = await fetch(`${to.api}${path}`, { ...options, headers: { Authorization: `Bearer ${to.token}`, Accept: "application/json", ...(options.body ? { "Content-Type": "application/json" } : {}) } });
  } catch (e) {
    throw new AsanaError(`Asana can't be reached: ${e?.message ?? e}`);
  }
  let body = null;
  try { body = await response.json(); } catch {}
  if (response.status === 401) throw new AsanaError("Asana refused the token: it is wrong, expired, or turned off by an admin.", true);
  if (response.status === 402) throw new AsanaError("Asana says this needs a paid plan (custom fields do).");
  if (response.status === 429) throw new AsanaError(`Asana is asked too often; it says to wait ${response.headers?.["retry-after"] ?? "a little"} seconds.`);
  if (!response.ok) throw new AsanaError(body?.errors?.[0]?.message ? `Asana: ${body.errors[0].message}` : `Asana answered ${response.status}.`);
  return body;
}

// Every page of a list (Asana hands out at most 100 at a time), up to 20 pages.
async function list(path, params = {}) {
  const to = await access();
  if (!to) throw new AsanaError("No token yet.", true);
  const out = [];
  let offset = null;
  for (let page = 0; page < 20; page++) {
    const query = Object.entries({ limit: "100", ...params, ...(offset ? { offset } : {}) }).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
    const body = await call(to, `${path}?${query}`);
    out.push(...(body?.data ?? []));
    offset = body?.next_page?.offset ?? null;
    if (!offset) break;
  }
  return out;
}

// Who the token is: { gid, name, workspaces: [{ gid, name }] }.
export async function me() {
  const to = await access();
  if (!to) throw new AsanaError("No token yet.", true);
  const body = await call(to, "/users/me?opt_fields=gid,name,workspaces.gid,workspaces.name");
  return { gid: body.data.gid, name: body.data.name ?? "", workspaces: (body.data.workspaces ?? []).map((w) => ({ gid: w.gid, name: w.name ?? "" })) };
}

// A workspace's projects that aren't archived: [{ gid, name }], by name.
export async function projects(workspace) {
  const all = await list("/projects", { workspace, archived: "false", opt_fields: "gid,name" });
  return all.map((p) => ({ gid: p.gid, name: p.name ?? "" })).sort((a, b) => a.name.localeCompare(b.name));
}

// A project's sections (a board's columns): [{ gid, name }], in its order.
export async function sections(project) {
  return (await list(`/projects/${project}/sections`, { opt_fields: "gid,name" })).map((s) => ({ gid: s.gid, name: s.name ?? "" }));
}

// A project's custom fields (see shapeFields).
export async function fields(project) {
  return shapeFields(await list(`/projects/${project}/custom_field_settings`, {
    opt_fields: "custom_field.gid,custom_field.name,custom_field.resource_subtype,custom_field.enum_options.gid,custom_field.enum_options.name,custom_field.enum_options.color,custom_field.enum_options.enabled" }));
}

const TASK = ["gid", "name", "permalink_url", "notes", "due_on", "assignee.gid", "memberships.project.gid", "memberships.section.gid", "memberships.section.name",
  "custom_fields.gid", "custom_fields.name", "custom_fields.resource_subtype", "custom_fields.number_value", "custom_fields.display_value",
  "custom_fields.enum_value.gid", "custom_fields.enum_value.name", "custom_fields.enum_value.color"].join(",");

// A project's tasks that aren't done (see shapeTask), everyone's: the caller keeps the person's.
export async function tasks(project) {
  return (await list("/tasks", { project, completed_since: "now", opt_fields: TASK })).map(shapeTask).filter(Boolean);
}

// The one kind of thing written to Asana: a task's status, as a field's choice
// or as the section it sits in. Only ever called for a change the person approved.
export async function applyStatus(task, op) {
  const to = await access();
  if (!to) throw new AsanaError("No token yet.", true);
  if (op.kind === "section") await call(to, `/sections/${op.section}/addTask`, { method: "POST", body: JSON.stringify({ data: { task } }) });
  else await call(to, `/tasks/${task}`, { method: "PUT", body: JSON.stringify({ data: { custom_fields: { [op.field]: op.option } } }) });
}
