# Agent Daemon memory

Your coding agent forgets a correction as soon as the session ends. ad's memory
keeps it: the corrections you give, and the facts a project needs, come back in
later sessions and in the other agents you install it in. It runs on your
computer, in one SQLite file, with no account.

## Quick start

```sh
npx agent-daemon-memory install         # finds your agents, shows what it changes, asks first
npx agent-daemon-memory mistakes        # the corrections you keep typing (read-only, offline)
npx agent-daemon-memory mistakes --save # puts them up for review; nothing is used yet
npx agent-daemon-memory review          # accept in your own terminal
```

A correction you accept that names a command or a file can become your first
[rule](rules.md): the agent is then asked about, or stopped from, repeating it.

Restart your agents after install. Details: [install](install.md),
[the mistakes report](../mistakes.md), [review](review.md).

## How it works

1. **Capture.** A correction you give ("no, we use pnpm here") is captured by
   ad's hooks where the host has them, or recorded by the agent through the
   memory tools where it doesn't.
2. **Review.**
   - Every note waits for your review before it is used: what ad's hooks
     capture from your prompts, what a session-close digest finds, and what an
     agent records through the memory tools. A hook can't prove that you typed
     a prompt (scheduled prompts, background reports and other agents arrive
     the same way), so nothing is accepted on its word.
   - You accept in your own terminal: `npx agent-daemon-memory review` (or
     `ad review`) opens a checklist where `a`, `enter`, `y` accepts the new
     notes from your prompts on the page. Without a terminal it only lists;
     inside an agent's shell it refuses. Keys, forget and restore: [capture, review and forget](review.md). Until then the agent sees a note only when it
     searches, marked unreviewed, and it is never shown at session start.
   - Notes from one project are never served in another unless you accept
     them as cross-project.
3. **Recall.** At session start, with each prompt, or when the agent searches,
   the relevant notes come back. They reach the agent as notes, not
   instructions.
4. **Rules.** An accepted correction that names a command or a file can
   become a rule at review: the agent is then asked about, or stopped from,
   repeating it. See [rules](rules.md).

## Where things live

- **The notes:** `~/.agent-daemon/episodic.db` (or `$AD_ROOT/episodic.db`).
- **Capture files:** projects without `ad init` keep theirs in
  `~/.agent-daemon/projects/<project>/`, so your repositories get no new folder.
- **The memory server sends nothing anywhere.** There is no telemetry, and it
  only talks to the agent that started it, over stdio. (Full ad's session digest
  can send transcript excerpts to a model, but only if you turn on its LLM
  fallback.) The notes it shows that agent
  go wherever the agent sends its context, as anything else in the session does.

## Pages

| Page | What |
|---|---|
| [install](install.md) | The installer, the hosts it supports, doctor, uninstall |
| [acceptance kits](acceptance-kits.md) | Checklists and a script for recording that memory works live: Claude Code, Windows, Cursor, VS Code, Gemini CLI |
| [hosts and plugins](hosts.md) | Each host's plugin route, and when to use the installer instead |
| [capture, review and forget](review.md) | What a correction becomes, the review checklist, forget and restore, review mode |
| [your learnings](learnings.md) | `learnings list`, `show`, `edit`, `forget`, `export`, `import` |
| [recall](recall.md) | What your agents get back: the session brief, prompt-time learnings, `/recall`, turning it off, other memory on the machine |
| [tools](tools.md) | Every memory tool, which project the server serves, protocol versions |
| [rules](rules.md) | When a correction asks or stops a command or a file edit: review's rule step, `rules` commands, allow once, pause, self-protection, what happens when the check fails, the typed code |
| [rules evidence](rules-evidence.md) | How often rules match a look-alike call or miss a real repeat, on a frozen test set, and how to reproduce it |
| [security](security.md) | What keeps notes in their project, and the limits |
| [starter safety policy](security.md#starter-safety-policy-off-by-default) | `safety on` / `status` / `off`: ask before four kinds of catastrophic commands (off by default) |
| [metrics](metrics.md) | `ad memory report`: is memory working here? `view` writes the same numbers, your learnings and your rules as one read-only HTML page |
| [FAQ](faq.md) | Common questions |
| [known limits](known-limits.md) | What memory, rules and the mistakes report don't do yet |
| [how ad compares](compare.md) | `/insights`, Claude auto memory, claude-mem, Engram, cass-memory, dcg, claude-code-safety-net |
| [launch numbers](launch-numbers.md) | Where every number in launch copy comes from |
| [support matrix](../support-matrix.md) | Which hosts are tested live |
