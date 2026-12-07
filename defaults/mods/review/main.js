// Pull requests, read from GitHub with the person's read-only token.
//
// Props: { view: "pulls" } lists the person's open pull requests (theirs, and
// the ones they review) and says which one each open space is on.
// { view: "panel" } is the shown space's pull request beside its panes (panel.js).
// { commit: { … } } is the dialog that commits a review thread's fix (commit.js).
// { respond: { … } } is the dialog that replies on a review thread (respond.js),
// { respondAll: { … } } the one that replies on every fixed thread (respond-all.js).
// { token: { owners, space } } is the dialog that takes a token: for one of
// those owners (the shown space's, first by default) or for the rest.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, panes, exec, theme, run, props, shared, setShared, window, checking, openOverlay, closeOverlay, notify } from "herdr";
import { lists, saveToken } from "./github.js";
import { initPanel, renderPanel } from "./panel.js";
import { initCommit, renderCommit } from "./commit.js";
import { initRespond, renderRespond } from "./respond.js";
import { initRespondAll, renderRespondAll } from "./respond-all.js";
import { expiring, ownersOf, pickPull, pullKey, pullsFor, remotesOf } from "./shape.js";

// Which pull each open space is on, for every mod: { [space id]: { key, repo, number, role, ci, unresolved, folder, others, pending } },
// `key` null and `pending` the pulls to pick from ({ key, repo, number, title }) while several match.
const SPACES = "review.spaces";
// The pull a person picked for a folder on several: { [folder]: "owner/name#n" }.
const CHOICE = "review.choice";
// A pull to go to, for the projects mod, which knows the checkouts: { repo, number, head, at }.
const OPEN = "projects.pull.open";
// A token was saved in the dialog, for the list to ask again: { at }.
const TOKEN = "review.token";
// When the lists were last asked for, so the panel knows whether anything matches spaces to pulls.
const ALIVE = "review.alive";

const icon = (name, size = 14) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s, all) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return all.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder || null;
}

async function checkout(folder) {
  const git = (args) => exec("git", ["--no-optional-locks", ...args], { cwd: folder });
  const [remotes, branch] = await Promise.all([git(["remote", "-v"]), git(["branch", "--show-current"])]);
  return remotes.code === 0 && branch.code === 0 ? { remotes: remotesOf(remotes.stdout), branch: branch.stdout.trim() } : null;
}

const expiryText = (token) => `The GitHub token for ${token.owner === "*" ? "everything else" : token.owner} ${token.days <= 0 ? "expires today" : token.days === 1 ? "expires tomorrow" : `expires in ${token.days} days`}`;

