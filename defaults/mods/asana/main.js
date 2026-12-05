// Asana tasks, read with the person's token.
//
// No props: the Tasks column, the person's tasks on the boards they follow,
// each with its story points, priority and status.
// { token: true } is the dialog that takes the token.
// { setup: true } is the dialog that chooses the boards: which to follow, the
// projects (repos) each belongs to, what its current sprint is, and which of
// its fields are the points, the priority and the status.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, hc, home, run, theme, props, shared, setShared, window, checking, layout, spaces, panes, agents, notify, openOverlay, closeOverlay } from "herdr";
import { me as readMe, projects as readProjects, sections as readSections, fields as readFields, tasks as readTasks, saveToken, applyStatus } from "./api.js";
import { changeText, detectFields, linksFor, pointsText, projectOf, rowOf, taskPrompt, tasksFor, toneOf } from "./shape.js";
import { sessionIn } from "./agent.js";
import { agentChoice } from "./agent-ui.js";
import { DO, LINKS, PENDING, initMenu, renderMenu, initStart, renderStart, initPick, renderPick } from "./work.js";

// The tasks each open space is on, for every mod: { [space id]: [{ gid, name, points, status }] }.
const SPACES = "asana.spaces";

// Who the token is and the workspace looked at: { gid, name, workspace: { gid, name }, workspaces }.
const ME = "asana.me";
// The boards followed: { [project gid]: { gid, name, repos: [project names], sprint: { kind, gid?, option?, name? }, fields: { points, priority, status } } }.
const BOARDS = "asana.boards";
// The token was saved in its dialog, for the column to ask again: { at }.
const TOKEN = "asana.token";
// Where the Projects column looks for projects.
const ROOT = "projects.root";

const icon = (name, size = 14) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
const tilde = (path) => (path === home() || path.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path);
const findNode = (node, id) => (!node ? null : node.id === id ? node : (node.children ?? []).reduce((found, child) => found ?? findNode(child, id), null));
const boards = () => shared(BOARDS) ?? {};

