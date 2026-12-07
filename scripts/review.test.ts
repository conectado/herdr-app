import { expect, test } from "bun:test";
import { authorMark, revived, stageOf, commitMessage, orderThreads, parseRank, rankPrompt, cleanBody, commitsOf, checksOfJobs, logExcerpt, checksOfRuns, fixPrompt, shapeDetail, ciOf, expiring, expiryOf, mergeLists, ownersOf, pickPull, pullKey, pullsFor, remotesOf, repoOf, shapeLists, shapePull, tokensOf } from "../defaults/mods/review/shape.js";
import { hunkSyntax, pieces, syntaxTokens, contextPrompt, parseContext, snippetOf, commentRow, diffLines, localFiles, localPrompt, hunkRows, markLine, structureOf } from "../defaults/mods/review/shape.js";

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
  expect(fix).toContain("never push");
  expect(fix).toContain("Resolve it now, by yourself");
  const talk = fixPrompt(detail, { thread: detail.threads[0] }, "discuss");
  expect(talk).toContain("Do not change anything yet");
  expect(talk).toContain("git diff origin/main...HEAD");
  expect(talk).toContain("Do not commit and never push");
  expect(fixPrompt(detail, { check: detail.checks[1] })).toContain('The check "test" is failing (u2).\n\n2 failed\n\nboom');
  expect(checksOfRuns([{ workflow_id: 1, name: "CI", created_at: "a", status: "completed", conclusion: "failure", html_url: "h" }, { workflow_id: 1, name: "CI", created_at: "b", status: "completed", conclusion: "success", html_url: "h2" },
    { workflow_id: 2, name: "Docs", created_at: "a", status: "queued", conclusion: null }]).map((c) => [c.name, c.state, c.url])).toEqual([["Docs", "pending", undefined ?? null], ["CI", "success", "h2"]]);
});

test("jobs stand in for check runs, and a failed job's log is cut to its error", () => {
  const runs = [{ id: 10, workflow_id: 1, name: "CI", created_at: "a", status: "completed", conclusion: "failure" }, { id: 11, workflow_id: 1, name: "CI", created_at: "b", status: "completed", conclusion: "failure", html_url: "r11" },
    { id: 12, workflow_id: 2, name: "sync.yml", created_at: "a", status: "completed", conclusion: "failure", html_url: "r12", display_title: "Fix it" }];
  const jobs = { 11: [{ id: 1, name: "lint", status: "completed", conclusion: "success", html_url: "j1" }, { id: 2, name: "test", status: "completed", conclusion: "failure", html_url: "j2", steps: [{ name: "setup", conclusion: "success" }, { name: "cargo test", conclusion: "failure" }] },
    { id: 3, name: "deploy", status: "completed", conclusion: "skipped" }, { id: 4, name: "docs", status: "in_progress", conclusion: null }], 10: [{ id: 9, name: "old", status: "completed", conclusion: "failure" }] };
  expect(checksOfJobs(runs, jobs).map((c) => [c.name, c.state, c.job ?? null, c.summary])).toEqual([
    ["CI / test", "failure", 2, "Failed step: cargo test"], ["sync.yml", "failure", null, "Fix it"], ["CI / docs", "pending", 4, ""], ["CI / lint", "success", 1, ""]]);
  const log = ["2026-10-09T03:03:00.0000000Z ##[group]Run actions/checkout", "2026-10-09T03:03:01.0000000Z done", "2026-10-09T03:03:02.0000000Z ##[endgroup]",
    "2026-10-09T03:03:10.0000000Z ##[group]Run cargo clippy", "2026-10-09T03:03:11.0000000Z cargo clippy", "2026-10-09T03:03:12.0000000Z ##[endgroup]",
    "2026-10-09T03:03:30.0000000Z \x1b[31merror\x1b[0m: unused variable `x`", "2026-10-09T03:03:40.0116820Z ##[error]Process completed with exit code 101.", "2026-10-09T03:03:41.0000000Z Post job cleanup."].join("\n");
  expect(logExcerpt(log)).toBe("##[group]Run cargo clippy\ncargo clippy\nerror: unused variable `x`\n##[error]Process completed with exit code 101.");
  expect(logExcerpt(log, 2).split("\n")).toHaveLength(2);
  expect(logExcerpt("a\nb")).toBe("a\nb");
});

