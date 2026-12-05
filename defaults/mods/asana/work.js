// Working on a task: its menu, starting it in a new worktree, tying it to a
// branch, and the changes to Asana that wait for the person's approval.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, home, appHome, run, theme, props, spaces, shared, setShared, readTextFile, openOverlay, closeOverlay, notify, checking } from "herdr";
import { CLAUDE } from "./agent.js";
import { agentChoice, agentChips, startAgent } from "./agent-ui.js";
import { branchFor, changeText, startChoice, statusChoices, taskPrompt, toneOf } from "./shape.js";

// Tasks tied to a branch: [{ task, board, project, branch }].
export const LINKS = "asana.links";
// Changes to Asana waiting for approval: [{ id, task, name, board, to, op, at }]. Nothing is written until one is approved in the Tasks column.
export const PENDING = "asana.pending";
// Something the column is asked to do by a menu, whose own work ends when it closes: { kind, …, at }.
export const DO = "asana.do";
const ROOT = "projects.root";

const icon = (name, size = 14) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
const tilde = (path) => (path === home() || path.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path);

// A status change is never made here: it joins the ones waiting (the column, which outlives menus and dialogs, says so in a toast).
export function queue(task, board, choice) {
  const change = { id: `${task.gid}-${Date.now()}`, task: task.gid, name: task.name, board: board.gid, to: choice.name, op: choice.op, at: Date.now() };
  // One waiting change per task: a newer one replaces it.
  setShared(PENDING, [...(shared(PENDING) ?? []).filter((c) => c.task !== task.gid), change]);
}

export function link(task, board, project, branch) {
  const all = (shared(LINKS) ?? []).filter((l) => !(l.task === task.gid && l.project === project && l.branch === branch));
  setShared(LINKS, [...all, { task: task.gid, board: board.gid, project, branch }]);
}

// Where worktrees go: settings.json's worktrees.directory, else ~/.herdr/worktrees (the Projects column's rule).
async function worktreeRoot() {
  let dir = null;
  try { dir = JSON.parse((await readTextFile(`${appHome()}/settings.json`)) ?? "{}")?.worktrees?.directory ?? null; } catch {}
  dir = typeof dir === "string" && dir.trim() ? dir.trim() : "~/.herdr/worktrees";
  return (dir === "~" ? home() : dir.startsWith("~/") ? `${home()}/${dir.slice(2)}` : dir).replace(/\/+$/, "");
}

