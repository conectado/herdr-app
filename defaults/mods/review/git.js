// Commands in a checkout as the person runs them there: through direnv when
// the folder (or one above it) has an .envrc, so git's hooks find the tools
// of the project's dev shell (a hook manager, linters), which the app's own
// environment doesn't have.
import { exec } from "herdr";

const HAS_ENV = 'command -v direnv >/dev/null 2>&1 || exit 1; d=$(cd "$1" && pwd) || exit 1; while :; do [ -f "$d/.envrc" ] && exit 0; [ "$d" = / ] && exit 1; d=$(dirname "$d"); done';

export async function inCheckout(folder, command, args, options = {}) {
  const plain = () => exec(command, args, { cwd: folder, ...options });
  let env = false;
  try { env = (await exec("sh", ["-c", HAS_ENV, "env", folder])).code === 0; } catch {}
  if (!env) return plain();
  const r = await exec("direnv", ["exec", folder, command, ...args], { cwd: folder, ...options });
  // An .envrc the person hasn't allowed is not ours to allow: the command runs without it.
  return r.code !== 0 && /is blocked|direnv allow/.test(r.stderr) ? plain() : r;
}