test("a review bot's comment reads as on GitHub, and its agent instructions go only to the agent", () => {
  const body = ['<!-- coderabbit-ai-generated:v1 -->', '<picture><img src="https://x/major-16.svg" width="16" alt=""></picture> Major · Functional Correctness · Quick win',
    "Record JR-4 only after its clauses have been checked.", "Revoking a token that no probe ever used can record JR-4.", "```rust", "let a = 1;", "let b = 2;", "```",
    "<!-- ai-agent-prompt:start -->", "<details>", '<summary><picture><source media="(prefers-color-scheme: dark)" srcset="d.svg"><img src="b.svg" alt=""></picture> Prompt to fix issue</summary>', "<dl>", "<dd>",
    "Verify each finding against current code.", "</dd>", "</dl>", "</details>", "<!-- ai-agent-prompt:end -->", "<!-- fingerprinting:phantom -->", "Source: Coding guidelines", "<!-- This is an auto-generated comment by CodeRabbit -->"].join("\n");
  expect(cleanBody(body)).toBe("Major · Functional Correctness · Quick win  \nRecord JR-4 only after its clauses have been checked.  \nRevoking a token that no probe ever used can record JR-4.  \n```rust\nlet a = 1;\nlet b = 2;\n```\n\nSource: Coding guidelines");
  const forAgent = cleanBody(body, true);
  expect(forAgent).toContain("**Prompt to fix issue**");
  expect(forAgent).toContain("Verify each finding against current code.");
  expect(forAgent).not.toMatch(/<[a-z!]/);
  expect(cleanBody(null)).toBe("");

  const thread = { path: "a.rs", line: 3, outdated: false, hunk: "", comments: [{ author: "bot", body: "short", prompt: "short\n\n**Prompt to fix issue**\n\nVerify.", url: "https://github.com/a/b/pull/1#discussion_r9" }] };
  const sent = fixPrompt({ repo: "a/b", number: 1, title: "T", head: "h", base: "main" }, { thread });
  expect(sent).toContain("Verify.");
  expect(commitsOf("abc1234\t1700000100\thttps://github.com/a/b/pull/1#discussion_r9 https://x/2\ndef5678\t1700000050\t\n0123abc\t1700000000\thttps://x/2\n"))
    .toEqual({ "https://github.com/a/b/pull/1#discussion_r9": { hash: "abc1234", at: 1700000100000 }, "https://x/2": { hash: "abc1234", at: 1700000100000 } });
});

test("threads are ordered by Claude's answer, and a commit names its thread", () => {
  const threads = [{ id: "A", path: "a.rs", line: 1, outdated: false, comments: [{ author: "ana", body: "rename this" }] },
    { id: "B", path: "b.rs", line: null, outdated: true, comments: [{ author: "bo", body: "x".repeat(2000) }] }, { id: "C", path: "c.rs", line: 3, outdated: false, comments: [{ author: "ana", body: "typo" }] }];
  const prompt = rankPrompt({ repo: "a/b", number: 1, title: "T", head: "h", base: "main" }, threads);
  expect(prompt).toContain("### 2. b.rs (outdated)");
  expect(prompt).toContain("git diff origin/main...HEAD");
  expect(prompt.length).toBeLessThan(3200);
  const rank = parseRank('Here you go:\n```json\n[{"n": 3, "why": "quick"}, {"n": 1, "why": "others depend on the name"}, {"n": 9, "why": "?"}, {"n": 3, "why": "again"}]\n```', threads)!;
  expect(rank).toEqual([{ id: "C", why: "quick" }, { id: "A", why: "others depend on the name" }]);
  expect(parseRank("no json", threads)).toBeNull();
  expect(parseRank("[]", threads)).toBeNull();
  expect(orderThreads(threads, rank).map((t) => [t.id, t.why, t.ranked])).toEqual([["C", "quick", true], ["A", "others depend on the name", true], ["B", "", false]]);
  expect(orderThreads(threads, null).map((t) => t.id)).toEqual(["A", "B", "C"]);
  expect(commitMessage("fix: the range\n\nReview-Thread: old\n", "https://x/1")).toBe("fix: the range\n\nReview-Thread: https://x/1");
  expect(commitMessage("  ", "https://x/1")).toBe("");
  expect(commitMessage("fix", null)).toBe("fix");
});

