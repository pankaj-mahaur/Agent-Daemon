# Your learnings: list, show, edit, forget, export, import

Everything memory learned from your corrections is yours to see and change. The same
commands work as `ad learnings …` and `npx agent-daemon-memory learnings …`.

| Command | What it does | Where it runs |
|---|---|---|
| `learnings list` | This project's learnings in use or waiting for review, plus your accepted all-project ones. `--status accepted\|provisional\|pending\|flagged\|hidden\|archived\|rejected\|superseded\|all`, `--json`, `--limit N`. | anywhere |
| `learnings list --all-projects` | Every project's learnings. | your own terminal |
| `learnings show <number>` | One learning: its words, where it came from, when it was saved and accepted, how often it was recalled and said again after you accepted it, and its rule. | anywhere |
| `learnings edit <number>` | Opens the words in your editor (`VISUAL`, `EDITOR`, else Notepad on Windows and `vi` elsewhere), or takes `--text "<new words>"`. | your own terminal |
| `learnings forget <number>` | Removes a learning for good once you type its number back. | your own terminal |
| `learnings export [--out <file>] [--force]` | Writes your accepted learnings to a file (`ad-learnings.json` by default) for your own private repository. | your own terminal |
| `learnings import <file>` | Brings a learnings file in. Every learning waits for your review. | your own terminal |

"Your own terminal" means a terminal you typed the command into, not an agent's shell or a
script: the same check `review` uses. Run from an agent's shell, `list` and `show` show
this project's learnings with any secret masked, a held-back learning's reason instead of
its words, and no command that changes a learning.

## Code anchors

When a learning names a code file, such as `src/memory/recall.mjs` or `` `rankResults` in recall.mjs ``, ad anchors it to that code: the file path, the symbol named next to it, and a hash of the symbol's body (spaces normalised, its own name masked). A note that names a file but no symbol in it anchors on the file.

After the checked-out commit changes, a background job started at session start re-checks every anchor. The hook never waits for it. It runs git read-only and offline: one rename-aware diff, then one read of the changed files. If the old commit is gone (a shallow clone or rewritten history), it scans the files at the current commit instead.

| Verdict | Meaning | What you see |
|---|---|---|
| `valid` | Same file, same body (lines may have moved) | Nothing |
| `relocated` | Same body under a new path or name | Nothing; the anchor follows it |
| `changed` | The symbol is there, its body differs | Recall marks the note "the code it names changed since" |
| `detached` | The symbol or file is gone | Recall marks the note "the code it names is gone" |

A changed or gone note is flagged, never deleted. `ad review` lists it under "The code it names changed or is gone": keep it (the next pass anchors it again on the current code) or forget it. Symbols are found without a parser, for JavaScript and TypeScript, Python, Go and Rust; other code files get file-level anchors. Anchors stay on this machine: export and sync leave them out.

## Editing

- An **accepted** learning keeps its place: the new words become a new accepted learning
  (`#12 is now #31`) and the old words are kept as history, never shown to your agents.
  A rule made from it moves to the new number and keeps the reason it was approved with.
- A learning that **waits for review** (or was in use before review) changes in place and
  waits for review again.
- The new words pass the same checks as `remember`: a secret, or words that read like an
  instruction to the agent, are refused and nothing changes.
- The editor must wait until you close the file. VS Code: set `EDITOR="code --wait"`. If
  the editor returns at once, nothing changes and the message says so.

## Forgetting

`learnings forget <number>` is the same as `forget <number>`. An accepted learning goes
for good only after you type its number back. Its older wordings go with it, and so do the
lines that hold its words in the capture journals and proposal files (other lines stay). A
file git tracks is listed, not changed. A rule made from it keeps asking or stopping until
you remove the rule.

## Export and import

The export holds only accepted learnings, with their words, category, scope and rules.
It holds no ids, paths, tags, evidence or counts; secrets are masked, your home folder
becomes `~` and your account name `<user>`; a learning that still looks like it holds a
secret is left out. The file holds your learnings' words: keep it in a private repository.
ad never pushes it.

An import adds each learning for review in this project. Learnings you already have, or
deleted before, are skipped; words that read like an instruction are held back for a closer
look; rules in the file are held back until you accept the learnings and propose the rules
again in review.

`ad state export` (moving to a new computer) is different: it carries your whole memory,
including what waits for review, but not your rules.

## Sync between your machines

> Held for after the launch: this ships in a release after 27 Jan 2027.

`ad memory sync` does the export and import above through a private git repo you name, so
you don't move files by hand. It runs in `ad` only; `agent-daemon-memory` makes no git calls.

| Command | What it does |
|---|---|
| `ad memory sync init <repo> [--branch <name>]` | Names the private repo (an SSH or HTTPS URL, or a path). Your own terminal. |
| `ad memory sync push [--name <name>]` | Sends this project's accepted learnings as this machine's own file. Your own terminal. |
| `ad memory sync pull [--name <name>]` | Brings the other machines' learnings for this project into review. Your own terminal. |
| `ad memory sync status` | Shows the repo, this machine's id and the last push and pull. |

- **What goes up** is exactly what `learnings export` writes: accepted learnings of this
  project and your global ones, redacted the same way. Learnings that wait for review, are
  in use before review, are held back, hidden or replaced, other projects' learnings, and
  anything still secret-shaped never leave.
- **What comes down** waits for your review (`ad review`), as `learnings import` does. Nothing
  pulled is ever accepted or turned into a rule on its own.
- **Layout:** `learnings/<name>/<machine>.json`. `<name>` is the project folder's name unless
  you pass `--name` (use the same name on every machine). `<machine>` is a random id, not your
  computer's name. Each machine writes only its own file, so pushes never conflict. On one
  machine a name belongs to one project: a second project with the same folder name needs
  its own `--name`.
- **Identity and credentials:** commits are made as `agent-daemon sync`, never with your git
  name or email. A URL with a password or token in it is refused, and so is any user name in an HTTPS URL: use SSH or git's credential
  helper. Git never prompts (ssh runs in batch mode), and its command transports (`ext::`, `fd::`) are refused.
- ad keeps its clone in `~/.agent-daemon/sync/repo` and resets it to the remote before every
  push and pull, so don't edit files there.

## The weekly numbers

`report` has a week-by-week table: learnings captured, in use before review, accepted,
recalled, said again after you accepted them, and how often a rule asked or stopped. Once a
week, the first Claude Code session shows "Last week: 3 stopped, 2 asked, 1 repeated" when
there is something to say. `report --share-link` prints a prefilled GitHub Discussions post
with those counts only (no project, path or words); nothing is sent unless you post it.
See [metrics](metrics.md).
