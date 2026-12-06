import { expect, test } from "bun:test";
import { branchList, branchNamed, matchBranches, mergeBranches, worktreeAdd } from "../defaults/mods/projects/branches.js";

const REFS = ["refs/heads/main", "refs/remotes/origin/feat/login", "refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/heads/fix-crash", "refs/remotes/fork/feat/login", ""].join("\n");

test("refs become one entry per branch name, in git's order", () => {
  expect(branchList(REFS)).toEqual([
    { name: "main", local: true, remote: "origin/main" },
    { name: "feat/login", local: false, remote: "origin/feat/login" },
    { name: "fix-crash", local: true, remote: null },
  ]);
  expect(branchList("")).toEqual([]);
});

test("several repos' branches merge by name", () => {
  const merged = mergeBranches([branchList("refs/remotes/origin/a\nrefs/heads/b"), branchList("refs/heads/a\nrefs/heads/c")]);
  expect(merged).toEqual([{ name: "a", local: true, remote: "origin/a" }, { name: "b", local: true, remote: null }, { name: "c", local: true, remote: null }]);
});

test("a branch is found by its name or as its remote spells it", () => {
  const list = branchList(REFS);
  expect(branchNamed(list, "feat/login")?.name).toBe("feat/login");
  expect(branchNamed(list, "origin/feat/login")?.name).toBe("feat/login");
  expect(branchNamed(list, "feat")).toBeNull();
});

test("matches start with what is typed before they only hold it", () => {
  const list = branchList("refs/heads/main\nrefs/heads/re-login\nrefs/heads/login-fix\nrefs/remotes/origin/Login");
  expect(matchBranches(list, " login ").map((b) => b.name)).toEqual(["login-fix", "Login", "re-login"]);
  expect(matchBranches(list, "origin/").map((b) => b.name)).toEqual(["Login"]);
  expect(matchBranches(list, "").map((b) => b.name)).toEqual(["main", "re-login", "login-fix", "Login"]);
  expect(matchBranches(list, "", 2)).toHaveLength(2);
});

test("the worktree is of the local branch, else tracks the remote's, else is new from HEAD", () => {
  const list = branchList(REFS);
  expect(worktreeAdd(list, "main", "/wt/x")).toEqual({ branch: "main", from: "local", args: ["worktree", "add", "/wt/x", "main"] });
  expect(worktreeAdd(list, "origin/feat/login", "/wt/x")).toEqual({ branch: "feat/login", from: "origin/feat/login", args: ["worktree", "add", "--track", "-b", "feat/login", "/wt/x", "origin/feat/login"] });
  expect(worktreeAdd(list, "feat/login", "/wt/x").from).toBe("origin/feat/login");
  expect(worktreeAdd(list, "new-thing", "/wt/x")).toEqual({ branch: "new-thing", from: null, args: ["worktree", "add", "-b", "new-thing", "/wt/x", "HEAD"] });
});
