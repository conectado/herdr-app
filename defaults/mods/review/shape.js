// What GitHub's answers become, and which pull request a checkout is on.
// Nothing here talks to the app or the network, so tests load it directly.

// A GitHub remote's "owner/name", lower case, or null for another host.
// git@github.com:o/r.git, ssh://git@github.com/o/r, https://github.com/o/r.git
export function repoOf(url) {
  const m = /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec((url ?? "").trim());
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

// `git remote -v` as { name: "owner/name" }, GitHub remotes only.
export function remotesOf(text) {
  const out = {};
  for (const line of (text ?? "").split("\n")) {
    const [name, url] = line.trim().split(/\s+/);
    const repo = repoOf(url);
    if (name && repo) out[name] = repo;
  }
  return out;
}

// The worst of a commit's checks, in one word, or null without any.
const CI = { SUCCESS: "success", FAILURE: "failure", ERROR: "failure", PENDING: "pending", EXPECTED: "pending" };

// One pull request of a search: what the lists and the matching need.
export function shapePull(node, login) {
  if (!node?.number) return null;
  const threads = node.reviewThreads?.nodes ?? [];
  const author = node.author?.login ?? null;
  return {
    repo: node.repository?.nameWithOwner ?? "",
    number: node.number,
    title: node.title ?? "",
    url: node.url ?? "",
    draft: Boolean(node.isDraft),
    updated: node.updatedAt ?? null,
    decision: node.reviewDecision ?? null,
    head: node.headRefName ?? "",
    base: node.baseRefName ?? "",
    headRepo: node.headRepository?.nameWithOwner ?? null,
    author,
    role: author && login && author.toLowerCase() === login.toLowerCase() ? "author" : "reviewer",
    sha: node.headRefOid ?? null,
    ci: CI[node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state] ?? null,
    unresolved: threads.filter((t) => t && !t.isResolved).length,
  };
}

export const pullKey = (pr) => `${pr.repo.toLowerCase()}#${pr.number}`;

// The searches' pulls, each once: mine first, then the ones to review, newest first in each.
export function shapeLists(data) {
  const login = data?.viewer?.login ?? null, seen = new Set(), pulls = [];
  for (const list of [data?.mine, data?.requested, data?.reviewed]) {
    for (const node of list?.nodes ?? []) {
      const pr = shapePull(node, login);
      if (!pr || seen.has(pullKey(pr))) continue;
      seen.add(pullKey(pr));
      pulls.push(pr);
    }
  }
  const newest = (a, b) => String(b.updated).localeCompare(String(a.updated));
  return { login, mine: pulls.filter((p) => p.role === "author").sort(newest), reviewing: pulls.filter((p) => p.role === "reviewer").sort(newest) };
}

// The open pulls a checkout is on: its branch is their head, in one of its
// remotes' repos (the pull's own, or the fork it comes from).
export function pullsFor(checkout, pulls) {
  const repos = new Set(Object.values(checkout?.remotes ?? {}));
  if (!checkout?.branch || !repos.size) return [];
  return pulls.filter((p) => p.head === checkout.branch && (repos.has(p.repo.toLowerCase()) || (p.headRepo && repos.has(p.headRepo.toLowerCase()))));
}

// The one pull a checkout shows: the person's pick when it still matches, the
// only match, else none (several, unpicked: `pending` lists them).
export function pickPull(matches, choice) {
  const picked = choice && matches.find((p) => pullKey(p) === choice);
  if (picked || matches.length === 1) return { pull: picked || matches[0], pending: [] };
  return { pull: null, pending: matches };
}

// The GitHub owners of a checkout's remotes, `origin`'s first: whose token reads it.
export function ownersOf(remotes) {
  const names = Object.keys(remotes ?? {}).sort((a, b) => Number(b === "origin") - Number(a === "origin"));
  return [...new Set(names.map((name) => remotes[name].split("/")[0]))];
}

// The saved tokens, { [owner, lower case, or "*" for the rest]: token }, from
// the tokens file's text and the older one-token file's first line.
export function tokensOf(text, single) {
  let saved = null;
  try { saved = JSON.parse(text || "{}"); } catch {}
  const out = {};
  for (const [owner, token] of Object.entries(saved && typeof saved === "object" ? saved : {})) {
    if (typeof token === "string" && token.trim()) out[owner.toLowerCase()] = token.trim();
  }
  if (single && !out["*"]) out["*"] = single;
  return out;
}

// Several tokens' lists as one, each pull once.
export function mergeLists(all) {
  const seen = new Set(), out = { login: all.find((l) => l.login)?.login ?? null, mine: [], reviewing: [] };
  const newest = (a, b) => String(b.updated).localeCompare(String(a.updated));
  for (const part of ["mine", "reviewing"]) {
    for (const pr of all.flatMap((l) => l[part])) {
      if (seen.has(pullKey(pr))) continue;
      seen.add(pullKey(pr));
      out[part].push(pr);
    }
    out[part].sort(newest);
  }
  return out;
}

// A commit's checks in one word from what a fine-grained token may read
// (it may not read check runs, so GitHub's own rollup stays empty in private
// repos): its Actions workflow runs, the latest of each workflow, and its
// combined commit status. null without any.
export function ciOf(runs, status) {
  const latest = new Map();
  for (const run of runs ?? []) {
    const had = latest.get(run.workflow_id);
    if (!had || String(run.created_at) > String(had.created_at)) latest.set(run.workflow_id, run);
  }
  const states = [...latest.values()].map((run) => (run.status !== "completed" || run.conclusion === "action_required" ? "pending"
    : ["success", "skipped", "neutral"].includes(run.conclusion) ? "success" : "failure"));
  if (status?.total_count > 0) states.push({ success: "success", pending: "pending" }[status.state] ?? "failure");
  return states.includes("failure") ? "failure" : states.includes("pending") ? "pending" : states.length ? "success" : null;
}

// When a token stops working, in ms, from GitHub's
// `github-authentication-token-expiration` header ("2026-12-31 23:59:59 UTC",
// or with an offset: "2026-12-31 23:59:59 -0500"). null for one that never does.
export function expiryOf(header) {
  const m = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d) ?(UTC|Z|[+-]\d\d:?\d\d)?$/.exec((header ?? "").trim());
  if (!m) return null;
  const zone = !m[3] || m[3] === "UTC" || m[3] === "Z" ? "Z" : m[3].replace(/^([+-]\d\d):?(\d\d)$/, "$1:$2");
  const at = Date.parse(`${m[1]}T${m[2]}${zone}`);
  return Number.isNaN(at) ? null : at;
}

