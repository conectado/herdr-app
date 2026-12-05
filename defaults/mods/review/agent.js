// Which agent Herdr's own buttons start: settings.json's "agent" (a key of
// programs.json, Claude Code unless set). The part that decides; agent-ui.js
// reads the files and starts it. The projects, asana and review mods each
// keep these same two files: a mod cannot import another mod's.

export const CLAUDE = { key: "claude", name: "Claude Code", run: ["claude"], typed: false };

const object = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : null);
const parse = (text) => { try { return object(JSON.parse(text ?? "")); } catch { return null; } };

// The agents a session can start with and the chosen one, from knownAgents()
// and the text of settings.json and programs.json. `typed`: the agent takes
// no first message as an argument (programs.json's `"task": "type"`), so
// Herdr types it once the agent runs.
export function pickAgent(known, settingsText, programsText) {
  const asked = parse(settingsText)?.agent, wanted = typeof asked === "string" && asked ? asked : CLAUDE.key;
  const programs = object(parse(programsText)?.programs) ?? {};
  const list = (known ?? []).filter((a) => Array.isArray(a.run) && a.run.length && (a.installed || a.key === wanted))
    .map((a) => ({ key: a.key, name: a.name, run: a.run, typed: object(programs[a.key])?.task === "type" }));
  return { list, chosen: list.find((a) => a.key === wanted) ?? list.find((a) => a.key === CLAUDE.key) ?? list[0] ?? CLAUDE };
}

// settings.json's text with `key` as the agent (Claude Code, the default, is
// not written). Null when the text is not a JSON object: nothing may be
// written over a file someone is in the middle of editing.
export function withAgent(settingsText, key) {
  const now = settingsText === null || !settingsText.trim() ? {} : parse(settingsText);
  if (!now) return null;
  const next = { ...now };
  if (key === CLAUDE.key) delete next.agent;
  else next.agent = key;
  return JSON.stringify(next, null, 2) + "\n";
}

// The session to talk to in a space, { address, name }: the chosen agent's,
// else any agent's. `agents`, `panes` and `spaces` are the host's lists; an
// agent that reports no status is only among the panes.
export function sessionIn(space, agent, agents, panes, spaces) {
  const here = agents.filter((a) => a.space === space), tabs = new Set((spaces.find((s) => s.id === space)?.tabs ?? []).map((t) => t.id));
  const quiet = panes.find((p) => p.terminal && tabs.has(p.tab) && p.program?.key === agent.key);
  const found = here.find((a) => a.program?.key === agent.key) ?? (quiet ? { address: quiet.terminal, program: quiet.program } : null)
    ?? here.find((a) => a.program?.key === CLAUDE.key) ?? here[0];
  return found ? { address: found.address, name: found.program?.name ?? agent.name } : null;
}
