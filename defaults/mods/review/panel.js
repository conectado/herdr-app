// The pull request the shown space is on, beside its panes: its state, its
// checks and its review threads, each a fold. On the person's own pull, Fix
// sends a failing check or an unresolved thread to the space's agent.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { spaces, panes, agents, layout, hc, exec, run, openOverlay, theme, shared, setShared, window, notify, knownAgents, checking, settings } from "herdr";
import { pull as readPull, jobLog } from "./github.js";
import { authorMark, checkWorking, hunkSyntax, pieces, commitsOf, fixPrompt, hunkRows, orderThreads, parseRank, rankPrompt, stageOf, structureOf, TRAILER } from "./shape.js";
import { ask } from "./ask.js";
import { sessionIn } from "./agent.js";
import { agentChoice, startAgent } from "./agent-ui.js";
import { inCheckout } from "./git.js";
import { colorsOf, SYNTAX } from "./colors.js";
import { initLocal, localMode, renderLocal, setLocalMode } from "./local.js";

const SPACES = "review.spaces", CHOICE = "review.choice", ALIVE = "review.alive";
// A commit was made in the commit dialog, for the panel to look at the checkout again: { at }.
const COMMITTED = "review.committed";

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
  view.structures = {};
  view.argv = ["claude"];
  initLocal(view, cx, showing);
  if (checking()) return;
  knownAgents().then((list) => { view.argv = list.find((a) => a.key === "claude")?.run ?? ["claude"]; }, () => {});
  // Checks and reviews move on their own, and commits land in the checkout: looked at only
  // while someone can see them. GitHub is asked each minute and whenever the panel comes
  // back into view; the checkout, which is cheap, every few seconds.
  cx.timer.every(5000, (cx) => {
    const seen = Boolean(view.detailKey) && showing() && window()?.active !== false, back = seen && !view.seen;
    view.seen = seen;
    if (!seen) return;
    if (back || Date.now() - (view.loadedAt ?? 0) > 60000) return load(view, view.wanted, cx, true);
    scan(view, view.wanted).then((changed) => { if (changed) cx.notify(); }, () => {});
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

// The checkout, as far as the panel cares: the commits that name a thread (see
// TRAILER), which of them aren't pushed, and whether anything is uncommitted.
// Resolves true when any of it changed.
async function scan(view, on) {
  const git = (args) => exec("git", ["--no-optional-locks", ...args], { cwd: on.folder });
  let tree = null;
  try {
    const [log, status, ahead, upstream] = await Promise.all([
      git(["log", "-n", "300", `--format=%h%x09%at%x09%(trailers:key=${TRAILER},valueonly,separator=%x20)`]),
      git(["status", "--porcelain"]),
      // What no remote has: right whether or not the branch has an upstream, and after a rebase and a forced push.
      git(["log", "-n", "300", "--format=%h", "HEAD", "--not", "--remotes"]),
      git(["rev-parse", "--abbrev-ref", "@{upstream}"]),
    ]);
    if (log.code === 0) {
      tree = { commits: commitsOf(log.stdout), dirty: status.code === 0 ? status.stdout.split("\n").filter(Boolean).length : 0,
        upstream: upstream.code === 0, unpushed: ahead.code === 0 ? ahead.stdout.split("\n").filter(Boolean) : [] };
    }
  } catch {}
  if (!tree || view.detailKey !== on.key || JSON.stringify(tree) === JSON.stringify(view.tree ?? null)) return false;
  view.tree = tree;
  return true;
}

// Claude's order for a pull's unresolved threads, kept per pull: { [pull key]: { ids, order: [{ id, why }] } }.
function ranks() {
  try { return JSON.parse(localStorage.getItem("rank") ?? "{}") ?? {}; } catch { return {}; }
}

// Asks Claude to order the unresolved threads when there are some it hasn't
// placed yet (`again`: whatever it said before). One run at a time per panel.
function rank(view, on, cx, again = false) {
  const pull = view.detail, threads = pull?.threads.filter((th) => !th.resolved) ?? [];
  if (!pull || pull.role !== "author" || threads.length < 2 || view.ranking) return;
  const had = ranks()[on.key], known = new Set(had?.ids ?? []);
  if (!again && threads.every((th) => known.has(th.id))) return;
  view.ranking = on.key;
  view.rankError = null;
  cx.spawn(async (cx) => {
    try {
      const order = parseRank(await ask(view.argv, on.folder, rankPrompt(pull, threads)), threads);
      if (!order) throw new Error("Claude's answer wasn't an order.");
      localStorage.setItem("rank", JSON.stringify({ ...ranks(), [on.key]: { ids: threads.map((th) => th.id), order } }));
    } catch (e) {
      view.rankError = String(e?.message ?? e);
    }
    view.ranking = null;
    cx.notify();
  });
}

// `git push` of the checkout's branch, on the person's click.
function push(view, on, cx) {
  if (view.pushing) return;
  view.pushing = true;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      // Without an upstream the branch is published to origin under its own name.
      const r = await inCheckout(on.folder, "git", view.tree?.upstream ? ["push"] : ["push", "-u", "origin", "HEAD"], { timeout: 600000 });
      if (r.code === 0) notify({ title: "Pushed", body: (r.stderr.trim().split("\n").at(-1) || "").slice(0, 200) });
      else notify({ title: "Couldn't push", body: r.stderr.trim().split("\n").slice(-3).join("\n"), level: "warning" });
    } catch (e) {
      notify({ title: "Couldn't push", body: String(e?.message ?? e), level: "warning" });
    }
    view.pushing = false;
    await scan(view, on);
    cx.notify();
  });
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
      await scan(view, on);
      if (view.detailKey === on.key) { view.detail = detail; view.detailError = null; rank(view, on, cx); }
    } catch (e) {
      if (view.detailKey === on.key && !(quiet && view.detail)) view.detailError = String(e?.message ?? e);
    }
    view.detailLoading = false;
    view.loadedAt = Date.now();
    cx.notify();
  });
}

