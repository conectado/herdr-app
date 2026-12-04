// Claude Code comes back after a restart. herdr-core keeps a pane's terminal
// through a reboot, a logout or its own crash, but as a plain shell: what ran
// in it is gone. So the terminals Claude Code runs in are noted (shared
// "revive.claude", which is saved), each with its session, and when one comes
// back as a shell that session is resumed in it. Quitting Claude Code yourself
// leaves the same shell behind, and nothing is started again.
import { terminals, exec, hc, knownAgents, shared, setShared, checking } from "herdr";

// { [terminal address]: { pid, at, session } }: the terminal's own process, Claude Code's, and its session id.
const KEY = "revive.claude";
const quote = (word) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

// What is typed to pick the session up: by its id, else the folder's last one.
export const reviveCommand = (argv, session) => [...argv, ...(session ? ["--resume", session] : ["--continue"])].map(quote).join(" ");

// One look at the terminals: { next, lost }. `next` is what to note now, `lost`
// the noted ones whose terminal is a new process that isn't running Claude Code.
export function reviveStep(noted, list) {
  const next = {}, lost = [];
  for (const [address, was] of Object.entries(noted ?? {})) {
    const now = list.find((t) => t.address === address);
    // Gone from the list is closed; without a process yet it is still coming back.
    if (now && !now.pid) next[address] = was;
  }
  for (const t of list) {
    if (!t.pid || t.state !== "live" || !t.labels?.["herdr.space"] || String(t.address).includes("/")) continue;
    // Started as itself, or typed into the pane's shell: then only what is in front says so.
    const was = noted?.[t.address], claude = t.program?.key === "claude" || /claude/i.test(t.foreground?.name ?? "") || t.report?.app === "claude-code";
    if (claude) next[t.address] = { pid: t.pid, at: t.foreground?.pid ?? null, session: was?.pid === t.pid ? was.session ?? null : null };
    else if (was && was.pid !== t.pid) lost.push({ address: t.address, session: was.session ?? null });
  }
  return { next, lost };
}

export function watchRevive(cx) {
  if (checking()) return;
  // Nothing is asked of the app or the system until a pane runs Claude Code.
  let argv = null, ticks = 0, busy = false;
  const tick = (cx) => {
    if (busy) return;
    const { next, lost } = reviveStep(shared(KEY), terminals());
    // Noted before anything is typed: another window's copy of this then finds nothing lost.
    if (JSON.stringify(next) !== JSON.stringify(shared(KEY) ?? {})) setShared(KEY, next);
    const ask = ticks++ % 6 === 0 && Object.keys(next).length > 0;
    if (!lost.length && !ask) return;
    busy = true;
    cx.spawn(async () => {
      try {
        argv ??= (await knownAgents().catch(() => [])).find((a) => a.key === "claude")?.run ?? ["claude"];
        for (const one of lost) {
          await exec("sleep", ["1.5"]); // the new shell reads its profile first
          await hc(["send", one.address, reviveCommand(argv, one.session)]);
        }
        if (ask) {
          // Which session each one is on, by Claude Code's own process.
          const live = JSON.parse((await exec(argv[0], [...argv.slice(1), "agents", "--json"], { timeout: 20000 })).stdout);
          const noted = { ...(shared(KEY) ?? {}) };
          for (const [address, row] of Object.entries(noted)) {
            const session = live.find((a) => a.sessionId && (a.pid === row.at || a.pid === row.pid))?.sessionId;
            if (session) noted[address] = { ...row, session };
          }
          if (JSON.stringify(noted) !== JSON.stringify(shared(KEY) ?? {})) setShared(KEY, noted);
        }
      } catch {}
      busy = false;
    });
  };
  tick(cx);
  cx.timer.every(5000, tick);
}