// A worktree of a project on a branch (made if new), as the Projects column
// makes them: of the project's own repo, or of each repo in a folder of
// several. Resolves with the folder to open.
async function makeWorktree(root, project, branch) {
  const path = `${root}/${project}`, name = branch.replace(/[^A-Za-z0-9._-]+/g, "-");
  const own = (await exec("test", ["-e", `${path}/.git`])).code === 0;
  const list = own ? [""] : (await exec("sh", ["-c", 'for d in "$1"/*/; do [ -e "$d.git" ] && basename "$d"; done; true', "repos", path])).stdout.split("\n").filter(Boolean);
  if (!list.length) throw new Error(`${project} has no git repository to make a worktree of.`);
  const folder = `${await worktreeRoot()}/${project}/${name}`;
  for (const repo of list) {
    const main = repo ? `${path}/${repo}` : path, tree = repo ? `${folder}/${repo}` : folder;
    const git = (args) => exec("git", args, { cwd: main });
    const exists = (await git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0;
    const made = await git(exists ? ["worktree", "add", tree, branch] : ["worktree", "add", "-b", branch, tree, "HEAD"]);
    if (made.code !== 0) throw new Error(made.stderr.trim().split("\n").at(-1) || "git worktree add failed.");
  }
  return folder;
}

// ---- the task menu: props { menu: { task, board, here: { space, project, branch } | null, on: space id | null, linked } }

export function initMenu(view) {
  view.at = 0;
  view.handle.focus();
}

function menuItems() {
  const { task, board, here, on, linked } = props().menu;
  const choices = statusChoices(board);
  return [
    on ? { label: "Go to its space", icon: "layers", action: () => run("space.select", { id: on }) }
      : { label: "Start…", icon: "git-branch", action: () => openOverlay({ mod: "asana", kind: "dialog", width: 480, height: 420, props: { start: { task, board } } }) },
    ...(here ? [linked ? { label: `Unlink from ${here.branch}`, icon: "minus", action: () => setShared(LINKS, (shared(LINKS) ?? []).filter((l) => !(l.task === task.gid && l.project === here.project && l.branch === here.branch))) }
      : { label: `Link to ${here.branch}`, icon: "plus", action: () => link(task, board, here.project, here.branch) }] : []),
    { label: "Link to a branch…", icon: "git-branch", action: () => openOverlay({ mod: "asana", kind: "dialog", width: 480, height: 400, props: { pick: { task, board } } }) },
    ...(here ? [{ label: "Bring to Claude here", icon: "terminal", action: () => setShared(DO, { kind: "bring", task: task.gid, board: board.gid, space: here.space, at: Date.now() }) }] : []),
    ...choices.map((choice, i) => ({ label: `Status: ${choice.name}`, tone: choice.color, separated: i === 0, action: () => queue(task, board, choice) })),
    ...(task.url ? [{ label: "Open in Asana", icon: "monitor", separated: true, action: () => setShared(DO, { kind: "open", url: task.url, at: Date.now() }) }] : []),
  ];
}

export function renderMenu(view) {
  const t = theme(), list = menuItems(), overlay = props().overlay;
  const pick = (i) => { closeOverlay(overlay); list[i].action(); };
  return v_flex().id("task-menu").track_focus(view.handle)
    .on_key_down((e, cx) => {
      if (e.key === "escape") closeOverlay(overlay);
      else if (e.key === "down") view.at = (view.at + 1) % list.length;
      else if (e.key === "up") view.at = (view.at + list.length - 1) % list.length;
      else if (e.key === "enter") return pick(view.at);
      else return;
      cx.stop_propagation();
      cx.notify();
    })
    .size_full().p(5).bg(t.popover).text_color(t.foreground).text_size(12.5)
    .children(list.flatMap((item, i) => [
      ...(item.separated ? [div().h(1).my(4).mx(4).bg(t.border)] : []),
      h_flex().id(`task-menu-${i}`).h(28).px(8).gap(8).items_center().rounded(6).when(view.at === i, (el) => el.bg(t.hover))
        .hover((s) => s.bg(t.hover)).on_click(() => pick(i))
        .child(item.icon ? icon(item.icon, 13).text_color(t.muted) : div().size(7).mx(3).rounded(4).flex_none().bg(t[toneOf(item.tone)]))
        .child(div().flex_1().min_w(0).truncate().child(item.label)),
    ]));
}

// ---- the branch picker: props { pick: { task, board } }

// The checkouts that exist of a board's repos: [{ project, branch, folder }], a
// repo's own checkout first, then its worktrees. Of a folder of several repos,
// the first repo's worktrees say where the others are (one folder up).
async function checkouts(root, board) {
  const found = [];
  for (const project of board.repos) {
    const path = `${root}/${project}`;
    const own = (await exec("test", ["-e", `${path}/.git`])).code === 0;
    const sub = own ? "" : (await exec("sh", ["-c", 'for d in "$1"/*/; do [ -e "$d.git" ] && basename "$d" && break; done; true', "repos", path])).stdout.trim();
    if (!own && !sub) continue;
    const listed = await exec("git", ["--no-optional-locks", "worktree", "list", "--porcelain"], { cwd: sub ? `${path}/${sub}` : path });
    if (listed.code !== 0) continue;
    for (const block of listed.stdout.split("\n\n")) {
      const tree = block.match(/^worktree (.+)$/m)?.[1], branch = block.match(/^branch refs\/heads\/(.+)$/m)?.[1];
      if (!tree || !branch || tree.includes("/.claude/worktrees/")) continue; // not the ones Claude Code makes for its own agents
      found.push({ project, branch, folder: sub ? tree.replace(/\/[^/]+\/?$/, "") : tree });
    }
  }
  return found;
}

export function initPick(view, cx) {
  const { board } = props().pick, root = shared(ROOT);
  view.list = null;
  view.handle.focus();
  if (typeof root !== "string" || !root) { view.problem = "Choose the projects folder in the Projects column first."; return; }
  cx.spawn(async (cx) => {
    try { view.list = await checkouts(root, board); } catch (e) { view.problem = String(e?.message ?? e); }
    cx.notify();
  });
}

// The task is tied to the branch, and its space shown: the one open on that folder, else a new one there.
function pick(at) {
  const { task, board } = props().pick;
  link(task, board, at.project, at.branch);
  const open = spaces().find((s) => !s.machine && s.folder === at.folder);
  closeOverlay(props().overlay);
  if (open) run("space.select", { id: open.id });
  else run("space.new", { folder: at.folder });
}

export function renderPick(view) {
  const t = theme(), { task, board } = props().pick, overlay = props().overlay, list = view.list ?? [];
  const tied = (at) => (shared(LINKS) ?? []).some((l) => l.task === task.gid && l.project === at.project && l.branch === at.branch);
  return v_flex().id("task-pick").track_focus(view.handle)
    .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(overlay); cx.stop_propagation(); } })
    .size_full().p(18).gap(8).bg(t.popover).text_color(t.foreground).text_size(12.5)
    .child(h_flex().items_center().child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child("Link to a branch"))
      .child(div().text_size(11).text_color(t.dim).child("Esc")))
    .child(div().text_color(t.muted).child(task.name))
    .child(div().pt(4).text_size(11).text_color(t.dim).child("Checkouts and worktrees of this board's repos. Picking one ties the task to it and shows its space."))
    .child(v_flex().id("pick-list").flex_1().min_h(0).overflow_y_scrollbar()
      .children(list.map((at, i) => h_flex().id(`pick-${i}`).h(30).px(8).gap(8).items_center().rounded(6).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click(() => pick(at))
        .child(icon("git-branch", 13).text_color(tied(at) ? t.accent : t.muted))
        .child(div().flex_none().max_w(240).truncate().child(at.branch))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(tilde(at.folder)))
        .when(tied(at), (el) => el.child(div().flex_none().text_size(11).text_color(t.accent).child("linked")))))
      .when(!list.length, (el) => el.child(div().px(8).py(6).text_color(view.problem ? t.blocked : t.dim)
        .child(view.problem || (view.list ? (board.repos.length ? "No checkout of this board's repos was found." : "This board has no repo yet: tick one in Boards (the gear).") : "Looking…")))));
}

