# Rules

A correction you accepted can do more than come back as a note. If it names a
command or a file, it can become a rule: the check before each tool call then asks
you, or stops the call, when the agent is about to repeat the mistake.

Command and file repeats are asked about or stopped where the host can; other
corrections are recalled and counted.

## What a rule is

A rule belongs to one accepted learning and holds one pattern:

- **a command**: a program and, optionally, its subcommands or flags. `use pnpm, not
  npm` becomes `npm install|i|ci|add`: it matches `npm install`, not `npx`. The
  matcher sees through chains, nested shells, wrappers, quoting and Windows
  spellings, and ignores text that only mentions a command.
- **a file pattern**: `write src/gen/**` matches an edit or a write to those files.

A git rule can name branches: `git push on main` matches a push to `main` (named,
as `HEAD:main`, or through the branch's upstream), while a push from a feature
branch passes. Commit, merge, rebase and reset look at the branch you are on;
`git rebase <upstream> <branch>` is judged by `<branch>`. When the branch can't be
told (in Codex it never can), the rule applies.

Each rule either **asks** (the default) or **stops** (`--block`), in **this
project** (the default) or in **all projects**. A project's rules also apply in
its git worktrees and in the folders where `ad sp` workers run.

## Getting a rule: review

After the checklist, `review` offers up to 3 accepted learnings that can become a
rule, one at a time:

```text
#12 "use pnpm, not npm"
  rule: npm install|i|ci|add  ·  asks in Claude Code, stops in Codex  ·  this project
  last 30 days here: would have stopped 14 commands, e.g. npm install lodash · npm ci
  r make it a rule · e edit · p all projects · b block instead of ask · n never · enter later
```

`r` adds it, `e` edits the pattern, `p` makes it apply in all projects, `b` makes
it stop instead of ask, and `n` declines it: it is offered again only if you
repeat the correction. `enter` keeps it for later: it comes back after 14 days,
and after two of those only `rules add` makes it a rule. `--accept-all` never
offers rules.

The "last 30 days here" line is a preview: with your consent (asked once, then
kept), review replays the proposed rule on this project's Claude Code and Codex
transcripts from the last 30 days, read on this computer, with nothing stored.
`config history-preview on|off` changes that.

## The rules commands

Run them as `npx agent-daemon-memory rules …` or `ad rules …`.

| Command | What it does | Where |
|---|---|---|
| `rules list [--json]` | Every rule: asks or stops, where it applies, its pattern and reason, a pause, when it last asked or stopped, and a rule whose learning is gone | anywhere |
| `rules add <learning> [--pattern "…"] [--all-projects] [--block]` | Makes a rule from an accepted learning. Without `--pattern`, ad reads the pattern from the learning's words | your own terminal |
| `rules rm <id>` | Removes a rule | your own terminal, with a typed code |
| `rules pause [--all] [--for 30m\|1h\|2d \| --until-resume]` | Pauses this project's rules, or every rule with `--all`. One hour by default, up to 30 days | your own terminal, with a typed code |
| `rules resume [--all]` | Ends a pause | your own terminal |
| `rules allow-once <rule> [<call-id>] [--pick N] [--minutes N]` | Lets one stopped call through, once | your own terminal, with a typed code |

From the agent's shell, only `rules list` runs; the others change nothing and say
that you decide in your own terminal.

A learning that has a rule keeps it until you say otherwise. When you forget,
delete, archive or reject such a learning (in review or with `forget`), ad shows
"also removes rule N" after the run and asks for the typed code. Without the
code the rule stays, and `rules list` and `doctor` mark its learning as gone.

## Ask or stop, per host

| | An ask rule | A stop rule |
|---|---|---|
| Claude Code | asks you | stops the call |
| Claude Code in bypass (`bypassPermissions`) or don't-ask (`dontAsk`) mode | stops the call | stops the call |
| Codex | stops the call, with the reason | stops the call, with the reason |

Codex can't ask, so both kinds stop there. A stopped call tells the agent why, and
shows you the line to allow it once.

## Allow once

When a rule stopped a call you want, run the `rules allow-once` line the message
shows, in your own terminal. It names the rule and the call. ad shows the call and
asks for the typed code; the agent may then run that exact call once in the next 5
minutes (`--minutes`, 1 to 30). The call is bound by a hash: a different command,
a different file or a second run is checked again. If ad can't tell which call you
mean, it lists the recent ones to `--pick`.

## Pause and resume

`rules pause` pauses this project's rules; `rules pause --all` pauses every rule,
your starter safety policy included. A pause lasts one hour unless you give
`--for` or `--until-resume`. When it ends, the rules apply again at once: nothing
has to switch them back on. `rules resume` ends it early. A pause never turns off
self-protection.

## Self-protection

Whatever your rules are, even with none, the check stops or asks about calls that
would change ad itself:

- ad's commands that change what is remembered or enforced (accepting in
  review, removing or pausing a rule, allowing a call, turning the safety policy
  off, setup and uninstall), run from the agent's shell;