// The tokens to warn about: the ones that stop working within `days`, soonest first.
export function expiring(tokens, now, days = 3) {
  return tokens.filter((t) => t.expires && t.expires - now <= days * 86400000).sort((a, b) => a.expires - b.expires)
    .map((t) => ({ owner: t.owner, expires: t.expires, days: Math.max(0, Math.ceil((t.expires - now) / 86400000)) }));
}

const CHECK = { SUCCESS: "success", NEUTRAL: "success", SKIPPED: "success", FAILURE: "failure", ERROR: "failure", TIMED_OUT: "failure", CANCELLED: "failure",
  STARTUP_FAILURE: "failure", STALE: "failure", ACTION_REQUIRED: "pending", PENDING: "pending", EXPECTED: "pending" };
const ORDER = { failure: 0, pending: 1, success: 2 };

// A check run or status context of a rollup: { id, name, state, url, summary }.
function shapeCheck(node) {
  if (node?.__typename === "StatusContext") {
    return { id: `status:${node.context}`, name: node.context ?? "", state: CHECK[node.state] ?? "pending", url: node.targetUrl ?? null, summary: node.description ?? "" };
  }
  if (!node?.name) return null;
  const state = node.status && node.status !== "COMPLETED" ? "pending" : CHECK[node.conclusion] ?? "pending";
  return { id: `check:${node.name}`, name: node.name, state, url: node.detailsUrl ?? null, summary: [node.title, node.summary].filter(Boolean).join("\n\n") };
}