test("a thread is unresolved, being worked on, or fixed, and a reviewer's new word reopens it", () => {
  const at = (iso: string) => Date.parse(iso);
  const thread = (...comments: [string, string][]) => ({ comments: comments.map(([author, time]) => ({ author, at: time })) });
  const asked = thread(["ana", "2026-12-01T10:00:00Z"]);
  const commit = { hash: "abc", at: at("2026-12-01T12:00:00Z") };
  expect(stageOf(asked, { login: "gabi" })).toEqual({ stage: "unresolved", commit: null, reopened: false });
  expect(stageOf(asked, { login: "gabi", sent: { mode: "discuss", at: at("2026-12-01T11:00:00Z") } }).stage).toBe("working");
  expect(stageOf(asked, { login: "gabi", commit, unpushed: ["abc"] })).toEqual({ stage: "working", commit, reopened: false, answered: false });
  expect(stageOf(asked, { login: "gabi", commit, unpushed: [] })).toEqual({ stage: "fixed", commit, reopened: false, answered: false });
  // My own reply after the fix changes nothing; the reviewer's sends it back, whatever was sent before.
  expect(stageOf(thread(["ana", "2026-12-01T10:00:00Z"], ["Gabi", "2026-12-01T13:00:00Z"]), { login: "gabi", commit, unpushed: [] }).stage).toBe("fixed");
  const again = thread(["ana", "2026-12-01T10:00:00Z"], ["ana", "2026-12-01T14:00:00Z"]);
  expect(stageOf(again, { login: "gabi", commit, unpushed: [], sent: { mode: "fix", at: at("2026-12-01T11:00:00Z") } })).toEqual({ stage: "unresolved", commit: null, reopened: true });
  expect(stageOf(again, { login: "gabi", commit, unpushed: [], sent: { mode: "discuss", at: at("2026-12-01T15:00:00Z") } }).stage).toBe("working");
  expect(stageOf(again, { login: "gabi", commit: { hash: "def", at: at("2026-12-01T16:00:00Z") }, unpushed: [] }).stage).toBe("fixed");
});

test("an icon inside bold text doesn't leave the bold broken", () => {
  expect(cleanBody('**<picture><img src="x.svg"></picture> Major** · **Functional Correctness** · **Quick win**\nReject it.')).toBe("**Major** · **Functional Correctness** · **Quick win**  \nReject it.");
  expect(cleanBody("a ** b and **c**")).toBe("a ** b and **c**"); // a lone pair of stars is left alone
});

test("a thread's hunk takes difftastic's spans by the hunk's own line numbers", () => {
  const json = JSON.stringify({ language: "Rust", status: "changed", chunks: [[
    { lhs: { line_number: 10, changes: [{ start: 12, end: 13 }] }, rhs: { line_number: 11, changes: [{ start: 12, end: 13 }] } },
  ]] });
  const hunk = "@@ -10,3 +11,3 @@ fn main() {\n ctx\n-    let x = 1;\n-\told();\n+    let x = 2;\n+\tnew();";
  const rows = hunkRows(hunk, structureOf(json));
  expect(rows[0]).toEqual({ kind: "@", text: "@@ -10,3 +11,3 @@ fn main() {" });
  expect(rows[1]).toEqual({ kind: " ", text: "ctx" });
  expect(rows[2]).toEqual({ kind: "-", text: "    let x = 1;", marks: [[12, 13]] });
  expect(rows[3]).toEqual({ kind: "-", text: "    old();", quiet: true });
  expect(rows[4]).toEqual({ kind: "+", text: "    let x = 2;", marks: [[12, 13]] });
  // Without difftastic (not installed, plain text, the commit not here) the rows are plain.
  expect(hunkRows(hunk)[2]).toEqual({ kind: "-", text: "    let x = 1;" });
  expect(structureOf(JSON.stringify({ language: "Text", status: "changed", chunks: [] }))).toBeNull();
  expect(markLine("a\tb é y", [[7, 8]])).toEqual({ text: "a   b é y", marks: [[8, 9]] });
});

