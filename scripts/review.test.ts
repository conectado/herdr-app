import { expect, test } from "bun:test";
import { checksOfRuns, fixPrompt, shapeDetail, ciOf, expiring, expiryOf, mergeLists, ownersOf, pickPull, pullKey, pullsFor, remotesOf, repoOf, shapeLists, shapePull, tokensOf } from "../defaults/mods/review/shape.js";

const node = (over: Record<string, unknown> = {}) => ({
  number: 7, title: "Fix it", url: "https://github.com/Acme/app/pull/7", isDraft: false, updatedAt: "2026-12-01T10:00:00Z",
  reviewDecision: "CHANGES_REQUESTED", headRefName: "fix-it", baseRefName: "main", author: { login: "Gabi" },
  repository: { nameWithOwner: "Acme/app" }, headRepository: { nameWithOwner: "gabi/app" },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
  reviewThreads: { nodes: [{ isResolved: false }, { isResolved: true }, { isResolved: false }] },
  ...over,
});

test("remote URLs name their GitHub repo", () => {
  expect(repoOf("git@github.com:Symmatrics/symmatrics.git")).toBe("symmatrics/symmatrics");
  expect(repoOf("https://github.com/dusklabs-xyz/docs")).toBe("dusklabs-xyz/docs");
  expect(repoOf("ssh://git@github.com/Acme/app.git/")).toBe("acme/app");
  expect(repoOf("git@gitlab.com:acme/app.git")).toBeNull();
  expect(remotesOf("origin\tgit@github.com:Acme/app.git (fetch)\norigin\tgit@github.com:Acme/app.git (push)\nmirror\thttps://example.com/x/y (fetch)\n"))
    .toEqual({ origin: "acme/app" });
});

test("a pull is shaped for the lists, and the role follows the login", () => {
  const pr = shapePull(node(), "gabi")!;
  expect(pr).toMatchObject({ repo: "Acme/app", number: 7, head: "fix-it", headRepo: "gabi/app", role: "author", ci: "failure", unresolved: 2, decision: "CHANGES_REQUESTED" });
  expect(shapePull(node(), "someone")!.role).toBe("reviewer");
  expect(shapePull(node({ commits: { nodes: [] } }), "gabi")!.ci).toBeNull();
  expect(shapePull({}, "gabi")).toBeNull();
});

test("the lists hold each pull once, split by role, newest first", () => {
  const lists = shapeLists({
    viewer: { login: "gabi" },
    mine: { nodes: [node(), node({ number: 9, updatedAt: "2026-12-02T10:00:00Z" })] },
    requested: { nodes: [node({ number: 3, author: { login: "ana" } }), {}] },
    reviewed: { nodes: [node({ number: 3, author: { login: "ana" } }), node({ number: 4, author: { login: "bo" }, updatedAt: "2026-12-03T10:00:00Z" })] },
  });
  expect(lists.login).toBe("gabi");
  expect(lists.mine.map((p) => p.number)).toEqual([9, 7]);
  expect(lists.reviewing.map((p) => p.number)).toEqual([4, 3]);
});

test("a checkout is on the pulls whose head is its branch in one of its remotes", () => {
  const pulls = [shapePull(node(), "gabi")!, shapePull(node({ number: 8, repository: { nameWithOwner: "Other/app" }, headRepository: { nameWithOwner: "Other/app" } }), "gabi")!,
    shapePull(node({ number: 9, headRefName: "else" }), "gabi")!];
  const on = (remotes: Record<string, string>, branch = "fix-it") => pullsFor({ remotes, branch }, pulls).map((p) => p.number);
  expect(on({ origin: "acme/app" })).toEqual([7]);
  expect(on({ origin: "gabi/app" })).toEqual([7]); // a fork's checkout
  expect(on({ origin: "acme/app", other: "other/app" })).toEqual([7, 8]);
  expect(on({ origin: "acme/app" }, "main")).toEqual([]);
  expect(on({})).toEqual([]);
  expect(pullsFor({ remotes: { origin: "acme/app" }, branch: "" }, pulls)).toEqual([]);
});

