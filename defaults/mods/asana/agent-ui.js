// Reads which agent to start (see agent.js), starts it, and draws the row
// that picks one. The same file in the projects, asana and review mods.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { knownAgents, appHome, readTextFile, writeTextFile, run, hc, terminals } from "herdr";
import { pickAgent, withAgent } from "./agent.js";

export async function agentChoice() {
  const [known, settings, programs] = await Promise.all([
    knownAgents().catch(() => []),
    readTextFile(`${appHome()}/settings.json`).catch(() => null),
    readTextFile(`${appHome()}/programs.json`).catch(() => null),
  ]);
  return pickAgent(known, settings, programs);
}

// Makes `key` the agent started from now on. Rejects when settings.json can't be written.
export async function setAgent(key) {
  const file = `${appHome()}/settings.json`;
  for (let attempt = 0; ; attempt++) {
    const raw = await readTextFile(file), next = withAgent(raw, key);
    if (next === null) throw new Error("settings.json has errors: fix it first.");
    try { return void await writeTextFile(file, next, raw); }
    catch (e) { if (attempt >= 2) throw e; }
  }
}

// Starts `agent` in a new space on `folder`, or a new tab of `space` (where
// that tab would start anyway, unless `folder` says otherwise), with
// `task` as its first message. One that takes no message as an argument gets
// it typed once its screen has drawn and stays as it is (it has two minutes
// to come up). Nothing is typed into the shell an agent that ended leaves.
export async function startAgent(cx, agent, { space = null, folder = null, task = null }) {
  const args = { argv: agent.run, ...(folder ? { folder } : {}), ...(space ? { space } : {}) }, command = space ? "tab.new" : "space.new";
  if (!task || !agent.typed) return void run(command, { ...args, ...(task ? { task } : {}) });
  const before = new Set(terminals().map((t) => t.address));
  run(command, args);
  const fresh = () => terminals().find((t) => !before.has(t.address) && t.state === "live");
  for (let i = 0; i < 40 && !fresh(); i++) await cx.sleep(250);
  const address = fresh()?.address;
  if (!address) throw new Error(`${agent.name} did not start.`);
  let last = null;
  for (let i = 0, still = 0; i < 120 && still < 2; i++) {
    await cx.sleep(1000);
    const screen = (await hc(["read", address]).catch(() => null))?.stdout ?? "";
    still = screen.trim() && screen === last ? still + 1 : 0;
    last = screen;
  }
  const now = terminals().find((t) => t.address === address);
  if (!now || now.state !== "live" || now.program?.shell) throw new Error(`${agent.name} ended before it could take the message.`);
  const r = await hc(["send", address, task]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || `${agent.name} did not take the message.`);
}

// The row that picks one of `list`: `chosen` is lit, `pick(agent, event, cx)` on a click.
export function agentChips(t, id, list, chosen, pick) {
  return h_flex().id(id).flex_none().flex_wrap().gap(6).items_center()
    .child(div().flex_none().text_size(11.5).text_color(t.dim).child("Agent"))
    .children(list.map((agent) => div().id(`${id}-${agent.key}`).flex_none().h(24).px(9).flex().items_center().rounded(6).border_1().text_size(11.8).cursor_pointer()
      .border_color(agent.key === chosen?.key ? t.accent : t.input).text_color(agent.key === chosen?.key ? t.foreground : t.muted)
      .when(agent.key === chosen?.key, (el) => el.bg(t.raised)).hover((s) => s.text_color(t.foreground))
      .on_click((e, cx) => pick(agent, e, cx)).child(agent.name)));
}