export default class Review extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    if (props()?.commit) return initCommit(this, cx);
    if (props()?.respond) return initRespond(this, cx);
    if (props()?.respondAll) return initRespondAll(this, cx);
    const dialog = props()?.token;
    if (dialog) {
      this.owner = dialog.owners[0] ?? "*";
      this.input = InputState.new({ value: "", placeholder: "github_pat_…" });
      this.input.set_masked(true);
      this.input.on("change", (_e, cx) => { this.problem = ""; cx.notify(); });
      this.input.on("submit", (_e, cx) => this.save(cx));
      this.input.focus();
      cx.timer.after(100, () => this.input.focus());
      return;
    }
    if (props()?.view === "panel") return initPanel(this, cx);
    this.pulls = { mine: [], reviewing: [] };
    this.checkouts = new Map();
    this.saved = shared(TOKEN)?.at;
    if (checking()) return;
    this.refresh(cx);
    // Reviews and checks move on their own; only while someone can see the list.
    cx.timer.every(300000, (cx) => {
      if (window()?.active !== false) this.refresh(cx);
    });
  }

  // `rendering`: asked from render, which already shows what this sets.
  refresh(cx, rendering = false) {
    if (this.loading) return;
    this.loading = true;
    if (!rendering) cx.notify();
    cx.spawn(async (cx) => {
      try {
        setShared(ALIVE, Date.now());
        this.pulls = await lists();
        this.warn();
        this.error = null;
      } catch (e) {
        this.error = { message: String(e?.message ?? e), setup: Boolean(e?.setup) };
      }
      this.loading = false;
      this.matched = null; // the spaces are matched again against the new lists
      cx.notify();
    });
  }

  // A toast for each token about to stop working, once a day; the list says it all along.
  warn() {
    const today = new Date().toDateString();
    let said = {};
    try { said = JSON.parse(localStorage.getItem("expiry.said") ?? "{}"); } catch {}
    for (const token of expiring(this.pulls.tokens ?? [], Date.now())) {
      if (said[token.owner] === today) continue;
      said[token.owner] = today;
      notify({ title: expiryText(token), body: "Make a new one on GitHub and add it with the + beside Pull requests.", level: "warning" });
    }
    localStorage.setItem("expiry.said", JSON.stringify(said));
  }

  // Each open space's checkout (its remotes and branch, asked of git when the
  // space or its branch changes) against the lists.
  match(cx) {
    const all = panes(), local = spaces().filter((s) => !s.machine);
    const now = JSON.stringify([local.map((s) => [s.id, place(s, all), s.branch]), shared(CHOICE) ?? null]);
    if (now === this.matched || this.matching) return;
    this.matching = true;
    cx.spawn(async (cx) => {
      const pulls = [...this.pulls.mine, ...this.pulls.reviewing], choice = shared(CHOICE) ?? {}, found = {};
      let waited = false;
      for (const space of local) {
        const folder = place(space, all);
        if (!folder) continue;
        const key = `${folder}\n${space.branch ?? ""}`;
        if (!this.checkouts.has(key)) {
          waited = true;
          try { this.checkouts.set(key, await checkout(folder)); } catch { this.checkouts.set(key, null); }
        }
        const matches = pullsFor(this.checkouts.get(key), pulls), { pull, pending } = pickPull(matches, choice[folder]);
        if (pull) found[space.id] = { key: pullKey(pull), repo: pull.repo, number: pull.number, role: pull.role, ci: pull.ci, unresolved: pull.unresolved, folder, others: matches.length - 1, pending: [] };
        else if (pending.length) found[space.id] = { key: null, folder, pending: pending.map((p) => ({ key: pullKey(p), repo: p.repo, number: p.number, title: p.title })) };
      }
      this.matched = now;
      this.matching = false;
      if (JSON.stringify(shared(SPACES) ?? {}) !== JSON.stringify(found)) setShared(SPACES, found);
      if (waited) cx.notify(); // with every checkout known this still runs inside render, which may not ask for another
    });
  }

  // Its space when one is on it; else the projects mod finds or makes its checkout.
  open(pull) {
    const on = Object.entries(shared(SPACES) ?? {}).find(([, at]) => at.key === pullKey(pull));
    if (on && spaces().some((s) => s.id === on[0])) run("space.select", { id: on[0] });
    else setShared(OPEN, { repo: pull.repo, number: pull.number, head: pull.head, at: Date.now() });
  }

  // The dialog that takes a token, offered for the shown space's owners first.
  addToken(cx) {
    cx.spawn(async () => {
      const space = spaces().find((s) => s.active && !s.machine), folder = space && place(space, panes());
      let at = null;
      try { at = folder ? await checkout(folder) : null; } catch {}
      openOverlay({ mod: "review", kind: "dialog", width: 480, height: 400, props: { token: { owners: ownersOf(at?.remotes), space: space?.name ?? null } } });
    });
  }

  // The dialog's Save. The list is another copy of this mod: it hears through TOKEN.
  save(cx) {
    const token = this.input.value().trim();
    if (!token) { this.problem = "Paste the token first."; cx.notify(); return; }
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        await saveToken(this.owner, token);
        setShared(TOKEN, { at: Date.now() });
        closeOverlay(props().overlay);
      } catch (e) {
        this.problem = `Couldn't save it: ${e?.message ?? e}`;
        this.busy = false;
        cx.notify();
      }
    });
  }

  dialog() {
    const t = theme(), { owners, space } = props()?.token, overlay = props().overlay;
    const step = (text) => div().text_size(11.5).text_color(t.dim).child(text);
    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((s) => s.opacity(0.88)).on_click(action).child(text);
    const choice = (owner, text) => h_flex().id(`token-for-${owner}`).h(28).px(8).gap(8).items_center().rounded(7).cursor_pointer()
      .text_size(12.5).text_color(this.owner === owner ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.owner = owner; cx.notify(); })
      .child(div().size(8).rounded(4).flex_none().border_1().border_color(this.owner === owner ? t.accent : t.dim).when(this.owner === owner, (el) => el.bg(t.accent)))
      .child(div().flex_1().min_w(0).truncate().child(text));
    return v_flex().id("review-token").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(overlay); cx.stop_propagation(); } })
      .size_full().p(18).gap(8).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child("GitHub token"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(step("Herdr reads pull requests with a token of yours. Make it read-only: GitHub › Settings › Developer settings › Fine-grained tokens › Generate new token."))
      .child(step("Resource owner: who owns the repositories (a token reads one owner). Repository permissions, all Read-only: Pull requests, Contents, Commit statuses, Actions (Metadata comes with them)."))
      .child(Input.new(this.input).h(36).flex_none().px(10).rounded(9).border_1().border_color(t.accent).bg(t.background).text_size(12.8).text_color(t.foreground))
      .child(div().pt(4).text_size(11.5).text_color(t.dim).child(owners.length ? `Use it for${space ? ` (${space} is on ${owners.join(", ")})` : ""}:` : "Use it for:"))
      .child(v_flex().id("token-owners").flex_1().min_h(0).overflow_y_scrollbar()
        .children(owners.map((owner) => choice(owner, `${owner}'s repositories`)))
        .child(choice("*", owners.length ? "Everything else" : "All repositories")))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.blocked).child(this.problem || ""))
        .child(button("token-cancel", "Cancel", false, () => closeOverlay(overlay)))
        .child(button("token-save", this.busy ? "Saving…" : "Save", true, (_e, cx) => this.save(cx))));
  }

  setup(t) {
    const step = (text) => div().text_size(12).text_color(t.muted).child(text);
    // Anything but the token (no network, GitHub down) is only said.
    if (!this.error.setup) return div().px(12).py(6).text_size(12).text_color(t.blocked).child(this.error.message);
    return v_flex().id("pulls-setup").flex_1().min_h(0).px(12).py(6).gap(8).overflow_y_scrollbar()
      .child(div().text_size(12).text_color(this.error.message !== "No token yet." ? t.blocked : t.muted).child(this.error.message))
      .child(step("Herdr reads pull requests with a read-only GitHub token of yours."))
      .child(h_flex().id("pulls-add-token").h(30).flex_none().px(12).justify_center().items_center().rounded(8).bg(t.solid).text_color(t.solid_foreground)
        .text_size(12.5).font_medium().cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => this.addToken(cx)).child("Add token"));
  }

  row(pull, t) {
    const ci = { success: t.ansi2, failure: t.ansi1, pending: t.ansi3 }[pull.ci];
    const on = Object.entries(shared(SPACES) ?? {}).find(([, at]) => at.key === pullKey(pull));
    const active = Boolean(on) && spaces().some((s) => s.id === on[0] && s.active);
    return v_flex().id(`pull-${pullKey(pull)}`).h(42).flex_none().px(10).justify_center().rounded(7)
      .text_color(on ? t.foreground : t.muted).when(active, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(`${pull.repo}#${pull.number}: ${pull.head} → ${pull.base}${on ? "" : " (no space on it yet)"}`)
      .on_click(() => this.open(pull))
      .child(h_flex().gap(7).items_center()
        .child(div().size(6).rounded(3).flex_none().when(Boolean(ci), (el) => el.bg(ci)).when(!ci, (el) => el.border_1().border_color(t.dim)))
        .child(div().flex_1().min_w(0).truncate().child(pull.title)))
      .child(h_flex().pl(13).gap(6).text_size(11).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(`${pull.repo.split("/").at(-1)} #${pull.number}${pull.draft ? " · draft" : ""}`))
        .when(pull.unresolved > 0, (el) => el.child(div().flex_none().text_color(t.blocked).child(`${pull.unresolved} unresolved`)))
        .when(pull.decision === "CHANGES_REQUESTED" && pull.unresolved === 0, (el) => el.child(div().flex_none().text_color(t.blocked).child("changes requested")))
        .when(pull.decision === "APPROVED", (el) => el.child(div().flex_none().text_color(t.ansi2).child("approved"))));
  }

  render(cx) {
    if (props()?.token) return this.dialog();
    if (props()?.commit) return renderCommit(this);
    if (props()?.respond) return renderRespond(this);
    if (props()?.respondAll) return renderRespondAll(this);
    if (props()?.view === "panel") return renderPanel(this, cx);
    const t = theme(), saved = shared(TOKEN);
    if (!checking() && saved?.at && saved.at !== this.saved) { this.saved = saved.at; this.refresh(cx, true); }
    if (!checking() && !this.loading && !this.error) this.match(cx);
    const section = (text) => div().flex_none().px(10).pt(10).pb(4).text_size(11).text_color(t.dim).child(text);
    const none = (text) => div().flex_none().px(10).py(4).text_size(12).text_color(t.dim).child(text);
    const head = h_flex().h(36).flex_none().pl(14).pr(8).items_center()
      .child(div().flex_1().text_size(12.5).font_medium().text_color(t.foreground).child("Pull requests"))
      .child(div().id("pulls-token").size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Add a GitHub token").on_click((_e, cx) => this.addToken(cx)).child(icon("plus", 13)))
      .child(div().id("pulls-refresh").size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Ask GitHub again").on_click((_e, cx) => this.refresh(cx))
        .child(this.loading ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900) : icon("clock", 13)));
    const body = this.error ? this.setup(t)
      : v_flex().id("pulls-list").flex_1().min_h(0).px(6).pb(6).gap(1).overflow_y_scrollbar()
        .children((this.pulls.problems ?? []).map((text) => div().flex_none().px(10).pt(6).text_size(11.5).text_color(t.blocked).child(text)))
        .children(expiring(this.pulls.tokens ?? [], Date.now()).map((token) => div().id(`pulls-expiring-${token.owner}`).flex_none().mx(4).mt(6).px(8).py(5).rounded(7).cursor_pointer()
          .text_size(11.5).text_color(t.ansi3).hover((s) => s.bg(t.hover)).tooltip("Add its replacement").on_click((_e, cx) => this.addToken(cx)).child(`${expiryText(token)}.`)))
        .child(section("Mine")).children(this.pulls.mine.map((p) => this.row(p, t)))
        .when(!this.pulls.mine.length, (el) => el.child(none(this.loading ? "Asking GitHub…" : "No open pull requests of yours.")))
        .child(section("Reviewing")).children(this.pulls.reviewing.map((p) => this.row(p, t)))
        .when(!this.pulls.reviewing.length, (el) => el.child(none(this.loading ? "Asking GitHub…" : "Nothing waiting for your review.")));
    return v_flex().id("pulls").size_full().min_w(0).bg(t.chrome).text_size(12.5).child(head).child(body);
  }
}