test("one match is the pull, several wait for a pick, and a pick must still match", () => {
  const [a, b] = [shapePull(node(), "gabi")!, shapePull(node({ number: 8 }), "gabi")!];
  expect(pickPull([a], null)).toEqual({ pull: a, pending: [] });
  expect(pickPull([], null)).toEqual({ pull: null, pending: [] });
  expect(pickPull([a, b], null)).toEqual({ pull: null, pending: [a, b] });
  expect(pickPull([a, b], pullKey(b))).toEqual({ pull: b, pending: [] });
  expect(pickPull([a], "acme/app#99")).toEqual({ pull: a, pending: [] });
});

test("tokens are kept per owner, the older single token standing for the rest", () => {
  expect(ownersOf({ upstream: "acme/app", origin: "gabi/app", mirror: "acme/other" })).toEqual(["gabi", "acme"]);
  expect(ownersOf(undefined)).toEqual([]);
  expect(tokensOf('{"Acme":" a ","*":"b","bad":3}', "old")).toEqual({ acme: "a", "*": "b" });
  expect(tokensOf(null, "old")).toEqual({ "*": "old" });
  expect(tokensOf("not json", "")).toEqual({});
});

test("several tokens' lists merge with each pull once", () => {
  const a = shapeLists({ viewer: { login: "gabi" }, mine: { nodes: [node()] } });
  const b = shapeLists({ viewer: { login: "gabi" }, mine: { nodes: [node(), node({ number: 9, updatedAt: "2026-12-02T10:00:00Z" })] }, requested: { nodes: [node({ number: 3, author: { login: "ana" } })] } });
  const all = mergeLists([a, b]);
  expect(all.login).toBe("gabi");
  expect(all.mine.map((p) => p.number)).toEqual([9, 7]);
  expect(all.reviewing.map((p) => p.number)).toEqual([3]);
});

test("checks are read from workflow runs and commit statuses when the rollup is empty", () => {
  const run = (workflow_id: number, conclusion: string | null, created_at = "2026-12-01T10:00:00Z", status = "completed") => ({ workflow_id, conclusion, created_at, status });
  expect(ciOf([], { state: "pending", total_count: 0 })).toBeNull();
  expect(ciOf(undefined, null)).toBeNull();
  expect(ciOf([run(1, "success"), run(2, "skipped")], { state: "pending", total_count: 0 })).toBe("success");
  expect(ciOf([run(1, "success"), run(2, "failure")], null)).toBe("failure");
  expect(ciOf([run(1, "failure"), run(1, "success", "2026-12-01T11:00:00Z")], null)).toBe("success"); // a rerun that passed
  expect(ciOf([run(1, "success"), run(2, null, "2026-12-01T10:00:00Z", "in_progress")], null)).toBe("pending");
  expect(ciOf([run(1, "success")], { state: "failure", total_count: 2 })).toBe("failure");
  expect(ciOf([], { state: "success", total_count: 1 })).toBe("success");
  expect(shapePull(node({ headRefOid: "abc" }), "gabi")!.sha).toBe("abc");
});

test("a token's expiry is read from GitHub's header and warned about three days ahead", () => {
  expect(expiryOf("2026-12-31 23:59:59 UTC")).toBe(Date.UTC(2026, 11, 31, 23, 59, 59));
  expect(expiryOf("2026-12-31 19:00:00 -0500")).toBe(Date.UTC(2027, 0, 1, 0, 0, 0));
  expect(expiryOf(undefined)).toBeNull();
  expect(expiryOf("never")).toBeNull();
  const now = Date.UTC(2026, 11, 1), day = 86400000;
  const tokens = [{ owner: "far", expires: now + 10 * day }, { owner: "soon", expires: now + 2.5 * day }, { owner: "edge", expires: now + 3 * day },
    { owner: "gone", expires: now - day }, { owner: "forever", expires: null }];
  expect(expiring(tokens, now)).toEqual([{ owner: "gone", expires: now - day, days: 0 }, { owner: "soon", expires: now + 2.5 * day, days: 3 }, { owner: "edge", expires: now + 3 * day, days: 3 }]);
});

