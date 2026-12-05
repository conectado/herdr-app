// The checkout's own changes, reviewed as a pull request is: its files, each a
// fold with its diff, and comments left on a line, on a file or on the whole
// change. Nothing here goes to GitHub: Send hands the comments to the space's
// session, which answers them. The comments wait in this mod's storage, by
// folder, until they are sent or removed.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, TextView, ScrollHandle } from "gpui-base";
import { agents, panes, spaces, exec, hc, theme, notify, settings, checking, readTextFile, window } from "herdr";
import { pieces, commentRow, contextPrompt, diffLines, localFiles, localPrompt, parseContext, snippetOf, structureOf } from "./shape.js";
import { ask, askSession } from "./ask.js";
import { sessionIn } from "./agent.js";
import { agentChoice, startAgent } from "./agent-ui.js";
import { colorsOf, SYNTAX } from "./colors.js";

// Reads write nothing under .git, as in the changes mod.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
// A file's diff is drawn whole, not as a list of what is on screen: past this many lines it is cut.
const ROWS = 800;

const icon = (name, size = 13) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
const read = (key) => { try { return JSON.parse(localStorage.getItem(key) ?? "{}") ?? {}; } catch { return {}; } };
// What is kept of a folder's review: { scope: "uncommitted" | "branch", comments: [{ id, path?, side?, line?, code?, body }],
// seen: { [scope]: { [path]: the sum of the file's diff when it was ticked } } }.
const kept = (folder) => ({ scope: "uncommitted", comments: [], ...(read("local")[folder] ?? {}) });
const keep = (folder, change) => localStorage.setItem("local", JSON.stringify({ ...read("local"), [folder]: { ...kept(folder), ...change } }));

// A file's diff as a sum (a new file's own content): a file ticked as seen stays so only while this holds.
async function sumOf(at, rev, file) {
  const r = await exec("sh", ["-c", file.fresh ? 'cksum < "$2"' : 'git --no-optional-locks -c core.fsmonitor=false diff --no-ext-diff "$1" -- "$2" | cksum', "sum", rev, file.path], { cwd: at.folder });
  return r.stdout.trim();
}

// Whether a space's panel shows its local changes instead of its pull request.
export const localMode = (space) => Boolean(read("mode")[space]);
export function setLocalMode(space, on, cx) {
  localStorage.setItem("mode", JSON.stringify({ ...read("mode"), [space]: on }));
  cx.notify();
}

export function initLocal(view, cx, showing) {
  view.local = { at: null, files: [], diffs: {}, sums: {}, heights: {}, pinned: null, contexts: [], snips: {}, sig: null, loading: false, error: null, draft: null, rev: null, base: null };
  view.localInput = TextareaState.new({ value: "", placeholder: "Your comment", rows: 3 });
  view.localScroll = ScrollHandle.new();
  if (checking()) return;
  // The send button names the agent a new session would start with.
  const named = (cx) => agentChoice().then((choice) => { view.local.agent = choice.chosen.key === "claude" ? "Claude" : choice.chosen.name; cx.notify(); }, () => {});
  cx.spawn(named);
  cx.timer.every(20000, (cx) => { if (view.local.at && showing()) cx.spawn(named); });
  // The checkout changes under the review (the session edits it): looked at every few seconds while it shows.
  // The file whose diff runs past the top keeps its row there: looked for as the list scrolls.
  cx.timer.every(150, (cx) => {
    if (!view.local.at || !showing()) return;
    const pinned = pinnedOf(view);
    if (pinned !== view.local.pinned) { view.local.pinned = pinned; cx.notify(); }
  });
  cx.timer.every(5000, (cx) => { if (view.local.at && showing() && window()?.active !== false) refresh(view, cx); });
}