// A thread's file as difftastic sees it, between the pull's base and the commit
// the thread's hunk is of: asked once per thread, of the checkout, when `difft`
// is installed and the commit is there. view.structures[id] is { loading } | { structure } (null: the plain hunk).
// Called while rendering, so it only notifies once something was waited for.
// Its syntax colors come from each side's whole file at those commits; until
// then, and when they aren't in the checkout, from the hunk's own lines.
function readStructure(view, on, pr, th, cx) {
  if (view.structures[th.id] || checking()) return;
  const first = view.structures[th.id] = { loading: true, structure: null, syntax: hunkSyntax(th.hunk, (text) => colorsOf(th.path, text)) };
  if (!on.folder || !th.commit || !pr.base) return;
  cx.spawn(async (cx) => {
    const git = (args) => exec("git", ["--no-optional-locks", ...args], { cwd: on.folder });
    const show = (rev) => git(["show", `${rev}:${th.path}`]).then((r) => (r.code === 0 ? r.stdout : null), () => null);
    let structure = null, syntax = first.syntax;
    try {
      if (!view.plain) {
        const r = await exec("env", ["DFT_UNSTABLE=yes", "DFT_PARSE_ERROR_LIMIT=20", "git", "--no-optional-locks", "-c", "diff.external=difft --display json", "diff", `origin/${pr.base}...${th.commit}`, "--ext-diff", "--no-textconv", "--", th.path], { cwd: on.folder, timeout: 10000 });
        if (r.code === 0) structure = structureOf(r.stdout);
        // No difft here: not asked again until the app restarts.
        else if (/difft/.test(r.stderr) && /not found|No such file|cannot run/i.test(r.stderr)) view.plain = true;
      }
      const base = await git(["merge-base", `origin/${pr.base}`, th.commit]);
      const [before, after] = await Promise.all([base.code === 0 ? show(base.stdout.trim()) : null, show(th.commit)]);
      syntax = { old: colorsOf(th.path, before) ?? syntax.old, new: colorsOf(th.path, after) ?? syntax.new };
    } catch {}
    view.structures[th.id] = { structure, syntax };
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
    else localStorage.setItem("sent", JSON.stringify({ ...sentItems(), [checkKey(pull, item.check)]: { mode, at: Date.now(), sha: pull.sha } }));
    cx.notify();
    const chosen = (await agentChoice()).chosen, agent = sessionIn(space.id, chosen, agents(), panes(), spaces());
    if (!agent) {
      notify({ title: mode === "discuss" ? "Started a session on it" : "Started a session to fix it", body: what });
      return startAgent(cx, chosen, { space: space.id, task: text }).catch((e) => notify({ title: "Couldn't hand it over", body: String(e?.message ?? e), level: "warning" }));
    }
    try {
      const r = await hc(["send", agent.address, text]);
      if (r.code === 0) notify({ title: `Sent to ${agent.name}`, body: what });
      else notify({ title: "Couldn't send it", body: r.stderr.trim() || r.stdout.trim(), level: "warning" });
    } catch (e) {
      notify({ title: "Couldn't send it", body: String(e?.message ?? e), level: "warning" });
    }
  });
}

