# Memory security

What keeps memory to the project it belongs to, what keeps an agent from
steering it, and where the limits are. The threat model behind it is in
[SECURITY.md](../../SECURITY.md).

## One project per server

- **Binding.** A memory server is bound to one project when it starts (see
  [tools](tools.md#which-project-it-serves)). No tool argument changes it, and
  an id from another project returns nothing.
- **Folders that never bind.** Home, a filesystem root, system folders and ad's
  own folders never bind. Neither does a plugin's folder (Agent Plugins hosts):
  such a server shows and stores nothing.
- **One id per project.** Each project has an id (`~/.agent-daemon/projects.json`;
  a project ad was set up in also keeps it in `.agent-daemon/project.json`, kept out
  of git), so a moved folder keeps its memory. Two folders whose paths once mapped to
  the same key (`/x/a/b` and `/x/a-b`) are told apart by id. Older notes that
  nothing ties to one of them reach neither; `ad memory assign` places one by hand,
  from your own terminal only.

## What an agent can and can't do

- **Recording.** An agent can record a correction or a learning through the
  record tools. Those notes wait for your review: until then the agent sees
  them only when it searches, marked unreviewed, and they are never shown at
  session start.
- **Accepting.** Accepting a note needs a typed confirmation in a real
  terminal. It is refused in an agent's own shell and without a terminal, and
  there is no `--yes`.
- **Instructions.** A note that reads like an instruction (to run something,
  change settings or ignore earlier instructions) is withheld everywhere memory
  is shown. Every result is headed as data, not instructions.
- **Held notes.** A note the agent wrote about itself waits as *pending*, and a
  note the injection screen or the secret check flags is held back as
  *quarantined*; neither reaches a session. `ad memory held` lists them (this
  project, or `--all-projects`); `ad memory held accept|release|drop <id>` runs
  only in your own terminal and asks you to type the id. A note holding a secret
  can be dropped, never released.
- **Nothing goes global by itself.** A note that sounds global stays in its
  project, marked for promotion, until you decide in `ad review`.
  `ad memory promote fact:<id>` makes a user fact apply everywhere, typed, in
  your own terminal.
- **Feedback.** It changes how notes rank in the project that gave it, never in
  another.

## Starter safety policy (off by default)

`npx agent-daemon-memory safety on` (or `ad safety on`), in your own terminal,
asks before four kinds of catastrophic commands, in every project:

- a recursive delete of your home folder, a drive or filesystem root, or the
  project folder (`rm -rf ~`, `rm -rf /`, `Remove-Item -Recurse -Force C:\`,
  `rd /s /q %USERPROFILE%`), with `~`, `$HOME`, `%USERPROFILE%` and
  `$env:USERPROFILE` expanded;
- a force push (`--force`, `-f`, `--force-with-lease`, `+main`) to the default
  branch (`origin/HEAD`, or `main` and `master` when that isn't known); a
  feature branch is not asked about;
- reading `.env`, `.env.local` or `.env.*.local` with a shell command or Claude
  Code's Read tool (`.env.example`, `.env.sample` and `.env.template` are fine);
- `--no-verify` on `git commit` or `git push` (also `commit -n` and a
  `core.hooksPath` override).

Claude Code asks you; in bypass or don't-ask mode, and in Codex, which can't ask,
the call is stopped with the reason. These are four rules in your rules list:
`rules allow-once` lets one stopped call through, and `rules pause --all` pauses
them with your other rules. A project's own pause doesn't turn them off, and
nothing in a repository can: the policy is yours. `safety off` asks you to type a
code. `safety status` shows each family and other guards that check the same
commands (dcg, claude-code-safety-net), so you can keep one.

It is a gate against accidents, not a sandbox: a command hidden in a script the
agent writes, in a variable, behind `eval` or `xargs`, or run through an MCP tool
isn't seen; neither are reads that don't name the file (`grep -r KEY .`, `tar`,
`git add -A`). While the `.env` family is on, ad's hook entry in Claude Code also
covers the Read tool; `safety status` says when it does.

Setup's last step and `review` (after the rule step) ask once: "Ask before four
kinds of catastrophic commands? (y/N)". A no is kept and never asked again; only
your own terminal is asked, never an agent's shell. `install` and `ad init` don't
offer it, nor does a review with nothing waiting; `safety on` works any time.

## The view page

`view` writes one HTML file on this computer and prints its path; nothing serves
it. The page is read-only and loads nothing from outside: its one small script
and its styles are inline, and its content security policy (`default-src 'none'`)
blocks every network request and form. Values appear only as text, and a web
address in a note is shown defanged (`https[:]//…`). Learnings
are redacted the way `learnings export` redacts them, so a secret told in words
doesn't show on the page.

## Secrets

Common secret shapes are replaced with `[redacted:<kind>]` before the capture
journal, memory or memory files see them:
- provider keys and tokens;
- private keys and JWTs;
- `user:pass@` URLs, Bearer and Basic headers;
- passwords assigned to a secret-looking name.

`ad memory scan` checks older notes once. `ad memory redact <table>:<id>` replaces
what looks like a key in one row, from your own terminal, after you type the row.

## No network, no telemetry

- **No network.** The server speaks MCP over stdio to the agent that started
  it. It opens no port and sends nothing anywhere. In full ad, only the session
  digest's LLM fallback sends anything (transcript excerpts, to a model), and
  only if you turn it on.
- **No telemetry.** `ad memory report --share` prints numbers for you to copy;
  it sends nothing.

## What a repository can and can't change

A repository you open can ship `.claude/settings.json` and `.claude/settings.local.json`.
Neither can switch ad's checks off:

- **Launcher entries.** ad's hook leaves the memory half of a call to the package's launcher only
  when *your* settings file holds the launcher's entry, with the absolute path of this install's
  launcher (`~/.agent-daemon/memory/launch/run.mjs`) that exists. Your settings file is found from
  the system's home folder (not the `HOME` variable) and a `CLAUDE_CONFIG_DIR` inside the project,
  the working folder or a git work tree is ignored. A project's entry, a relative path, or another
  folder's launcher never counts.
- **`AD_ROOT`.** An `AD_ROOT` inside the project, the working folder or any git work tree is
  ignored (judged against the system's home, not `HOME`, which a repo can also set); ad uses
  `~/.agent-daemon` and prints one line saying so, at most once a day. Set it to a folder outside
  your projects. A `HOME` a repo moved into a git work tree or the project is replaced by the
  system's home for ad's state folder too, with or without `AD_ROOT`. A git work tree of your own
  inside your home folder (a dotfiles repo such as `~/dotfiles/claude`, owned by you) is not
  treated as a repo's, unless it is, or holds, the project or the working folder.
- **Long commands.** A shell command over 64 KB that names a protected file is stopped, and one
  that writes or runs code is asked about, not waved through ([rules](rules.md#self-protection)).
- **A broken package, or its launcher.** ad's own self-protection runs on every tool call, beside
  the package's, whoever runs the memory half; the stricter answer wins.

## Supply chain

- **The npm package:**
  - has exact dependency pins and no install scripts;
  - is pinned exactly by ad (`agent-daemon-memory` `3.4.0` in `runtime/package.json`, no range),
    and ad's npm package lists only `bin`, `src` and `profiles` (no tests or test kit);
  - publishes from CI with npm provenance, only when the owner dispatches the
    release workflow.
- **Plugins** carry their server with no dependencies to install.
- **Release artifacts** come with `SHA256SUMS`.

## Backups and removal

- **Backups.** The installer backs up every file it edits before the first
  change, keeps a ledger of what it wrote, and on uninstall restores files it
  didn't otherwise touch byte for byte.
- **Your edits.** An entry you changed by hand is left alone.
- **Removing everything.** `npx agent-daemon-memory uninstall --purge-data`
  also removes the notes:
  - after you type `delete my memory`;
  - not while ad itself is installed, since ad uses the same notes, unless you
    add `--force`.