// The file under the top edge of the list: the one whose row has scrolled away
// while its diff is still showing. From the heights the blocks report (the
// comments on the whole change first, under "", then each file's).
function pinnedOf(view) {
  const local = view.local, y = view.localScroll.offset().y;
  let top = (local.heights[""] ?? 0) + 1;
  for (const file of local.files) {
    const height = local.heights[file.path] ?? 28;
    if (y > top + 2 && y < top + height - 30) return file.path;
    top += height + 1;
  }
  return null;
}

// The files that differ and from what: asked of git, and the open diffs read
// again when anything moved. Called while rendering, so nothing is notified before the first wait.
function refresh(view, cx) {
  const local = view.local, at = local.at;
  if (!at || local.loading) return;
  local.loading = true;
  cx.spawn(async (cx) => {
    try {
      const git = (args) => exec("git", [...READ, ...args], { cwd: at.folder });
      let rev = "HEAD", base = null;
      if (at.scope === "branch") {
        base = at.base ?? ((await git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])).stdout.trim() || "origin/main");
        const common = await git(["merge-base", "HEAD", base]);
        if (common.code !== 0) throw new Error(`This branch shares no commit with ${base}.`);
        rev = common.stdout.trim();
      }
      const [names, stats, fresh, sum] = await Promise.all([
        git(["diff", "--name-status", "-z", "--no-renames", rev]), git(["diff", "--numstat", "-z", "--no-renames", rev]),
        git(["ls-files", "--others", "--exclude-standard", "-z"]),
        // An edit that keeps the line counts still changes the diff's sum.
        exec("sh", ["-c", 'git --no-optional-locks -c core.fsmonitor=false diff --no-ext-diff "$1" | cksum', "sum", rev], { cwd: at.folder }),
      ]);
      if (names.code !== 0) throw new Error(names.stderr.trim().split("\n").at(-1) || "git could not compare the checkout.");
      if (view.local.at?.key !== at.key) return;
      const sig = JSON.stringify([rev, names.stdout, fresh.stdout, sum.stdout]);
      if (sig !== local.sig) {
        const open = Object.keys(local.diffs), files = localFiles(names.stdout, stats.stdout, fresh.stdout);
        // The files ticked as seen: what each one's diff sums to now.
        const ticked = files.filter((f) => kept(at.folder).seen?.[at.scope]?.[f.path] !== undefined);
        const sums = Object.fromEntries(await Promise.all(ticked.map(async (f) => [f.path, await sumOf(at, rev, f).catch(() => "")])));
        if (view.local.at?.key !== at.key) return;
        Object.assign(local, { sig, rev, base, files, sums, diffs: {} });
        for (const path of open) { const file = local.files.find((f) => f.path === path); if (file) readDiff(view, at, file, cx); }
      }
      local.error = null;
    } catch (e) {
      if (view.local.at?.key === at.key) local.error = String(e?.message ?? e);
    }
    local.loading = false;
    cx.notify();
  });
}

