// Shared by every flows workflow (copied in at build time, after the constants).
// Caps and the tier table are constants: args can only lower a cap, never raise it, and
// every agent gets its model and effort from FLOWS.tiers, never from args.
const A = args && typeof args === 'object' ? args : {}
const fail = (m) => { throw new Error('flows: ' + m) }
if (typeof A.runId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{5,63}$/.test(A.runId)) fail('no run id: start this workflow from its /' + FLOWS.prefix + ' preset')
const absolute = (p) => typeof p === 'string' && p.length < 1024 && !/[\n\r\0]/.test(p) && (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p))
if (!absolute(A.root)) fail('no run root')
if (!absolute(A.meta)) fail('no meta folder')
const lower = (v, cap) => (Number.isInteger(v) && v >= 1 && v < cap ? v : cap)
const caps = Object.freeze({
  wave: lower(A.caps?.wave, FLOWS.caps.wave),
  perRun: lower(A.caps?.perRun, FLOWS.caps.perRun),
  rounds: lower(A.caps?.rounds, FLOWS.caps.rounds),
  perRound: FLOWS.caps.perRound == null ? null : lower(A.caps?.perRound, FLOWS.caps.perRound),
})
const family = FLOWS.families.includes(A.session) ? A.session : 'unknown'
const profile = FLOWS.profiles.includes(A.profile) ? A.profile : 'default'
const usage = []
const text = (v) => (typeof v === 'string' ? v : JSON.stringify(v ?? ''))
const brief = (lines) => ['Run root: ' + A.root, 'Meta folder: ' + A.meta, 'Run id: ' + A.runId, ...lines].join('\n')

function call(role, lines, label) {
  if (usage.length >= caps.perRun) fail('the agent cap for this run (' + caps.perRun + ') is reached')
  const t = FLOWS.tiers[profile][family][role]
  if (!t) fail('unknown role ' + role)
  const extra = {}
  if (t.model) extra.model = t.model
  if (t.effort) extra.effort = t.effort
  usage.push({ label, role, model: t.model ?? 'session', effort: t.effort ?? 'session' })
  return agent(brief(lines), { ...extra, label, agentType: FLOWS.prefix + ':' + role })
}

async function waves(items, fn) {
  const out = []
  for (let i = 0; i < items.length; i += caps.wave) {
    out.push(...(await parallel(items.slice(i, i + caps.wave).map((x) => () => fn(x)))))
  }
  return out
}

const blocking = (v) => Number(/CONFIRMED-BLOCKING:\s*(\d+)/.exec(text(v))?.[1] ?? 0)
const checks = Array.isArray(A.checks) ? A.checks.filter((c) => typeof c === 'string').slice(0, 8) : []
const picks = Array.isArray(A.picks) && A.picks.length ? A.picks.filter((p) => typeof p === 'string').slice(0, 4) : []
const builder = picks.length ? 'implementer-skills' : 'implementer'
const done = (extra) => ({ runId: A.runId, profile, family, caps, spawned: usage.length, usage, ...extra })