// ---- the start dialog: props { start: { task, board } }

export function initStart(view, cx) {
  const { task, board } = props().start;
  view.repo = board.repos[0] ?? null;
  view.branch = branchFor(task.name);
  view.agents = { list: [], chosen: CLAUDE };
  if (!checking()) cx.spawn(async (cx) => { view.agents = await agentChoice(); cx.notify(); });
  view.input = InputState.new({ value: view.branch, placeholder: "branch name" });
  view.input.on("change", (_e, cx) => { view.branch = view.input.value().trim(); view.problem = ""; cx.notify(); });
  view.input.on("submit", (_e, cx) => start(view, cx));
  view.input.focus();
  cx.timer.after(100, () => view.input.focus());
}

// The worktree is made and the picked agent started on the task in it; the task is
// tied to the branch, and its move to "in progress" joins the waiting changes.
function start(view, cx) {
  const { task, board } = props().start, root = shared(ROOT), branch = view.branch;
  if (!view.repo) { view.problem = "This board has no repo yet: tick one in Boards (the gear)."; return cx.notify(); }
  if (!branch || /\s|\.\.|^[-/]|[~^:?*\[\\]/.test(branch)) { view.problem = "Type a branch name git accepts."; return cx.notify(); }
  if (typeof root !== "string" || !root) { view.problem = "Choose the projects folder in the Projects column first."; return cx.notify(); }
  if (view.busy) return;
  view.busy = true;
  view.problem = "";
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const folder = await makeWorktree(root, view.repo, branch);
      link(task, board, view.repo, branch);
      const begun = startChoice(statusChoices(board));
      if (begun) queue(task, board, begun);
      view.made = true;
      cx.notify();
      await startAgent(cx, view.agents.chosen, { folder, task: taskPrompt(task, board) });
      closeOverlay(props().overlay);
    } catch (e) {
      view.problem = String(e?.message ?? e);
      view.busy = false;
      cx.notify();
    }
  });
}

