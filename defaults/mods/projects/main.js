// Projects: the folders under one root folder, each a click away from an agent
// session there. Opened as a popup with props { menu: { name, path, argv } },
// it is one project's context menu.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, exec, home, theme, run, props, shared, setShared, pickFolder, knownAgents, openOverlay, closeOverlay, window, checking, layout } from "herdr";

// The root folder is the person's choice, kept with the other mod state.
const ROOT = "projects.root";
const BLOCK = "projects";
// Folders right under the root: "g" a repo, "d" a plain folder. A plain folder's
// repos follow it as "s" (`group/name`), so a folder of related checkouts shows them.
const SCAN = 'for d in "$1"/*/; do d=${d%/}; [ -d "$d" ] || continue; n=${d##*/}; if [ -e "$d/.git" ]; then printf "g\\0%s\\0" "$n"; else printf "d\\0%s\\0" "$n"; for s in "$d"/*/; do s=${s%/}; [ -e "$s/.git" ] && printf "s\\0%s\\0" "$n/${s##*/}"; done; fi; done; test -d "$1"';

const icon = (name, size = 14) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
const tilde = (path) => (path === home() || path.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path);

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s, all) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return all.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder || null;
}

// The space working in a project. A folder of checkouts is only its own space,
// not its checkouts'.
function spaceAt(project) {
  const all = panes();
  return spaces().find((s) => {
    if (s.machine) return false;
    const at = place(s, all);
    return at === project.path || (!project.group && Boolean(at?.startsWith(`${project.path}/`)));
  });
}

// A terminal in the project: a tab in its space, or a new space there.
function open(project, argv) {
  const space = spaceAt(project);
  const args = { folder: project.path, ...(argv ? { argv } : {}) };
  if (space) run("tab.new", { space: space.id, ...args });
  else run("space.new", args);
}

function menuItems(project) {
  const argv = project.argv ?? ["claude"];
  return [
    { label: "New session", icon: "plus", action: () => open(project, argv) },
    { label: "Resume session", icon: "clock", action: () => open(project, [...argv, "--continue"]) },
    { label: "Open terminal", icon: "terminal", action: () => open(project) },
  ];
}

export default class Projects extends View {
  init(_props, cx) {
    const menu = props()?.menu;
    if (menu) {
      this.at = 0;
      this.handle = cx.focus_handle();
      this.handle.focus();
      return;
    }
    this.projects = [];
    this.argv = ["claude"];
    if (checking()) return;
    this.scan(cx);
    // New checkouts show up without asking; only while someone can see them.
    cx.timer.every(30000, (cx) => {
      if (window()?.active !== false && !this.hidden) this.scan(cx);
    });
  }

  scan(cx) {
    const root = shared(ROOT);
    this.root = root;
    if (typeof root !== "string" || !root) {
      this.projects = [];
      this.error = null;
      return;
    }
    cx.spawn(async (cx) => {
      // programs.json may start Claude Code another way.
      knownAgents().then((agents) => { this.argv = agents.find((a) => a.key === "claude")?.run ?? ["claude"]; }, () => {});
      let projects = [], error = null;
      try {
        const r = await exec("sh", ["-c", SCAN, "projects", root]);
        if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot list this folder");
        const fields = r.stdout.split("\0");
        for (let i = 0; i + 1 < fields.length; i += 2) {
          const kind = fields[i], name = fields[i + 1];
          if (kind === "s") projects.at(-1).group = true;
          projects.push({ name: kind === "s" ? name.slice(name.indexOf("/") + 1) : name, path: `${root}/${name}`, repo: kind !== "d", nested: kind === "s" });
        }
      } catch (e) {
        error = String(e?.message ?? e);
      }
      if (this.root !== root) return;
      this.projects = projects;
      this.error = error;
      cx.notify();
    });
  }

  choose(cx) {
    cx.spawn(async (cx) => {
      const folder = await pickFolder({ prompt: "Use for projects" });
      if (folder) setShared(ROOT, folder.replace(/\/+$/, "") || "/");
      cx.notify();
    });
  }

  menu(cx) {
    const t = theme(), { menu: project, overlay } = props();
    const list = menuItems(project);
    const pick = (i) => { closeOverlay(overlay); list[i].action(); };
    return v_flex().id("project-menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") pick(this.at);
        else if (e.key === "escape") closeOverlay(overlay);
        else return;
        cx.notify();
      })
      .child(div().px(8).py(5).text_size(11).text_color(t.dim).truncate().child(project.name))
      .children(list.map((it, i) =>
        h_flex().id(`mi-${i}`).h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground)
          .when(i === this.at, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
          .on_click(() => pick(i))
          .child(icon(it.icon).text_color(t.muted)).child(div().flex_1().child(it.label))));
  }

  row(project, t) {
    const space = spaceAt(project);
    const stop = (_e, cx) => cx.stop_propagation();
    return h_flex().id(`project-${project.path}`).h(30).flex_none().pl(project.nested ? 28 : 10).pr(10).gap(8).rounded(7).items_center()
      .text_color(space ? t.foreground : t.muted).when(Boolean(space?.active), (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(space ? `Go to ${project.name}` : `Start a session in ${tilde(project.path)}`)
      // An open project is gone to; another session there is in its menu.
      .on_click(() => (space ? run("space.select", { id: space.id }) : open(project, this.argv)))
      .on_mouse_down("right", (e, cx) => {
        stop(e, cx);
        openOverlay({ mod: "projects", kind: "popup", width: 200, props: { menu: { name: project.name, path: project.path, group: project.group, argv: this.argv } } });
      })
      .child(icon(project.repo ? "git-branch" : "folder").text_color(t.dim))
      .child(div().flex_1().min_w(0).truncate().child(project.name))
      .when(Boolean(space), (el) => el.child(div().size(6).rounded(3).flex_none().bg(t[space.status] ?? t.idle)));
  }

  render(cx) {
    if (props()?.menu) return this.menu(cx);
    const t = theme(), root = shared(ROOT);
    this.hidden = (function find(n) { return !n ? null : n.id === BLOCK ? n : (n.children ?? []).map(find).find(Boolean) ?? null; })(layout())?.hidden === true;
    if (root !== this.root && !checking()) this.scan(cx);
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, name, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon(name));
    const head = h_flex().h(46).flex_none().pl(14).pr(8).gap(4).items_center()
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(12.5).font_medium().text_color(t.foreground).child("Projects"))
        .when(Boolean(root), (el) => el.child(div().text_size(11).text_color(t.dim).truncate().child(tilde(root ?? "")))))
      .when(Boolean(root), (el) => el.child(button("projects-root", "folder", "Change folder", (_e, cx) => this.choose(cx))))
      .child(button("projects-hide", "x", "Hide projects", () => run("layout.hide", { id: BLOCK })));
    const note = (text) => div().px(14).py(8).text_size(12).text_color(t.dim).child(text);
    const body = !root
      ? v_flex().p(14).gap(10)
        .child(div().text_size(12).text_color(t.muted).child("Pick the folder your projects live in."))
        .child(h_flex().id("projects-choose").h(30).px(10).gap(8).rounded(7).items_center().self_start().bg(t.raised).text_color(t.foreground)
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.choose(cx)).child(icon("folder")).child("Choose folder"))
      : this.error ? note(this.error)
      : this.projects.length === 0 ? note("No folders here.")
      : v_flex().id("projects-list").flex_1().min_h(0).px(6).pb(6).gap(1).overflow_y_scrollbar().children(this.projects.map((p) => this.row(p, t)));
    return v_flex().id("projects").size_full().min_w(0).bg(t.chrome).text_size(12.5).child(head).child(body);
  }
}
