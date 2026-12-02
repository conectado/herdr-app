import { expect, test } from "bun:test";
import { mergeLists, ownersOf, pickPull, pullKey, pullsFor, remotesOf, repoOf, shapeLists, shapePull, tokensOf } from "../defaults/mods/review/shape.js";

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