// One file's diff as rows, with difftastic's view of it when `difft` is installed: view.local.diffs[path] is { loading } | { rows, language, cut } | { error }.
function readDiff(view, at, file, cx) {
  const local = view.local, rev = local.rev;
  local.diffs[file.path] = { loading: true };
  cx.spawn(async (cx) => {
    let got;
    try {
      let lines, structure = null, syntax = null;
      if (file.fresh) {
        const text = await readTextFile(`${at.folder}/${file.path}`).catch(() => null);
        if (text === null || text.includes("\0")) lines = null;
        else { syntax = { old: null, new: colorsOf(file.path, text) }; const all = text.replace(/\n$/, "").split("\n"); lines = [`@@ -0,0 +1,${all.length} @@`, ...all.map((l) => `+${l}`)]; }
      } else {
        const r = await exec("git", [...READ, "diff", rev, "--no-ext-diff", "--no-textconv", "--no-color", "--", file.path], { cwd: at.folder });
        if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").at(-1) || "git diff failed.");
        const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
        lines = first < 0 ? null : all.slice(first);
        if (lines && !view.plain) {
          try {
            const d = await exec("env", ["DFT_UNSTABLE=yes", "DFT_PARSE_ERROR_LIMIT=20", "git", ...READ, "-c", "diff.external=difft --display json", "diff", rev, "--ext-diff", "--no-textconv", "--", file.path], { cwd: at.folder, timeout: 10000 });
            if (d.code === 0) structure = structureOf(d.stdout);
            else if (/difft/.test(d.stderr) && /not found|No such file|cannot run/i.test(d.stderr)) view.plain = true;
          } catch {}
        }
      }
      // Each side's whole file is colored, so a line inside a long comment or string reads as one.
      if (lines && !file.fresh) {
        const [before, after] = await Promise.all([
          file.status !== "A" ? exec("git", [...READ, "show", `${rev}:${file.path}`], { cwd: at.folder }).then((r) => (r.code === 0 ? r.stdout : null), () => null) : null,
          file.status !== "D" ? readTextFile(`${at.folder}/${file.path}`).catch(() => null) : null,
        ]);
        syntax = { old: colorsOf(file.path, before), new: colorsOf(file.path, after) };
      }
      got = lines ? { rows: diffLines(lines.slice(0, ROWS).map((l) => (l.length > 2000 ? `${l.slice(0, 2000)}…` : l)), structure, syntax), language: structure?.language ?? null, cut: lines.length > ROWS }
        : { rows: [], none: file.binary ? "A binary file." : "Nothing to show as text." };
    } catch (e) {
      got = { error: String(e?.message ?? e) };
    }
    if (view.local.at?.key === at.key && view.local.rev === rev) { local.diffs[file.path] = got; cx.notify(); }
  });
}

// The comments go to the space's session (Claude Code when there is one), or start one on them.
function send(view, space, at, cx) {
  const local = view.local, comments = kept(at.folder).comments;
  if (!comments.length || local.sending) return;
  const text = localPrompt({ kind: at.scope, base: local.base, rev: (local.rev ?? "").slice(0, 12) }, comments);
  const what = `${comments.length} review ${comments.length === 1 ? "comment" : "comments"}`;
  local.sending = true;
  cx.notify();
  cx.spawn(async (cx) => {
    let problem = null, agent = null;
    try {
      const chosen = (await agentChoice()).chosen;
      agent = sessionIn(space.id, chosen, agents(), panes(), spaces());
      if (!agent) await startAgent(cx, chosen, { space: space.id, task: text });
      else {
        const r = await hc(["send", agent.address, text]);
        if (r.code !== 0) problem = r.stderr.trim() || r.stdout.trim() || "The session didn't take it.";
      }
    } catch (e) { problem = String(e?.message ?? e); }
    local.sending = false;
    if (problem) notify({ title: "Couldn't send the review", body: problem, level: "warning" });
    else {
      keep(at.folder, { comments: [] });
      notify({ title: agent ? `Sent to ${agent.name}` : "Started a session on the review", body: what });
    }
    cx.notify();
  });
}

// Context on a place of the change, asked of Claude: the space's session when it
// has one (a fork that is not kept: it knows why it wrote this), else a run
// that reads the checkout afresh. view.local.contexts holds the answers, each
// at its place like a comment: { id, path?, side?, line?, code?, loading } then { explanation, related, from } or { error }.
function contextify(view, space, at, place, cx) {
  const local = view.local, id = Date.now().toString(36), mine = { id, context: true, ...place, loading: true };
  const samePlace = (c) => (c.path ?? null) === (place.path ?? null) && (c.side ?? null) === (place.side ?? null) && (c.line ?? null) === (place.line ?? null);
  local.contexts = [...local.contexts.filter((c) => !samePlace(c)), mine];
  cx.notify();
  cx.spawn(async (cx) => {
    const prompt = contextPrompt({ kind: at.scope, base: local.base, rev: (local.rev ?? "").slice(0, 12) }, place);
    const agent = agents().find((a) => a.space === space.id && a.program?.key === "claude");
    let got;
    try {
      let text = null, from = "fresh";
      if (agent) try {
        text = await askSession(view.argv, agent.address, `${prompt}\n\nYou wrote or discussed these changes in this conversation: answer from what you know of them, and don't start any new work.`);
        from = "session";
      } catch {}
      text ??= await ask(view.argv, at.folder, prompt);
      got = { ...parseContext(text), from };
    } catch (e) {
      got = { error: String(e?.message ?? e) };
    }
    Object.assign(mine, got, { loading: false });
    cx.notify();
  });
}