// A commit's workflow runs as checks, where the rollup can't be read: the latest of each workflow.
export function checksOfRuns(runs) {
  const latest = new Map();
  for (const run of runs ?? []) {
    const had = latest.get(run.workflow_id);
    if (!had || String(run.created_at) > String(had.created_at)) latest.set(run.workflow_id, run);
  }
  return [...latest.values()].map((run) => ({ id: `run:${run.workflow_id}`, name: run.name ?? `Workflow ${run.workflow_id}`, url: run.html_url ?? null, summary: run.display_title ?? "",
    state: run.status !== "completed" || run.conclusion === "action_required" ? "pending" : ["success", "skipped", "neutral"].includes(run.conclusion) ? "success" : "failure" }))
    .sort(byState);
}

const byState = (a, b) => ORDER[a.state] - ORDER[b.state] || a.name.localeCompare(b.name);

// One pull request in full, for the panel: the list's fields, and
//   checks: [{ id, name, state, url, summary }], failing first (a name once: its last run),
//   threads: [{ id, resolved, outdated, path, line, hunk, comments: [{ author, body, at, url }] }], unresolved first,
//   reviews: [{ author, state, body, at }], the ones that say something, newest first.
export function shapeDetail(node, login) {
  const pull = shapePull(node, login);
  if (!pull) return null;
  const checks = new Map();
  for (const context of node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? []) {
    const check = shapeCheck(context);
    if (check) checks.set(check.id, check);
  }
  const threads = (node.reviewThreads?.nodes ?? []).filter((t) => t?.comments?.nodes?.length).map((t) => ({
    id: t.id, resolved: Boolean(t.isResolved), outdated: Boolean(t.isOutdated), path: t.path ?? "", line: t.line ?? t.originalLine ?? null,
    hunk: t.comments.nodes[0].diffHunk ?? "",
    comments: t.comments.nodes.map((c) => ({ author: c.author?.login ?? "ghost", body: c.body ?? "", at: c.createdAt ?? null, url: c.url ?? null })),
  })).sort((a, b) => Number(a.resolved) - Number(b.resolved));
  const reviews = (node.reviews?.nodes ?? []).filter((r) => r && (r.body?.trim() || ["APPROVED", "CHANGES_REQUESTED"].includes(r.state)))
    .map((r) => ({ author: r.author?.login ?? "ghost", state: r.state, body: r.body ?? "", at: r.submittedAt ?? null }))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return { ...pull, body: node.body ?? "", mergeable: node.mergeable ?? null, state: node.state ?? "OPEN", checks: [...checks.values()].sort(byState), threads, reviews };
}

// What Fix sends to the checkout's agent: the thread or failing check, and what not to do.
export function fixPrompt(pull, item) {
  const head = `This is from the review of pull request ${pull.repo}#${pull.number} ("${pull.title}"), whose branch ${pull.head} is checked out here.`;
  const tail = "Fix it in this checkout. Do not push, and do not reply on GitHub: I will review the change first.";
  if (item.thread) {
    const t = item.thread;
    const talk = t.comments.map((c) => `${c.author}: ${c.body.trim()}`).join("\n\n");
    return `${head}\n\nUnresolved review thread on ${t.path}${t.line ? `:${t.line}` : ""}${t.outdated ? " (the code has changed since the comment)" : ""}:\n\n${talk}\n\n${t.hunk ? `The diff it is on:\n\n${t.hunk}\n\n` : ""}${tail}`;
  }
  const c = item.check;
  return `${head}\n\nThe check "${c.name}" is failing${c.url ? ` (${c.url})` : ""}.${c.summary ? `\n\n${c.summary.trim()}` : ""}\n\nFind out why, reproducing it locally if you can. ${tail}`;
}
