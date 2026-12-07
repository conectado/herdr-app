// The dialog that replies on every fixed thread at once: props { respondAll:
// { folder, argv, pull: { repo, number }, items: [{ thread: { id, path, line,
// comments }, commit, session }] } }. Claude drafts a reply per thread, the
// person reads and edits each (or leaves one out), and Send posts the ones
// left in on GitHub as them. Nothing is posted otherwise.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { theme, props, setShared, closeOverlay, notify, checking } from "herdr";
import { ask, askSession, FROM_SESSION, replyPrompt } from "./ask.js";
import { reply } from "./github.js";

// A reply was posted, for the panel to ask GitHub again: { at }.
const REPLIED = "review.replied";
// Drafts asked for at a time.
const AT_ONCE = 3;

const where = (thread) => `${thread.path.split("/").at(-1)}${thread.line ? `:${thread.line}` : ""}`;

export function initRespondAll(view, cx) {
  const { folder, argv, pull, items } = props().respondAll;
  view.replies = items.map((item) => {
    const message = TextareaState.new({ value: "", placeholder: "Your reply", rows: 4 });
    const entry = { ...item, message, drafting: !checking(), skip: false, sent: false, problem: "" };
    message.on("change", (_e, cx) => { entry.problem = ""; view.problem = ""; cx.notify(); });
    return entry;
  });
  if (checking()) return;
  const waiting = [...view.replies];
  const draft = async (entry, cx) => {
    try {
      // The session that worked on the thread drafts it when it can; else a run that reads the code afresh.
      let text = null;
      if (entry.session) {
        try { text = (await askSession(argv, entry.session, replyPrompt(pull, entry.thread, entry.commit) + FROM_SESSION)).trim(); } catch {}
      }
      if (!text) text = (await ask(argv, folder, replyPrompt(pull, entry.thread, entry.commit))).trim();
      if (!entry.message.value().trim()) entry.message.set_value(text); // what the person wrote meanwhile stays
    } catch (e) {
      entry.problem = `No draft: ${String(e?.message ?? e)}`;
    }
    entry.drafting = false;
    cx.notify();
  };
  for (let i = 0; i < AT_ONCE; i++) {
    cx.spawn(async (cx) => { for (let entry = waiting.shift(); entry; entry = waiting.shift()) await draft(entry, cx); });
  }
}

const going = (view) => view.replies.filter((r) => !r.skip && !r.sent);

function send(view, cx) {
  const { pull } = props().respondAll, list = going(view);
  if (view.busy || !list.length) return;
  if (list.some((r) => r.drafting)) { view.problem = "Wait for the drafts, or leave out the ones still being written."; cx.notify(); return; }
  const empty = list.filter((r) => !r.message.value().trim());
  if (empty.length) { for (const r of empty) r.problem = "Write the reply, or leave this one out."; cx.notify(); return; }
  view.busy = true;
  view.problem = "";
  cx.notify();
  cx.spawn(async (cx) => {
    let posted = 0;
    // One after another: a refusal stops at that thread's own reply, the rest still go.
    for (const r of list) {
      try {
        await reply(pull.repo, r.thread.id, r.message.value().trim());
        r.sent = true;
        posted += 1;
      } catch (e) {
        r.problem = String(e?.message ?? e);
      }
      cx.notify();
    }
    if (posted) setShared(REPLIED, { at: Date.now() });
    view.busy = false;
    if (posted === list.length) {
      notify({ title: posted === 1 ? "Reply posted" : `${posted} replies posted`, body: `${pull.repo}#${pull.number}` });
      closeOverlay(props().overlay);
    } else {
      view.problem = `${list.length - posted} of ${list.length} could not be posted.`;
    }
    cx.notify();
  });
}

export function renderRespondAll(view) {
  const t = theme(), { pull } = props().respondAll, overlay = props().overlay, list = going(view), drafting = view.replies.filter((r) => r.drafting).length;
  const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).flex_none().items_center().rounded(8)
    .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
    .hover((s) => s.opacity(0.88)).on_click(action).child(text);
  const card = (r, i) => {
    const last = r.thread.comments.at(-1), off = r.skip || r.sent;
    return v_flex().flex_none().rounded(8).border_1().border_color(r.problem ? t.blocked : t.border).overflow_hidden()
      .child(h_flex().h(28).flex_none().px(8).gap(8).items_center().bg(t.raised).text_size(11.5)
        .child(div().flex_none().font_medium().text_color(off ? t.dim : t.foreground).tooltip(r.thread.path).child(where(r.thread)))
        .child(div().flex_none().text_color(t.dim).child(`fixed in ${r.commit}`))
        .child(div().flex_1())
        .when(r.drafting && !off, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).spin(900).text_color(t.dim)).child(div().flex_none().text_color(t.dim).child("drafting…")))
        .when(r.sent, (el) => el.child(div().flex_none().text_color(t.ansi2).child("posted")))
        .when(!r.sent, (el) => el.child(div().id(`respond-all-skip-${i}`).flex_none().px(6).rounded(5).border_1().border_color(t.border).text_color(t.muted).cursor_pointer()
          .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { if (view.busy) return; r.skip = !r.skip; r.problem = ""; view.problem = ""; cx.notify(); }).child(r.skip ? "Put back" : "Leave out"))))
      .child(div().px(10).pt(6).text_size(11.5).text_color(t.muted).truncate().child(`${last.author}: ${last.body.replace(/\s+/g, " ").slice(0, 240)}`))
      .when(!off, (el) => el.child(div().mx(8).my(6).h(104).flex_none().rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12.5)
        .child(Textarea.new(r.message).size_full().p(7).text_color(t.foreground))))
      .when(off, (el) => el.child(div().px(10).py(6).text_size(11.5).text_color(t.dim).child(r.sent ? r.message.value().trim().replace(/\s+/g, " ").slice(0, 200) : "Left out: nothing is posted here.")))
      .when(Boolean(r.problem), (el) => el.child(div().px(10).pb(6).text_size(11.5).text_color(t.blocked).child(r.problem)));
  };
  return v_flex().id("review-respond-all").track_focus(view.handle)
    .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(overlay); cx.stop_propagation(); } })
    .size_full().p(18).gap(8).bg(t.popover).text_color(t.foreground)
    .child(h_flex().items_center().child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child("Reply on the fixed threads"))
      .child(div().text_size(11).text_color(t.dim).child("Esc")))
    .child(div().text_size(11.5).text_color(t.dim).truncate().child(`${pull.repo}#${pull.number} · read each reply, change it or leave it out, then send`))
    .child(v_flex().id("respond-all-list").flex_1().min_h(0).gap(8).overflow_y_scrollbar().children(view.replies.map(card)))
    .child(h_flex().gap(8).items_center()
      .child(div().flex_1().min_w(0).text_size(11.5).text_color(view.problem ? t.blocked : t.dim)
        .child(view.problem || (drafting ? `Claude is drafting ${drafting === 1 ? "a reply" : `${drafting} replies`}…` : "Posted under your name when you press Send.")))
      .child(button("respond-all-cancel", list.length || view.busy ? "Cancel" : "Close", false, () => closeOverlay(overlay)))
      .child(button("respond-all-go", view.busy ? "Sending…" : `Send ${list.length}`, true, (_e, cx) => send(view, cx))));
}
