export const meta = { name: 'iterate-run', description: 'The rounds of /{{f}}:iterate: build or fix, verify, review, and stop when the checks pass the bar. Only for /{{f}}:iterate, which starts it.' }
/* @flows:constants */
/* @flows:prelude */
if (typeof A.task !== 'string' || !A.task) fail('no task')
if (!checks.length) fail('iterate needs at least one exit check')
const bar = A.bar === 'standard' ? 'standard: no critical or high finding' : 'strict: no medium-or-worse finding'

const baseline = await call('tester', ['Baseline: run these checks once and record the failing lines:', ...checks], 'baseline', { snapshot: 'end-0' })
let rounds = 0
let verdict = 'CONTINUE'
let last = ''
while (rounds < caps.rounds) {
  rounds++
  if (rounds > 1) newRound()
  const start = usage.length
  const room = () => caps.perRound - (usage.length - start)
  await call(builder, [rounds === 1 ? 'Build:' : 'Fix what the last round found:', A.task, A.plan ? 'Plan:\n' + A.plan : '', last], 'build-' + rounds)
  const v = await call('tester', ['Run these checks, compare with the baseline, then snapshot and write the run diff:', ...checks, 'Baseline:', text(baseline)], 'verify-' + rounds, { snapshot: true })
  if (room() >= 2) {
    const r = await call('reviewer', ['Lens: correctness. Review the run diff in the meta folder. Bar: ' + bar], 'review-' + rounds)
    last = text(await call('validator', ['Validate these findings. End with CONFIRMED-BLOCKING: <count of confirmed findings at or above the bar>.', text(r)], 'validate-' + rounds))
  }
  if (blocking(last) === 0 && room() >= 1) {
    verdict = /^\s*STOP\b/.test(text(await call('evaluator', ['Exit bar: ' + bar + ', no new failures against the baseline.', 'Checks:', text(v), 'Findings:', last], 'exit-' + rounds))) ? 'STOP' : 'CONTINUE'
    if (verdict === 'STOP') break
  }
}
return done({ rounds, verdict, residual: last })
