// What to clone and the folder it lands in, from what was typed: a git URL
// (https, ssh, scp-like, or a path), or GitHub's owner/repo for short.
export function cloneTarget(text) {
  const typed = (text ?? "").trim().replace(/^git\s+clone\s+/, "").trim();
  if (!typed || /\s/.test(typed) || typed.startsWith("-")) return null;
  const short = /^([\w.-]+)\/([\w.-]+)$/.exec(typed);
  const url = short && !typed.startsWith(".") ? `git@github.com:${short[1]}/${short[2].replace(/\.git$/, "")}.git` : typed;
  const name = url.replace(/[/:]+$/, "").split(/[/:]/).pop().replace(/\.git$/, "");
  return name && name !== "." && name !== ".." ? { url, name } : null;
}