test("local changes: files, numbered rows, where a comment sits and what the session is told", () => {
  const files = localFiles("M\0src/a.rs\0D\0old.txt\0", "3\t1\tsrc/a.rs\0" + "0\t9\told.txt\0" , "new.md\0");
  expect(files).toEqual([
    { path: "new.md", status: "A", add: 0, del: 0, fresh: true, binary: false },
    { path: "old.txt", status: "D", add: 0, del: 9, fresh: false, binary: false },
    { path: "src/a.rs", status: "M", add: 3, del: 1, fresh: false, binary: false },
  ]);
  const rows = diffLines(["@@ -4,3 +4,3 @@", " ctx", "-\told();", "+\tnew();", " end"]);
  expect(rows[1]).toEqual({ kind: " ", old: 4, new: 4, text: "ctx" });
  expect(rows[2]).toEqual({ kind: "-", old: 5, text: "    old();" });
  expect(rows[3]).toEqual({ kind: "+", new: 5, text: "    new();" });
  expect(rows[4]).toEqual({ kind: " ", old: 6, new: 6, text: "end" });
  expect(commentRow(rows, { side: "new", line: 5, code: "    new();" })).toBe(3);
  expect(commentRow(rows, { side: "old", line: 5, code: "old();" })).toBe(2);
  expect(commentRow(rows, { side: "new", line: 5, code: "rewritten();" })).toBe(-1); // the line reads differently now
  const prompt = localPrompt({ kind: "uncommitted" }, [
    { path: "src/a.rs", side: "new", line: 5, code: "    new();", body: "Why not reuse helper()?\nIt already does this." },
    { path: "old.txt", body: "Should this really go?" }, { body: "Add tests." }]);
  expect(prompt).toContain("1. src/a.rs:5\n   > new();\n   Why not reuse helper()?\n   It already does this.");
  expect(prompt).toContain("2. old.txt (the file)\n   Should this really go?");
  expect(prompt).toContain("3. On the change as a whole\n   Add tests.");
  expect(prompt).toContain("Do not commit or push.");
  expect(localPrompt({ kind: "branch", base: "origin/main", rev: "abc123" }, [{ body: "x" }])).toContain("against origin/main (`git diff abc123`");
});

test("context on a place: what is asked, what comes back, and a related place's lines", () => {
  const prompt = contextPrompt({ kind: "uncommitted" }, { path: "src/a.rs", side: "new", line: 5, code: "    new();" });
  expect(prompt).toContain("context on src/a.rs:5, which reads `new();`");
  expect(prompt).toContain('"related": [{"path"');
  expect(contextPrompt({ kind: "uncommitted" }, {})).toContain("context on the change as a whole");
  expect(contextPrompt({ kind: "uncommitted" }, { path: "a.rs" })).toContain("context on the changes to a.rs");
  const got = parseContext('Here it is:\n```json\n{"explanation": "It **does** x.", "related": [{"path": "./src/b.rs", "line": 12, "why": "the caller"}, {"path": "t.rs", "line": "x"}, {"line": 3}]}\n```');
  expect(got).toEqual({ explanation: "It **does** x.", related: [{ path: "src/b.rs", line: 12, why: "the caller" }, { path: "t.rs", line: null, why: "" }] });
  expect(parseContext("Just prose.")).toEqual({ explanation: "Just prose.", related: [] });
  const lines = snippetOf("a\nb\n\tc\nd\ne\n", 3, 1, 1);
  expect(lines).toEqual([{ number: 2, text: "b", at: false }, { number: 3, text: "    c", at: true }, { number: 4, text: "d", at: false }]);
  expect(snippetOf("a\nb", 99, 1, 1).at(-1)).toEqual({ number: 2, text: "b", at: true });
});