const STATE = { success: "ansi2", failure: "ansi1", pending: "ansi3" };
// Where a check put before the session is remembered among the sent items.
const checkKey = (pull, check) => `check-${pull.repo}#${pull.number}-${check.id}`;

export function renderPanel(view, cx) {
  const t = theme(), open = folds(), sent = sentItems();
  const space = spaces().find((s) => s.active), on = space ? (shared(SPACES) ?? {})[space.id] : null;
  const note = (text) => div().px(14).py(4).text_size(12).text_color(t.dim).child(text);
  const button = (id, name, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted)
    .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(label).on_click(action).child(name === "spinner" ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900) : icon(name, 13));
  const frame = (...children) => v_flex().id("review-panel").size_full().min_w(0).text_size(12.5).text_color(t.foreground).children(children.filter(Boolean));
  // The checkout's own changes instead of the pull request: reviewed the same way, the comments going to the session.
  const tabs = new Set((space?.tabs ?? []).map((c) => c.id)), folder = space && !space.machine ? on?.folder ?? (panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || space.folder || null) : null;
  if (folder && localMode(space.id)) {
    return renderLocal(view, space, folder, view.detail && on?.key && on.key === view.detailKey ? `origin/${view.detail.base}` : null, (cx) => setLocalMode(space.id, false, cx), cx);
  }
  view.local.at = null;
  const head = (right) => h_flex().h(32).flex_none().pl(14).pr(8).gap(4).items_center()
    .child(div().flex_1().min_w(0).truncate().font_medium().child("Review"))
    .when(Boolean(folder), (el) => el.child(button("review-local", "file-text", "Review the local changes here, and send your comments to Claude", (_e, cx) => setLocalMode(space.id, true, cx))))
    .when(Boolean(right), (el) => el.child(right));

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

  // Coming back to a space asks again: what shows may be from before its last commits and pushes.
  const returned = view.space !== space.id && on.key === view.detailKey && Date.now() - (view.loadedAt ?? 0) > 5000;
  view.space = space.id;
  if (!checking() && (on.key !== view.detailKey || returned)) load(view, on, cx, returned, true);
  const pr = view.detail;
  // The commit dialog is another copy of this mod: it says so here, and the checkout is looked at again.
  // So does the reply dialog: then GitHub is asked again, for the new comment.
  const committed = shared(COMMITTED)?.at, replied = shared("review.replied")?.at ?? null;
  // One posted before this panel's first look is not news; the first one after it is.
  if (view.replied === undefined) view.replied = replied;
  if (replied !== view.replied) {
    view.replied = replied;
    if (!checking() && on.key === view.detailKey) load(view, on, cx, true, true);
  }
  if (!checking() && committed && committed !== view.committed) { view.committed = committed; cx.spawn(async (cx) => { if (await scan(view, on)) cx.notify(); }); }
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
  const section = (id, title, count, tone, startsOpen, rows, extra = null) => {
    const isOpen = open[id] ?? startsOpen;
    return fold(id, isOpen, h_flex().flex_1().min_w(0).gap(6).items_center()
      .child(div().font_medium().child(title))
      .child(div().text_size(11).text_color(tone ?? t.dim).child(String(count)))
      .when(Boolean(extra), (el) => el.child(div().flex_1()).child(extra)), () => v_flex().pl(6).gap(1).children(rows()));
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
  // With difftastic, only what changed on a line is lit and a line whose layout alone changed is dimmed.
  const hunkLine = (row) => {
    const tone = row.kind === "+" ? t.ansi2 : row.kind === "-" ? t.ansi1 : null, sign = row.kind === "@" ? "" : row.kind;
    if (!row.marks && !row.quiet && !row.tokens) return div().px(8).whitespace_nowrap().overflow_hidden().text_color(tone ?? (row.kind === "@" ? t.dim : t.muted)).child(`${sign}${row.text}`);
    // Colored by syntax; the changed parts lit when difftastic says which they are, else the line tinted.
    const parts = [div().flex_none().text_color(row.quiet || !tone ? t.dim : tone).child(sign), ...pieces(row.text, row.tokens, row.marks).map((piece) => div().flex_none()
      .when(piece.lit, (el) => el.rounded(3).bg(tone + "50").text_color(t.foreground)).when(Boolean(piece.name && SYNTAX[piece.name]), (el) => el.text_color(t[SYNTAX[piece.name]])).child(piece.text))];
    return h_flex().px(8).overflow_hidden().text_color(row.quiet ? t.dim : t.muted).when(Boolean(tone) && !row.quiet, (el) => el.bg(tone + (row.marks ? "12" : "18"))).children(parts);
  };
  const hunkView = (th, id) => { readStructure(view, on, pr, th, cx); const structure = view.structures[th.id]?.structure ?? null, syntax = view.structures[th.id]?.syntax ?? null; return v_flex().id(`hunk-${id}`).py(5).rounded(6).bg(t.background).border_1().border_color(t.border).overflow_hidden()
    .font_family(settings().font_family ?? "JetBrains Mono").text_size(11)
    .child(h_flex().px(8).pb(3).gap(8).text_color(t.dim).child(div().flex_1().min_w(0).truncate().child(`${th.path}${th.line ? `:${th.line}` : ""}`))
      .when(Boolean(structure), (el) => el.child(div().flex_none().text_size(10).child(`difftastic · ${structure.language}`))))
    .children(hunkRows(th.hunk, structure, syntax).slice(-9).map(hunkLine)); };

  // A failing check that was sent to the session stands under Working on, as a thread does.
  const inWork = (c) => mine && checkWorking(c, sent[checkKey(pr, c)], pr.sha);
  const check = (c) => {
    const id = `check-${pr.number}-${c.id}`, isOpen = open[id] ?? false, failed = c.state === "failure" && Boolean(c.job), log = failed ? view.logs[c.job] : null;
    return fold(id, isOpen, h_flex().flex_1().min_w(0).gap(7).items_center()
      .child(div().size(6).rounded(3).flex_none().bg(t[STATE[c.state]]))
      .child(div().flex_1().min_w(0).truncate().text_color(c.state === "success" ? t.muted : t.foreground).tooltip(c.name).child(c.name))
      .when(inWork(c), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.ansi3).tooltip("With the space's session, for the commit the pull is on now").child(sent[checkKey(pr, c)].mode === "discuss" ? "discussing" : "fixing"))
        // Its fix is committed and pushed from here, as a thread's is: the push moves the pull's head, and the checks run again.
        // Commit fix is there from the start, dim until the checkout has something to commit; Push fix takes its place once that is committed.
        .when(tree.dirty > 0 || !(tree.unpushed?.length > 0), (el) => el.child(small(`${id}-commit`, "Commit fix", tree.dirty ? `Commit the checkout's ${tree.dirty} changed ${tree.dirty === 1 ? "file" : "files"} as this check's fix, under your name` : "Nothing is uncommitted in the checkout yet", tree.dirty > 0, () => {
          if (!tree.dirty) return notify({ title: "Nothing to commit", body: "The checkout has no uncommitted changes." });
          openOverlay({ mod: "review", kind: "dialog", width: 640, height: 540,
            props: { commit: { folder: on.folder, argv: view.argv, pull: { repo: pr.repo, number: pr.number, title: pr.title }, check: { name: c.name, url: c.url } } } });
        })))
        .when(!tree.dirty && tree.unpushed?.length > 0, (el) => el.child(small(`${id}-push`, view.pushing ? "Pushing…" : "Push fix", tree.upstream ? "git push: this branch's commits go to its upstream" : "git push -u origin HEAD: this branch has no upstream yet", true, (cx) => push(view, on, cx))))
        .child(small(`${id}-back`, "×", "Not working on this one: back to Checks", false, (cx) => {
          const { [checkKey(pr, c)]: _gone, ...rest } = sentItems();
          localStorage.setItem("sent", JSON.stringify(rest));
          cx.notify();
        })))
      .when(mine && c.state === "failure" && !inWork(c), (el) => el.child(fixButton(`fix-${id}`, { check: c }))),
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

  const tree = view.tree ?? { commits: {}, dirty: 0, unpushed: null, upstream: false };
  const small = (id, label, tip, strong, action) => h_flex().id(id).h(22).px(7).flex_none().items_center().rounded(6).text_size(11.5).cursor_pointer()
    .bg(strong ? t.raised : t.background).border_1().border_color(t.border).text_color(strong ? t.foreground : t.muted)
    .hover((s) => s.opacity(0.85).text_color(t.foreground)).tooltip(tip).on_click((_e, cx) => { cx.stop_propagation(); action(cx); }).child(label);
  // A thread being worked on: committed from here once the checkout holds its fix, then pushed.
  const workButtons = (th, id, commit) => {
    return h_flex().gap(4).flex_none()
      .when(!commit, (el) => el.child(small(`${id}-commit`, "Commit fix", tree.dirty ? `Commit the checkout's ${tree.dirty} changed ${tree.dirty === 1 ? "file" : "files"} as this thread's fix, under your name` : "Nothing is uncommitted in the checkout yet", tree.dirty > 0, () => {
        if (!tree.dirty) return notify({ title: "Nothing to commit", body: "The checkout has no uncommitted changes." });
        openOverlay({ mod: "review", kind: "dialog", width: 640, height: 540, props: { commit: { folder: on.folder, argv: view.argv,
          pull: { repo: pr.repo, number: pr.number, title: pr.title }, thread: { id: th.id, path: th.path, line: th.line, url: th.comments[0].url, comments: th.comments.map((c) => ({ author: c.author, body: c.body })) } } } });
      })))
      .when(Boolean(commit), (el) => el.child(small(`${id}-push`, view.pushing ? "Pushing…" : "Push fix", tree.upstream ? "git push: this branch's commits go to its upstream" : "git push -u origin HEAD: this branch has no upstream yet", true, (cx) => push(view, on, cx))))
      .when(!commit, (el) => el.child(small(`${id}-back`, "×", "Not working on this one: back to Unresolved", false, (cx) => {
        const { [id]: _gone, ...rest } = sentItems();
        localStorage.setItem("sent", JSON.stringify(rest));
        cx.notify();
      })));
  };

  // Respond drafts a reply with Claude and posts what the person makes of it: the one thing here that writes to GitHub.
  // What a reply dialog needs of a thread: the session it was sent to, when one is still there, drafts from what it knows.
  const replyTo = (th, commit) => ({ commit: commit ?? null,
    session: sent[`thread-${th.id}`] ? agents().find((a) => a.space === space.id && a.program?.key === "claude")?.address ?? null : null,
    thread: { id: th.id, path: th.path, line: th.line, comments: th.comments.map((c) => ({ author: c.author, body: c.body })) } });
  const respond = (th, id, commit) => small(`${id}-respond`, "Respond", "Reply on GitHub: Claude drafts it, you edit and send", Boolean(commit), () => openOverlay({ mod: "review", kind: "dialog", width: 640, height: 480,
    props: { respond: { folder: on.folder, argv: view.argv, pull: { repo: pr.repo, number: pr.number }, ...replyTo(th, commit) } } }));

  // One comment as a card: who said it in a strip of its own (a mark in the
  // author's color, "you" on the person's own, "author" on the pull's), then what was said.
  const said = (key, c, extra = null) => {
    const who = authorMark(c.author), same = (login) => Boolean(login) && c.author.toLowerCase() === login.toLowerCase();
    const you = same(pr.login), color = you ? t.accent : [t.ansi1, t.ansi2, t.ansi3, t.ansi4, t.ansi5, t.ansi6][who.hue % 6];
    const tag = (text) => div().flex_none().px(5).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.dim).child(text);
    return v_flex().rounded(8).border_1().border_color(you ? t.accent : t.border).overflow_hidden()
      .child(h_flex().h(26).flex_none().px(8).gap(6).items_center().bg(t.raised).text_size(11)
        .child(h_flex().size(16).flex_none().rounded_full().bg(color).items_center().justify_center().text_size(10).font_semibold().text_color(t.background).child(who.initial))
        .child(div().min_w(0).truncate().font_medium().text_color(t.foreground).child(who.name))
        .when(you, (el) => el.child(tag("you")))
        .when(!you && same(pr.author), (el) => el.child(tag("author")))
        .when(who.bot, (el) => el.child(tag("bot")))
        .when(Boolean(extra), (el) => el.child(extra))
        .child(div().flex_1())
        .child(div().flex_none().text_color(t.dim).child(ago(c.at))))
      .when(Boolean(c.body.trim()), (el) => el.child(div().px(10).py(7).text_size(12.5).child(TextView.markdown(key, c.body).raw_html(false).selectable(true))));
  };

  // `at`: where the thread stands (see stageOf), which decides its section, its mark and its buttons.
  const thread = (th, at = null) => {
    const id = `thread-${th.id}`, isOpen = open[id] ?? false, first = th.comments[0];
    const commit = at?.commit?.hash, pushed = at?.stage === "fixed", working = at?.stage === "working";
    const state = pushed ? `pushed in ${commit}${at.answered ? ", replied" : ""}` : working ? (commit ? `committed in ${commit}` : sent[id]?.mode === "discuss" ? "discussing" : "fixing") : at?.reopened ? "new comment since the fix" : null;
    const where = `${th.path.split("/").at(-1)}${th.line ? `:${th.line}` : ""}`;
    return fold(id, isOpen, v_flex().flex_1().min_w(0).py(4)
      .child(h_flex().gap(6).items_center()
        .child(div().min_w(0).truncate().text_size(12).text_color(th.resolved ? t.muted : t.foreground).tooltip(th.path).child(where))
        .when(th.outdated, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child("outdated")))
        .when(Boolean(state), (el) => el.child(div().flex_none().text_size(10.5).text_color(at?.reopened ? t.blocked : commit ? t.ansi2 : t.ansi3)
          .tooltip(pushed ? "Pushed. Resolve the thread on GitHub when the reviewer agrees." : at?.reopened ? "Someone answered after your fix was committed" : commit ? "Committed here, not pushed yet" : "With the space's session").child(state)))
        .child(div().flex_1())
        .when(th.comments.length > 1, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(String(th.comments.length))))
        .when(mine && !th.resolved && !pushed, (el) => el.child(working ? workButtons(th, id, commit) : fixButton(`fix-${id}`, { thread: th })))
        .when(pushed, (el) => el.child(respond(th, id, commit))))
      .when(Boolean(th.why) && !working, (el) => el.child(div().text_size(11).text_color(t.accent).truncate().tooltip(th.why).child(th.why)))
      .when(!isOpen, (el) => el.child(div().truncate().text_size(11.5).text_color(t.dim).child(`${first.author}: ${first.body.replace(/[*`_>#]+/g, "").replace(/\s+/g, " ").trim().slice(0, 200)}`))),
    // The comment that opened the thread, then its replies along a rail under it.
    () => v_flex().pl(26).pr(10).pb(8).gap(8).when(Boolean(th.hunk), (el) => el.child(hunkView(th, id))).child(said(`md-${id}-0`, first))
      .when(th.comments.length > 1, (el) => el.child(v_flex().ml(8).pl(10).gap(6).border_l(1.5).border_color(t.border)
        .children(th.comments.slice(1).map((c, i) => said(`md-${id}-${i + 1}`, c)))))
      .when(!th.resolved && !pushed, (el) => el.child(h_flex().child(respond(th, `${id}-open`, commit)))));
  };

  const busy = pr.checks.filter(inWork), idle = pr.checks.filter((c) => !inWork(c));
  const failing = idle.filter((c) => c.state === "failure").length, running = pr.checks.filter((c) => c.state === "pending").length;
  const open_ = pr.threads.filter((th) => !th.resolved), resolved = pr.threads.filter((th) => th.resolved);
  // Each unresolved thread stands somewhere (see stageOf); on another's pull they are all just unresolved.
  const stage = new Map(open_.map((th) => [th.id, mine ? stageOf(th, { sent: sent[`thread-${th.id}`], commit: tree.commits[th.comments[0].url], unpushed: tree.unpushed, login: pr.login })
    : { stage: "unresolved", commit: null, reopened: false }]));
  const staged = (name) => open_.filter((th) => stage.get(th.id).stage === name);
  const working = staged("working"), fixed = staged("fixed"), had = ranks()[on.key];
  const unanswered = fixed.filter((th) => !stage.get(th.id).answered);
  const unresolved = orderThreads(staged("unresolved"), had?.order);
  const link = (id, text, action) => div().id(id).flex_none().text_color(t.accent).cursor_pointer().on_click((_e, cx) => action(cx)).child(text);
  const order = !mine || unresolved.length < 2 ? null : h_flex().px(8).pb(3).gap(6).items_center().text_size(11).text_color(t.dim)
    .when(view.ranking === on.key, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).spin(900)).child(div().child("Claude is working out which to take first…")))
    .when(view.ranking !== on.key && Boolean(view.rankError), (el) => el.child(div().flex_1().min_w(0).truncate().text_color(t.blocked).tooltip(view.rankError).child(`Couldn't order them: ${view.rankError}`)).child(link("rank-again", "Try again", (cx) => rank(view, on, cx, true))))
    .when(view.ranking !== on.key && !view.rankError && Boolean(had), (el) => el.child(div().flex_1().min_w(0).truncate().child("In the order Claude would take them")).child(link("rank-again", "Reorder", (cx) => rank(view, on, cx, true))))
    .when(view.ranking !== on.key && !view.rankError && !had, (el) => el.child(link("rank-again", "Ask Claude which to take first", (cx) => rank(view, on, cx, true))));
  const body = v_flex().id("review-body").flex_1().min_h(0).px(6).pb(10).gap(2).overflow_y_scrollbar()
    .when(working.length + busy.length > 0, (el) => el.child(section(`working-${pr.number}`, "Working on", working.length + busy.length, t.ansi3, true, () => [...busy.map(check), ...working.map((th) => thread(th, stage.get(th.id)))])))
    .child(section(`checks-${pr.number}`, "Checks", failing ? `${failing} failing` : running ? `${running} running` : busy.length ? `${busy.length} being worked on` : pr.checks.length ? "passing" : "none",
      failing ? t.blocked : running || busy.length ? t.ansi3 : null, failing > 0, () => (idle.length ? idle.map(check) : [note(pr.checks.length ? "The failing ones are under Working on." : "No checks reported for the last commit.")])))
    .child(section(`unresolved-${pr.number}`, "Unresolved", unresolved.length, unresolved.length ? t.blocked : null, true,
      () => (unresolved.length ? [order, ...unresolved.map((th) => thread(th, stage.get(th.id)))].filter(Boolean) : [note(working.length || fixed.length ? "Nothing left to start on." : "No unresolved review threads.")])))
    // Pushed and waiting for the reviewer: a new comment of theirs brings one back to Unresolved.
    .when(fixed.length > 0, (el) => el.child(section(`fixed-${pr.number}`, "Fixed, unresolved", fixed.length, t.ansi2, false, () => fixed.map((th) => thread(th, stage.get(th.id))),
      // Every fixed thread the person has not replied on since its fix, in one dialog: read, edit, send.
      unanswered.length ? small("respond-all", `Reply to all ${unanswered.length}`, "Claude drafts a reply for each fixed thread you haven't answered; you read and edit them, then send", true, () => openOverlay({ mod: "review", kind: "dialog", width: 720, height: 620,
        props: { respondAll: { folder: on.folder, argv: view.argv, pull: { repo: pr.repo, number: pr.number }, items: unanswered.map((th) => replyTo(th, stage.get(th.id).commit.hash)) } } })) : null)))
    .when(resolved.length > 0, (el) => el.child(section(`resolved-${pr.number}`, "Resolved", resolved.length, null, false, () => resolved.map((th) => thread(th)))))
    .when(pr.reviews.length > 0, (el) => el.child(section(`reviews-${pr.number}`, "Reviews", pr.reviews.length, null, false, () => pr.reviews.map((r, i) => div().px(8).py(3).child(said(`md-review-${pr.number}-${i}`, r,
      div().flex_none().text_color(r.state === "APPROVED" ? t.ansi2 : r.state === "CHANGES_REQUESTED" ? t.blocked : t.dim).child(r.state.toLowerCase().replace(/_/g, " "))))))));
  return frame(head(tools), summary, body);
}
