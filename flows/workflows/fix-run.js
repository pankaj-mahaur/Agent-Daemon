export const meta = { name: 'fix-run', description: 'The steps of /{{f}}:fix after its approval: reproduce, find the cause, fix, prove, review once. Only for /{{f}}:fix, which starts it.' }
/* @flows:constants */
/* @flows:prelude */
if (typeof A.task !== 'string' || !A.task) fail('no bug report: fix-run takes what is wrong')
if (!checks.length) fail('fix needs at least one check command')
const light = A.depth === 'light'
// The run stops and asks (state needs-input) rather than patching on: the main thread shows the reason and relaunches or ends it.
const stop = (reason, extra) => done({ state: 'needs-input', reason, ...extra })

const baseline = await call('tester', ['Baseline: run these checks once and record the failing lines. Edit nothing:', ...checks], 'baseline', { snapshot: 'end-0' })
const repro = text(await call(builder, ['Reproduce this bug first. Do not fix anything.', A.task, 'Write the smallest failing test or command that shows it, run it, and show its output failing. If you cannot make it fail, stop and say what you tried.', 'End with the line REPRODUCED: yes or REPRODUCED: no.'], 'reproduce'))
if (!/^\s*REPRODUCED:\s*yes\b/im.test(repro)) return stop('not-reproduced', { reproduction: repro })

const map = text(await call('scout', ['Map the code this bug touches and how the failing path reaches it. Report the files, the risks, and the checks that cover them.', A.task, 'Reproduction:', repro], 'triage-map'))
const triage = text(await call('planner', ['Find the root cause. Walk the ladder cheapest first: services up, data present, cache stale, request correct, code wrong. Check the boring causes: wrong environment or account, an expired or truncated key, a stale process holding the port, a saved setting overriding the file, a CDN serving the old build. Narrow by bisecting the commit, the input or the component.', 'Rank the hypotheses. For each: what would disprove it, and the cheapest test that does. Two hypotheses disproved on the same line of attack means stop.', 'End with ROOT-CAUSE: <one sentence with its evidence>, or ROOT-CAUSE: unknown.', A.task, 'Reproduction:', repro, 'Map:', map], 'triage'))
if (!/^\s*ROOT-CAUSE:\s*(?!unknown\b)\S/im.test(triage)) return stop('no-root-cause', { triage })

await call(builder, ['Fix the root cause named below, with the smallest change. Add a regression test that fails before your fix and passes after it. Never loosen a security or validation check, never swallow the error, and stop and say so when the fix needs a schema, dependency or deploy-config change.', triage, 'Reproduction:', repro], 'fix')
const proof = await call('tester', ['Run the reproduction and these checks, compare with the baseline, then snapshot and write the run diff:', ...checks, 'Baseline:', text(baseline), 'Reproduction:', repro, 'End with PROVED: yes only if the reproduction now passes and there are no new failures against the baseline; otherwise PROVED: no.'], 'prove', { snapshot: true })
if (!/^\s*PROVED:\s*yes\b/im.test(text(proof))) return stop('not-proved', { proof: text(proof) })

let residual = ''
let blockingCount = 0
if (!light) {
  const found = text(await call('reviewer', ['Lens: the fix against the root cause. Review the run diff in the meta folder.', 'Also list, without fixing anything, other places in the code with the same pattern.', 'Root cause:', triage], 'review-1'))
  residual = text(await call('validator', ['Validate these findings. End with CONFIRMED-BLOCKING: <count of confirmed critical and high>.', found], 'validate-1'))
  blockingCount = blocking(residual)
}
return done({ state: 'done', rootCause: triage, proved: true, open: blockingCount, residual, verified: text(proof) })
