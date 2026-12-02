// Pull requests, read from GitHub with the person's read-only token.
//
// Props: { view: "pulls" } lists the person's open pull requests (theirs, and
// the ones they review) and says which one each open space is on.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, exec, home, appHome, theme, run, props, shared, setShared, window, checking } from "herdr";
import { lists, TOKEN_FILE } from "./github.js";
import { pickPull, pullKey, pullsFor, remotesOf } from "./shape.js";

// Which pull each open space is on, for every mod: { [space id]: { key, repo, number, role, ci, unresolved, pending } }.
const SPACES = "review.spaces";
// The pull a person picked for a folder on several: { [folder]: "owner/name#n" }.
const CHOICE = "review.choice";
// A pull to go to, for the projects mod, which knows the checkouts: { repo, number, head, at }.
const OPEN = "projects.pull.open";

const icon = (name, size = 14) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
const tilde = (path) => (path === home() || path.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path);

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

export default class Review extends View {
  init(_props, cx) {
    this.pulls = { mine: [], reviewing: [] };
    this.checkouts = new Map();
    if (checking()) return;
    this.refresh(cx);
    // Reviews and checks move on their own; only while someone can see the list.
    cx.timer.every(300000, (cx) => {
      if (window()?.active !== false) this.refresh(cx);
    });
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        this.pulls = await lists();
        this.error = null;
      } catch (e) {
        this.error = { message: String(e?.message ?? e), setup: Boolean(e?.setup) };
      }
      this.loading = false;
      this.matched = null; // the spaces are matched again against the new lists
      cx.notify();
    });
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
      for (const space of local) {
        const folder = place(space, all);
        if (!folder) continue;
        const key = `${folder}\n${space.branch ?? ""}`;
        if (!this.checkouts.has(key)) {
          try { this.checkouts.set(key, await checkout(folder)); } catch { this.checkouts.set(key, null); }
        }
        const { pull, pending } = pickPull(pullsFor(this.checkouts.get(key), pulls), choice[folder]);
        if (pull) found[space.id] = { key: pullKey(pull), repo: pull.repo, number: pull.number, role: pull.role, ci: pull.ci, unresolved: pull.unresolved, pending: 0 };
        else if (pending.length) found[space.id] = { key: null, pending: pending.length };
      }
      this.matched = now;
      this.matching = false;
      if (JSON.stringify(shared(SPACES) ?? {}) !== JSON.stringify(found)) setShared(SPACES, found);
      cx.notify();
    });
  }

  // Its space when one is on it; else the projects mod finds or makes its checkout.
  open(pull) {
    const on = Object.entries(shared(SPACES) ?? {}).find(([, at]) => at.key === pullKey(pull));
    if (on && spaces().some((s) => s.id === on[0])) run("space.select", { id: on[0] });
    else setShared(OPEN, { repo: pull.repo, number: pull.number, head: pull.head, at: Date.now() });
  }

  setup(t) {
    const step = (text) => div().text_size(12).text_color(t.muted).child(text);
    // Anything but the token (no network, GitHub down) is only said.
    if (!this.error.setup) return div().px(12).py(6).text_size(12).text_color(t.blocked).child(this.error.message);
    return v_flex().id("pulls-setup").flex_1().min_h(0).px(12).py(6).gap(7).overflow_y_scrollbar()
      .child(div().text_size(12).text_color(this.error.message !== "No token yet." ? t.blocked : t.muted).child(this.error.message))
      .child(step("Herdr reads pull requests with a token of yours. Make it read-only:"))
      .child(step("1. GitHub › Settings › Developer settings › Fine-grained tokens › Generate new token."))
      .child(step("2. Repository access: the repositories you work on. Permissions, all Read-only: Pull requests, Contents, Checks, Commit statuses, Actions, Metadata."))
      .child(step(`3. Save the token as the only line of ${tilde(appHome())}/${TOKEN_FILE}, then ask again.`));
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
    const t = theme();
    if (!checking() && !this.loading && !this.error) this.match(cx);
    const section = (text) => div().flex_none().px(10).pt(10).pb(4).text_size(11).text_color(t.dim).child(text);
    const none = (text) => div().flex_none().px(10).py(4).text_size(12).text_color(t.dim).child(text);
    const head = h_flex().h(36).flex_none().pl(14).pr(8).items_center()
      .child(div().flex_1().text_size(12.5).font_medium().text_color(t.foreground).child("Pull requests"))
      .child(div().id("pulls-refresh").size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Ask GitHub again").on_click((_e, cx) => this.refresh(cx))
        .child(this.loading ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900) : icon("clock", 13)));
    const body = this.error ? this.setup(t)
      : v_flex().id("pulls-list").flex_1().min_h(0).px(6).pb(6).gap(1).overflow_y_scrollbar()
        .child(section("Mine")).children(this.pulls.mine.map((p) => this.row(p, t)))
        .when(!this.pulls.mine.length, (el) => el.child(none(this.loading ? "Asking GitHub…" : "No open pull requests of yours.")))
        .child(section("Reviewing")).children(this.pulls.reviewing.map((p) => this.row(p, t)))
        .when(!this.pulls.reviewing.length, (el) => el.child(none(this.loading ? "Asking GitHub…" : "Nothing waiting for your review.")));
    return v_flex().id("pulls").size_full().min_w(0).bg(t.chrome).text_size(12.5).child(head).child(body);
  }
}
