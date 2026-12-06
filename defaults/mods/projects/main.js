// Projects: the folders under one root folder, and the spaces working in each.
// A project's first space is its own checkout; every further space is a git
// worktree of it (of each of its repos, for a folder of repos), removed again
// when its space closes.
//
// Props: none for the panel; { menu } for a context menu popup;
// { create: { project } } for the new-space dialog; { clone: {} } for the
// dialog that clones a repository into the root.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, panes, terminals, machines, exec, hc, home, appHome, readTextFile, theme, run, props, shared, setShared, pickFolder, knownAgents, openOverlay, closeOverlay, notify, window, checking, layout } from "herdr";
import { cloneTarget } from "./clone.js";
import { branchList, branchNamed, matchBranches, mergeBranches, worktreeAdd } from "./branches.js";
import { CLAUDE } from "./agent.js";
import { agentChoice, agentChips, setAgent } from "./agent-ui.js";

// The root folder is the person's choice, kept with the other mod state.
const ROOT = "projects.root";
// A cloud session picked in its menu, for the panel to add: { title, at }.
const ADD = "projects.cloud.add";
// A pull request to go to, from the review mod: { repo, number, head, at }.
const PULL = "projects.pull.open";
// A folder whose last session to pick up, from the menu: { folder, space, at }.
const RESUME = "projects.resume";
// Set when a repository was cloned into the root, so the panel lists it at once.
const CLONED = "projects.cloned";
// Set when the agent to start was picked in the column's menu.
const AGENT = "projects.agent";
// The review mod's: the pull a folder is on, and the pull each open space is on.
const CHOICE = "review.choice", PULLS = "review.spaces";
const repoOf = (url) => { const m = /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url ?? ""); return m ? `${m[1]}/${m[2]}`.toLowerCase() : null; };
const BLOCK = "projects";
// Folders right under the root: "g" a repo, "d" a plain folder, each "s" after
// it a repo inside that folder (a project of several repos). After a repo, a
// "w" for each of its worktrees still on disk (git keeps their paths in
// .git/worktrees/<name>/gitdir, absolute or relative to that folder).
const SCAN = 't() { for g in "$1/.git/worktrees"/*/gitdir; do [ -f "$g" ] || continue; p=; IFS= read -r p < "$g" || [ -n "$p" ] || continue; case "$p" in /*) p=${p%/.git} ;; *) p=$(cd "${g%/*}/${p%/.git}" 2>/dev/null && pwd) || continue ;; esac; [ -d "$p" ] && printf "w\\0%s\\0" "$p"; done; }; '
  + 'for d in "$1"/*/; do d=${d%/}; [ -d "$d" ] || continue; n=${d##*/}; if [ -e "$d/.git" ]; then printf "g\\0%s\\0" "$n"; t "$d"; else printf "d\\0%s\\0" "$n"; for s in "$d"/*/; do s=${s%/}; [ -e "$s/.git" ] && printf "s\\0%s\\0" "${s##*/}" && t "$s"; done; fi; done; test -d "$1"';

const icon = (name, size = 14) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
const tilde = (path) => (path === home() || path.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path);
const inside = (path, dir) => path === dir || path.startsWith(`${dir}/`);
const stop = (_e, cx) => cx.stop_propagation();

// Where the worktree mod puts checkouts too: <worktrees.directory>/<project>/<name>.
async function worktreeRoot() {
  const raw = await readTextFile(`${appHome()}/settings.json`);
  const directory = (raw === null ? {} : JSON.parse(raw))?.worktrees?.directory ?? "~/.herdr/worktrees";
  if (typeof directory !== "string" || !directory.trim()) throw new Error("worktrees.directory must be a non-empty path.");
  const path = directory === "~" || directory.startsWith("~/") ? home() + directory.slice(1) : directory;
  if (!path.startsWith("/")) throw new Error("worktrees.directory must be an absolute path or start with ~/.");
  return path.replace(/\/+$/, "");
}

// A branch as a folder name, as the worktree mod spells it.
const slug = (branch) => branch.normalize("NFC").replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "");

async function git(cwd, args) {
  const r = await exec("git", args, { cwd, timeout: 600_000 });
  return { ok: r.code === 0, err: (r.stderr || r.stdout || "").trim() };
}

const checkout = (project, repo) => (repo ? `${project.path}/${repo}` : project.path);

// Each repo's branches, local and its remotes', the last committed to first.
async function readBranches(project) {
  const lists = new Map();
  for (const repo of project.repos) {
    const r = await exec("git", ["for-each-ref", "--sort=-committerdate", "--format=%(refname)", "refs/heads", "refs/remotes"], { cwd: checkout(project, repo) });
    lists.set(repo, r.code === 0 ? branchList(r.stdout) : []);
  }
  return lists;
}

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s, all) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return all.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder || null;
}

// A project's checkouts and the spaces in them: { name, folder, managed, space }.
// Its own checkout (name null) comes first and shows only with a space; each
// worktree shows once per space in it, or once without one. `managed` ones
// are under <worktrees.directory>/<project>, where this mod makes and removes them.
// A worktree space stays one while its first terminal wanders elsewhere.
function checkoutsOf(project, wt, all) {
  const base = wt && `${wt}/${project.name}`;
  const managed = (path) => Boolean(base) && path !== base && inside(path, base);
  const trees = new Map();
  for (const path of project.trees) {
    const name = managed(path) ? path.slice(base.length + 1).split("/")[0] : path.split("/").at(-1);
    const folder = managed(path) ? `${base}/${name}` : path;
    trees.set(folder, { name, folder, managed: managed(path) });
  }
  const out = [], used = new Set();
  for (const space of spaces()) {
    if (space.machine) continue;
    const at = place(space, all), places = [at, space.folder].filter(Boolean);
    // The deepest worktree wins: one may sit inside the project folder.
    const tree = [...trees.values()].filter((c) => places.some((p) => inside(p, c.folder))).sort((a, b) => b.folder.length - a.folder.length)[0];
    const fresh = !tree && places.find(managed); // made a moment ago, not scanned yet
    if (tree) { used.add(tree.folder); out.push({ ...tree, space }); }
    else if (fresh) { const name = fresh.slice(base.length + 1).split("/")[0]; out.push({ name, folder: `${base}/${name}`, managed: true, space }); }
    else if (at && inside(at, project.path)) out.push({ name: null, folder: project.path, managed: false, space });
  }
  for (const tree of trees.values()) if (!used.has(tree.folder)) out.push({ ...tree, space: null });
  return out.sort((a, b) => Number(Boolean(a.name)) - Number(Boolean(b.name)) || Number(!a.space) - Number(!b.space) || (a.name ?? "").localeCompare(b.name ?? ""));
}

