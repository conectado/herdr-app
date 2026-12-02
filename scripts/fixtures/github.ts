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
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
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

Bun.serve({
  port,
  hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get("authorization") !== "Bearer test-token") return Response.json({ message: "Bad credentials" }, { status: 401 });
    if (request.method === "POST" && url.pathname === "/graphql") {
      const { query } = (await request.json()) as { query: string };
      if (query.includes("search(")) return Response.json({ data: { viewer: { login: "gabi" }, mine: { nodes: mine }, requested: { nodes: reviewing }, reviewed: { nodes: [] } } });
      return Response.json({ errors: [{ message: "The fixture doesn't know this query." }] });
    }
    return Response.json({ message: "Not Found" }, { status: 404 });
  },
});
console.log(`fixture GitHub on http://127.0.0.1:${port}`);