export default class Asana extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    const p = props() ?? {};
    if (p.token) {
      this.input = InputState.new({ value: "", placeholder: "the token" });
      this.input.set_masked(true);
      this.input.on("change", (_e, cx) => { this.problem = ""; cx.notify(); });
      this.input.on("submit", (_e, cx) => this.save(cx));
      this.input.focus();
      cx.timer.after(100, () => this.input.focus());
      return;
    }
    if (p.setup) {
      this.filter = "";
      this.search = InputState.new({ value: "", placeholder: "Find a board" });
      this.search.on("change", (_e, cx) => { this.filter = this.search.value().trim().toLowerCase(); cx.notify(); });
      this.detail = {}; // per board: { sections, fields } | { error }
      if (!checking()) this.loadSetup(cx);
      return;
    }
    if (p.menu) return initMenu(this);
    if (p.start) return initStart(this, cx);
    if (p.pick) return initPick(this, cx);
    this.tasks = {}; // per board gid
    this.all = localStorage.getItem("all") === "true";
    this.saved = shared(TOKEN)?.at;
    this.did = shared(DO)?.at; // one asked before this start is not done again
    this.checkouts = new Map(); // folder → its repository's common dir
    this.where = {}; // space id → { project, branch }
    if (checking()) return;
    this.refresh(cx);
    // Tasks move on their own; only while someone can see the list.
    cx.timer.every(300000, (cx) => {
      if (window()?.active !== false && findNode(layout(), "tasks")?.hidden !== true) this.refresh(cx);
    });
  }

  // ---- the column

  // `rendering`: asked from render, which already shows what this sets.
  refresh(cx, rendering = false) {
    if (this.loading) return;
    this.loading = true;
    this.asked = JSON.stringify(Object.keys(boards()).sort());
    if (!rendering) cx.notify();
    cx.spawn(async (cx) => {
      try {
        let who = shared(ME);
        if (!who?.gid) {
          const got = await readMe();
          who = { gid: got.gid, name: got.name, workspaces: got.workspaces, workspace: got.workspaces[0] ?? null };
          setShared(ME, who);
        }
        const tasks = {}, problems = [];
        await Promise.all(Object.values(boards()).map(async (board) => {
          try { tasks[board.gid] = await readTasks(board.gid); } catch (e) { if (e?.setup) throw e; problems.push(`${board.name}: ${e?.message ?? e}`); }
        }));
        // A board set up before its status choices were kept gets them now.
        for (const board of Object.values(boards()).filter((b) => !b.options)) {
          try {
            const [sections, fields] = await Promise.all([readSections(board.gid), readFields(board.gid).catch(() => [])]);
            this.put(board.gid, { options: { sections, enums: fields.filter((f) => f.kind === "enum") } });
          } catch {}
        }
        // A board whose fields were guessed before story points could be a choice field (and "Status (…)" a status) is guessed again, once, where the guess found nothing.
        for (const board of Object.values(boards()).filter((b) => b.options && b.fields && !b.guessed)) {
          const again = detectFields(board.options.enums);
          this.put(board.gid, { guessed: 2, fields: { ...board.fields, points: board.fields.points ?? again.points, status: board.fields.status === "sections" ? again.status : board.fields.status } });
        }
        this.tasks = tasks;
        this.problems = problems;
        this.error = null;
      } catch (e) {
        this.error = { message: String(e?.message ?? e), setup: Boolean(e?.setup) };
      }
      this.loading = false;
      cx.notify();
    });
  }

  // Which project and branch each open space is on (asked of git once per
  // folder), and so which tasks: published for the other mods.
  match(cx) {
    const all = panes(), root = shared(ROOT), local = spaces().filter((s) => !s.machine);
    const place = (s) => { const tabs = new Set((s.tabs ?? []).map((c) => c.id)); return all.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder || null; };
    const now = JSON.stringify([local.map((s) => [s.id, place(s), s.branch]), shared(LINKS) ?? null, root, Object.keys(this.tasks).length]);
    if (now === this.matched || this.matching || typeof root !== "string") return;
    this.matching = true;
    cx.spawn(async (cx) => {
      const where = {}, found = {};
      let waited = false;
      for (const space of local) {
        const folder = place(space);
        if (!folder || !space.branch) continue;
        if (!this.checkouts.has(folder)) {
          waited = true;
          let common = null;
          try {
            const r = await exec("git", ["--no-optional-locks", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder });
            if (r.code === 0) common = r.stdout.trim();
          } catch {}
          this.checkouts.set(folder, common);
        }
        const project = projectOf(this.checkouts.get(folder), root);
        if (!project) continue;
        where[space.id] = { project, branch: space.branch };
        const tasks = linksFor(shared(LINKS), project, space.branch).map((l) => {
          const board = boards()[l.board], task = (this.tasks[l.board] ?? []).find((t) => t.gid === l.task);
          return task && board ? { gid: task.gid, name: task.name, points: rowOf(task, board).points, status: rowOf(task, board).status?.name ?? null } : null;
        }).filter(Boolean);
        if (tasks.length) found[space.id] = tasks;
      }
      this.where = where;
      this.matched = now;
      this.matching = false;
      if (JSON.stringify(shared(SPACES) ?? {}) !== JSON.stringify(found)) setShared(SPACES, found);
      if (waited) cx.notify(); // with every checkout known this still runs inside render, which may not ask for another
    });
  }

  // What a menu asked for after closing: bring a task to a space's session, or open it in the browser.
  act(what, cx) {
    cx.spawn(async () => {
      if (what.kind === "open") return void exec("xdg-open", [what.url]).catch(() => {});
      if (what.kind !== "bring") return;
      const board = boards()[what.board], task = (this.tasks[what.board] ?? []).find((t) => t.gid === what.task);
      if (!board || !task) return;
      const chosen = (await agentChoice()).chosen, agent = sessionIn(what.space, chosen, agents(), panes(), spaces());
      if (!agent) return notify({ title: "No session in this space", body: `Start ${chosen.name} there first, or use Start on the task.`, level: "warning" });
      try {
        const r = await hc(["send", agent.address, taskPrompt(task, board, false)]);
        if (r.code === 0) notify({ title: `Sent to ${agent.name}`, body: task.name });
        else notify({ title: "Couldn't send it", body: r.stderr.trim() || r.stdout.trim(), level: "warning" });
      } catch (e) {
        notify({ title: "Couldn't send it", body: String(e?.message ?? e), level: "warning" });
      }
    });
  }

  // The person's yes to a waiting change: only now is Asana written to.
  approve(change, cx) {
    if (this.applying) return;
    this.applying = change.id;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await applyStatus(change.task, change.op);
        setShared(PENDING, (shared(PENDING) ?? []).filter((c) => c.id !== change.id));
        notify({ title: "Asana updated", body: changeText(change) });
        this.failed = null;
      } catch (e) {
        this.failed = { id: change.id, message: String(e?.message ?? e) };
      }
      this.applying = null;
      cx.notify();
      this.refresh(cx);
    });
  }

  openMenu(task, board) {
    const active = spaces().find((s) => s.active && !s.machine), here = active && this.where[active.id] ? { space: active.id, ...this.where[active.id] } : null;
    const on = Object.entries(this.where).find(([, at]) => linksFor(shared(LINKS), at.project, at.branch).some((l) => l.task === task.gid))?.[0] ?? null;
    const linked = Boolean(here) && linksFor(shared(LINKS), here.project, here.branch).some((l) => l.task === task.gid);
    openOverlay({ mod: "asana", kind: "popup", width: 250, props: { menu: { task, board, here, on, linked } } });
  }

  row(task, board, t) {
    const at = rowOf(task, board);
    const chip = (text, color) => div().flex_none().px(5).h(17).flex().items_center().rounded(5).border_1().border_color(color).text_size(10.5).text_color(color).child(text);
    const tied = (shared(LINKS) ?? []).find((l) => l.task === task.gid);
    const on = Object.entries(this.where).find(([, w]) => tied && w.project === tied.project && w.branch === tied.branch)?.[0] ?? null;
    return v_flex().id(`task-${board.gid}-${task.gid}`).min_h(42).flex_none().px(10).py(5).gap(3).justify_center().rounded(7).text_color(t.foreground)
      .hover((s) => s.bg(t.hover)).tooltip(on ? `${task.name} (click: go to its space)` : `${task.name} (click: start it in a new worktree)`)
      // A click goes to the space on its branch, or starts it; the rest is in its menu.
      .on_click(() => (on ? run("space.select", { id: on }) : openOverlay({ mod: "asana", kind: "dialog", width: 480, height: 420, props: { start: { task, board } } })))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openMenu(task, board); })
      .when(Boolean(tied), (el) => el.child(h_flex().gap(5).items_center().text_size(10.5).text_color(on ? t.accent : t.dim)
        .child(icon("git-branch", 11)).child(div().min_w(0).truncate().child(`${tied.project} · ${tied.branch}`))))
      .child(h_flex().gap(7).items_center()
        .child(div().flex_1().min_w(0).truncate().child(task.name))
        .when(at.points !== null, (el) => el.child(div().flex_none().min_w(20).h(18).px(5).flex().items_center().justify_center().rounded(9).bg(t.raised).text_size(11).font_medium()
          .tooltip("Story points").child(pointsText(at.points)))))
      .child(h_flex().gap(6).items_center().text_size(11).text_color(t.dim)
        .when(Boolean(at.priority), (el) => el.child(chip(at.priority.name, t[toneOf(at.priority.color)])))
        .when(Boolean(at.status), (el) => el.child(div().min_w(0).truncate().text_color(at.status.color ? t[toneOf(at.status.color)] : t.muted).child(at.status.name)))
        .when(!at.priority && !at.status, (el) => el.child(div().child("No priority or status set")))
        .child(div().flex_1())
        .when(Boolean(task.due), (el) => el.child(div().flex_none().child(task.due))));
  }

  column(cx) {
    const t = theme(), followed = Object.values(boards()).sort((a, b) => a.name.localeCompare(b.name)), who = shared(ME);
    const saved = shared(TOKEN)?.at, now = JSON.stringify(Object.keys(boards()).sort());
    if (!checking() && ((saved && saved !== this.saved) || (now !== this.asked && !this.error?.setup))) { this.saved = saved; this.refresh(cx, true); }
    const asked = shared(DO);
    if (!checking() && asked?.at && asked.at !== this.did) { this.did = asked.at; this.act(asked, cx); }
    if (!checking() && !this.loading && !this.error) this.match(cx);
    const waiting = shared(PENDING) ?? [];
    // A toast for each change that starts waiting, said once.
    const fresh = waiting.filter((c) => !(this.told ??= new Set(waiting.filter((c) => c.at < (this.since ??= Date.now())).map((c) => c.id))).has(c.id));
    if (!checking() && fresh.length) {
      for (const c of fresh) this.told.add(c.id);
      cx.spawn(async () => { for (const c of fresh) notify({ title: "Asana change waiting for your approval", body: changeText(c), action: { name: "layout.show", args: { id: "tasks" } } }); });
    }
    const button = (id, name, label, action, on = false) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(label).on_click(action)
      .child(name === "spinner" ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900) : icon(name, 13));
    const head = h_flex().h(46).flex_none().pl(14).pr(8).gap(2).items_center()
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(12.5).font_medium().text_color(t.foreground).child("Tasks"))
        .child(div().text_size(11).text_color(t.dim).truncate().child(this.all ? "All of mine" : "Current sprint")))
      .child(button("tasks-all", "layers", this.all ? "Showing all your tasks: show the current sprint only" : "Showing the current sprint: show all your tasks", (_e, cx) => {
        this.all = !this.all;
        localStorage.setItem("all", String(this.all));
        cx.notify();
      }, this.all))
      .child(button("tasks-boards", "settings", "Boards: which to follow, their repos, sprint and fields", () => this.openSetup()))
      .child(button("tasks-refresh", this.loading ? "spinner" : "clock", "Ask Asana again", (_e, cx) => this.refresh(cx)))
      .child(button("tasks-hide", "x", "Hide tasks", () => run("layout.hide", { id: "tasks" })));
    const note = (text) => div().flex_none().px(14).py(4).text_size(12).text_color(t.dim).child(text);
    const action = (id, text, act) => h_flex().id(id).mx(12).mt(4).h(30).flex_none().px(12).justify_center().items_center().rounded(8).bg(t.solid).text_color(t.solid_foreground)
      .text_size(12.5).font_medium().cursor_pointer().hover((s) => s.opacity(0.88)).on_click(act).child(text);
    let body;
    if (this.error?.setup) {
      body = v_flex().gap(4)
        .child(div().px(14).py(4).text_size(12).text_color(this.error.message === "No token yet." ? t.muted : t.blocked).child(this.error.message))
        .child(note("Herdr reads your tasks with an Asana personal access token: Asana › Settings › Apps › Developer apps › Personal access tokens. It can do whatever you can in Asana; Herdr only reads your boards and tasks."))
        .child(action("tasks-add-token", "Add token", () => openOverlay({ mod: "asana", kind: "dialog", width: 460, height: 250, props: { token: true } })));
    } else if (this.error) {
      body = div().px(14).py(6).text_size(12).text_color(t.blocked).child(this.error.message);
    } else if (!followed.length) {
      body = v_flex().gap(4)
        .child(note(this.loading ? "Asking Asana…" : `${who?.name ? `Signed in as ${who.name}. ` : ""}Choose the boards to follow.`))
        .when(!this.loading, (el) => el.child(action("tasks-choose", "Choose boards", () => this.openSetup())));
    } else {
      body = v_flex().id("tasks-list").flex_1().min_h(0).px(6).pb(8).gap(1).overflow_y_scrollbar()
        .children((this.problems ?? []).map((text) => div().flex_none().px(10).pt(6).text_size(11.5).text_color(t.blocked).child(text)))
        // Nothing is written to Asana until its change is approved here.
        .when(waiting.length > 0, (el) => el.child(div().flex_none().px(10).pt(10).pb(4).text_size(11).text_color(t.ansi3).child("Waiting for your approval"))
          .children(waiting.map((change) => v_flex().id(`change-${change.id}`).flex_none().mx(4).mb(4).px(8).py(7).gap(6).rounded(8).bg(t.background).border_1().border_color(t.border)
            .child(div().text_size(12).child(changeText(change)))
            .when(this.failed?.id === change.id, (row) => row.child(div().text_size(11.5).text_color(t.blocked).child(this.failed.message)))
            .child(h_flex().gap(6)
              .child(h_flex().id(`approve-${change.id}`).h(24).px(9).flex_none().items_center().rounded(6).bg(t.solid).text_color(t.solid_foreground).text_size(11.5).font_medium().cursor_pointer()
                .hover((s) => s.opacity(0.88)).on_click((_e, cx) => this.approve(change, cx)).child(this.applying === change.id ? "Updating…" : "Approve change"))
              .child(h_flex().id(`discard-${change.id}`).h(24).px(9).flex_none().items_center().rounded(6).border_1().border_color(t.border).text_color(t.muted).text_size(11.5).cursor_pointer()
                .hover((s) => s.text_color(t.foreground)).on_click(() => setShared(PENDING, (shared(PENDING) ?? []).filter((c) => c.id !== change.id))).child("Discard"))))))
        .children(followed.flatMap((board) => {
          const mine = tasksFor(this.tasks[board.gid] ?? [], board, who?.gid, this.all);
          const points = mine.reduce((sum, task) => sum + (rowOf(task, board).points ?? 0), 0);
          return [
            h_flex().flex_none().px(10).pt(10).pb(4).gap(6).text_size(11).text_color(t.dim)
              .child(div().flex_1().min_w(0).truncate().child(`${board.name}${!this.all && board.sprint?.name ? ` · ${board.sprint.name}` : ""}`))
              .when(mine.length > 0, (el) => el.child(div().flex_none().child(`${mine.length} ${mine.length === 1 ? "task" : "tasks"}${points ? ` · ${pointsText(points)} pts` : ""}`))),
            ...mine.map((task) => this.row(task, board, t)),
            ...(mine.length ? [] : [div().flex_none().px(10).py(4).text_size(12).text_color(t.dim)
              .child(this.loading && !this.tasks[board.gid] ? "Asking Asana…" : this.all ? "Nothing assigned to you here." : "Nothing of yours in the current sprint.")]),
          ];
        }));
    }
    return v_flex().id("tasks").size_full().min_w(0).bg(t.chrome).text_size(12.5).child(head).child(body);
  }

  openSetup() {
    openOverlay({ mod: "asana", kind: "dialog", width: 760, height: 560, props: { setup: true } });
  }

  // ---- the token dialog

  save(cx) {
    const token = this.input.value().trim();
    if (!token) { this.problem = "Paste the token first."; cx.notify(); return; }
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        await saveToken(token);
        setShared(ME, null); // whoever this token is, asked again
        setShared(TOKEN, { at: Date.now() });
        closeOverlay(props().overlay);
      } catch (e) {
        this.problem = `Couldn't save it: ${e?.message ?? e}`;
        this.busy = false;
        cx.notify();
      }
    });
  }

  tokenDialog() {
    const t = theme(), overlay = props().overlay;
    const button = (id, text, primary, action) => dialogButton(t, id, text, primary, action);
    return v_flex().id("asana-token").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(overlay); cx.stop_propagation(); } })
      .size_full().p(18).gap(8).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child("Asana token"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_size(11.5).text_color(t.dim).child("A personal access token: Asana › Settings › Apps › Developer apps › Personal access tokens › Create new token. Asana has no read-only or per-board tokens: it can do whatever you can. It is kept in a file only you can read, and agents are never given it."))
      .child(Input.new(this.input).h(36).flex_none().px(10).rounded(9).border_1().border_color(t.accent).bg(t.background).text_size(12.8).text_color(t.foreground))
      .child(div().flex_1())
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.blocked).child(this.problem || ""))
        .child(button("token-cancel", "Cancel", false, () => closeOverlay(overlay)))
        .child(button("token-save", this.busy ? "Saving…" : "Save", true, (_e, cx) => this.save(cx))));
  }

  // ---- the boards dialog

  loadSetup(cx) {
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const got = await readMe(), had = shared(ME);
        const workspace = got.workspaces.find((w) => w.gid === had?.workspace?.gid) ?? got.workspaces[0] ?? null;
        setShared(ME, { gid: got.gid, name: got.name, workspaces: got.workspaces, workspace });
        const root = shared(ROOT);
        const [list, repos] = await Promise.all([
          workspace ? readProjects(workspace.gid) : [],
          typeof root === "string" && root ? exec("sh", ["-c", 'for d in "$1"/*/; do [ -d "$d" ] && basename "$d"; done', "repos", root]).then((r) => r.stdout.split("\n").filter(Boolean), () => []) : [],
        ]);
        this.projects = list;
        this.repos = repos;
        this.error = null;
        this.chosen = this.chosen ?? Object.keys(boards())[0] ?? null;
        if (this.chosen) this.loadBoard(this.chosen, cx);
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.loading = false;
      cx.notify();
    });
  }

  // A board's sections and fields, read once when it is first looked at.
  loadBoard(gid, cx) {
    if (this.detail[gid]) return;
    this.detail[gid] = { loading: true };
    cx.spawn(async (cx) => {
      try {
        const [sections, fields] = await Promise.all([readSections(gid), readFields(gid).catch(() => [])]);
        this.detail[gid] = { sections, fields };
        // A followed board keeps what it can be set to (its sections and choice fields), and gets the guess of its fields when none is chosen yet.
        const board = boards()[gid], options = { sections, enums: fields.filter((f) => f.kind === "enum") };
        if (board) this.put(gid, { options, ...(board.fields ? {} : { fields: detectFields(fields) }) });
      } catch (e) {
        this.detail[gid] = { error: String(e?.message ?? e) };
      }
      cx.notify();
    });
  }

  put(gid, change) {
    const all = boards();
    if (!all[gid]) return;
    setShared(BOARDS, { ...all, [gid]: { ...all[gid], ...change } });
  }

  follow(project, cx) {
    const all = boards();
    if (all[project.gid]) {
      const { [project.gid]: _gone, ...rest } = all;
      setShared(BOARDS, rest);
    } else {
      const info = this.detail[project.gid], known = info?.fields;
      setShared(BOARDS, { ...all, [project.gid]: { gid: project.gid, name: project.name, repos: [], sprint: { kind: "all" }, ...(known ? { fields: detectFields(known), options: { sections: info.sections, enums: known.filter((f) => f.kind === "enum") } } : {}) } });
    }
    this.chosen = project.gid;
    this.loadBoard(project.gid, cx);
    cx.notify();
  }

  setupDialog(cx) {
    const t = theme(), overlay = props().overlay, all = boards(), who = shared(ME);
    const mark = (on, round = false) => div().size(12).flex_none().rounded(round ? 6 : 3).border_1().border_color(on ? t.accent : t.dim).when(on, (el) => el.bg(t.accent));
    const line = (id, on, text, action, round = false, hint = null) => h_flex().id(id).min_h(26).px(8).gap(8).items_center().rounded(6).cursor_pointer()
      .text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover)).on_click(action)
      .child(mark(on, round)).child(div().flex_1().min_w(0).truncate().child(text)).when(Boolean(hint), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(hint)));
    const title = (text) => div().flex_none().pt(8).pb(2).px(8).text_size(11).text_color(t.dim).child(text);
    const shown = (this.projects ?? []).filter((p) => !this.filter || p.name.toLowerCase().includes(this.filter));
    const left = v_flex().w(280).flex_none().min_h(0).gap(6)
      .child(Input.new(this.search).h(32).flex_none().px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5).text_color(t.foreground))
      .child(v_flex().id("setup-boards").flex_1().min_h(0).overflow_y_scrollbar()
        .children(shown.map((p) => h_flex().id(`board-${p.gid}`).min_h(28).pr(6).rounded(6).items_center().when(this.chosen === p.gid, (el) => el.bg(t.selected))
          .child(div().id(`follow-${p.gid}`).w(28).h(28).flex_none().flex().items_center().justify_center().cursor_pointer().tooltip(all[p.gid] ? "Stop following" : "Follow this board")
            .on_click((_e, cx) => { cx.stop_propagation(); this.follow(p, cx); }).child(mark(Boolean(all[p.gid]))))
          .child(div().id(`pick-${p.gid}`).flex_1().min_w(0).truncate().cursor_pointer().text_color(all[p.gid] ? t.foreground : t.muted)
            .on_click((_e, cx) => { this.chosen = p.gid; this.loadBoard(p.gid, cx); cx.notify(); }).child(p.name))))
        .when(!shown.length, (el) => el.child(div().px(8).py(6).text_size(12).text_color(t.dim).child(this.loading ? "Asking Asana…" : "No boards match."))));

    const board = this.chosen ? all[this.chosen] : null, info = this.chosen ? this.detail[this.chosen] : null;
    const name = (this.projects ?? []).find((p) => p.gid === this.chosen)?.name ?? board?.name ?? "";
    let right;
    if (!this.chosen) right = div().p(10).text_size(12).text_color(t.dim).child("Tick the boards to follow, then pick one to say which repos it belongs to and what its current sprint is.");
    else if (!board) right = v_flex().p(10).gap(8).child(div().font_medium().child(name)).child(div().text_size(12).text_color(t.dim).child("Not followed. Tick it on the left to see its tasks."));
    else if (!info || info.loading) right = div().p(10).text_size(12).text_color(t.dim).child("Reading the board…");
    else if (info.error) right = div().p(10).text_size(12).text_color(t.blocked).child(info.error);
    else {
      const sprint = board.sprint ?? { kind: "all" }, fields = board.fields ?? detectFields(info.fields);
      const enums = info.fields.filter((f) => f.kind === "enum"), numbers = info.fields.filter((f) => f.kind === "number");
      // A field setting cycles through what it could be.
      const cycle = (key, label, options) => {
        const at = Math.max(0, options.findIndex((o) => o.value === fields[key]));
        return line(`field-${key}`, fields[key] !== null, `${label}: ${options[at].label}`, () => this.put(board.gid, { fields: { ...fields, [key]: options[(at + 1) % options.length].value } }), false, options.length > 1 ? "click to change" : null);
      };
      right = v_flex().id("setup-board").flex_1().min_h(0).overflow_y_scrollbar().pr(4)
        .child(div().px(8).font_medium().child(name))
        .child(title("Repos this board belongs to"))
        .children((this.repos ?? []).map((repo) => line(`repo-${repo}`, board.repos.includes(repo), repo, () =>
          this.put(board.gid, { repos: board.repos.includes(repo) ? board.repos.filter((r) => r !== repo) : [...board.repos, repo] }))))
        .when(!(this.repos ?? []).length, (el) => el.child(div().px(8).text_size(12).text_color(t.dim).child(typeof shared(ROOT) === "string" ? `No projects in ${tilde(shared(ROOT))}.` : "Choose the projects folder in the Projects column first.")))
        .child(title("Current sprint"))
        .child(line("sprint-all", sprint.kind === "all", "Everything on the board", () => this.put(board.gid, { sprint: { kind: "all" } }), true))
        .children(info.sections.map((s) => line(`sprint-s-${s.gid}`, sprint.kind === "section" && sprint.gid === s.gid, `Section: ${s.name}`,
          () => this.put(board.gid, { sprint: { kind: "section", gid: s.gid, name: s.name } }), true)))
        .children(enums.flatMap((f) => f.options.map((o) => line(`sprint-f-${f.gid}-${o.gid}`, sprint.kind === "field" && sprint.gid === f.gid && sprint.option === o.gid, `${f.name}: ${o.name}`,
          () => this.put(board.gid, { sprint: { kind: "field", gid: f.gid, option: o.gid, name: o.name } }), true))))
        .child(title("What the rows show"))
        .child(cycle("points", "Story points", [...[...numbers, ...enums].map((f) => ({ value: f.gid, label: f.name })), { value: null, label: "none" }]))
        .child(cycle("priority", "Priority", [...enums.map((f) => ({ value: f.gid, label: f.name })), { value: null, label: "none" }]))
        .child(cycle("status", "Status", [...enums.map((f) => ({ value: f.gid, label: f.name })), { value: "sections", label: "the board's sections" }]));
    }
    const several = (who?.workspaces?.length ?? 0) > 1;
    return v_flex().id("asana-setup").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(overlay); cx.stop_propagation(); } })
      .size_full().p(18).gap(10).bg(t.popover).text_color(t.foreground).text_size(12.5)
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child("Asana boards"))
        .when(Boolean(who?.name), (el) => el.child(div().id("setup-workspace").flex_none().text_size(11.5).text_color(t.muted).when(several, (d) => d.cursor_pointer().tooltip("Another workspace")
          .on_click((_e, cx) => {
            const at = who.workspaces.findIndex((w) => w.gid === who.workspace?.gid);
            setShared(ME, { ...who, workspace: who.workspaces[(at + 1) % who.workspaces.length] });
            this.projects = null;
            this.chosen = null;
            this.loadSetup(cx);
          })).child(`${who.name}${who.workspace ? ` · ${who.workspace.name}` : ""}`)))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .when(Boolean(this.error), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.error)))
      .child(h_flex().flex_1().min_h(0).gap(12).items_start().child(left.h_full()).child(v_flex().flex_1().min_w(0).h_full().child(right)))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.dim).child("Changes are kept as you make them."))
        .child(dialogButton(t, "setup-done", "Done", true, () => closeOverlay(overlay))));
  }

  render(cx) {
    const p = props() ?? {};
    if (p.token) return this.tokenDialog();
    if (p.setup) return this.setupDialog(cx);
    if (p.menu) return renderMenu(this);
    if (p.start) return renderStart(this);
    if (p.pick) return renderPick(this);
    return this.column(cx);
  }
}

const dialogButton = (t, id, text, primary, action) => h_flex().id(id).h(32).px(14).flex_none().items_center().rounded(8)
  .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
  .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
  .hover((s) => s.opacity(0.88)).on_click(action).child(text);
