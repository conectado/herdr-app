// The dialog that replies on a review thread: props { respond: { folder, argv,
// pull: { repo, number }, thread: { id, path, line, comments }, commit } }.
// Claude drafts the reply, the person edits it (or writes their own while it
// drafts), and Send posts it on GitHub as them. Nothing is posted otherwise.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { theme, props, setShared, closeOverlay, notify, checking } from "herdr";
import { ask, askSession, FROM_SESSION, replyPrompt } from "./ask.js";
import { reply } from "./github.js";

// A reply was posted, for the panel to ask GitHub again: { at }.
const REPLIED = "review.replied";

export function initRespond(view, cx) {
  const { folder, argv, pull, thread, commit, session } = props().respond;
  view.message = TextareaState.new({ value: "", placeholder: "Your reply", rows: 8 });
  view.message.on("change", (_e, cx) => { view.problem = ""; cx.notify(); });
  view.message.focus();
  cx.timer.after(100, () => view.message.focus());
  if (checking()) return;
  view.drafting = true;
  cx.spawn(async (cx) => {
    try {
      // The session that worked on the thread drafts it when it can; else a run that reads the code afresh.
      let draft = null;
      if (session) {
        try { draft = (await askSession(argv, session, replyPrompt(pull, thread, commit) + FROM_SESSION)).trim(); view.from = "session"; } catch (e) { view.aside = String(e?.message ?? e); }
      }
      if (!draft) draft = (await ask(argv, folder, replyPrompt(pull, thread, commit))).trim();
      if (!view.message.value().trim()) view.message.set_value(draft); // what the person wrote meanwhile stays
    } catch (e) {
      view.draftError = String(e?.message ?? e);
    }
    view.drafting = false;
    cx.notify();
  });
}

function send(view, cx) {
  const { pull, thread } = props().respond, body = view.message.value().trim();
  if (!body) { view.problem = "Write the reply first."; cx.notify(); return; }
  if (view.busy) return;
  view.busy = true;
  view.problem = "";
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      await reply(pull.repo, thread.id, body);
      setShared(REPLIED, { at: Date.now() });
      notify({ title: "Reply posted", body: `${thread.path.split("/").at(-1)}${thread.line ? `:${thread.line}` : ""}` });
      closeOverlay(props().overlay);
    } catch (e) {
      view.problem = String(e?.message ?? e);
      view.busy = false;
      cx.notify();
    }
  });
}

export function renderRespond(view) {
  const t = theme(), { pull, thread } = props().respond, overlay = props().overlay, last = thread.comments.at(-1);
  const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).flex_none().items_center().rounded(8)
    .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
    .hover((s) => s.opacity(0.88)).on_click(action).child(text);
  return v_flex().id("review-respond").track_focus(view.handle)
    .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(overlay); cx.stop_propagation(); } })
    .size_full().p(18).gap(8).bg(t.popover).text_color(t.foreground)
    .child(h_flex().items_center().child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child("Reply on GitHub"))
      .child(div().text_size(11).text_color(t.dim).child("Esc")))
    .child(div().text_size(11.5).text_color(t.dim).truncate().child(`${pull.repo}#${pull.number} · ${thread.path}${thread.line ? `:${thread.line}` : ""}`))
    .child(div().flex_none().max_h(64).overflow_hidden().px(8).py(5).rounded(7).bg(t.background).border_1().border_color(t.border).text_size(11.5).text_color(t.muted)
      .child(`${last.author}: ${last.body.replace(/\s+/g, " ").slice(0, 320)}`))
    .child(div().flex_1().min_h(0).rounded(9).border_1().border_color(t.accent).bg(t.background).text_size(12.5)
      .child(Textarea.new(view.message).size_full().p(8).text_color(t.foreground)))
    .child(h_flex().gap(8).items_center()
      .child(h_flex().flex_1().min_w(0).gap(6).items_center().text_size(11.5)
        .when(Boolean(view.drafting), (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).spin(900).text_color(t.dim)).child(div().text_color(t.dim).child(props().respond.session && !view.aside ? "The space's session is drafting a reply…" : "Claude is drafting a reply…")))
        .when(!view.drafting && Boolean(view.problem || view.draftError), (el) => el.child(div().min_w(0).text_color(t.blocked).child(view.problem || `No draft: ${view.draftError}`)))
        .when(!view.drafting && !view.problem && !view.draftError, (el) => el.child(div().min_w(0).truncate().text_color(t.dim).child(`${view.from === "session" ? "Drafted by the space's session. " : view.aside ? "Drafted afresh (the session couldn't be asked). " : ""}Posted under your name when you press Send.`))))
      .child(button("respond-cancel", "Cancel", false, () => closeOverlay(overlay)))
      .child(button("respond-go", view.busy ? "Sending…" : "Send", true, (_e, cx) => send(view, cx))));
}
