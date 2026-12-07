// A stand-in for GitHub's API, for trying the review mod in the sandbox:
//
//   bun scripts/fixtures/github.ts [port]      (default 8791)
//
// Point the mod at it with a second line in the sandbox home's github-token
// (the first empty), then add `test-token` in the list's Add token dialog:
//   printf '\nhttp://127.0.0.1:8791\n' > "$HERDR_APP_HOME/github-token"
//
// The person is `gabi`. Pulls: acme/alpha #7 (theirs: failing checks, two
// unresolved threads, head `fix-it`), #8 (theirs, same head: a checkout on
// `fix-it` has two), acme/beta #3 (to review, head `feature`).
// #7's rollup is empty, as a fine-grained token gets it for a private repo:
// its checks come from its Actions runs (one failed) and commit status.
// The token expires in two days (the expiration header says so).
// A token other than `test-token` is refused, as a wrong one is.

const port = Number(process.argv[2] ?? 8791);

const pull = (over: Record<string, unknown>) => ({
  isDraft: false, updatedAt: "2026-12-01T10:00:00Z", reviewDecision: null, baseRefName: "main",
  author: { login: "gabi" }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
  reviewThreads: { nodes: [] }, ...over,
});

const mine = [
  pull({
    number: 7, title: "Fix the frobnicator's off-by-one", url: "https://github.com/acme/alpha/pull/7", headRefName: "fix-it",
    reviewDecision: "CHANGES_REQUESTED", updatedAt: "2026-12-02T09:00:00Z",
    repository: { nameWithOwner: "acme/alpha" }, headRepository: { nameWithOwner: "acme/alpha" },
    headRefOid: "abc123", commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
    reviewThreads: { nodes: [{ isResolved: false }, { isResolved: false }, { isResolved: true }] },
  }),
  pull({
    number: 8, title: "Same branch, second pull request", url: "https://github.com/acme/alpha/pull/8", headRefName: "fix-it", isDraft: true,
    repository: { nameWithOwner: "acme/alpha" }, headRepository: { nameWithOwner: "acme/alpha" },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING" } } }] },
  }),
];
const reviewing = [
  pull({
    number: 3, title: "Add the widget cache", url: "https://github.com/acme/beta/pull/3", headRefName: "feature", author: { login: "ana" },
    reviewDecision: "REVIEW_REQUIRED", repository: { nameWithOwner: "acme/beta" }, headRepository: { nameWithOwner: "ana/beta" },
  }),
];

// What a pull adds when asked for alone: its threads, reviews and (for #8 and #3) its checks.
let said = 0;
const comment = (login: string, body: string, diffHunk?: string) => ({ author: { login }, body, createdAt: "2026-12-01T10:00:00Z", url: `https://github.com/acme/alpha/pull/7#discussion_r${++said}`, diffHunk });
const details: Record<string, Record<string, unknown>> = {
  "acme/alpha#7": {
    body: "Fixes the off-by-one.", state: "OPEN", mergeable: "CONFLICTING",
    reviewThreads: { nodes: [
      { id: "T1", isResolved: false, isOutdated: false, path: "src/frob/nicator.rs", line: 42, comments: { nodes: [
        comment("reviewbot", "<!-- bot:v1 -->\n<picture><img src=\"https://example.com/major.svg\" width=\"16\" alt=\"\"></picture> Major · Correctness\nThis still reads one past the end when `len == 0`.\n\n```rust\nfor i in 0..=len {\n```\n\nShould be `0..len`.\n<!-- ai-agent-prompt:start -->\n<details>\n<summary>Prompt to fix issue</summary>\nVerify the finding, then use `0..len`.\n</details>\n<!-- ai-agent-prompt:end -->\n<!-- fingerprint -->", "@@ -40,3 +40,3 @@\n fn frob(len: usize) {\n-    for i in 0..len + 1 {\n+    for i in 0..=len {"),
        comment("gabi", "Good catch, will fix."),
        comment("ana", "Also add a test for the empty case, please."),
      ] } },
      { id: "T2", isResolved: false, isOutdated: true, path: "README.md", line: null, originalLine: 7, comments: { nodes: [comment("bo", "Mention the new flag here?", "@@ -5,3 +5,3 @@\n-old\n+new")] } },
      { id: "T3", isResolved: true, isOutdated: false, path: "src/lib.rs", line: 3, comments: { nodes: [comment("ana", "nit: unused import", "@@ -1,3 +1,3 @@")] } },
    ] },
    reviews: { nodes: [{ author: { login: "ana" }, state: "CHANGES_REQUESTED", body: "Close, but the empty case is wrong.", submittedAt: "2026-12-01T10:05:00Z" }] },
  },
  "acme/alpha#8": {
    body: "", state: "OPEN", mergeable: "MERGEABLE", reviews: { nodes: [] },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING", contexts: { nodes: [
      { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/acme/alpha/actions/runs/1" },
      { __typename: "CheckRun", name: "test", status: "IN_PROGRESS", conclusion: null },
    ] } } } }] },
  },
  "acme/beta#3": { body: "Adds a cache.", state: "OPEN", mergeable: "MERGEABLE", reviews: { nodes: [] } },
};