export function renderStart(view) {
  const t = theme(), { task, board } = props().start, overlay = props().overlay, root = shared(ROOT);
  const begun = startChoice(statusChoices(board));
  const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).flex_none().items_center().rounded(8)
    .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
    .hover((s) => s.opacity(0.88)).on_click(action).child(text);
  return v_flex().id("task-start").track_focus(view.handle)
    .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(overlay); cx.stop_propagation(); } })
    .size_full().p(18).gap(8).bg(t.popover).text_color(t.foreground).text_size(12.5)
    .child(h_flex().items_center().child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child("Start task"))
      .child(div().text_size(11).text_color(t.dim).child("Esc")))
    .child(div().text_color(t.muted).child(task.name))
    .child(div().pt(4).text_size(11).text_color(t.dim).child(board.repos.length > 1 ? "In which repo?" : "Repo"))
    .child(v_flex().id("start-repos").flex_none().max_h(96).overflow_y_scrollbar()
      .children(board.repos.map((repo) => h_flex().id(`start-repo-${repo}`).h(26).px(8).gap(8).items_center().rounded(6).cursor_pointer()
        .text_color(view.repo === repo ? t.foreground : t.muted).hover((s) => s.bg(t.hover)).on_click((_e, cx) => { view.repo = repo; cx.notify(); })
        .child(div().size(12).flex_none().rounded(6).border_1().border_color(view.repo === repo ? t.accent : t.dim).when(view.repo === repo, (el) => el.bg(t.accent)))
        .child(div().flex_1().min_w(0).truncate().child(typeof root === "string" ? tilde(`${root}/${repo}`) : repo))))
      .when(!board.repos.length, (el) => el.child(div().px(8).text_color(t.blocked).child("This board has no repo yet: tick one in Boards (the gear)."))))
    .child(div().pt(4).text_size(11).text_color(t.dim).child("Branch (a new worktree is made for it)"))
    .child(Input.new(view.input).h(36).flex_none().px(10).rounded(9).border_1().border_color(t.accent).bg(t.background).text_size(12.8).text_color(t.foreground))
    .child(div().flex_none().text_size(11.5).text_color(view.problem ? t.blocked : t.dim)
      .child(view.problem || (view.busy ? (view.made ? `Waiting for ${view.agents.chosen.name} to come up…` : "Making the worktree…") : `${view.agents.chosen.name} starts there on the task.${begun ? ` Its move to “${begun.name}” will wait for your approval in Tasks.` : ""}`)))
    .when(view.agents.list.length > 1, (el) => el.child(agentChips(t, "start-agent", view.agents.list, view.agents.chosen, (agent, _e, cx) => { view.agents.chosen = agent; cx.notify(); })))
    .child(div().flex_1())
    .child(h_flex().gap(8).justify_end()
      .child(button("start-cancel", "Cancel", false, () => closeOverlay(overlay)))
      .child(button("start-go", view.busy ? "Starting…" : "Start", true, (_e, cx) => start(view, cx))));
}