// A terminal in a folder: a tab in the space already there, or a new space.
function open(folder, space, argv) {
  const args = { folder, ...(argv ? { argv } : {}) };
  if (space) run("tab.new", { space, ...args });
  else run("space.new", args);
}

function menuItems({ project, space, argv, agent }) {
  const folder = space?.folder ?? project.path, id = space?.id;
  return [
    { label: agent && agent.key !== CLAUDE.key ? `New ${agent.name} session` : "New session", icon: "plus", action: () => open(folder, id, agent?.run ?? argv) },
    { label: "Resume last session", icon: "clock", action: () => setShared(RESUME, { folder, space: id ?? null, at: Date.now() }) },
    { label: "Sessions…", icon: "layers", action: () => openOverlay({ mod: "projects", kind: "dialog", width: 560, height: 440, props: { sessions: { project, space, argv } } }) },
    { label: "Open terminal", icon: "terminal", action: () => open(folder, id) },
    ...(project.repos.length ? [{ label: "New space", icon: "git-branch", separated: true, action: () => create(project) }] : []),
    ...(id ? [{ label: space.managed ? "Close and remove worktree" : "Close space", icon: "x", separated: !project.repos.length, action: () => run("space.close", { id, confirmed: true }) }] : []),
  ];
}

// Claude Code keeps a folder's sessions in ~/.claude/projects/<the path with
// every other character a dash>/<id>.jsonl, the title in "ai-title" records
// (a name the person gave in "custom-title"). Newest first, "id\tmtime\ttitle".
const SESSIONS = 'cd "$1" 2>/dev/null || exit 0; ls -t -- *.jsonl 2>/dev/null | head -40 | while IFS= read -r f; do '
  + 'title() { grep -o "\\"$1\\":\\"[^\\"\\\\]*\\(\\\\.[^\\"\\\\]*\\)*\\"" "$f" | tail -1 | cut -d: -f2-; }; '
  + 't=$(title customTitle); [ -n "$t" ] || t=$(title aiTitle); printf "%s\\t%s\\t%s\\n" "${f%.jsonl}" "$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f")" "$t"; done';

const sessionsDir = (folder) => `${home()}/.claude/projects/${folder.replace(/[^A-Za-z0-9]/g, "-")}`;


// The sessions Claude Code runs in the background, { [session id]: short id }:
// `--continue` and `--resume` refuse those, `claude attach` opens them.
async function background(argv) {
  try {
    const r = await exec(argv[0], [...argv.slice(1), "agents", "--json"]);
    return Object.fromEntries(JSON.parse(r.stdout).filter((a) => a.kind === "background" && a.sessionId).map((a) => [a.sessionId, a.id ?? a.sessionId]));
  } catch { return {}; }
}

