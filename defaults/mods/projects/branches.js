// The New space dialog's branches: what a repo has, which match what is
// typed, and how git makes a worktree of one. Pure.

// From `git for-each-ref --format=%(refname) refs/heads refs/remotes`, in
// its order: { name, local, remote } per branch name, `remote` the
// remote-tracking branch ("origin/x") when one has it.
export function branchList(text) {
  const byName = new Map();
  for (const line of text.split("\n")) {
    const m = /^refs\/(heads|remotes\/([^/]+))\/(.+)$/.exec(line.trim());
    if (!m || (m[2] && m[3] === "HEAD")) continue;
    const entry = byName.get(m[3]) ?? { name: m[3], local: false, remote: null };
    if (m[2]) entry.remote ??= `${m[2]}/${m[3]}`;
    else entry.local = true;
    byName.set(m[3], entry);
  }
  return [...byName.values()];
}

// Several repos' branches as one list, a name once.
export function mergeBranches(lists) {
  const byName = new Map();
  for (const entry of lists.flat()) {
    const seen = byName.get(entry.name);
    if (!seen) byName.set(entry.name, { ...entry });
    else { seen.local ||= entry.local; seen.remote ??= entry.remote; }
  }
  return [...byName.values()];
}

// The branch typed: by its name, or as its remote spells it ("origin/x").
export const branchNamed = (list, typed) => list.find((b) => b.name === typed) ?? list.find((b) => b.remote === typed) ?? null;

// Branches to offer for what is typed: those starting with it, then those holding it.
export function matchBranches(list, typed, limit = 50) {
  const q = typed.trim().toLowerCase();
  if (!q) return list.slice(0, limit);
  const has = list.filter((b) => b.name.toLowerCase().includes(q) || b.remote?.toLowerCase().includes(q));
  const starts = (b) => b.name.toLowerCase().startsWith(q);
  return [...has.filter(starts), ...has.filter((b) => !starts(b))].slice(0, limit);
}

// `git worktree add` for the typed branch at `tree`: the local branch, else
// a new one tracking the remote's, else a new one from HEAD.
export function worktreeAdd(list, typed, tree) {
  const found = branchNamed(list, typed);
  if (found?.local) return { branch: found.name, from: "local", args: ["worktree", "add", tree, found.name] };
  if (found) return { branch: found.name, from: found.remote, args: ["worktree", "add", "--track", "-b", found.name, tree, found.remote] };
  return { branch: typed, from: null, args: ["worktree", "add", "-b", typed, tree, "HEAD"] };
}
