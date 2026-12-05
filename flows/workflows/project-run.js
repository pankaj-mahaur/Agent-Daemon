export const meta = { name: 'project-run', description: 'The planning stage of /{{f}}:project: research, plan in parts, review rounds until the plan holds. Reads only. Only for /{{f}}:project, which starts it.' }
/* @flows:constants */
/* @flows:prelude */
if (typeof A.goal !== 'string' || !A.goal) fail('no goal')
const scope = typeof A.scope === 'string' ? A.scope : ''
// A relaunch after a stop (same run id): `plan` is the plan so far and skips research and plan v1; `notes` are the user's changes to apply first.
const resumed = typeof A.plan === 'string' && A.plan.length > 0
const notes = typeof A.notes === 'string' && A.notes ? A.notes.slice(0, 4000) : ''
const sets = (Array.isArray(A.questions) ? A.questions.filter((s) => typeof s === 'string' && s) : []).slice(0, 3)
const LENSES = [
  ['technical', 'Check every claim the plan makes about the code, an API, a library or a platform against the code or its documentation, not against the plan\'s word. Trace each part end to end: what it reads, what it writes, what calls it, what happens on failure, restart and concurrent use. Look for what is missing: migration and rollback, permissions, error and empty states, limits and quotas, secrets handling, how it survives an upstream change, how it is tested. Check the order: no part may depend on a later one, and each must be verifiable alone. Check each Done-when: observable, and unable to pass while the work is broken. Name the unknowns the plan treats as known.'],
  ['product', 'Restate the ask in one sentence from the plan\'s goal, then check every part against it: what was asked for and is missing, what is planned that nobody asked for. Walk the first-use path and the unhappy paths (empty, loading, error, offline, slow, a returning user with old data). Check the order of delivery: is the first part something a person can try? Check that the result will feel finished, not like a scaffold that compiles. List decisions that are matters of taste and were made silently, and what it costs to run. End with two lists: cut (scope nobody asked for) and ask the user (decisions that are theirs).'],
]
const RUBRIC = 'Severity: critical = cannot work, loses data, leaks a secret or breaks production; high = works only in the demo case or forces a rewrite of a later part; medium = a real defect with a contained fix; low = clarity or polish. A risk that a spike or a gate with a fallback already covers is medium. Each finding: severity, the plan section, the finding, evidence (file:line or a link), and the concrete change. Do not rewrite the plan and do not praise it; if nothing is critical or high, say so.'

const need = 1 + (resumed ? 0 : sets.length + 1) + (notes ? 1 : 0) + 3
if (caps.perRun < need) fail('the agent cap (' + caps.perRun + ') is below the ' + need + ' agents this stage needs')
if (caps.perRound !== null && caps.perRound < 3) fail('a plan-review round needs 3 agents: the per-round cap is ' + caps.perRound)
// A verdict is the LAST CONFIRMED-BLOCKING line of the validator's reply; null when it is missing or not a number.
const confirmed = (v) => {
  const all = [...text(v).matchAll(/^[ \t]*CONFIRMED-BLOCKING:[ \t]*(.*?)[ \t]*$/gim)]
  const n = all.length ? all[all.length - 1][1] : null
  return n !== null && /^\d+$/.test(n) ? Number(n) : null
}
const afford = (n) => caps.perRun - usage.length >= n
let ledger = []
let plan = A.plan
const partial = (reason, extra) => done({ state: 'needs-input', reason, ledger, plan, ...extra })

await call('tester', ['Precondition: check the run root exists and list the top-level folders. Edit nothing.'], 'precondition')
const research = resumed ? [] : await waves(sets.map((set, i) => ({ set, i })), ({ set, i }) => call('researcher', ['Answer these questions from primary sources. Mark every claim VERIFIED or UNVERIFIED. Read-only; stay under 500 words.', set], 'research-' + (i + 1)))
if (!resumed) plan = text(await call('planner', ['Write plan v1 for this goal. Include: the goal with measurable success criteria; a decisions table where every row says why and cites the research; the parts, each small enough for one iterate loop, with owned files, dependencies, tier, skills and a Done-when of checkable statements (each ending with the command that checks it where one exists); risks; what stays for later; a revision log.', 'Goal: ' + A.goal, scope ? 'Scope and decisions: ' + scope : '', research.length ? 'Research:' : 'No research was needed.', ...research.map(text)], 'plan-v1'))
if (resumed && notes) plan = text(await call('planner', ['Revise the plan with the user\'s changes below: apply each, bump the version and add a line to the revision log. Keep the plan whole.', 'Changes:', notes, 'Plan:', plan], 'revise-notes'))

let rounds = 0
let open = 1
while (rounds < caps.rounds) {
  rounds++
  if (rounds > 1) newRound()
  const start = usage.length
  if (!afford(3)) return partial('cap-reached', { rounds: rounds - 1, open })
  const found = await waves(LENSES, ([lens, how]) => call('reviewer', ['Lens: ' + lens + '. Review this plan as a fresh reviewer who has not seen the conversation. ' + how, RUBRIC, 'Plan:', plan], 'review-' + lens + '-' + rounds))
  const verdict = text(await call('validator', ['Try to disprove each finding against the code and the docs. End with CONFIRMED-BLOCKING: <count of confirmed critical and high>.', ...found.map(text)], 'validate-' + rounds))
  const n = confirmed(verdict)
  if (n === null) return partial('validator-silent', { rounds, open })
  open = n
  ledger.push({ round: rounds, blocking: open })
  if (open === 0 || rounds === caps.rounds) break
  if (!afford(1) || (caps.perRound !== null && caps.perRound - (usage.length - start) < 1)) return partial('cap-reached', { rounds, open })
  plan = text(await call('planner', ['Revise the plan: apply every confirmed finding or decline it with a written reason, bump the version and add a line to the revision log. Keep the plan whole.', 'Findings:', verdict, 'Plan:', plan], 'revise-' + rounds))
}
const settled = open === 0
return done({ state: settled ? 'final' : 'needs-input', reason: settled ? undefined : 'plan-not-final', resumed, rounds, open, ledger, questions: sets.length, plan, research: research.map(text) })