test("a pull in full has its checks failing first, threads unresolved first and reviews that say something", () => {
  const detail = shapeDetail(node({
    body: "What it does", mergeable: "MERGEABLE", state: "OPEN",
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { nodes: [
      { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "u1" },
      { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "u2", title: "2 failed", summary: "boom" },
      { __typename: "CheckRun", name: "lint", status: "IN_PROGRESS", conclusion: null },
      { __typename: "StatusContext", context: "deploy/preview", state: "SUCCESS", targetUrl: "u3", description: "ready" },
      { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "FAILURE" },
    ] } } } }] },
    reviewThreads: { nodes: [
      { id: "T1", isResolved: true, isOutdated: false, path: "a.rs", line: 3, comments: { nodes: [{ author: { login: "ana" }, body: "nit", createdAt: "2026-12-01T10:00:00Z", diffHunk: "@@ -1 +1 @@" }] } },
      { id: "T2", isResolved: false, isOutdated: true, path: "b.rs", line: null, originalLine: 9, comments: { nodes: [{ author: null, body: "why?", createdAt: "2026-12-01T11:00:00Z", diffHunk: "@@ -9 +9 @@\n-x\n+y" }, { author: { login: "gabi" }, body: "because", createdAt: "2026-12-01T12:00:00Z" }] } },
      { id: "T3", isResolved: false, comments: { nodes: [] } },
    ] },
    reviews: { nodes: [{ author: { login: "ana" }, state: "COMMENTED", body: "", submittedAt: "2026-12-01T10:00:00Z" }, { author: { login: "ana" }, state: "CHANGES_REQUESTED", body: "", submittedAt: "2026-12-01T11:00:00Z" },
      { author: { login: "bo" }, state: "COMMENTED", body: "looks close", submittedAt: "2026-12-01T12:00:00Z" }] },
  }), "gabi")!;
  expect(detail.checks.map((c) => [c.name, c.state])).toEqual([["build", "failure"], ["test", "failure"], ["lint", "pending"], ["deploy/preview", "success"]]);
  expect(detail.checks[1].summary).toBe("2 failed\n\nboom");
  expect(detail.threads.map((t) => [t.id, t.resolved, t.line])).toEqual([["T2", false, 9], ["T1", true, 3]]);
  expect(detail.threads[0].comments.map((c) => c.author)).toEqual(["ghost", "gabi"]);
  expect(detail.reviews.map((r) => r.author)).toEqual(["bo", "ana"]);
  expect(detail).toMatchObject({ number: 7, role: "author", body: "What it does", mergeable: "MERGEABLE" });

  const fix = fixPrompt(detail, { thread: detail.threads[0] });
  expect(fix).toContain("Acme/app#7");
  expect(fix).toContain("b.rs:9 (the code has changed since the comment)");
  expect(fix).toContain("ghost: why?\n\ngabi: because");
  expect(fix).toContain("-x\n+y");
  expect(fix).toContain("Do not push");
  expect(fixPrompt(detail, { check: detail.checks[1] })).toContain('The check "test" is failing (u2).\n\n2 failed\n\nboom');
  expect(checksOfRuns([{ workflow_id: 1, name: "CI", created_at: "a", status: "completed", conclusion: "failure", html_url: "h" }, { workflow_id: 1, name: "CI", created_at: "b", status: "completed", conclusion: "success", html_url: "h2" },
    { workflow_id: 2, name: "Docs", created_at: "a", status: "queued", conclusion: null }]).map((c) => [c.name, c.state, c.url])).toEqual([["Docs", "pending", undefined ?? null], ["CI", "success", "h2"]]);
});
