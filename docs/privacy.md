# Privacy

Agent Daemon runs on your computer. It has no account, no server of its own and no telemetry. This page says what it stores, what it writes into other tools' settings, and when it uses the network.

## What is stored, and where

Everything stays in folders on your computer:

- **ad's own folder,** `~/.agent-daemon` (or the folder `AD_ROOT` names): the memory database (`episodic.db`: lessons, corrections, session summaries and the project each belongs to), your profile notes, the project list (`projects.json`), proposals waiting for review, the session record (`sessions/`), settings, your account list (`accounts/`), keys you entered (`secrets/`, encrypted with Windows DPAPI, stored in the system keyring, or kept in a file only you can read), and the engine's own folders (sign-ins, conversations).
- **Each project's folder:** after `ad init`, a `.agent-daemon/` folder with that project's memory notes and handoffs. A project where you never ran `ad init` keeps its capture files under `~/.agent-daemon/projects/` instead, so nothing lands in your repository.
- Memory is kept per project. Notes from one project are never served in another unless you accept them as cross-project. Text that looks like a key is filtered before it is stored.
- **The tool-event log (off unless you turn it on).** `ad config tool-events on`, from your own terminal (an agent can't turn it on), keeps one row per tool call in `episodic.db`: the tool's name (Bash, Edit, ...), the program a shell command ran (`npm`, `git`, never its arguments, flags or environment values; the only subcommands kept are `git commit`, `git push` and `gh pr` (create or merge), one row each when chained) and a 16-character hash of the edited file's folder and extension (`src/billing/*.ts`, never the file name or the path itself), with the session id and time. Rows are deleted after 180 days. `ad config tool-events off` stops it and deletes every row. The log never leaves your computer: state exports leave it out.
- **Session receipts (off unless you turn them on).** `ad config receipts on`, from your own terminal, keeps in `episodic.db`, per session: one row each time a test command ran, stored only as a fixed label from a closed list (`npm test`, `pytest`, `go test`, ...: never the command's arguments); one row for each `git commit` or `git push` (the label only: no message, remote or branch; `gh pr create` or `merge` is kept as `gh pr`); and one row for each file edit, as `edit` or `write` plus a 16-character keyed hash of the file's project path (an HMAC with a random key kept only in this store, so the hash can't be looked up in a list of common paths). No file names, paths, contents or command output are kept. Rows are deleted after 180 days. `ad config receipts show` lists them; `ad config receipts off` stops them and deletes every row and the key. They never leave your computer: state exports leave them out.
- **The claim check (off unless you turn it on).** `ad config claim-check on` reads the agent's last reply when a turn stops, finds claims such as "tests pass", "edited `x`", "committed" or "pushed", and checks them against the session's tool-event log and receipts. A commit or push claim needs a `git commit`, `git push` or `gh pr` call (another git command such as `git status` is no evidence). It reports claims with no matching tool call and never blocks. It stores nothing: the reply is read in memory and only the report is shown.
- **Session search (off unless you turn it on).** `ad memory sessions on`, from your own terminal (an agent can't turn it on), reads the prompts you typed in this project's agent session transcripts and keeps each one in `episodic.db` as a snippet: the prompt's text with keys and tokens replaced by `[redacted:<kind>]` and your home folder written as `~`, cut at 600 characters, with the project, which agent ran it, the session id and the time. A prompt that still looks like a secret after masking is not kept. Agent replies, tool calls and tool output are never read. Snippets older than 90 days are deleted whenever you index or search. `ad memory sessions search <words>` searches this project only; `--all-projects` is the only way to search across projects. `ad memory sessions delete` wipes this project's snippets and `ad memory sessions off` wipes all of them: the rows are deleted with SQLite's `secure_delete` on, the search index is merged, the database is vacuumed and its write-ahead log truncated, so the text does not stay in the file.
- **A state export** (`ad state export`) is one file holding your memory and history for the projects you chose, as plain text, never a key or a sign-in. It is not encrypted: keep it on your own disk or a USB drive, not in a shared or synced folder.

## What the installer writes

`ad init`, `ad memory install` and `npx agent-daemon-memory install` add ad's memory server and hooks to the settings of the agents you choose (for example a host's MCP configuration and hook files), plus managed blocks in instruction files such as `CLAUDE.md`. Every change is listed before it is made, the previous file is backed up, and a ledger records what was written so `uninstall` can remove exactly that.

## Network

- **The memory server makes no network calls.** The package contains no network code; a test fails if any is added.
- **ad's agent harness** (`ad`, `ad run`, `ad loop`) talks to the model provider you choose (for example OpenAI, OpenRouter or a local model), through a gateway that runs on your own computer. Your prompts, code context and tool results go to that provider, under its terms. ad also reads the provider's own model list and limits (for example OpenRouter's `/key`) when you ask for them. With automatic fallback turned on (`ad fallback enable`, which lists every destination first), a task can continue at another provider in your order, which then receives the conversation.
- **Signing in** opens the provider's own sign-in page (for example OpenAI or OpenRouter) in your browser.
- **The engine** (the open-source agent engine ad runs) has settings of its own for analytics, feedback uploads, telemetry exporters and an update check. ad turns each of them off in its engine folders, unless you set one yourself. A test runs a real turn through a recording proxy and checks that, with an API key, the engine reaches no host but the model provider. With a ChatGPT sign-in, the engine also talks to OpenAI's ChatGPT services (your provider in that case); ad can't test that without a sign-in.
- **Recall by meaning (optional, held for after the launch).** Only when you run `config semantic setup`: npm downloads `@huggingface/transformers` and the library downloads one model from Hugging Face into `~/.agent-daemon/semantic`. After that, recall by meaning runs locally with remote models switched off; nothing about your prompts or learnings leaves the computer. See [recall](memory/recall.md#optional-recall-by-meaning-held-for-after-the-launch).
- Nothing else: no update check, no analytics, no crash reports.

## Telemetry

None. ad sends no usage data, analytics or crash reports anywhere. `ad memory report` shows your own numbers on your own screen; sharing them is something you do yourself. Any future telemetry would need its own page, a question you answer first, and a new decision recorded in the open.

## Deleting everything

- `npx agent-daemon-memory uninstall` (or `ad memory uninstall`) removes what the installer added to other agents' settings.
- `ad memory sessions off` wipes every session-search snippet (secure delete).
- Delete `~/.agent-daemon` to remove ad's memory, settings, sessions, keys and engine folders.
- Delete a project's `.agent-daemon/` folder to remove that project's notes.
- `ad auth logout <account>` deletes one account's stored key.

## Contact

Questions about this page: open an issue at <https://github.com/pankaj-mahaur/Agent-Daemon/issues>. Security problems: see [Reporting a vulnerability](../SECURITY.md#reporting-a-vulnerability).