- the same commands run through a wrapper, another terminal, remote input or a
  nested agent;
- writes to ad's own state under `~/.agent-daemon` (its databases, the rules
  files, its hooks); a write to your profile there is asked about;
- edits to a host's own settings that would remove or change ad's hook;
- changes to the variables ad uses (`AD_TOOL_SHELL`, `AD_MEMORY_DB`);
- writes to the Windows folder;
- writes to startup and persistence files (shell profiles, autostart entries);
- programs built at run time that run one of ad's commands;
- a command too long to be checked in full (over 64 KB, or too tangled): **stopped** when it
  names a protected file or folder (a host's settings, `.claude`, `.codex`, `hooks.json`,
  `config.toml`, ad's state), and **asked about** when it writes or runs code: a redirection
  (`>`, `>>`), `tee`, `mv`, `cp`, `rm`, `sed -i`, `jq`, `awk`, `patch`, `sponge`, `ed`, `dd`,
  `install`, `tar x`, `unzip`, `curl -o`, `wget -O`, `git checkout|restore|apply`, a shell
  (`sh`, `bash`, `zsh`), `eval`, `source`, `base64`, `xxd`, `xargs`, an interpreter (`python`,
  `node`, `perl`, `powershell`, `pwsh`, ...), a file-writing option (`sort -o`, `openssl -out`,
  `gpg -o`, `sed` with a `w` or `e` flag), an editor in batch mode (`vim -es`, `ex`,
  `emacs --batch`), and a program that runs other programs (`make`, `npx`, `npm run`, `nohup`,
  `env -S`, `split`, `scp`, `tclsh`, `rev` inside `$()`). Padding a command with spaces or a
  comment does not get it past the check. This is a best-effort list of the usual ways to write
  or run something, not a complete one: a program it does not name can still write.
  A long command that only reads (`ls`, `cat | grep`, `git status`) is left to run. The trade-off:
  the check itself is linear in the command's length, with a size and time budget (4 MB, 1.5 s) past which the answer is ask, never allow (a protected name in the first or last 64 KB is still stopped); a legitimate long command that writes is asked about (you can approve it; in bypass and
  don't-ask modes and in Codex it is stopped), and a read-only one is never checked past the
  limit, so keep long commands in a script file you review.

ad's own self-protection also runs on every call when the memory package or its launcher does the
memory half: if the package returns no decision, or its launcher entry serves the call, ad's check
decides too and the stricter answer wins. When ad stops a call the forwarded package let through,
ad notes it once a day.

Claude Code asks or stops as for a rule; bypass and don't-ask modes and Codex
stop. To make such a change yourself, run the command or edit the file in your own
terminal. Codex on Windows runs no check at all, self-protection included, until
your first rule (see below).

It is an enumerated filter, not a sandbox: a program the agent writes and then
runs can still change files.

## If the check fails

ad's rules check fails open. When it crashes, runs out of time (5 seconds),
can't read the call, or can't read or trust your rules file, the tool call runs
as if the check weren't there. ad writes the failure to its hook log, and
`doctor` counts the failures of the last 24 hours (`Rules check mode`). While
you have rules, you also get a notice that the call ran unchecked (where the
check could still print one). The check asks or stops a call only when it ran
and a rule or self-protection matched.

- With the starter policy's `.env` rule on, ad's `tool.before` entry in your user
  settings also covers the Read tool. When that rule goes, Read comes out again,
  and nothing else of yours changes. Taking it out needs your review in your own
  terminal: from the agent's shell, ad only ever adds it.
- Claude Code reads hooks at session start, so a change applies from your next
  session.
- Codex runs the tool when a hook fails, too.
- On Windows, Codex gets ad's rules check only with your first rule. Each tool
  call then waits 1–4 s for it, and it stays after your last rule.
- Version 3.2.0 made the entry fail closed while rules existed (`onFailure:
  "block"`, `timeout: 10`). The next setup, `repair` or `ad init` puts back the
  values it had before (usually `"continue"` and 5 seconds), with no review
  needed; a value you changed yourself since stays. Until then, `doctor`'s
  `rules.switch` row says to run `repair`.

Locked out by a 3.2.0 entry? See [troubleshooting #120](../troubleshooting.md#120-every-tool-call-is-blocked).

## The typed code

A command that lowers enforcement asks for a 4-letter code, after the usual check
that it runs in your own terminal. Those commands are `rules rm`, `rules pause`,
`rules allow-once`, `safety off`, `config review auto`, `ad init` rewriting its
rules check while rules exist, and `uninstall` removing or lowering the rules
check while rules exist.

ad prints the code and what will change to the terminal itself and reads it back
from there, never from stdin, so a script that runs the command blind can't
answer. If you already typed the dialog code in that run, you aren't asked again.

## What doctor and report show

`doctor` adds a row per rules check:

| Code | What it says |
|---|---|
| `rules.count` | How many rules, how many in force, and what is paused |
| `rules.store` | The rules file against the memory store, and rules whose learning is gone |
| `rules.sentinel` | The marker that says rules exist, so an unreadable rules file never reads as none |
| `rules.switch` | Whether the check fails open and covers Read as the rules ask, and whether a 3.2.0 fail-closed entry still waits for `repair` |
| `rules.guard` | The copy of the package the check runs, and whether its files match |
| `rules.codex-windows` | Codex on Windows: whether it has the rules check yet |
| `rules.codex-sandbox` | Codex's sandbox mode; with full access, rules see shell and patch calls only |
| `rules.limits` | What rules don't see |
| `rules.events` | The size of the log of asked and stopped calls |

`report` has a rules section: your rules (stop and ask, and any whose learning is
gone), stoppable learnings against reminded ones, how often a rule asked or
stopped, allowed-once passes, "ad's own files guarded" (self-protection), and a
pause.

## Limits

How often the matcher matches a look-alike call, and misses a real repeat, on a
frozen test set, and how to run that check yourself: [rules evidence](rules-evidence.md).

File rules see edits made with the agent's file tools, not shell redirects; MCP
tools and nested agents with their own settings aren't checked.

- A rule matches what a call says, not what a script it runs does: a command
  hidden in a script, a variable or `eval` isn't seen.
- A push is judged by its arguments: a push that relies on git config
  (`push.default=matching`, `remote.<name>.push`) or a `GIT_DIR=` prefix may name
  no branch. A branch rule's preview counts every matching command.
- The typed code stops a script that runs a lowering command blind in a terminal
  the agent opened; it doesn't stop a script that drives a terminal (a PTY) or
  reads the screen.
- `report` doesn't count self-protection decisions made when the check itself
  failed. Where Claude Code's settings put ad's check in a group shared with other
  handlers, the group keeps its own matcher, and doctor's "Read included" shows
  what ad asked for, not what the group kept.
- The check fails open: a call it can't check (it crashed, timed out, couldn't
  read the call, or couldn't read or trust your rules file) runs unchecked, so
  neither your rules nor self-protection apply to that one call. The hook log
  and `doctor` show it afterwards. Someone who can break the check or damage
  ad's rules file can therefore get calls through unchecked.
- Not yet verified: the typed code on a real Windows console (the
  [Windows kit](acceptance-kits.md#windows-kit) checks it).

See also: [the starter safety policy](security.md#starter-safety-policy-off-by-default),
[capture, review and forget](review.md), [uninstall](install.md#doctor-repair-status-uninstall).
