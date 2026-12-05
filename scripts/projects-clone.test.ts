import { expect, test } from "bun:test";
import { cloneTarget } from "../defaults/mods/projects/clone.js";

test("a typed repository names its url and the folder it is cloned into", () => {
  expect(cloneTarget(" git@github.com:acme/widgets.git ")).toEqual({ url: "git@github.com:acme/widgets.git", name: "widgets" });
  expect(cloneTarget("https://github.com/acme/widgets/")).toEqual({ url: "https://github.com/acme/widgets/", name: "widgets" });
  expect(cloneTarget("git clone ssh://git@example.com:2222/team/tool.git")).toEqual({ url: "ssh://git@example.com:2222/team/tool.git", name: "tool" });
  expect(cloneTarget("acme/widgets")).toEqual({ url: "git@github.com:acme/widgets.git", name: "widgets" });
  expect(cloneTarget("/srv/git/thing.git")).toEqual({ url: "/srv/git/thing.git", name: "thing" });
});

test("nothing typed, an option or several words are not a repository", () => {
  expect(cloneTarget("  ")).toBeNull();
  expect(cloneTarget("--upload-pack=x")).toBeNull();
  expect(cloneTarget("two words")).toBeNull();
});