// The lines around a related place, read once: view.local.snips["path:line"] is { loading } | { lines } | { error }.
function readSnippet(view, at, related, cx) {
  const key = `${related.path}:${related.line}`, local = view.local;
  if (local.snips[key]) { delete local.snips[key]; return cx.notify(); }
  local.snips[key] = { loading: true };
  cx.notify();
  cx.spawn(async (cx) => {
    try { local.snips[key] = { lines: snippetOf(await readTextFile(`${at.folder}/${related.path}`), related.line) }; }
    catch { local.snips[key] = { error: "This file can't be read here." }; }
    cx.notify();
  });
}

// `folder`: the shown space's checkout. `base`: its pull request's base (origin/<branch>), when it has one. `back`: shows the pull request again.
export function renderLocal(view, space, folder, base, back, cx) {
  const t = theme(), local = view.local, state = kept(folder), comments = state.comments, mono = settings().font_family ?? "JetBrains Mono";
  const key = JSON.stringify([folder, state.scope, base]);
  if (local.at?.key !== key) {
    Object.assign(local, { at: { key, folder, scope: state.scope, base }, files: [], diffs: {}, sums: {}, heights: {}, pinned: null, contexts: [], snips: {}, sig: null, error: null, draft: null, rev: null, loading: false });
    if (!checking()) refresh(view, cx);
  }
  const at = local.at, open = read("open"), ticks = state.seen?.[state.scope] ?? {};
  // Seen: ticked, and the file's diff is still what it was then.
  const seen = (file) => ticks[file.path] !== undefined && local.sums[file.path] === ticks[file.path];
  const tick = (file, cx) => {
    const was = seen(file), rev = local.rev, put = (mine) => keep(folder, { seen: { ...kept(folder).seen, [state.scope]: mine } });
    if (was) { const { [file.path]: _gone, ...rest } = ticks; put(rest); return cx.notify(); }
    // Ticking a file folds it: on to the next one.
    localStorage.setItem("open", JSON.stringify({ ...read("open"), [`${folder}\n${file.path}`]: false }));
    cx.spawn(async (cx) => {
      const sum = await sumOf(at, rev, file).catch(() => "");
      if (view.local.at?.key !== at.key) return;
      local.sums[file.path] = sum;
      put({ ...(kept(folder).seen?.[state.scope] ?? {}), [file.path]: sum });
      cx.notify();
    });
  };
  const button = (id, name, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted)
    .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(label).on_click(action).child(name === "spinner" ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900) : icon(name));
  const small = (id, label, tip, strong, action) => h_flex().id(id).h(22).px(7).flex_none().items_center().rounded(6).text_size(11.5).cursor_pointer()
    .bg(strong ? t.solid : t.background).border_1().border_color(strong ? t.solid : t.border).text_color(strong ? t.solid_foreground : t.muted)
    .hover((s) => s.opacity(0.85)).tooltip(tip).on_click((_e, cx) => { cx.stop_propagation(); action(cx); }).child(label);
  const pick = (id, label, tip, kind) => h_flex().id(id).h(20).px(7).flex_none().items_center().rounded(5).text_size(11).cursor_pointer()
    .when(state.scope === kind, (el) => el.bg(t.raised).text_color(t.foreground)).when(state.scope !== kind, (el) => el.text_color(t.dim))
    .hover((s) => s.text_color(t.foreground)).tooltip(tip).on_click((_e, cx) => { keep(folder, { scope: kind }); cx.notify(); }).child(label);

  const begin = (draft, cx) => { local.draft = draft; view.localInput.set_value(""); view.localInput.focus(); cx.notify(); };
  const add = (cx) => {
    const body = view.localInput.value().trim();
    if (!body || !local.draft) return;
    keep(folder, { comments: [...comments, { id: Date.now().toString(36), ...local.draft, body }] });
    local.draft = null;
    cx.notify();
  };
  const drop = (id, cx) => { keep(folder, { comments: comments.filter((c) => c.id !== id) }); cx.notify(); };
  const same = (a, b) => Boolean(a) && (a.path ?? null) === (b.path ?? null) && (a.side ?? null) === (b.side ?? null) && (a.line ?? null) === (b.line ?? null);
  const editor = () => v_flex().id("local-editor").mx(8).my(4).p(6).gap(5).rounded(7).border_1().border_color(t.accent).bg(t.background)
    .on_key_down((e, cx) => { if (e.key === "escape") { local.draft = null; cx.stop_propagation(); cx.notify(); } })
    .child(div().h(66).text_size(12.5).child(Textarea.new(view.localInput).size_full().text_color(t.foreground)))
    .child(h_flex().gap(6).items_center()
      .child(small("local-context", "Contextify", "Ask Claude what this is and why, with the related code. Shown here; nothing changes", false, (cx) => contextify(view, space, at, local.draft, cx)))
      .child(div().flex_1())
      .child(small("local-cancel", "Cancel", "Drop this comment", false, (cx) => { local.draft = null; cx.notify(); }))
      .child(small("local-add", "Add comment", "Keep it with the review; nothing is sent yet", true, add)));
  const said = (c) => h_flex().id(`local-c-${c.id}`).mx(8).my(3).px(8).py(5).gap(6).items_start().rounded(7).bg(t.raised).border_1().border_color(t.border)
    .child(div().flex_1().min_w(0).text_size(12.5).child(c.body))
    .child(div().id(`local-x-${c.id}`).size(18).flex_none().flex().items_center().justify_center().rounded(4).text_color(t.dim).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Remove this comment").on_click((_e, cx) => { cx.stop_propagation(); drop(c.id, cx); }).child(icon("x", 10)));

  // Claude's context on a place: its explanation, and the related code, each opening on its lines.
  const card = (c) => v_flex().id(`local-k-${c.id}`).mx(8).my(3).px(8).py(6).gap(5).rounded(7).bg(t.background).border_1().border_color(t.accent + "70")
    .child(h_flex().gap(6).items_center().text_size(10.5).text_color(t.dim)
      .child(div().font_medium().text_color(t.accent).child("Context"))
      .child(div().flex_1().min_w(0).truncate().child(c.loading ? "" : c.error ? "" : c.from === "session" ? "from the space's session" : "from a fresh read of the checkout"))
      .child(div().id(`local-kx-${c.id}`).size(18).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Dismiss").on_click((_e, cx) => { cx.stop_propagation(); local.contexts = local.contexts.filter((x) => x.id !== c.id); cx.notify(); }).child(icon("x", 10))))
    .when(Boolean(c.loading), (el) => el.child(h_flex().gap(6).items_center().text_size(11.5).text_color(t.dim).child(svg("mods/workspace-chrome/spinner.svg").size(11).spin(900)).child("Claude is reading…")))
    .when(Boolean(c.error), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(c.error)))
    .when(Boolean(c.explanation), (el) => el.child(div().text_size(12.5).child(TextView.markdown(`local-km-${c.id}`, c.explanation).raw_html(false).selectable(true))))
    .children((c.related ?? []).map((r, i) => {
      const snip = local.snips[`${r.path}:${r.line}`];
      return v_flex().gap(2)
        .child(h_flex().id(`local-kr-${c.id}-${i}`).gap(6).items_start().rounded(5).px(4).py(2).cursor_pointer().hover((s) => s.bg(t.hover))
          .tooltip(snip ? "Hide the code" : "Show the code").on_click((_e, cx) => { cx.stop_propagation(); readSnippet(view, at, r, cx); })
          .child(icon(snip ? "chevron-down" : "chevron-right", 10).mt(3).text_color(t.dim))
          .child(v_flex().flex_1().min_w(0)
            .child(div().truncate().font_family(mono).text_size(11).text_color(t.accent).child(`${r.path}${r.line ? `:${r.line}` : ""}`))
            .when(Boolean(r.why), (el) => el.child(div().text_size(11.5).text_color(t.muted).child(r.why)))))
        .when(Boolean(snip), (el) => el.child(v_flex().ml(14).py(3).rounded(5).bg(t.raised).overflow_hidden().font_family(mono).text_size(11)
          .when(Boolean(snip.loading), (e) => e.child(div().px(8).text_color(t.dim).child("Reading…")))
          .when(Boolean(snip.error), (e) => e.child(div().px(8).text_color(t.blocked).child(snip.error)))
          .children((snip.lines ?? []).map((l) => h_flex().gap(6).when(l.at, (e) => e.bg(t.accent + "25"))
            .child(div().w(34).flex_none().text_right().text_color(t.dim).child(String(l.number)))
            .child(div().flex_1().min_w(0).whitespace_nowrap().overflow_hidden().text_color(l.at ? t.foreground : t.muted).child(l.text))))));
    }));
  const shown = (x) => (x.context ? card(x) : said(x));
  const things = [...comments, ...local.contexts];

  // One line of a diff: click it to comment on it. With difftastic, only what changed is lit.
  const line = (file, fi, row, i) => {
    if (row.kind === "@") return div().px(8).py(1).font_family(mono).text_size(11).text_color(t.dim).bg(t.raised).truncate().child(row.text);
    const side = row.kind === "-" ? "old" : "new", tone = row.kind === "+" ? t.ansi2 : row.kind === "-" ? t.ansi1 : null;
    const parts = pieces(row.text, row.tokens, row.marks).map((piece) => div().flex_none().when(piece.lit, (el) => el.rounded(3).bg(tone + "50").text_color(t.foreground))
      .when(Boolean(piece.name && SYNTAX[piece.name]), (el) => el.text_color(t[SYNTAX[piece.name]])).child(piece.text));
    const plain = tone && !row.marks && !row.quiet; // no difftastic: the whole line is tinted
    return h_flex().id(`local-l-${fi}-${i}`).w_full().gap(6).font_family(mono).text_size(11).cursor_pointer()
      .when(Boolean(tone) && !row.quiet, (el) => el.bg(tone + (plain ? "18" : "12"))).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => begin({ path: file.path, side, line: row[side], code: row.text }, cx))
      .child(div().w(34).flex_none().text_right().text_color(row.quiet || !tone ? t.dim : tone).child(String(row[side])))
      .child(h_flex().flex_1().min_w(0).overflow_hidden().text_color(row.quiet ? t.dim : plain && !row.tokens ? tone : t.muted).children(parts));
  };

  // `pinned`: only the file's row, for the top of the list while its diff scrolls under it.
  const zoom = settings().zoom || 1;
  const fileView = (file, fi, pinned = false) => {
    const id = `local-${pinned ? "p" : "f"}-${file.path}`, done = seen(file), isOpen = Boolean(open[`${folder}\n${file.path}`]), diff = local.diffs[file.path], mine = things.filter((c) => c.path === file.path), count = mine.filter((c) => !c.context).length;
    const parts = file.path.split("/"), name = parts.pop();
    // Comments by the row they are on; the ones whose line is gone or reads differently stay on top.
    const placed = new Map(), adrift = [];
    if (isOpen && diff?.rows) for (const c of mine.filter((c) => c.line)) {
      const i = commentRow(diff.rows, c);
      if (i < 0) adrift.push(c); else placed.set(i, [...(placed.get(i) ?? []), c]);
    }
    const toggle = (_e, cx) => {
      localStorage.setItem("open", JSON.stringify({ ...open, [`${folder}\n${file.path}`]: !isOpen }));
      if (!isOpen && !local.diffs[file.path]) readDiff(view, at, file, cx);
      cx.notify();
    };
    // A fold left open from before has no diff yet: read once it shows (nothing is notified before the read).
    if (isOpen && !diff && local.rev && !checking() && !pinned) readDiff(view, at, file, cx);
    const head = h_flex().id(id).min_h(28).px(8).gap(6).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(toggle)
        .child(icon(isOpen ? "chevron-down" : "chevron-right", 11).text_color(t.dim))
        .child(div().w(10).flex_none().text_size(11).text_color(file.status === "A" ? t.ansi2 : file.status === "D" ? t.ansi1 : t.blocked).child(file.status))
        .child(h_flex().flex_1().min_w(0).tooltip(file.path).child(div().min_w(0).truncate().text_color(t.dim).child(parts.length ? `${parts.join("/")}/` : "")).child(div().flex_none().max_w(220).truncate().when(done, (el) => el.text_color(t.dim)).child(name)))
        .when(count > 0, (el) => el.child(div().flex_none().px(5).rounded(8).bg(t.accent).text_size(10.5).text_color(t.background).child(String(count))))
        .when(file.add > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.ansi2).child(`+${file.add}`)))
        .when(file.del > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.ansi1).child(`−${file.del}`)))
        .child(div().id(`${id}-say`).size(20).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.dim).hover((s) => s.bg(t.raised).text_color(t.foreground))
          .tooltip("Comment on the file").on_click((_e, cx) => { cx.stop_propagation(); begin({ path: file.path }, cx); }).child(icon("square-pen", 11)))
        .child(div().id(`${id}-seen`).size(16).flex_none().flex().items_center().justify_center().rounded(4).border_1().border_color(done ? t.ansi2 : t.dim)
          .when(done, (el) => el.bg(t.ansi2).text_color(t.background)).hover((s) => s.border_color(t.foreground))
          .tooltip(done ? "Seen. It unticks itself if the file changes" : ticks[file.path] !== undefined ? "Changed since you ticked it: tick again once looked at" : "Tick as seen")
          .on_click((_e, cx) => { cx.stop_propagation(); tick(file, cx); }).when(done, (el) => el.child(icon("check", 11))));
    if (pinned) return head;
    return v_flex().id(`local-file-${fi}`).flex_none().on_size_change(({ height }) => { local.heights[file.path] = height / zoom; })
      .child(head)
      .children(mine.filter((c) => !c.line).map(shown))
      .when(same(local.draft, { path: file.path }), (el) => el.child(editor()))
      .when(isOpen, (el) => el.child(v_flex().mx(6).mb(6).py(3).rounded(6).bg(t.background).border_1().border_color(t.border).overflow_hidden()
        .when(Boolean(diff?.language), (e) => e.child(div().px(8).text_size(10).text_color(t.dim).child(`difftastic · ${diff.language}`)))
        .when(!diff || diff.loading, (e) => e.child(div().px(8).py(3).text_size(11.5).text_color(t.dim).child("Reading…")))
        .when(Boolean(diff?.error || diff?.none), (e) => e.child(div().px(8).py(3).text_size(11.5).text_color(diff.error ? t.blocked : t.dim).child(diff.error ?? diff.none)))
        .children(adrift.map((c) => v_flex().child(div().px(8).text_size(10.5).text_color(t.blocked).child(`line ${c.line} has changed since this ${c.context ? "context" : "comment"}`)).child(shown(c))))
        .children((diff?.rows ?? []).flatMap((row, i) => [line(file, fi, row, i), ...(placed.get(i) ?? []).map(shown),
          ...(same(local.draft, { path: file.path, side: row.kind === "-" ? "old" : "new", line: row.kind === "@" ? -1 : row[row.kind === "-" ? "old" : "new"] }) && local.draft.code === row.text ? [editor()] : [])]))
        .when(Boolean(diff?.cut), (e) => e.child(div().px(8).py(3).text_size(11).text_color(t.dim).child(`Only the first ${ROWS} lines are shown.`)))));
  };

  const whole = things.filter((c) => !c.path), add_ = local.files.reduce((n, f) => n + f.add, 0), del = local.files.reduce((n, f) => n + f.del, 0);
  const stuck = local.files.find((f) => f.path === local.pinned && open[`${folder}\n${f.path}`]) ?? null;
  return v_flex().id("review-panel").relative().size_full().min_w(0).text_size(12.5).text_color(t.foreground)
    .child(h_flex().h(32).flex_none().pl(14).pr(8).gap(4).items_center()
      .child(div().flex_1().min_w(0).truncate().font_medium().child("Review · local changes"))
      .child(button("local-refresh", local.loading ? "spinner" : "clock", "Look at the checkout again", (_e, cx) => { local.sig = null; refresh(view, cx); cx.notify(); }))
      .child(button("local-back", "git-compare", "Back to the pull request", (_e, cx) => { local.at = null; back(cx); })))
    .child(h_flex().h(26).flex_none().px(12).pb(6).gap(4).items_center()
      .child(pick("local-uncommitted", "Uncommitted", "What is not committed yet", "uncommitted"))
      .child(pick("local-branch", "Whole branch", `Everything on this branch against ${local.base ?? base ?? "its base"}, uncommitted changes included`, "branch"))
      .child(div().flex_1())
      .child(div().text_size(11).text_color(t.dim).child(`${local.files.filter(seen).length}/${local.files.length} seen`))
      .child(div().text_size(11).text_color(t.ansi2).child(`+${add_}`)).child(div().text_size(11).text_color(t.ansi1).child(`−${del}`)))
    .child(h_flex().h(30).flex_none().px(12).pb(8).gap(6).items_center()
      .child(small("local-send", local.sending ? "Sending…" : `Send ${comments.length || ""} to ${local.agent ?? "Claude"}`.replace("  ", " "), comments.length ? "Hand these comments to the space's session, which answers each. Nothing goes to GitHub" : "Click a line, a file's pen or Overall to leave a comment first", comments.length > 0, (cx) => send(view, space, at, cx)))
      .child(small("local-overall", "Overall comment", "A comment on the change as a whole", false, (cx) => begin({}, cx)))
      .child(div().flex_1())
      .when(comments.length > 0, (el) => el.child(small("local-clear", "Discard all", "Remove every comment of this review", false, (cx) => { keep(folder, { comments: [] }); cx.notify(); }))))
    .child(v_flex().id("local-body").flex_1().min_h(0).px(6).pb(10).gap(1).overflow_y_scrollbar().track_scroll(view.localScroll)
      .child(v_flex().id("local-top").flex_none().on_size_change(({ height }) => { local.heights[""] = height / zoom; })
        .children(whole.map(shown))
        .when(same(local.draft, {}), (el) => el.child(editor())))
      .when(Boolean(local.error), (el) => el.child(div().px(8).py(4).text_size(12).text_color(t.blocked).child(local.error)))
      .when(!local.error && !local.files.length, (el) => el.child(div().px(8).py(4).text_size(12).text_color(t.dim)
        .child(local.sig === null ? "Looking at the checkout…" : state.scope === "branch" ? "This branch has no changes against its base." : "Nothing is uncommitted here.")))
      .children(local.files.map((file, fi) => fileView(file, fi))))
    // Drawn last, over the list: under the three rows above (32, 26 and 30 high).
    .when(Boolean(stuck), (el) => el.child(div().absolute().top(88).left(6).right(14).rounded(6).bg(t.background).border_1().border_color(t.border).child(fileView(stuck, local.files.indexOf(stuck), true))));
}
