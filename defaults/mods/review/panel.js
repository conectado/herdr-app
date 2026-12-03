// The pull request the shown space is on, beside its panes: its state, its
// checks and its review threads, each a fold. On the person's own pull, Fix
// sends a failing check or an unresolved thread to the space's agent.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { spaces, panes, agents, layout, hc, exec, run, theme, shared, setShared, window, notify, knownAgents, checking, settings } from "herdr";
import { pull as readPull, jobLog } from "./github.js";
import { commitsOf, fixPrompt, TRAILER } from "./shape.js";

const SPACES = "review.spaces", CHOICE = "review.choice", ALIVE = "review.alive";

const icon = (name, size = 14) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
const findNode = (node, id) => (!node ? null : node.id === id ? node : (node.children ?? []).reduce((found, child) => found ?? findNode(child, id), null));

function ago(at) {
  const s = (Date.now() - Date.parse(at)) / 1000;
  if (!Number.isFinite(s)) return "";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

// The panel shows when its column does and it is the stack's shown child.
function showing() {
  const root = layout(), panel = findNode(root, "panel"), body = findNode(root, "panel-body");
  return Boolean(panel) && !panel.hidden && body?.active === "review";
}

export function initPanel(view, cx) {
  view.detail = null;
  view.logs = {};
  view.argv = ["claude"];
  if (checking()) return;
  knownAgents().then((list) => { view.argv = list.find((a) => a.key === "claude")?.run ?? ["claude"]; }, () => {});
  // Checks and reviews move on their own; asked again only while someone can see them.
  cx.timer.every(60000, (cx) => {
    if (view.detailKey && showing() && window()?.active !== false) load(view, view.wanted, cx, true);
  });
}

function folds() {
  try { return JSON.parse(localStorage.getItem("folds") ?? "{}") ?? {}; } catch { return {}; }
}

// The threads put before the agent: { [thread fold id]: { mode: "discuss" | "fix", at } }.
function sentItems() {
  try { return JSON.parse(localStorage.getItem("sent") ?? "{}") ?? {}; } catch { return {}; }
}

function toggle(id, open, cx) {
  localStorage.setItem("folds", JSON.stringify({ ...folds(), [id]: !open }));
  cx.notify();
}

// `quiet`: a timed look, which keeps what shows until the answer is in.
function load(view, on, cx, quiet = false, rendering = false) {
  if (view.detailLoading) return;
  view.detailLoading = true;
  view.wanted = on;
  if (view.detailKey !== on.key) view.detail = null;
  view.detailKey = on.key;
  if (!rendering) cx.notify();
  cx.spawn(async (cx) => {
    try {
      const detail = await readPull(on.repo, on.number);
      // The local commits that name a thread (see TRAILER): a thread answered here, pushed or not.
      let commits = view.commits ?? {};
      try {
        const log = await exec("git", ["--no-optional-locks", "log", "-n", "300", `--format=%h%x09%(trailers:key=${TRAILER},valueonly,separator=%x20)`], { cwd: on.folder });
        if (log.code === 0) commits = commitsOf(log.stdout);
      } catch {}
      if (view.detailKey === on.key) view.commits = commits;
      if (view.detailKey === on.key) { view.detail = detail; view.detailError = null; }
    } catch (e) {
      if (view.detailKey === on.key && !(quiet && view.detail)) view.detailError = String(e?.message ?? e);
    }
    view.detailLoading = false;
    cx.notify();
  });
}

// A failed job's log, read once per job: view.logs[job] is { loading } | { text } | { error }.
function readLog(view, check, cx) {
  const had = view.logs[check.job];
  if (had) return had.promise ?? Promise.resolve(had);
  const entry = view.logs[check.job] = { loading: true };
  entry.promise = jobLog(view.detail.repo, check.job).then((text) => ({ text }), (e) => ({ error: String(e?.message ?? e) })).then((got) => {
    view.logs[check.job] = got;
    cx.notify();
    return got;
  });
  cx.notify();
  return entry.promise;
}

// To the space's Claude Code session, else its first agent; with none, a new
// session starts on it. A failed job goes with the end of its log.
function fix(view, space, item, mode, cx) {
  const pull = view.detail, what = item.thread ? `the thread on ${item.thread.path.split("/").at(-1)}` : item.check.name;
  cx.spawn(async (cx) => {
    const log = item.check?.job ? (await readLog(view, item.check, cx)).text : null;
    const text = fixPrompt(pull, { ...item, log }, mode);
    if (item.thread) localStorage.setItem("sent", JSON.stringify({ ...sentItems(), [`thread-${item.thread.id}`]: { mode, at: Date.now() } }));
    const here = agents().filter((a) => a.space === space.id);
    const agent = here.find((a) => a.program?.key === "claude") ?? here[0];
    if (!agent) {
      run("tab.new", { space: space.id, argv: view.argv, task: text });
      return notify({ title: mode === "discuss" ? "Started a session on it" : "Started a session to fix it", body: what });
    }
    try {
      const r = await hc(["send", agent.address, text]);
      if (r.code === 0) notify({ title: `Sent to ${agent.program?.name ?? "the agent"}`, body: what });
      else notify({ title: "Couldn't send it", body: r.stderr.trim() || r.stdout.trim(), level: "warning" });
    } catch (e) {
      notify({ title: "Couldn't send it", body: String(e?.message ?? e), level: "warning" });
    }
  });
}

const STATE = { success: "ansi2", failure: "ansi1", pending: "ansi3" };

export function renderPanel(view, cx) {
  const t = theme(), open = folds(), sent = sentItems();
  const space = spaces().find((s) => s.active), on = space ? (shared(SPACES) ?? {})[space.id] : null;
  const note = (text) => div().px(14).py(4).text_size(12).text_color(t.dim).child(text);
  const button = (id, name, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted)
    .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(label).on_click(action).child(name === "spinner" ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900) : icon(name, 13));
  const frame = (...children) => v_flex().id("review-panel").size_full().min_w(0).text_size(12.5).text_color(t.foreground).children(children.filter(Boolean));
  const head = (right) => h_flex().h(32).flex_none().pl(14).pr(8).gap(4).items_center()
    .child(div().flex_1().min_w(0).truncate().font_medium().child("Review")).when(Boolean(right), (el) => el.child(right));

  if (!on) {
    // The lists are the Projects column's: without them no space is matched to a pull.
    const lists = Date.now() - (shared(ALIVE) ?? 0) < 400000;
    return frame(head(),
      note(space ? "This space's branch has no open pull request of yours or for your review." : "No space is shown."),
      lists ? null : h_flex().id("review-show-projects").mx(14).mt(6).h(28).px(10).flex_none().items_center().justify_center().rounded(7).bg(t.raised).text_color(t.foreground).cursor_pointer()
        .hover((s) => s.opacity(0.88)).on_click(() => run("layout.show", { id: "projects" })).child("Load pull requests (opens Projects)"),
    );
  }

  if (!on.key) {
    return frame(head(), note("This branch is the head of several pull requests. Which one is this space on?"),
      v_flex().px(8).gap(1).children((on.pending ?? []).map((p) => v_flex().id(`review-pick-${p.key}`).px(8).py(6).rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => setShared(CHOICE, { ...(shared(CHOICE) ?? {}), [on.folder]: p.key }))
        .child(div().truncate().child(p.title)).child(div().text_size(11).text_color(t.dim).child(`${p.repo}#${p.number}`)))));
  }

  if (!checking() && on.key !== view.detailKey) load(view, on, cx, false, true);
  const pr = view.detail;
  const several = (on.others ?? 0) > 0;
  const tools = h_flex().gap(2)
    .when(several, (el) => el.child(button("review-change", "layers", "Choose another pull request for this branch", () => {
      setShared(CHOICE, { ...(shared(CHOICE) ?? {}), [on.folder]: "" });
    })))
    .child(button("review-refresh", view.detailLoading ? "spinner" : "clock", "Ask GitHub again", (_e, cx) => load(view, on, cx)));
  if (!pr) return frame(head(tools), note(view.detailError ?? "Asking GitHub…"));

  const mine = pr.role === "author";
  const chip = (text, color) => div().flex_none().px(6).h(18).flex().items_center().rounded(5).border_1().border_color(color).text_size(10.5).text_color(color).child(text);
  const decision = pr.state !== "OPEN" ? chip(pr.state.toLowerCase(), t.muted) : pr.draft ? chip("draft", t.muted)
    : pr.decision === "APPROVED" ? chip("approved", t.ansi2) : pr.decision === "CHANGES_REQUESTED" ? chip("changes requested", t.blocked)
    : pr.decision === "REVIEW_REQUIRED" ? chip("review required", t.ansi3) : null;
  const summary = v_flex().flex_none().px(14).pb(8).gap(5)
    .child(div().text_size(13).font_medium().child(pr.title))
    .child(h_flex().gap(6).flex_wrap().items_center()
      .child(div().text_size(11).text_color(t.dim).child(`${pr.repo}#${pr.number} · ${mine ? "yours" : `by ${pr.author}`}`))
      .when(Boolean(decision), (el) => el.child(decision))
      .when(pr.mergeable === "CONFLICTING", (el) => el.child(chip("conflicts", t.blocked))))
    .child(div().text_size(11).text_color(t.dim).truncate().child(`${pr.head} → ${pr.base}`))
    .when(Boolean(view.detailError), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(view.detailError)));

  const fold = (id, isOpen, row, body, opening) => v_flex().flex_none()
    .child(h_flex().id(`fold-${id}`).min_h(28).px(8).gap(6).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { if (!isOpen) opening?.(cx); toggle(id, isOpen, cx); })
      .child(icon(isOpen ? "chevron-down" : "chevron-right", 11).text_color(t.dim)).child(row))
    .when(isOpen, (el) => el.child(body()));
  const section = (id, title, count, tone, startsOpen, rows) => {
    const isOpen = open[id] ?? startsOpen;
    return fold(id, isOpen, h_flex().flex_1().min_w(0).gap(6).items_center()
      .child(div().font_medium().child(title))
      .child(div().text_size(11).text_color(tone ?? t.dim).child(String(count))), () => v_flex().pl(6).gap(1).children(rows()));
  };
  const act = (id, label, tip, item, mode, strong) => h_flex().id(id).h(22).px(7).flex_none().items_center().rounded(6).text_size(11.5).cursor_pointer()
    .bg(strong ? t.raised : t.background).border_1().border_color(t.border).text_color(strong ? t.foreground : t.muted)
    .hover((s) => s.opacity(0.85).text_color(t.foreground)).tooltip(tip)
    .on_click((_e, cx) => { cx.stop_propagation(); fix(view, space, item, mode, cx); }).child(label);
  // Discuss puts it before the space's agent to talk through; Auto-fix has the agent resolve it alone.
  const fixButton = (id, item) => h_flex().gap(4).flex_none()
    .child(act(`${id}-discuss`, "Discuss", "Bring this to the space's session: it explains the context and proposes, and changes nothing until you say", item, "discuss", true))
    .child(act(`${id}-auto`, "Auto-fix", "Have the space's session resolve this by itself (nothing is pushed)", item, "fix", false));
  // The code a thread is on: the end of its diff hunk, where the comment sits.
  const hunkView = (th, id) => v_flex().id(`hunk-${id}`).py(5).rounded(6).bg(t.background).border_1().border_color(t.border).overflow_hidden()
    .font_family(settings().font_family ?? "JetBrains Mono").text_size(11)
    .child(div().px(8).pb(3).text_color(t.dim).truncate().child(`${th.path}${th.line ? `:${th.line}` : ""}`))
    .children(th.hunk.split("\n").slice(-9).map((line) => div().px(8).whitespace_nowrap().overflow_hidden()
      .text_color(line.startsWith("+") ? t.ansi2 : line.startsWith("-") ? t.ansi1 : line.startsWith("@@") ? t.dim : t.muted).child(line.replace(/\t/g, "    ") || " ")));

  const check = (c) => {
    const id = `check-${pr.number}-${c.id}`, isOpen = open[id] ?? false, failed = c.state === "failure" && Boolean(c.job), log = failed ? view.logs[c.job] : null;
    return fold(id, isOpen, h_flex().flex_1().min_w(0).gap(7).items_center()
      .child(div().size(6).rounded(3).flex_none().bg(t[STATE[c.state]]))
      .child(div().flex_1().min_w(0).truncate().text_color(c.state === "success" ? t.muted : t.foreground).tooltip(c.name).child(c.name))
      .when(mine && c.state === "failure", (el) => el.child(fixButton(`fix-${id}`, { check: c }))),
    () => v_flex().pl(26).pr(10).pb(6).gap(4).text_size(12).text_color(t.muted)
      .child(div().child(c.summary || (c.state === "success" ? "Passed." : c.state === "pending" ? "Still running, or waiting." : "Failed.")))
      .when(failed && !log, (el) => el.child(div().id(`log-ask-${id}`).text_color(t.accent).cursor_pointer().on_click((_e, cx) => { readLog(view, c, cx); }).child("Show the end of its log")))
      .when(Boolean(log?.loading), (el) => el.child(div().text_color(t.dim).child("Reading its log…")))
      .when(Boolean(log?.error), (el) => el.child(div().text_color(t.blocked).child(log.error)))
      .when(Boolean(log?.text), (el) => el.child(div().id(`log-${id}`).max_h(280).p(8).rounded(6).bg(t.background).border_1().border_color(t.border).overflow_y_scrollbar()
        .font_family(settings().font_family ?? "JetBrains Mono").text_size(11).text_color(t.foreground)
        .child(TextView.markdown(`logmd-${id}`, "```\n" + log.text.replace(/```/g, "'''") + "\n```").raw_html(false).selectable(true))))
      .when(Boolean(c.url), (el) => el.child(div().text_size(11).text_color(t.dim).child(TextView.markdown(`url-${id}`, `<${c.url}>`).selectable(true)))),
    failed ? (cx) => { readLog(view, c, cx); } : null);
  };

  const thread = (th) => {
    const id = `thread-${th.id}`, isOpen = open[id] ?? false, first = th.comments[0];
    const done = view.commits?.[first.url], state = done ? `fixed in ${done}` : sent[id]?.mode === "discuss" ? "discussing" : sent[id] ? "fixing" : null;
    const where = `${th.path.split("/").at(-1)}${th.line ? `:${th.line}` : ""}`;
    return fold(id, isOpen, v_flex().flex_1().min_w(0).py(4)
      .child(h_flex().gap(6).items_center()
        .child(div().min_w(0).truncate().text_size(12).text_color(th.resolved ? t.muted : t.foreground).tooltip(th.path).child(where))
        .when(th.outdated, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child("outdated")))
        .when(Boolean(state), (el) => el.child(div().flex_none().text_size(10.5).text_color(done ? t.ansi2 : t.ansi3).tooltip(done ? "A local commit names this thread; push it and resolve the thread on GitHub" : "Sent to the session").child(state)))
        .child(div().flex_1())
        .when(th.comments.length > 1, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(String(th.comments.length))))
        .when(mine && !th.resolved, (el) => el.child(fixButton(`fix-${id}`, { thread: th }))))
      .when(!isOpen, (el) => el.child(div().truncate().text_size(11.5).text_color(t.dim).child(`${first.author}: ${first.body.replace(/\s+/g, " ").slice(0, 200)}`))),
    () => v_flex().pl(26).pr(10).pb(8).gap(8).when(Boolean(th.hunk), (el) => el.child(hunkView(th, id))).children(th.comments.map((c, i) => v_flex().gap(2)
      .child(h_flex().gap(6).text_size(11).child(div().font_medium().text_color(t.foreground).child(c.author)).child(div().text_color(t.dim).child(ago(c.at))))
      .child(div().text_size(12.5).child(TextView.markdown(`md-${id}-${i}`, c.body).raw_html(false).selectable(true))))));
  };

  const failing = pr.checks.filter((c) => c.state === "failure").length, running = pr.checks.filter((c) => c.state === "pending").length;
  const unresolved = pr.threads.filter((th) => !th.resolved), resolved = pr.threads.filter((th) => th.resolved);
  const body = v_flex().id("review-body").flex_1().min_h(0).px(6).pb(10).gap(2).overflow_y_scrollbar()
    .child(section(`checks-${pr.number}`, "Checks", failing ? `${failing} failing` : running ? `${running} running` : pr.checks.length ? "passing" : "none",
      failing ? t.blocked : running ? t.ansi3 : null, failing > 0, () => (pr.checks.length ? pr.checks.map(check) : [note("No checks reported for the last commit.")])))
    .child(section(`unresolved-${pr.number}`, "Unresolved", unresolved.length, unresolved.length ? t.blocked : null, true,
      () => (unresolved.length ? unresolved.map(thread) : [note("No unresolved review threads.")])))
    .when(resolved.length > 0, (el) => el.child(section(`resolved-${pr.number}`, "Resolved", resolved.length, null, false, () => resolved.map(thread))))
    .when(pr.reviews.length > 0, (el) => el.child(section(`reviews-${pr.number}`, "Reviews", pr.reviews.length, null, false, () => pr.reviews.map((r, i) => v_flex().px(8).py(5).gap(2)
      .child(h_flex().gap(6).text_size(11)
        .child(div().font_medium().text_color(t.foreground).child(r.author))
        .child(div().text_color(r.state === "APPROVED" ? t.ansi2 : r.state === "CHANGES_REQUESTED" ? t.blocked : t.dim).child(r.state.toLowerCase().replace(/_/g, " ")))
        .child(div().text_color(t.dim).child(ago(r.at))))
      .when(Boolean(r.body.trim()), (el) => el.child(div().text_size(12.5).child(TextView.markdown(`md-review-${pr.number}-${i}`, r.body).raw_html(false).selectable(true))))))));
  return frame(head(tools), summary, body);
}
