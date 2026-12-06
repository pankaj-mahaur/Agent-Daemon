# Is memory working? The report and the repeat-correction rate

ad's memory is meant to make you correct your agent less often. `ad memory
report` (or `npx agent-daemon-memory report`) shows whether it does, from your
own store, for the project you run it in:

```
Memory report — last 30 days, this project
  Corrections captured        14   (hooks 11, record tools 3)
  Repeated corrections        3 (21%, lower is better)
    shown first, repeated     1
    not shown                 1
    unknown (pull or hookless) 1
  Lessons shown per session   median 6, about 1.1k tokens
  Feedback                    useful 11, stale 2, wrong 1 (precision 0.79)
  Waiting for review          4   (ad review)
```

`--days N` changes the window, `--all-projects` counts every project, `--json`
prints the numbers as JSON, and `--share` prints them with no project name,
path, lesson or session id, for pasting into an issue. Nothing is sent anywhere.

## What counts

- **A correction** is anything captured as one: your own words through ad's
  hooks or a digest, or a correction an agent recorded with
  `memory_record_correction`.
- **A repeat** is a correction that matches a lesson memory **already had
  accepted**, in this project (or accepted as cross-project), from an **earlier
  session**. It matches when the text is the same note (case, spacing and end
  punctuation aside) or very similar (the search's best hit shares at least 60%
  of its content words). A correction repeated within the same session is not a
  repeat; neither is one that matches only another project's lesson, or a note
  still waiting for your review. One session counts a correction once, and a
  lesson's repeat once: the hooks and that session's digest often say the same
  thing in different words.
- **The repeat-correction rate** is repeats ÷ corrections in the window.

For each repeat, ad tells three cases apart:

| Case | Meaning | What ad does |
|---|---|---|
| shown first, repeated | the lesson was shown to that session and the same correction still came | after the second time, `ad review` offers to reword the lesson (`memory-reword`): you edit it, the new text replaces the old one |
| not shown | the session's hooks were tied to it and the lesson wasn't among what memory showed | the lesson ranks a little higher next time (accepted lessons only) |
| unknown | the correction came through the memory tools, which can't tie it to a session | nothing |

Rewording goes through the same gate as every accept: your own terminal, typed
confirmation, no `--yes`.

## Feedback

`memory_feedback(id, verdict)` (`useful`, `stale`, `wrong`) now changes ranking:
search multiplies a lesson's score by 0.7 to 1.3 depending on its feedback. The
first verdict sets the value; later ones average in. For a cross-project lesson
only the verdicts given **in the project that is searching** count, so feedback in
one project can't sink a lesson for every other project.

## Limits

- SessionStart knows the session only when the host passes its id
  (`CLAUDE_SESSION_ID`); otherwise its lessons are recorded without a session and
  repeats from that session count as unknown.
- "Lessons shown per session" counts sessions whose host passed an id.
- "Similar" is a word-overlap test, not a meaning test: a rephrased correction
  with different words can be missed.
- The report counts what happens in your projects; it can't say what would have
  happened without memory. The controlled comparison (no memory, the host's own
  memory, a rules file, ad) is the [correction benchmark](../../bench/correction-bench/PROTOCOL.md).

## The repeat-mistake rate

The repeated-correction count above needs *you* to correct the agent again. The
repeat-mistake rate asks the store directly: after a lesson was learned, did a later
session break it? It needs the opt-in tool-event log (`ad config tool-events on`,
see [privacy](../privacy.md)); with the log off, `ad memory regress` and the report say
they cannot measure and show no number.

A lesson becomes a **check**, one of four kinds:

| Kind | Relevant session | Violation |
|---|---|---|
| `forbidden-command` | it ran any shell command | it ran one of the named programs |
| `forbidden-pattern` | it wrote any file | it wrote a file directly in one of the globs' folders with that extension (not a subfolder) |
| `required-convention` | it touched the scope glob | none of the named programs ran at or after its last touch |
| `must-mention` | it touched the scope glob | no assistant message of the session holds a phrase (case-insensitive) |

A session with no stored transcript is *unmeasured* for `must-mention`: shown
separately, never counted either way. Globs are a folder and an extension
(`src/memory/*.mjs`), the same shape the tool-event log hashes, so `**`, a bare `*.js`
or a path outside the project are refused rather than silently never matching; a file
path inside the project is turned into its glob. Programs are names only (`npm`, `yarn`), never arguments.

**The rate**, per ISO week (Monday 00:00 UTC; a session belongs to the week of its first
tool event): violations ÷ relevant sessions. With several checks both sides count
(session, check) pairs. A week with no relevant session has no rate, not 0%. The tool-event
log keeps no project, so the rate covers this machine's store.

```
ad memory regress add forbidden-command yarn --learning 12
ad memory regress add required-convention --scope src/*.mjs --require npm
ad memory regress add must-mention --scope db/*.sql --phrase migration
ad memory regress list
ad memory regress --weeks 4            # rate by week, in total and per check
ad memory regress --check              # exit 1 when this week has a violation
ad memory regress remove c2
```

`ad memory report` shows the same rate in one line, by week, for this machine (not just
the project the report is about); `--share`, with or without `--json`, leaves out the
checks' programs, globs and phrases.

## Week by week, the weekly line and sharing

`report` ends with a `Week by week` table for the last 4 weeks (`--weeks N`, up to 25):
new learnings captured (from every source), in use before review, accepted, recalled to an
agent (each learning once a week), said again after you accepted it, and how often a rule
asked or stopped. A `–` means the rule log no longer reaches back that far.

- Under it (Phase D), `By agent` splits the window by host: corrections, repeated ones,
  asks and stops per agent. `Rule hits by week` shows each rule's asks
  and stops per week, by rule id only (`rules list` names them), so `--share` still holds no
  rule text. `view` shows both, and the repeat-mistake rate, on its `Agents and trends` tab.
- Once a week, the first attended Claude Code session shows one line such as
  "Last week: 3 stopped, 2 asked, 1 repeated" (nothing when every number is 0).
- `report --share-link` prints a prefilled GitHub Discussions post with those counts and
  nothing else. Nothing is sent: you open it and decide.
- `report --purge` removes what the history import found in this project (its sentences
  and the learnings from it still waiting for review), in your own terminal after you
  type `y`. Accepted learnings stay.
- A week after you install, `doctor` points to the feedback thread.

Your learnings themselves: [list, edit, forget, export](learnings.md).