// What picks up a folder's last session, or null when it has none.
async function lastSession(folder, argv) {
  const r = await exec("sh", ["-c", 'cd "$1" 2>/dev/null && ls -t -- *.jsonl 2>/dev/null | head -1', "sessions", sessionsDir(folder)]);
  const id = r.stdout.trim().replace(/\.jsonl$/, "");
  if (!id) return null;
  const held = (await background(argv))[id];
  return held ? [...argv, "attach", held] : [...argv, "--continue"];
}
async function sessionsIn(folder) {
  const r = await exec("sh", ["-c", SESSIONS, "sessions", sessionsDir(folder)]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot read the sessions.");
  return r.stdout.split("\n").filter(Boolean).map((line) => {
    const [id, at, ...rest] = line.split("\t");
    let title = "";
    try { title = JSON.parse(rest.join("\t")); } catch {}
    return { id, at: Number(at) || 0, title: title || "Untitled session" };
  });
}

// The title of each folder's latest Claude Code session: one line per folder,
// the JSON string as the session file has it, or empty.
const TITLES = 'for d in "$@"; do f=$(ls -t -- "$d"/*.jsonl 2>/dev/null | head -1); t=; if [ -n "$f" ]; then for k in customTitle aiTitle; do '
  + '[ -n "$t" ] || t=$(grep -o "\\"$k\\":\\"[^\\"\\\\]*\\(\\\\.[^\\"\\\\]*\\)*\\"" "$f" | tail -1 | cut -d: -f2-); done; fi; printf "%s\\n" "$t"; done';

async function latestTitles(folders) {
  const titles = new Map();
  if (!folders.length) return titles;
  const r = await exec("sh", ["-c", TITLES, "titles", ...folders.map(sessionsDir)]);
  r.stdout.split("\n").slice(0, folders.length).forEach((line, i) => {
    try { if (line) titles.set(folders[i], JSON.parse(line)); } catch {}
  });
  return titles;
}

// What a space's Claude Code session calls itself now: its terminal's title,
// less the status glyph, unless that is only a path or the program's name.
function liveTitle(space, all) {
  const tabs = new Set(space.tabs.map((tab) => tab.id));
  const lead = all.find((p) => tabs.has(p.tab) && p.program?.agent);
  const raw = (lead?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, "").trim();
  return raw && !/^[~/]|^[A-Za-z]:\\/.test(raw) && raw !== lead.terminal && raw !== lead.program.name && raw.toLowerCase() !== lead.program.key ? raw : "";
}

// The rows of Claude Code's cloud session picker, as it draws them:
// " ❯ 1. 11h ago  Remote Control  The session's title".
function cloudRows(screen) {
  return screen.split("\n").map((line) => line.match(/^\s*(?:❯\s*)?(\d+)\.\s+(.+?)\s{2,}(.+?)\s{2,}(.+?)\s*$/))
    .filter(Boolean).map(([, n, updated, origin, title]) => ({ n: Number(n), updated, origin, title }));
}

// Claude Code has no command that lists cloud sessions: its own picker
// (`claude --teleport`) runs in a terminal nobody sees and its rows are read
// off the screen. In a repo it lists that repo's sessions, elsewhere all of
// them. Fills `into`: { terminal, rows, state: "ready" | "trust" | "failed", message }.
// The terminal is left running, at the picker: the caller presses its keys or ends it.
async function openPicker(folder, argv, cx, into) {
  Object.assign(into, { terminal: null, rows: [], state: "failed", message: "" });
  let screen = "";
  try {
    const started = await hc(["run", "--bg", "--json", "--no-parent", "--cwd", folder, "--", ...argv, "--teleport"]);
    if (started.code !== 0) throw new Error(started.stderr.trim() || started.stdout.trim() || "Cannot start Claude Code.");
    into.terminal = JSON.parse(started.stdout).address;
    for (let i = 0; i < 60; i++) {
      await cx.sleep(500);
      screen = (await hc(["read", into.terminal, "--lines", "80"])).stdout || screen;
      const rows = cloudRows(screen);
      if (rows.length && screen.includes("Select a session")) return Object.assign(into, { rows, state: "ready" });
      // Claude Code asks before it works in a folder it hasn't been told to trust.
      if (/trust this folder/i.test(screen)) return Object.assign(into, { state: "trust" });
      if (i > 3 && !terminals().some((t) => t.address === into.terminal && t.state === "live")) break;
    }
  } catch (e) {
    screen = String(e?.message ?? e);
  }
  // What Claude Code said instead: not signed in, no sessions.
  into.message = screen.split("\n").map((line) => line.trim()).filter(Boolean).slice(-3).join(" ") || "Claude Code did not show its cloud sessions.";
  return into;
}

const newId = () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");

// Picks the picker's row `index`, then makes its terminal a new tab of the
// space: labels put a terminal in a space, and an id Herdr doesn't know yet
// makes a new one.
async function adoptPicked(terminal, index, space) {
  const pressed = await hc(["keys", terminal, ...Array(index).fill("down"), "enter"]);
  if (pressed.code !== 0) throw new Error(pressed.stderr.trim() || "Cannot reach Claude Code's picker.");
  const labeled = await hc(["label", terminal, `herdr.space=${space ?? `sp${newId()}`}`, `herdr.tab=tb${newId()}`]);
  if (labeled.code !== 0) throw new Error(labeled.stderr.trim() || "Cannot add it to the space.");
}

const ago = (s) => {
  const d = Date.now() / 1000 - s;
  return d < 3600 ? `${Math.max(1, Math.round(d / 60))}m` : d < 86400 ? `${Math.round(d / 3600)}h` : d < 86400 * 60 ? `${Math.round(d / 86400)}d` : `${Math.round(d / 86400 / 30)}mo`;
};

// The projects under a root: [{ name, path, repos, trees }]. `repos`: "" is the
// project folder itself, else folders inside it; `trees`: its repos' worktrees.
async function listProjects(root) {
  const r = await exec("sh", ["-c", SCAN, "projects", root]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Cannot list this folder");
  let projects = [];
  const fields = r.stdout.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const kind = fields[i], name = fields[i + 1];
    if (kind === "s") projects.at(-1).repos.push(name);
    else if (kind === "w") projects.at(-1).trees.push(name);
    else projects.push({ name, path: `${root}/${name}`, repos: kind === "g" ? [""] : [], trees: [] });
  }
  // A worktree is part of its repo's project, wherever it sits.
  const trees = new Set(projects.flatMap((p) => p.trees));
  projects = projects.filter((p) => !(p.repos[0] === "" && trees.has(p.path)));
  for (const p of projects) p.repos = p.repos.filter((repo) => !repo || !trees.has(`${p.path}/${repo}`));
  return projects;
}

function create(project) {
  openOverlay({ mod: "projects", kind: "dialog", width: 440, height: 420, props: { create: { project } } });
}

function clone() {
  openOverlay({ mod: "projects", kind: "dialog", width: 440, height: 264, props: { clone: {} } });
}

export default class Projects extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.handle = cx.focus_handle();
    this.agents = { list: [], chosen: CLAUDE };
    if (p.menu) {
      this.at = 0;
      this.handle.focus();
      if (p.menu.agents && !checking()) cx.spawn(async (cx) => { this.agents = await agentChoice(); this.at = Math.max(0, this.agents.list.findIndex((a) => a.key === this.agents.chosen.key)); cx.notify(); });
      return;
    }
    if ((p.create || p.clone) && !checking()) cx.spawn(async (cx) => { this.agents = await agentChoice(); cx.notify(); });
    if (p.sessions) {
      this.at = 0;
      this.handle.focus();
      if (checking()) return;
      const folder = p.sessions.space?.folder ?? p.sessions.project.path;
      this.cloud = { state: "loading", rows: [] };
      cx.spawn(async (cx) => {
        try { [this.sessions, this.held] = await Promise.all([sessionsIn(folder), background(p.sessions.argv)]); }
        catch (e) { this.sessions = []; this.error = String(e?.message ?? e); }
        cx.notify();
      });
      cx.spawn(async (cx) => { await this.loadCloud(folder, p.sessions.argv, cx); cx.notify(); });
      return;
    }
    if (p.clone) {
      this.text = "";
      this.input = InputState.new({ value: "", placeholder: "git URL, or owner/repo on GitHub" });
      this.input.on("change", (_e, cx) => { this.text = this.input.value(); this.error = ""; cx.notify(); });
      this.input.on("submit", (_e, cx) => this.cloneRepo(cx));
      this.input.focus();
      cx.timer.after(100, () => this.input.focus());
      return;
    }
    if (p.create) {
      // Opened for a folder (the Spaces sidebar): its project is looked up here.
      if (!p.create.project && !checking()) {
        this.finding = true;
        cx.spawn(async (cx) => {
          try {
            const root = shared(ROOT), folder = p.create.folder;
            if (typeof root !== "string" || !root) throw new Error("Choose the projects folder in the Projects column first.");
            const [projects, wt] = await Promise.all([listProjects(root), worktreeRoot()]);
            this.project = projects.find((q) => inside(folder, q.path) || q.trees.some((tree) => inside(folder, tree)) || inside(folder, `${wt}/${q.name}`)) ?? null;
            if (!this.project) this.error = `${tilde(folder)} is not in a project under ${tilde(root)}.`;
            else if (!this.project.repos.length) this.error = `${this.project.name} has no git repository to make a worktree of.`;
            else this.loadBranches(this.project, cx);
          } catch (e) {
            this.error = String(e?.message ?? e);
          }
          this.finding = false;
          cx.notify();
        });
      }
      this.text = "";
      this.branches = new Map();
      if (p.create.project && !checking()) this.loadBranches(p.create.project, cx);
      this.input = InputState.new({ value: "", placeholder: "branch name, new or existing" });
      this.input.on("change", (_e, cx) => { this.text = this.input.value(); this.error = ""; cx.notify(); });
      this.input.on("submit", (_e, cx) => this.createSpace(cx));
      this.input.focus();
      cx.timer.after(100, () => this.input.focus());
      return;
    }
    this.projects = [];
    this.argv = ["claude"];
    this.tracked = new Map();
    this.cloud = { rows: [] };
    this.added = shared(ADD)?.at; // one picked before this start is not picked again
    this.pulled = shared(PULL)?.at;
    this.resumed = shared(RESUME)?.at;
    this.cloned = shared(CLONED);
    this.picked = shared(AGENT);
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
      agentChoice().then((choice) => { this.agents = choice; cx.notify(); }, () => {});
      let projects = [], error = null;
      try {
        this.wt = await worktreeRoot();
        projects = await listProjects(root);
      } catch (e) {
        error = String(e?.message ?? e);
      }
      // A session's folder is the checkout, or the folder holding a project's several.
      const folders = [...new Set(projects.flatMap((p) => [p.path, ...p.trees, ...p.trees.filter((tree) => this.wt && inside(tree, `${this.wt}/${p.name}`) && tree !== `${this.wt}/${p.name}`)
        .map((tree) => `${this.wt}/${p.name}/${tree.slice(this.wt.length + p.name.length + 2).split("/")[0]}`)]))];
      let titles = this.titles ?? new Map();
      try { titles = await latestTitles(folders); } catch {}
      if (this.root !== root) return;
      this.titles = titles;
      this.projects = projects;
      this.error = error;
      cx.notify();
    });
  }

  // A click picks up where the folder left off: its last session, or a first
  // one. Only Claude Code's sessions are known; another agent starts anew.
  start(folder, cx, space = null, resume = false) {
    cx.spawn(async () => {
      let last = null;
      try { this.agents = await agentChoice(); } catch {}
      if (this.agents.chosen.key !== CLAUDE.key && !resume) return open(folder, space, this.agents.chosen.run);
      try { last = await lastSession(folder, this.argv); } catch {}
      open(folder, space, last ?? this.argv);
    });
  }

  choose(cx) {
    cx.spawn(async (cx) => {
      const folder = await pickFolder({ prompt: "Use for projects" });
      if (folder) setShared(ROOT, folder.replace(/\/+$/, "") || "/");
      cx.notify();
    });
  }

  // A worktree space that closed takes its worktree along. Only once this
  // computer's spaces are known: an unread layout looks like every space gone.
  track(groups, cx) {
    const local = machines().find((m) => m.name === null);
    if (local && local.layout !== "ready") return;
    const all = panes(), open = new Set(spaces().map((s) => s.id));
    for (const { project, list } of groups) {
      for (const { space, name, folder, managed } of list) {
        if (!space || !managed) continue;
        const tabs = new Set(space.tabs.map((tab) => tab.id));
        this.tracked.set(space.id, { project, name, folder, terminals: all.filter((p) => p.terminal && tabs.has(p.tab)).map((p) => p.terminal) });
      }
    }
    for (const [id, gone] of this.tracked) {
      if (open.has(id)) continue;
      this.tracked.delete(id);
      cx.spawn(async (cx) => this.retire(gone, cx));
    }
  }

  // Never forced: a worktree with uncommitted work stays, and so does every branch.
  async retire({ project, name, folder, terminals: closing }, cx) {
    // Closing the space queues the kills. Wait for its programs to stop writing.
    const deadline = Date.now() + 10_000, ended = new Set(closing);
    while (Date.now() < deadline && terminals().some((t) => t.state === "live" && ended.has(t.address))) await cx.sleep(50);
    const errors = [];
    for (const repo of project.repos) {
      const tree = repo ? `${folder}/${repo}` : folder;
      if ((await exec("test", ["-e", `${tree}/.git`])).code !== 0) continue;
      const r = await git(repo ? `${project.path}/${repo}` : project.path, ["worktree", "remove", tree]);
      if (!r.ok) errors.push(r.err || `git worktree remove failed for ${tree}`);
    }
    if (!errors.length && project.repos.some(Boolean)) await exec("rmdir", [folder]);
    if (errors.length) notify({ title: `Kept the worktree ${name}`, body: `${tilde(folder)} still has work in it: ${errors[0]}`, level: "warning" });
    else notify({ title: `Removed the worktree ${name}`, body: `${project.name}: its branch is kept.` });
    this.scan(cx);
  }

  // The dialog's branches to pick from: what the repos have now, then again
  // once their remotes were asked (quietly: offline only means an older list).
  loadBranches(project, cx) {
    cx.spawn(async (cx) => {
      this.branches = await readBranches(project);
      this.fetching = true;
      cx.notify();
      await Promise.all(project.repos.map((repo) => exec("env", ["GIT_TERMINAL_PROMPT=0", "GIT_SSH_COMMAND=ssh -o BatchMode=yes", "git", "fetch", "--quiet", "--all"], { cwd: checkout(project, repo), timeout: 60_000 }).catch(() => {})));
      this.branches = await readBranches(project);
      this.fetching = false;
      cx.notify();
    });
  }

  createSpace(cx) {
    if (this.busy) return;
    const project = props().create.project ?? this.project, argv = this.agents.chosen.run, typed = this.text.trim();
    if (!project?.repos.length) return;
    if (!slug(typed)) { this.error = "Type a branch name."; return cx.notify(); }
    this.busy = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        // "origin/x" typed is the branch x, in every repo and in the folder's name.
        const lists = await readBranches(project), branch = branchNamed(mergeBranches([...lists.values()]), typed)?.name ?? typed;
        const folder = `${await worktreeRoot()}/${project.name}/${slug(branch)}`;
        for (const repo of project.repos) {
          const r = await git(checkout(project, repo), worktreeAdd(lists.get(repo), branch, repo ? `${folder}/${repo}` : folder).args);
          if (!r.ok) throw new Error(r.err || "git worktree add failed.");
        }
        run("space.new", { folder, argv });
        closeOverlay(props().overlay);
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.busy = false;
      cx.notify();
    });
  }

  // Clones into the root and opens the checkout as a space with a session.
  cloneRepo(cx) {
    if (this.busy) return;
    const target = cloneTarget(this.text), root = shared(ROOT);
    if (!target) { this.error = "Type a git URL, or owner/repo for one on GitHub."; return cx.notify(); }
    if (typeof root !== "string" || !root) { this.error = "Choose the projects folder in the Projects column first."; return cx.notify(); }
    this.busy = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const folder = `${root}/${target.name}`;
        if ((await exec("test", ["-e", folder])).code === 0) throw new Error(`${tilde(folder)} already exists.`);
        // Nobody can answer a prompt here: a clone that needs one fails instead of waiting.
        const r = await exec("env", ["GIT_TERMINAL_PROMPT=0", "GIT_SSH_COMMAND=ssh -o BatchMode=yes", "git", "clone", "--", target.url, folder], { timeout: 600_000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "git clone failed.").trim().split("\n").slice(-3).join(" "));
        setShared(CLONED, Date.now());
        run("space.new", { folder, argv: this.agents.chosen.run });
        closeOverlay(props().overlay);
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.busy = false;
      cx.notify();
    });
  }

  resume(session) {
    const { project, space, argv } = props().sessions;
    if (!session) return;
    closeOverlay(props().overlay);
    const held = this.held?.[session.id];
    open(space?.folder ?? project.path, space?.id, held ? [...argv, "attach", held] : [...argv, "--resume", session.id]);
  }

  // The dialog's picker is the repo's own: picking a row presses the same
  // keys there, and that terminal becomes a tab of the space.
  async loadCloud(folder, argv, cx) {
    const cloud = this.cloud;
    await openPicker(folder, argv, cx, cloud);
    if (cloud.state === "trust") Object.assign(cloud, { state: "failed", message: "Claude Code asks to trust this folder first: start a session here once." });
  }

  attach(row, cx) {
    const cloud = this.cloud;
    if (cloud.busy) return;
    cloud.busy = true;
    cx.spawn(async (cx) => {
      const { space } = props().sessions;
      try {
        await adoptPicked(cloud.terminal, cloud.rows.indexOf(row), space?.id);
        cloud.adopted = true;
        if (space?.id) run("space.select", { id: space.id });
        closeOverlay(props().overlay);
      } catch (e) {
        this.error = String(e?.message ?? e);
        cloud.busy = false;
        cx.notify();
      }
    });
  }

  // The panel's list is everyone's: every cloud session, read from the picker
  // run in the projects folder, which is no repo. Its terminal ends at once.
  refreshCloud(cx) {
    const cloud = this.cloud, root = shared(ROOT);
    if (cloud.loading || typeof root !== "string" || !root) return;
    cloud.loading = true;
    cx.spawn(async (cx) => {
      const got = {};
      await openPicker(root, this.argv, cx, got);
      if (got.terminal) await hc(["kill", got.terminal]);
      this.cloud = { ...got, at: Date.now(), loading: false, all: cloud.all };
      cx.notify();
    });
  }

  // Adds a cloud session to the shown space: the picker again, this time in
  // the space's folder, where Claude Code lists only that repo's sessions. A
  // session of another repo isn't among them, and is refused here.
  addCloud(title, cx) {
    const space = spaces().find((s) => s.active && !s.machine), folder = space && place(space, panes());
    if (!folder) return notify({ title: "Open a space first", body: "A cloud session is added to the space you are in.", level: "warning" });
    if (this.adding) return;
    this.adding = title;
    cx.notify();
    cx.spawn(async (cx) => {
      const got = {};
      try {
        await openPicker(folder, this.argv, cx, got);
        const index = got.rows.findIndex((row) => row.title === title);
        if (got.state !== "ready" || index < 0) {
          throw new Error(got.state === "trust" ? "Claude Code asks to trust this folder first: start a session here once."
            : got.state === "ready" || !got.message ? `It is not a session of ${space.name}'s repository. Open a space in its project and add it there.` : got.message);
        }
        await adoptPicked(got.terminal, index, space.id);
        got.terminal = null;
      } catch (e) {
        notify({ title: `Couldn't add "${title}"`, body: String(e?.message ?? e), level: "warning" });
      }
      if (got.terminal) await hc(["kill", got.terminal]);
      this.adding = null;
      cx.notify();
    });
  }

  // The picker's terminal goes with the dialog, unless it became a tab.
  async close() {
    const cloud = this.cloud;
    if (cloud?.terminal && !cloud.adopted) await exec("hc", ["kill", cloud.terminal]);
  }

  sessionList() {
    const t = theme(), { project, space } = props().sessions, overlay = props().overlay, cloud = this.cloud;
    const where = space?.name ? `${project.name} / ${space.name}` : project.name;
    const local = this.sessions ?? [];
    const items = [...cloud.rows.map((r) => ({ key: `cloud-${r.n}`, cloud: true, title: r.title, note: `${r.origin} · ${r.updated}`, pick: (cx) => this.attach(r, cx) })),
      ...local.map((s) => ({ key: `local-${s.id}`, title: s.title, note: ago(s.at), pick: () => this.resume(s) }))];
    const heading = (text) => div().flex_none().px(10).pt(8).pb(3).text_size(11).text_color(t.dim).child(text);
    const note = (text, color = t.muted) => div().flex_none().px(10).py(4).text_size(12).text_color(color).child(text);
    const row = (it, i) => h_flex().id(`session-${it.key}`).h(34).flex_none().px(10).gap(10).rounded(7).items_center().cursor_pointer()
      .when(i === this.at, (el) => el.bg(t.selected)).when(i !== this.at, (el) => el.hover((st) => st.bg(t.hover)))
      .on_click((_e, cx) => it.pick(cx))
      .child(div().flex_1().min_w(0).truncate().child(it.title))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(it.note));
    return v_flex().id("project-sessions").track_focus(this.handle)
      .on_key_down((e, cx) => {
        const n = items.length;
        if (e.key === "escape") closeOverlay(overlay);
        else if (e.key === "enter") items[this.at]?.pick(cx);
        else if ((e.key === "down" || e.key === "up") && n) this.at = (this.at + (e.key === "down" ? 1 : n - 1)) % n;
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .size_full().p(16).gap(6).bg(t.popover).text_size(13).text_color(t.foreground)
      .child(h_flex().items_center().child(div().flex_1().min_w(0).truncate().font_semibold().child(`Claude Code sessions in ${where}`))
        .child(div().flex_none().text_size(11).text_color(t.dim).child("Esc")))
      .when(Boolean(this.error), (el) => el.child(note(this.error, t.blocked)))
      .child(v_flex().id("project-session-rows").flex_1().min_h(0).gap(1).overflow_y_scrollbar()
        .child(heading("In the cloud"))
        .when(cloud.state === "loading", (el) => el.child(note("Asking Claude Code…")))
        .when(cloud.state === "failed", (el) => el.child(note(cloud.message)))
        .children(items.map((it, i) => (it.cloud ? row(it, i) : null)).filter(Boolean))
        .child(heading("On this computer"))
        .when(this.sessions === undefined, (el) => el.child(note("…")))
        .when(this.sessions?.length === 0, (el) => el.child(note("No sessions here yet.")))
        .children(items.map((it, i) => (it.cloud ? null : row(it, i))).filter(Boolean)));
  }

  dialog() {
    const t = theme(), cloning = Boolean(props().clone), project = props().create?.project ?? this.project ?? { name: "…", repos: [] }, overlay = props().overlay;
    const target = cloning ? cloneTarget(this.text) : null, root = shared(ROOT);
    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((s) => s.opacity(0.88)).on_click(action).child(text);
    const what = project.repos.length > 1 ? `a worktree of ${project.repos.join(" and ")}` : "a worktree";
    // What Create does with the typed branch, per repo when they differ.
    const typed = this.text.trim(), all = cloning ? [] : mergeBranches([...this.branches.values()]), offered = matchBranches(all, typed);
    const branch = branchNamed(all, typed)?.name ?? typed;
    const says = (plan) => (plan.from === "local" ? "an existing branch" : plan.from ? `a new branch tracking ${plan.from}` : "a new branch from HEAD");
    const plans = cloning ? [] : project.repos.map((repo) => ({ repo, text: says(worktreeAdd(this.branches.get(repo) ?? [], branch, "")) }));
    const plan = !typed || !plans.length ? (this.fetching ? "Asking the remotes for their branches…" : "")
      : plans.every((p) => p.text === plans[0].text) ? `${plans[0].text[0].toUpperCase()}${plans[0].text.slice(1)}.` : plans.map((p) => `${p.repo}: ${p.text}`).join("; ");
    const pick = (b) => h_flex().id(`pc-branch-${b.name}`).h(26).flex_none().px(8).gap(8).rounded(6).items_center().cursor_pointer()
      .when(b.name === branch, (el) => el.bg(t.selected)).when(b.name !== branch, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { this.input.set_value(b.name); this.text = b.name; this.error = ""; this.input.focus(); cx.notify(); })
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(b.name))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(b.local ? "local" : b.remote));
    return v_flex().id("project-create").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(overlay); cx.stop_propagation(); } })
      .size_full().p(18).gap(10).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child(cloning ? "Clone a repository" : `New space in ${project.name}`))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_size(11.5).text_color(t.dim).child(cloning
        ? `Clones it into ${tilde(`${typeof root === "string" ? root : ""}/${target?.name ?? "<name>"}`)} and starts a session there.`
        : `Makes ${what} on this branch, an existing one or a new one, and starts a session there.`))
      .child(Input.new(this.input).h(36).px(10).rounded(9).border_1().border_color(t.accent).bg(t.background).text_size(12.8).text_color(t.foreground))
      .when(this.agents.list.length > 1, (el) => el.child(agentChips(t, "pc-agent", this.agents.list, this.agents.chosen, (agent, _e, cx) => { this.agents.chosen = agent; cx.notify(); })))
      .when(!cloning, (el) => el.child(v_flex().id("pc-branches").flex_1().min_h(0).gap(1).overflow_y_scrollbar().children(offered.map(pick))))
      .child(div().when(cloning, (el) => el.flex_1().min_h(0)).when(!cloning, (el) => el.flex_none().min_h(16)).text_size(11.5).text_color(this.error ? t.blocked : t.dim)
        .child(this.error || (this.busy ? (cloning ? "Cloning…" : "Creating…") : plan)))
      .child(h_flex().gap(8).justify_end()
        .child(button("pc-cancel", "Cancel", false, () => closeOverlay(overlay)))
        .child(cloning ? button("pc-clone", "Clone", true, (_e, cx) => this.cloneRepo(cx)) : button("pc-create", "Create", true, (_e, cx) => this.createSpace(cx))));
  }

  menu() {
    const t = theme(), { menu, overlay } = props();
    const list = menu.agents ? this.agents.list.map((agent) => ({ label: agent.name, icon: agent.key === this.agents.chosen.key ? "check" : "square", agent }))
      : menu.cloud ? [{ label: "Add to space", icon: "plus", action: () => setShared(ADD, { title: menu.cloud.title, at: Date.now() }) }] : menuItems(menu);
    // The pick is written before the popup goes: nothing runs for a closed one.
    const choose = (agent) => setAgent(agent.key).then(() => setShared(AGENT, Date.now()), (e) => notify({ title: "Couldn't change the agent", body: String(e?.message ?? e), level: "warning" })).then(() => closeOverlay(overlay));
    const pick = (i) => { if (!list[i]) return; if (list[i].agent) return void choose(list[i].agent); closeOverlay(overlay); list[i].action(); };
    return v_flex().id("project-menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(overlay);
        else if (!list.length) return;
        else if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") pick(this.at);
        else return;
        cx.notify();
      })
      .child(div().px(8).py(5).text_size(11).text_color(t.dim).truncate().child(menu.agents ? "Start sessions with" : menu.cloud ? menu.cloud.title : menu.space?.name ? `${menu.project.name} / ${menu.space.name}` : menu.project.name))
      .children(list.map((it, i) => v_flex()
        .when(Boolean(it.separated), (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(h_flex().id(`mi-${i}`).h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground)
          .when(i === this.at, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
          .on_click(() => pick(i))
          .child(icon(it.icon).text_color(t.muted)).child(div().flex_1().child(it.label)))));
  }

  // A pull request picked in the review mod's list: its branch's checkout,
  // found among the projects' repos by their remotes, or made as a worktree
  // (the branch fetched from the pull itself, so a fork's works too).
  openPull(want, cx) {
    if (this.opening) return;
    this.opening = true;
    cx.spawn(async (cx) => {
      try {
        const repo = want.repo.toLowerCase();
        let found = null;
        for (const project of this.projects) {
          for (const name of project.repos) {
            const main = name ? `${project.path}/${name}` : project.path;
            const r = await exec("git", ["remote", "-v"], { cwd: main });
            const remote = r.code === 0 && r.stdout.split("\n").map((line) => line.trim().split(/\s+/)).find(([, url]) => repoOf(url) === repo)?.[0];
            if (remote) { found = { project, name, main, remote }; break; }
          }
          if (found) break;
        }
        if (!found) throw new Error(`No project in ${tilde(this.root ?? "")} has ${want.repo} as a remote.`);
        const list = await exec("git", ["worktree", "list", "--porcelain"], { cwd: found.main });
        let folder = list.stdout.split(/\n\n+/).map((block) => block.split("\n")).find((lines) => lines.includes(`branch refs/heads/${want.head}`))?.[0]?.slice(9);
        if (!folder) {
          if (!(await git(found.main, ["show-ref", "--verify", "--quiet", `refs/heads/${want.head}`])).ok) {
            const fetched = await git(found.main, ["fetch", found.remote, `pull/${want.number}/head:${want.head}`]);
            if (!fetched.ok) throw new Error(fetched.err || "git fetch failed.");
          }
          const base = `${await worktreeRoot()}/${found.project.name}/${slug(want.head)}`;
          folder = found.name ? `${base}/${found.name}` : base;
          const added = await git(found.main, ["worktree", "add", folder, want.head]);
          if (!added.ok) throw new Error(added.err || "git worktree add failed.");
          notify({ title: `Made a worktree for #${want.number}`, body: tilde(folder) });
        }
        setShared(CHOICE, { ...(shared(CHOICE) ?? {}), [folder]: `${repo}#${want.number}` });
        const all = panes(), space = spaces().find((s) => !s.machine && place(s, all) === folder);
        if (space) run("space.select", { id: space.id });
        else this.start(folder, cx);
        this.scan(cx);
      } catch (e) {
        notify({ title: `Couldn't open #${want.number}`, body: String(e?.message ?? e), level: "warning" });
      }
      this.opening = false;
    });
  }

  cloudMenu(row) {
    openOverlay({ mod: "projects", kind: "popup", width: 230, props: { menu: { cloud: { title: row.title } } } });
  }

  openMenu(project, entry) {
    const space = entry && { id: entry.space?.id, name: entry.name, folder: entry.folder, managed: entry.managed };
    openOverlay({ mod: "projects", kind: "popup", width: 230, props: { menu: { project, space, argv: this.argv, agent: this.agents.chosen } } });
  }

  // A project with its spaces and its worktrees under it.
  rows(project, list, t) {
    const all = panes(), titles = this.titles ?? new Map(), pulls = shared(PULLS) ?? {}, tasks = shared("asana.spaces") ?? {};
    // A name, then what its session is about, dimmer and first to give way.
    const named = (name, title, strong = false) => [
      div().flex_shrink_0().max_w(170).truncate().when(strong, (el) => el.font_medium()).child(name),
      div().flex_1().min_w(0).truncate().text_color(t.dim).child(title ? `(${title})` : ""),
    ];
    const live = list.filter((entry) => entry.space), own = live.find((entry) => !entry.name);
    const status = ["blocked", "done", "working", "idle"].find((s) => live.some((entry) => entry.space.status === s));
    const head = h_flex().id(`project-${project.path}`).h(30).flex_none().pl(10).pr(6).gap(8).rounded(7).items_center()
      .text_color(live.length ? t.foreground : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(own ? tilde(project.path) : `Resume the last session in ${tilde(project.path)}`)
      // Its own checkout: go there, or start working there.
      .on_click((_e, cx) => (own ? run("space.select", { id: own.space.id }) : this.start(project.path, cx)))
      .on_mouse_down("right", (e, cx) => { stop(e, cx); this.openMenu(project, own); })
      .child(icon(project.repos.length ? "git-branch" : "folder").text_color(t.dim))
      .children(named(project.name, live.length ? "" : titles.get(project.path), live.length > 0))
      .when(Boolean(status) && live.every((entry) => !entry.space.active), (el) => el.child(div().size(6).rounded(3).flex_none().bg(t[status])))
      .when(project.repos.length > 0, (el) => el.child(div().id(`project-new-${project.path}`).size(22).flex_none().flex().items_center().justify_center().rounded(5)
        .text_color(t.dim).hover((s) => s.bg(t.raised).text_color(t.foreground)).tooltip("New space (a worktree)")
        .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); create(project); }).child(icon("plus", 13))));
    return [head, ...list.map((entry) => {
      const { space } = entry;
      // A worktree nobody is in: a click starts working there.
      if (!space) return h_flex().id(`project-tree-${entry.folder}`).h(28).flex_none().pl(30).pr(10).gap(8).rounded(7).items_center()
        .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(`Resume the last session in ${tilde(entry.folder)}`)
        .on_click((_e, cx) => this.start(entry.folder, cx))
        .on_mouse_down("right", (e, cx) => { stop(e, cx); this.openMenu(project, entry); })
        .children(named(entry.name, titles.get(entry.folder)));
      return h_flex().id(`project-space-${space.id}`).h(28).flex_none().pl(30).pr(10).gap(8).rounded(7).items_center()
        .text_color(space.active ? t.foreground : t.muted).when(space.active, (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tilde(entry.folder))
        .on_click(() => run("space.select", { id: space.id }))
        .on_mouse_down("right", (e, cx) => { stop(e, cx); this.openMenu(project, entry); })
        .children(named(entry.name ?? space.branch ?? "main checkout", liveTitle(space, all) || titles.get(entry.folder)))
        // The pull request this checkout is on, as the review mod found it: red when its checks fail.
        .when(Boolean(pulls[space.id]), (el) => el.child(div().flex_none().text_size(11).text_color(pulls[space.id].ci === "failure" ? t.ansi1 : t.dim)
          .child(pulls[space.id].key ? `#${pulls[space.id].number}` : `${pulls[space.id].pending.length} PRs`)))
        // The Asana tasks tied to its branch, as the asana mod found them.
        .when(Boolean(tasks[space.id]), (el) => el.child(h_flex().flex_none().gap(3).items_center().text_size(11).text_color(t.dim)
          .tooltip((tasks[space.id] ?? []).map((task) => `${task.name}${task.status ? ` (${task.status})` : ""}`).join("\n"))
          .child(svg("mods/asana/asana.svg").size(11)).when((tasks[space.id] ?? []).length > 1, (chip) => chip.child(String(tasks[space.id].length)))))
        .when(Boolean(space.status), (el) => el.child(div().size(6).rounded(3).flex_none().bg(t[space.status] ?? t.idle)));
    })];
  }

  render(cx) {
    const p = props() ?? {};
    if (p.menu) return this.menu();
    if (p.create || p.clone) return this.dialog();
    if (p.sessions) return this.sessionList();
    const t = theme(), root = shared(ROOT);
    this.hidden = (function find(n) { return !n ? null : n.id === BLOCK ? n : (n.children ?? []).map(find).find(Boolean) ?? null; })(layout())?.hidden === true;
    const cloned = shared(CLONED);
    const picked = shared(AGENT);
    if ((root !== this.root || cloned !== this.cloned || picked !== this.picked) && !checking()) { this.cloned = cloned; this.picked = picked; this.scan(cx); }
    const all = panes();
    const groups = this.projects.map((project) => ({ project, list: checkoutsOf(project, this.wt, all) }));
    if (!checking()) this.track(groups, cx);
    // Cloud sessions are asked for when the column is first seen, then every ten minutes while it shows.
    const cloud = this.cloud;
    if (!checking() && root && !this.hidden && (cloud.at === undefined || window()?.active !== false) && Date.now() - (cloud.at ?? 0) > 600000) { cloud.at = Date.now(); this.refreshCloud(cx); }
    const wanted = shared(ADD), pull = shared(PULL), again = shared(RESUME);
    if (!checking() && again?.at && again.at !== this.resumed) { this.resumed = again.at; this.start(again.folder, cx, again.space, true); }
    if (!checking() && pull?.at && pull.at !== this.pulled) { this.pulled = pull.at; this.openPull(pull, cx); }
    if (!checking() && wanted?.at && wanted.at !== this.added) { this.added = wanted.at; this.addCloud(wanted.title, cx); }
    const working = (g) => g.list.some((entry) => entry.space);
    const active = groups.filter(working), rest = groups.filter((g) => !working(g));
    const button = (id, name, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon(name));
    const head = h_flex().h(46).flex_none().pl(14).pr(8).gap(4).items_center()
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(12.5).font_medium().text_color(t.foreground).child("Projects"))
        .when(Boolean(root), (el) => el.child(div().text_size(11).text_color(t.dim).truncate().child(tilde(root ?? "")))))
      .when(Boolean(root), (el) => el.child(button("projects-clone", "folder-plus", "Clone a repository into a new space", () => clone())))
      .when(Boolean(root), (el) => el.child(button("projects-root", "folder", "Change folder", (_e, cx) => this.choose(cx))))
      .child(button("projects-hide", "x", "Hide projects", () => run("layout.hide", { id: BLOCK })));
    const note = (text) => div().px(14).py(8).text_size(12).text_color(t.dim).child(text);
    const section = (text) => div().flex_none().px(10).pt(10).pb(4).text_size(11).text_color(t.dim).child(text);
    const body = !root
      ? v_flex().p(14).gap(10)
        .child(div().text_size(12).text_color(t.muted).child("Pick the folder your projects live in."))
        .child(h_flex().id("projects-choose").h(30).px(10).gap(8).rounded(7).items_center().self_start().bg(t.raised).text_color(t.foreground)
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.choose(cx)).child(icon("folder")).child("Choose folder"))
      : this.error ? note(this.error)
      : this.projects.length === 0 ? note("No folders here.")
      : v_flex().id("projects-list").flex_1().min_h(0).px(6).pb(6).gap(1).overflow_y_scrollbar()
        .child(section("Working on")).children(active.flatMap((g) => this.rows(g.project, g.list, t)))
        .when(active.length === 0, (el) => el.child(div().flex_none().px(10).py(4).text_size(12).text_color(t.dim).child("Nothing open. Click a project to start.")))
        .child(h_flex().flex_none().pl(10).pr(2).pt(10).pb(2).items_center()
          .child(div().flex_1().text_size(11).text_color(t.dim).child("Cloud sessions"))
          .child(div().id("projects-cloud-refresh").size(20).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Ask Claude Code again").on_click((_e, cx) => this.refreshCloud(cx))
            .child(cloud.loading ? svg("mods/workspace-chrome/spinner.svg").size(12).spin(900) : icon("clock", 12))))
        .when(cloud.state === "trust", (el) => el.child(div().id("projects-cloud-trust").flex_none().mx(4).px(6).py(5).rounded(7).text_size(12).text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => open(root, null, this.argv))
          .child(`Claude Code asks to trust ${tilde(root)} first. Click to open it there, accept, then ask again.`)))
        .when(cloud.state === "failed", (el) => el.child(div().flex_none().px(10).py(4).text_size(12).text_color(t.dim).child(cloud.message)))
        .when(!cloud.state && cloud.loading, (el) => el.child(div().flex_none().px(10).py(4).text_size(12).text_color(t.dim).child("Asking Claude Code…")))
        .children((cloud.all ? cloud.rows : cloud.rows.slice(0, 5)).map((row) => h_flex().id(`project-cloud-${row.n}`).h(28).flex_none().pl(10).pr(10).gap(8).rounded(7).items_center()
          .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(`${row.title} · ${row.origin}`)
          .on_click(() => this.cloudMenu(row)).on_mouse_down("right", (e, cx) => { stop(e, cx); this.cloudMenu(row); })
          .child(div().flex_1().min_w(0).truncate().child(row.title))
          .child(this.adding === row.title ? svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().spin(900) : div().flex_none().text_size(11).text_color(t.dim).child(row.updated.replace(/ ago$/, "")))))
        .when(cloud.rows.length > 5, (el) => el.child(div().id("projects-cloud-more").flex_none().px(10).py(4).rounded(7).text_size(11.5).text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { cloud.all = !cloud.all; cx.notify(); })
          .child(cloud.all ? "Show fewer" : `Show ${cloud.rows.length - 5} more`)))
        .when(rest.length > 0, (el) => el.child(section("Other projects")).children(rest.flatMap((g) => this.rows(g.project, g.list, t))));
    // Which agent a click starts, when there is more than one to pick from.
    const starts = h_flex().id("projects-agent").h(24).flex_none().mx(6).mb(2).px(8).gap(6).items_center().rounded(6).text_size(11.5).text_color(t.dim).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("The agent sessions start with")
      .on_click(() => openOverlay({ mod: "projects", kind: "popup", width: 210, props: { menu: { agents: true } } }))
      .child(div().flex_none().child("Starts")).child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(this.agents.chosen.name)).child(icon("chevron-down", 12));
    return v_flex().id("projects").size_full().min_w(0).bg(t.chrome).text_size(12.5).child(head)
      .when(Boolean(root) && this.agents.list.length > 1, (el) => el.child(starts)).child(body);
  }
}