test("diff rows carry their syntax, from each side's file or from the hunk's own lines", () => {
  expect(syntaxTokens("\tlet x = 1;", [[1, 4, "keyword"]])).toEqual([[4, 7, "keyword"]]);
  expect(pieces("let x", [[0, 3, "keyword"]], [[4, 5]])).toEqual([{ text: "let", name: "keyword", lit: false }, { text: " ", name: null, lit: false }, { text: "x", name: null, lit: true }]);
  const hunk = "@@ -4,2 +4,2 @@\n ctx\n-let a;\n+let b;";
  const syntax = { old: [, , , [], [[0, 3, "keyword"]]], new: [, , , [], [[0, 3, "keyword"]]] };
  expect(hunkRows(hunk, null, syntax)[2]).toEqual({ kind: "-", text: "let a;", tokens: [[0, 3, "keyword"]] });
  expect(diffLines(hunk.split("\n"), null, syntax)[3]).toEqual({ kind: "+", new: 5, text: "let b;", tokens: [[0, 3, "keyword"]] });
  // From the hunk alone: each side colored as one text, the spans put at the lines' numbers.
  const colored = hunkSyntax(hunk, (text: string) => text.split("\n").map((l) => (l.startsWith("let") ? [[0, 3, "keyword"]] : [])));
  expect(colored.old[4]).toEqual([[0, 3, "keyword"]]);
  expect(colored.new[3]).toEqual([]);
  expect(hunkRows(hunk, null, colored)[3]).toEqual({ kind: "+", text: "let b;", tokens: [[0, 3, "keyword"]] });
  expect(hunkSyntax(hunk, () => null)).toEqual({ old: null, new: null });
});

test("a comment's author is shown by name, initial and a steady color number", () => {
  expect(authorMark("ana")).toEqual({ name: "ana", bot: false, initial: "A", hue: authorMark("Ana").hue });
  expect(authorMark("coderabbitai[bot]")).toMatchObject({ name: "coderabbitai", bot: true, initial: "C" });
  expect(authorMark("ana").hue).not.toBe(authorMark("bo").hue);
});

test("a fixed thread is answered once the person replied after the fix", () => {
  const at = (s: string) => Date.parse(s);
  const th = { comments: [{ author: "ana", at: "2026-12-01T10:00:00Z" }, { author: "gabi", at: "2026-12-01T10:30:00Z" }] };
  const commit = { hash: "abc", at: at("2026-12-01T11:00:00Z") };
  expect(stageOf(th, { login: "gabi", commit })).toEqual({ stage: "fixed", commit, reopened: false, answered: false });
  th.comments.push({ author: "Gabi", at: "2026-12-01T12:00:00Z" });
  expect(stageOf(th, { login: "gabi", commit }).answered).toBe(true);
});

test("a resolved thread someone wrote on after the person's last word is unresolved again", () => {
  const at = (s: string) => Date.parse(s);
  const th = (resolved: boolean, ...comments: [string, string][]) => ({ resolved, comments: comments.map(([author, t]) => ({ author, at: `2026-12-01T${t}:00Z` })) });
  expect(revived(th(true, ["ana", "10:00"], ["gabi", "11:00"], ["ana", "12:00"]), { login: "gabi" })).toBe(true);
  expect(revived(th(true, ["ana", "10:00"], ["gabi", "11:00"]), { login: "gabi" })).toBe(false);
  expect(revived(th(true, ["ana", "10:00"], ["ana", "12:00"]), { login: "gabi", commit: { hash: "a", at: at("2026-12-01T11:00:00Z") } })).toBe(true);
  expect(revived(th(true, ["ana", "10:00"], ["ana", "12:00"]), { login: "gabi" })).toBe(false);
  expect(revived(th(false, ["ana", "10:00"], ["gabi", "11:00"], ["ana", "12:00"]), { login: "gabi" })).toBe(false);
});
