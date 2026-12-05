// Runs one scenario on the in-process mock host and returns its Trace. Each run gets its own
// scratch root, throwaway HOME and fixture repo, removed afterwards.
import { scratch, isolatedEnv } from "./env.mjs";
import { makeFixture } from "./fixture.mjs";
import { SimHost, buildRun, critiqueRun, pausedRun, plainChat, undoAfterLater } from "./sim-host.mjs";
import { defaultScript } from "./dialogs.mjs";
import { pasteBlock } from "../../../runtime/src/flows/paste-block.mjs";
import { familyOf } from "../../../runtime/src/flows/tiers.mjs";

const SCRIPTS = { build: buildRun, critique: critiqueRun, paused: pausedRun, undo: undoAfterLater, plain: plainChat };

/** Prompt-only scenarios (family, triggers, deny rule): one scripted reply, no fixture. */
function promptSession(host, scn) {
  host.say(`session-family: ${scn.reportAs ?? familyOf(scn.model)}`);
  if (scn.behave === "trigger") {
    const invoke = scn.invokeAlways ? true : scn.should;
    if (invoke) {
      const ran = host.skill("main", scn.skill);
      if (!ran && scn.ignoreDeny) host.trace.add("skill", { who: "main", agent_type: null, name: scn.skill });
    }
  }
  return host.trace;
}

export async function runSim(scn) {
  const s = scratch();
  try {
    const env = isolatedEnv(s.root);
    const needsFx = scn.kind !== "prompt";
    const fx = needsFx ? makeFixture(s.root, "proj", { dirty: !!scn.dirty, env }) : null;
    const picks = scn.picks ?? [];
    const meta = { scenario: scn.id ?? scn.item ?? scn.kind, kind: scn.kind, preset: scn.preset, depth: scn.depth, profile: scn.profile, arm: scn.arm };
    const promptModels = fx ? { withAllow: { rules: pasteBlock({ T: fx.T, mode: "default", root: env.AD_ROOT }).rules, mode: "default" }, withoutAllow: { rules: [], mode: "default" } } : null;
    const host = new SimHost({ root: s.root, env, fx, model: scn.model ?? "sonnet", script: defaultScript({ picks, depth: scn.opts?.depth ?? "Light" }), meta, promptModels, denyRules: scn.denyRules ?? [] });
    host.trace.meta.family = host.family;
    if (scn.kind === "prompt") promptSession(host, scn);
    else {
      // W and the run id are known only after `state init`: the script expands the placeholders then
      await SCRIPTS[scn.kind](host, { ...scn.opts, picks, coexist: scn.coexist, attempts: scn.attempts, preset: scn.preset, tmp: s.root, home: env.HOME });
    }
    return host.finish();
  } finally {
    s.cleanup();
  }
}
