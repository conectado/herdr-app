// The dialog that commits a review thread's fix: props { commit: { folder,
// argv, pull: { repo, number, title }, thread: { id, path, line, url, comments } } },
// or a failing check's, with check: { name, url } in the thread's place.
// It shows what the checkout has uncommitted, drafts a message with Claude
// (the person edits it, or writes their own while it drafts), and commits
// everything with plain `git commit`: the person's own name, no co-author.
// The trailer naming the thread is added below the message (a check's fix has none).
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { exec, theme, props, setShared, closeOverlay, notify, checking, settings } from "herdr";
import { ask, messagePrompt } from "./ask.js";
import { commitMessage, TRAILER } from "./shape.js";
import { inCheckout } from "./git.js";

const COMMITTED = "review.committed";

export function initCommit(view, cx) {
  const { folder, argv, pull, thread, check } = props().commit;
  view.files = null;
  view.typed = false;
  view.message = TextareaState.new({ value: "", placeholder: "Commit message", rows: 6 });
  view.message.on("change", (_e, cx) => { view.typed = true; view.problem = ""; cx.notify(); });
  view.message.focus();
  cx.timer.after(100, () => view.message.focus());
  if (checking()) return;
  cx.spawn(async (cx) => {
    try {
      const r = await exec("git", ["--no-optional-locks", "status", "--short"], { cwd: folder });
      view.files = r.code === 0 ? r.stdout.split("\n").filter(Boolean) : [];
    } catch { view.files = []; }
    cx.notify();
  });
  view.drafting = true;
  cx.spawn(async (cx) => {
    try {
      const draft = (await ask(argv, folder, messagePrompt(pull, thread, check))).trim().replace(/^```\w*\n?|\n?```$/g, "").trim();
      // What the person wrote meanwhile stays.
      if (!view.message.value().trim()) { view.message.set_value(draft); view.typed = false; }
    } catch (e) {
      view.draftError = String(e?.message ?? e);
    }
    view.drafting = false;
    cx.notify();
  });
}

function commit(view, cx) {
  const { folder, thread } = props().commit, message = commitMessage(view.message.value(), thread?.url);
  if (!message) { view.problem = "Write a message first."; cx.notify(); return; }
  if (view.busy) return;
  view.busy = true;
  view.problem = "";
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const add = await inCheckout(folder, "git", ["add", "-A"]);
      if (add.code !== 0) throw new Error(add.stderr.trim() || "git add failed.");
      // Hooks may run here: give them time.
      const made = await inCheckout(folder, "git", ["commit", "-m", message], { timeout: 600000 });
      if (made.code !== 0) throw new Error((made.stderr.trim() || made.stdout.trim()).split("\n").slice(-12).join("\n") || "git commit failed.");
      setShared(COMMITTED, { at: Date.now() });
      notify({ title: "Committed the fix", body: message.split("\n")[0] });
      closeOverlay(props().overlay);
    } catch (e) {
      view.problem = String(e?.message ?? e);
      view.busy = false;
      cx.notify();
    }
  });
}

export function renderCommit(view) {
  const t = theme(), { pull, thread, check } = props().commit, overlay = props().overlay;
  const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).flex_none().items_center().rounded(8)
    .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
    .hover((s) => s.opacity(0.88)).on_click(action).child(text);
  const mono = settings().font_family ?? "JetBrains Mono";
  return v_flex().id("review-commit").track_focus(view.handle)
    .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(overlay); cx.stop_propagation(); } })
    .size_full().p(18).gap(8).bg(t.popover).text_color(t.foreground)
    .child(h_flex().items_center().child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child("Commit the fix"))
      .child(div().text_size(11).text_color(t.dim).child("Esc")))
    .child(div().text_size(11.5).text_color(t.dim).truncate().child(`${pull.repo}#${pull.number} · ${thread ? `${thread.path}${thread.line ? `:${thread.line}` : ""}` : check.name}`))
    .child(v_flex().id("commit-files").flex_none().max_h(120).px(8).py(5).rounded(7).bg(t.background).border_1().border_color(t.border).overflow_y_scrollbar()
      .font_family(mono).text_size(11).text_color(t.muted)
      .children(view.files === null ? [div().child("Reading the checkout…")] : view.files.length ? view.files.map((line) => div().whitespace_nowrap().child(line))
        : [div().text_color(t.blocked).child("Nothing is uncommitted here.")]))
    .child(div().text_size(11.5).text_color(t.dim).child("Everything listed is committed, under your name. Edit the message:"))
    .child(div().flex_1().min_h(0).rounded(9).border_1().border_color(t.accent).bg(t.background).font_family(mono).text_size(12.5)
      .child(Textarea.new(view.message).size_full().p(8).text_color(t.foreground)))
    .when(Boolean(thread), (el) => el.child(div().font_family(mono).text_size(11).text_color(t.dim).truncate().child(`${TRAILER}: ${thread.url}`)))
    .child(h_flex().gap(8).items_center()
      .child(h_flex().flex_1().min_w(0).gap(6).items_center().text_size(11.5)
        .when(Boolean(view.drafting), (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).spin(900).text_color(t.dim)).child(div().text_color(t.dim).child("Claude is drafting a message…")))
        .when(!view.drafting && Boolean(view.problem || view.draftError), (el) => el.child(div().min_w(0).text_color(t.blocked).child(view.problem || `No draft: ${view.draftError}`))))
      .child(button("commit-cancel", "Cancel", false, () => closeOverlay(overlay)))
      .child(button("commit-go", view.busy ? "Committing…" : "Commit", true, (_e, cx) => commit(view, cx))));
}
