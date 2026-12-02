// The console: a small shell to the right of a tab's Claude Code session,
// a pane like any other, named so it is found again. Hiding it zooms the
// session's pane, so its shell keeps running.
import { panes, run, settings } from "herdr";

export const CONSOLE = "Console";

export const consoleOf = (tab, all = panes()) => all.find(p => p.tab === tab && p.name === CONSOLE) ?? null;
// The pane the console sits beside: the tab's agent, else its first pane.
export const leadOf = (tab, all = panes()) => all.find(p => p.tab === tab && p.name !== CONSOLE && p.program?.agent) ?? all.find(p => p.tab === tab && p.name !== CONSOLE) ?? null;

// Splits `lead` and narrows the new pane to about a third of `width`
// (the tab's width in window px), at least 320 px wide.
export async function addConsole(lead, width, cx) {
  const before = new Set(panes().filter(p => p.tab === lead.tab).map(p => p.pane));
  run("pane.split", { direction: "right", pane: lead.pane });
  let made;
  for (let i = 0; i < 60 && !made; i++) {
    await cx.sleep(50);
    made = panes().find(p => p.tab === lead.tab && !before.has(p.pane));
  }
  if (!made) return;
  run("pane.rename", { pane: made.pane, name: CONSOLE });
  // The split is even: move the border right by what the console gives up.
  const zoom = settings()?.zoom || 1, total = width / zoom;
  const spare = total / 2 - Math.max(320, total * 0.3);
  if (Number.isFinite(spare) && spare >= 1) run("pane.resize", { direction: "right", pane: lead.pane, px: Math.round(spare) });
  run("pane.focus", { pane: lead.pane });
}

// Shows the tab's console (making one if it has none) or hides it.
export function toggleConsole(tab, width, cx) {
  const all = panes(), lead = leadOf(tab, all);
  if (!lead) return;
  if (!consoleOf(tab, all)) cx.spawn(async cx => addConsole(lead, width, cx));
  else run("pane.zoom", { pane: all.find(p => p.tab === tab && p.zoomed)?.pane ?? lead.pane });
}
