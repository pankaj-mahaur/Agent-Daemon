export const meta = { name: 'parallel-run', description: 'The parts of /{{f}}:parallel: build parts in waves, integrate them in the run workspace, verify and review. Only for /{{f}}:parallel, which starts it.' }
/* @flows:constants */
/* @flows:prelude */
const parts = Array.isArray(A.parts) ? A.parts.filter((p) => p && typeof p.id === 'string' && typeof p.root === 'string' && absolute(p.root)) : []
if (!parts.length) fail('no parts')
if (parts.length > FLOWS.caps.parts) fail('at most ' + FLOWS.caps.parts + ' parts')
if (typeof A.plan !== 'string' || !A.plan) fail('no plan')

await call('tester', ['Precondition: check the base snapshot verifies and every part root exists. Edit nothing.'], 'precondition')
const byWave = new Map()
for (const p of parts) byWave.set(Number(p.wave) || 1, [...(byWave.get(Number(p.wave) || 1) ?? []), p])
for (const w of [...byWave.keys()].sort((a, b) => a - b)) {
  await waves(byWave.get(w), (p) => call(builder, ['Part ' + p.id + ' in its own root: ' + p.root, 'Owned files: ' + text(p.files), 'Edit only; do not run the checks.', 'Plan:', A.plan], 'part-' + p.id))
}
await call('integrator', ['Apply each part into the run root, in wave order: ' + parts.map((p) => p.id).join(', ')], 'integrate')
let verified = await call('tester', ['Run these checks in the run root, then snapshot and write the run diff:', ...checks], 'verify')
let rounds = 0
let open = 0
while (rounds < caps.rounds) {
  rounds++
  const r = await call('reviewer', ['Lens: plan and correctness. Review the run diff in the meta folder against the plan:', A.plan], 'review-' + rounds)
  open = blocking(await call('validator', ['Validate these findings. End with CONFIRMED-BLOCKING: <count of confirmed critical and high>.', text(r)], 'validate-' + rounds))
  if (open === 0 || rounds === caps.rounds) break
  await call(builder, ['Fix the confirmed critical and high findings in the run root.'], 'fix-' + rounds)
  verified = await call('tester', ['Run these checks again, then snapshot and write the run diff:', ...checks], 'reverify-' + rounds)
}
return done({ parts: parts.length, rounds, open, verified: text(verified) })