const expires = new Date(Date.now() + 2 * 86400000).toISOString().replace("T", " ").replace(/\..*/, " UTC");
const answer = (body: unknown, init: ResponseInit = {}) => Response.json(body, { ...init, headers: { "github-authentication-token-expiration": expires } });

Bun.serve({
  port,
  hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/blob/77") {
      return new Response(["2026-12-01T10:00:00.0000000Z ##[group]Run cargo test", "2026-12-01T10:00:01.0000000Z running 2 tests", "2026-12-01T10:00:02.0000000Z test frob::empty ... FAILED", "2026-12-01T10:00:02.0000000Z thread frob::empty panicked at src/frob/nicator.rs:42: index out of bounds", "2026-12-01T10:00:03.0000000Z ##[error]Process completed with exit code 101."].join("\n"));
    }
    if (request.headers.get("authorization") !== "Bearer test-token") return Response.json({ message: "Bad credentials" }, { status: 401 });
    if (request.method === "POST" && url.pathname === "/graphql") {
      const { query, variables } = (await request.json()) as { query: string; variables?: { owner: string; name: string; number: number } };
      if (query.includes("search(")) return answer({ data: { viewer: { login: "gabi" }, mine: { nodes: mine }, requested: { nodes: reviewing }, reviewed: { nodes: [] } } });
      // A reply is kept and shown on the next read, as GitHub would.
      if (query.includes("addPullRequestReviewThreadReply")) {
        const { thread, body } = variables as unknown as { thread: string; body: string };
        const node = ((details["acme/alpha#7"].reviewThreads as any).nodes as any[]).find((t) => t.id === thread);
        if (!node) return answer({ errors: [{ message: "Could not resolve to a node" }] });
        node.comments.nodes.push({ author: { login: "gabi" }, body, createdAt: new Date().toISOString(), url: "https://github.com/acme/alpha/pull/7#discussion_r99" });
        console.log(`reply on ${thread}: ${body}`);
        return answer({ data: { addPullRequestReviewThreadReply: { comment: { url: "https://github.com/acme/alpha/pull/7#discussion_r99" } } } });
      }
      if (query.includes("pullRequest(") && variables) {
        const key = `${variables.owner}/${variables.name}#${variables.number}`, found = [...mine, ...reviewing].find((p) => `${(p as any).repository.nameWithOwner}#${(p as any).number}` === key);
        return answer({ data: { viewer: { login: "gabi" }, repository: { pullRequest: found ? { ...found, ...details[key] } : null } } });
      }
      return Response.json({ errors: [{ message: "The fixture doesn't know this query." }] });
    }
    if (url.pathname === "/repos/acme/alpha/actions/runs" && url.searchParams.get("head_sha") === "abc123") {
      return answer({ workflow_runs: [{ id: 11, workflow_id: 1, name: "Build", html_url: "https://github.com/acme/alpha/actions/runs/11", created_at: "2026-12-01T10:00:00Z", status: "completed", conclusion: "success" }, { id: 12, workflow_id: 2, name: "Tests", display_title: "Fix the frobnicator", html_url: "https://github.com/acme/alpha/actions/runs/12", created_at: "2026-12-01T10:00:00Z", status: "completed", conclusion: "failure" }] });
    }
    if (url.pathname === "/repos/acme/alpha/actions/runs/12/jobs") {
      return answer({ jobs: [{ id: 77, name: "unit", status: "completed", conclusion: "failure", html_url: "https://github.com/acme/alpha/actions/runs/12/job/77", steps: [{ name: "checkout", conclusion: "success" }, { name: "cargo test", conclusion: "failure" }] },
        { id: 78, name: "docs", status: "completed", conclusion: "skipped" }] });
    }
    if (url.pathname === "/repos/acme/alpha/actions/runs/11/jobs") return answer({ jobs: [{ id: 70, name: "build", status: "completed", conclusion: "success" }] });
    // As GitHub does: the log is elsewhere, at an address that needs no token.
    if (url.pathname === "/repos/acme/alpha/actions/jobs/77/logs") return new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${port}/blob/77?sig=1` } });
    if (url.pathname === "/repos/acme/alpha/commits/abc123/status") return answer({ state: "pending", total_count: 0, statuses: [] });
    return Response.json({ message: "Not Found" }, { status: 404 });
  },
});
console.log(`fixture GitHub on http://127.0.0.1:${port}`);
