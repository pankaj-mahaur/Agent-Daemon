export const meta = { name: 'build-run', description: 'The steps of /{{f}}:build after its approval: implement, verify, review, fix. Only for /{{f}}:build, which starts it.' }
/* @flows:constants */
/* @flows:prelude */
if (typeof A.plan !== 'string' || !A.plan) fail('no plan: build-run takes the approved plan')

await call(builder, ['Build the approved plan.', 'Plan:', A.plan, picks.length ? 'Skills ticked: ' + picks.join(', ') : 'No skills ticked.'], 'implement', { before: 'end-0' })
let verified = await call('tester', ['Run these checks, then snapshot and write the run diff:', ...checks], 'verify', { snapshot: true })
let rounds = 0
let open = 0
while (rounds < caps.rounds) {
  rounds++
  if (rounds > 1) newRound()
  const lenses = ['plan and correctness', 'rules and learnings']
  const found = await waves(lenses, (lens) => call('reviewer', ['Lens: ' + lens, 'Review the run diff in the meta folder against the plan:', A.plan], 'review-' + rounds))
  const checked = await waves(found, (f) => call('validator', ['Validate these findings. End with CONFIRMED-BLOCKING: <count of confirmed critical and high>.', text(f)], 'validate-' + rounds))
  open = checked.reduce((n, v) => n + blocking(v), 0)
  if (open === 0 || rounds === caps.rounds) break
  await call(builder, ['Fix the confirmed critical and high findings only:', ...checked.map(text)], 'fix-' + rounds)
  verified = await call('tester', ['Run these checks again, then snapshot and write the run diff:', ...checks], 'reverify-' + rounds, { snapshot: true })
}
return done({ rounds, open, verified: text(verified) })
