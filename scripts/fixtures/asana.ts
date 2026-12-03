// A stand-in for Asana's API, for trying the asana mod in the sandbox:
//
//   bun scripts/fixtures/asana.ts [port]      (default 8792)
//
// Point the mod at it with a second line in the sandbox home's asana-token
// (the first empty), then add `test-token` in the column's Add token dialog:
//   printf '\nhttp://127.0.0.1:8792\n' > "$HERDR_APP_HOME/asana-token"
//
// The person is Gabi (gid ME) in one workspace. Boards: "Client apps" (B1: a
// Status field, Story Points, Priority, a Sprint field, sections Backlog /
// Sprint 42 / Done) and "Infra" (B2: no custom fields, sections as status).
// A token other than `test-token` is refused, as a wrong one is.

const port = Number(process.argv[2] ?? 8792);

const option = (gid: string, name: string, color: string) => ({ gid, name, color, enabled: true });
const status = [option("S1", "To do", "cool-gray"), option("S2", "In progress", "yellow"), option("S3", "In review", "purple"), option("S4", "Done", "green")];
const priority = [option("P1", "High", "red"), option("P2", "Medium", "orange"), option("P3", "Low", "blue")];
const sprint = [option("X1", "Sprint 41", "none"), option("X2", "Sprint 42", "none")];
const fields = [
  { custom_field: { gid: "F1", name: "Story Points", resource_subtype: "number" } },
  { custom_field: { gid: "F2", name: "Priority", resource_subtype: "enum", enum_options: priority } },
  { custom_field: { gid: "F3", name: "Status", resource_subtype: "enum", enum_options: status } },
  { custom_field: { gid: "F4", name: "Sprint", resource_subtype: "enum", enum_options: sprint } },
];
const sections: Record<string, { gid: string; name: string }[]> = {
  B1: [{ gid: "SEC1", name: "Backlog" }, { gid: "SEC2", name: "Sprint 42" }, { gid: "SEC3", name: "Done" }],
  B2: [{ gid: "SEC7", name: "To do" }, { gid: "SEC8", name: "Doing" }],
};
const task = (gid: string, name: string, project: string, section: number, assignee: string, values: { points?: number; priority?: number; status?: number; sprint?: number } = {}) => ({
  gid, name, permalink_url: `https://app.asana.com/1/9/project/${project}/task/${gid}`, notes: `Notes of ${name}.`, due_on: gid === "T1" ? "2026-12-10" : null, assignee: { gid: assignee },
  memberships: [{ project: { gid: project }, section: sections[project][section] }],
  custom_fields: project !== "B1" ? [] : [
    { gid: "F1", name: "Story Points", resource_subtype: "number", number_value: values.points ?? null },
    { gid: "F2", name: "Priority", resource_subtype: "enum", enum_value: values.priority === undefined ? null : priority[values.priority] },
    { gid: "F3", name: "Status", resource_subtype: "enum", enum_value: values.status === undefined ? null : status[values.status] },
    { gid: "F4", name: "Sprint", resource_subtype: "enum", enum_value: values.sprint === undefined ? null : sprint[values.sprint] },
  ],
});
const tasks = [
  task("T1", "Fix the login timeout on slow networks", "B1", 1, "ME", { points: 5, priority: 0, status: 1, sprint: 1 }),
  task("T2", "Audit log for token-gated connections", "B1", 1, "ME", { points: 3, priority: 1, status: 0, sprint: 1 }),
  task("T3", "Someone else's task", "B1", 1, "ANA", { points: 8, priority: 0, status: 1, sprint: 1 }),
  task("T4", "Rework enrollment copy", "B1", 0, "ME", { points: 0.5, priority: 2, sprint: 0 }),
  task("T5", "Rotate the cache signing key", "B2", 1, "ME"),
];

Bun.serve({
  port,
  hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url), path = url.pathname;
    if (request.headers.get("authorization") !== "Bearer test-token") return Response.json({ errors: [{ message: "Not Authorized" }] }, { status: 401 });
    const data = (value: unknown) => Response.json({ data: value, next_page: null });
    if (path === "/users/me") return data({ gid: "ME", name: "Gabi", workspaces: [{ gid: "W1", name: "Acme" }] });
    if (path === "/projects") return data([{ gid: "B1", name: "Client apps" }, { gid: "B2", name: "Infra" }, { gid: "B3", name: "Marketing site" }]);
    const project = /^\/projects\/(\w+)\/(sections|custom_field_settings)$/.exec(path);
    if (project?.[2] === "sections") return data(sections[project[1]] ?? []);
    if (project?.[2] === "custom_field_settings") return data(project[1] === "B1" ? fields : []);
    // The two writes: a status field's choice, and a move to a section. Both change what the next read says.
    const put = request.method === "PUT" && /^\/tasks\/(\w+)$/.exec(path), move = request.method === "POST" && /^\/sections\/(\w+)\/addTask$/.exec(path);
    if (put) {
      const body = (await request.json()) as { data: { custom_fields: Record<string, string> } }, found = tasks.find((t) => t.gid === put[1]);
      for (const [field, value] of Object.entries(body.data.custom_fields)) {
        const at = found?.custom_fields.find((f) => f.gid === field) as any;
        if (at) at.enum_value = [...status, ...priority, ...sprint].find((o) => o.gid === value) ?? null;
      }
      console.log(`PUT ${path} ${JSON.stringify(body.data)}`);
      return data(found ?? {});
    }
    if (move) {
      const body = (await request.json()) as { data: { task: string } }, found = tasks.find((t) => t.gid === body.data.task);
      const section = Object.values(sections).flat().find((s) => s.gid === move[1]);
      if (found && section) found.memberships[0].section = section;
      console.log(`POST ${path} ${JSON.stringify(body.data)}`);
      return data({});
    }
    if (path === "/tasks") return data(tasks.filter((t) => t.memberships[0].project.gid === url.searchParams.get("project")));
    return Response.json({ errors: [{ message: "Not Found" }] }, { status: 404 });
  },
});
console.log(`fixture Asana on http://127.0.0.1:${port}`);
