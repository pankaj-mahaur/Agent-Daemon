export const meta = { name: 'critique-run', description: 'The lenses of /{{f}}:critique: one reviewer per lens, each finding validated. Reads only. Only for /{{f}}:critique, which starts it.' }
/* @flows:constants */
/* @flows:prelude */
const LENSES = ['learnings and rules', 'correctness', 'security', 'tests']
const lenses = (Array.isArray(A.lenses) ? A.lenses : LENSES).filter((l) => LENSES.includes(l)).slice(0, 4)
if (!lenses.length) fail('no lens')
const scope = typeof A.scope === 'string' && A.scope ? A.scope : 'the working diff'

await call('tester', ['Write the diff of ' + scope + ' into the meta folder; report its path, --stat, size and sha256. Edit nothing.'], 'scope')
const found = await waves(lenses, (lens) => call('reviewer', ['Lens: ' + lens, 'Review the diff file in the meta folder. Read the code around it under the run root.'], 'find-' + lens))
const checked = await waves(found.map((f, i) => [lenses[i], f]), ([lens, f]) => call('validator', ['Lens: ' + lens, 'Validate these findings. End with CONFIRMED-BLOCKING: <count of confirmed critical and high>.', text(f)], 'validate-' + lens))
return done({ lenses, findings: checked.map(text), blocking: checked.reduce((n, v) => n + blocking(v), 0) })
