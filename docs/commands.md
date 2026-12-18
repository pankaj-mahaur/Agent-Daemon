# Commands

`ad tui` follows the pinned engine (see `/status` for the version). Every engine slash command either works in `ad` with the same name and meaning, or answers in one line why it isn't in `ad` yet. An engine command is **never sent to the model as a prompt**, with or without text after it, and what you typed stays in the prompt.

The engine's own rules come with the commands:

- **During a task.** The commands the engine disables while a turn runs (`/new`, `/fork`, `/compact`, `/init`, `/export`, `/review`, `/logout`, `/clear`, …) answer `'/new' is disabled while a task is in progress.` in `ad` too, and your draft stays. Esc interrupts the turn first.
- **Aliases.** `/cwd` is `/pwd`, `/clean` is `/stop`, `/pet` is `/pets`, `/btw` is `/side`, `/quit` is `/exit`. The engine hides `/quit` and `/btw` in the popup until you type them, and the debug commands always; `ad` does the same.
- **Plan mode** (`/plan`, Shift+Tab, the proposed plan and "Implement this plan?") runs on a small part of the engine's experimental app-server API that only `ad tui` opts into (see [Plan mode](tui.md#plan-mode)).
- **The list is generated** from the engine's source at the pinned version (`runtime/scripts/codex-slash.mjs`). When an engine release adds a command, a test fails in the upgrade pull request until `ad` decides what to do with it.

## Every command

"During a task" is the engine's rule: whether the command works while a turn is running.

| Command | In ad | During a task | What it does in ad |
|---|---|---|---|
| `/model` | yes | yes | choose the model and reasoning effort; each model row shows its price as last seen ("free, checked 3 min ago", "price unknown") and "no tools" when the provider says so. `ad auth models <account>` prints the same in the terminal |
| `/ide` | no | yes | needs an editor link that `ad` doesn't have |
| `/permissions` | yes | yes | what the engine may do without asking |
| `/keymap` | yes | no | shows the keys in effect, yours marked; `/keymap debug` is the engine's Keypress Inspector. Keys are changed in the engine's settings file under `[tui.keymap]` (`ad about` shows where), and `ad` uses them (see [Keys](#keys)) |
| `/vim` | yes | no | the engine's Vim mode for the prompt (Normal, Insert, Replace; its motions, operators, text objects, search, undo and `.`); `tui.vim_mode_default` starts it on |
| `/setup-default-sandbox` | yes | no | Windows: set up the engine's elevated sandbox after a confirm that says it is machine-wide (your own install uses it too); then this conversation gets ad's Auto permissions (the "Default" preset: edits here, asks for the rest). Not in an engine home ad didn't create. Elsewhere it says the OS sandbox is used |
| `/config` | not yet | no | isn't in `ad`: `/theme`, `/statusline`, `/title`, `/keymap` and `/vim` change those settings, and `/debug-config` shows where each comes from |
| `/daybreak` | not yet | yes | isn't in `ad` yet: it turns on the engine's broader access for cybersecurity work, for eligible accounts |
| `/experimental` | not yet | no | isn't in `ad`. Features are set under `[features]` in the engine's settings file (`ad about` shows where); features you turned on keep working |
| `/approve` | yes | yes | **Auto-review Denials**: approve one retry of a recent denial (the last 10 of this conversation) |
| `/memories` | not yet | no | the engine's own memories; `ad`'s memory is `/memory` |
| `/skills` | yes | yes | skills the engine can use here |
| `/import` | not yet | no | isn't planned for `ad` |
| `/hooks` | yes | yes | hooks and whether they are trusted |
| `/review` | yes | no | review your uncommitted changes |
| `/rename` | yes | yes | name this conversation |
| `/new` | yes | no | start a new conversation (the scrollback stays) |
| `/archive` | yes | yes | archive this conversation, after asking; `/resume archived` brings it back. The engine allows it during a task; `ad` waits until the turn ends |
| `/delete` | yes | no | delete this conversation for good, after asking |
| `/resume` | yes | yes | continue an earlier conversation; `/resume archived` for the archived ones |
| `/fork` | yes | no | continue in a copy of this conversation |
| `/worktree` | not yet | no | isn't in `ad`. For parallel work in worktrees, use `/team` or `ad sp` |
| `/app` | no | yes | isn't in `ad`: the desktop app keeps its own folder, not `ad`'s, so it can't continue this conversation |
| `/init` | yes | no | create an AGENTS.md for this repo (the engine's prompt) |
| `/compact` | yes | no | summarize the conversation to free context |
| `/recap` | yes | no | the engine's catch-up (**↳ Recap:** and **Next:**), from a temporary read-only thread with no tools, the engine's prompt and limits. Automatic recaps aren't in ad |
| `/plan` | yes | no | Plan mode (the model explores read-only and proposes a plan); `/plan <prompt>` sends the prompt there. Shift+Tab switches between Plan and Default. See [Plan mode](tui.md#plan-mode) |
| `/voice` | not yet | yes | isn't planned for `ad` |
| `/goal` | yes | yes | set a goal for this conversation (`/goal clear`) |
| `/agents` | yes | yes | the engine's answer without its shared background server ("Shared agents unavailable"), which ad never runs; points to `/subagents` and `/team` |
| `/side`, `/btw` | yes | yes | a side conversation in an ephemeral fork, in a panel under the main one; nothing merges back. See [Side conversations](tui.md#side-conversations) |
| `/copy` | yes | yes | copy the last answer to the clipboard |
| `/export` | yes | no | save the conversation as markdown in this folder |
| `/raw` | yes | yes | print the last answer as plain text (for selecting) |
| `/tui` | yes | no | choose inline or fullscreen for the next start; saved as `tui.fullscreen_transcript` (`ad tui --no-alt-screen` and `tui.alternate_screen` still win) |
| `/diff` | yes | yes | show git changes, untracked files included |
| `/mention` | yes | yes | an `@` in the prompt, and the file picker |
| `/status` | yes | yes | account, model, sandbox, tokens, limits, and the session ad records (`ses_… · binding 2 (switched 14:02, you asked)`) |
| `/daemon` | no | yes | manages the engine's background server; `ad` runs its own engine and never uses it |
| `/presets` | no | yes | isn't planned for `ad`: it saves reusable prompts in the engine's own settings; `ad`'s skills and commands do that job |
| `/dot` | no | yes | opens the engine's hosted Dot conversation, which `ad` doesn't use |
| `/rc`, `/remote` | no | yes | remote control of a background server; `ad` runs its own engine and never exposes it |
| `/warnings` | yes | yes | notices kept from this session, unknown events, settings `ad` couldn't use |
| `/cd` | yes | no | continue the conversation in another folder (the engine forks it there); asks first if the folder isn't trusted yet. Refused for a folder that would load your own `~/.codex` skills (see [harness.md](harness.md#working-in-your-home-folder)) |
| `/pwd`, `/cwd` | yes | yes | show the current working directory |
| `/usage` | yes | yes | usage limits and tokens |
| `/debug-config` | yes | yes | config layers (lowest precedence first) and requirements, from the engine; values under secret-named keys, header and env maps, URL credentials and token-like arguments masked (the engine prints them). Hidden from the popup, as in the engine's own UI |
| `/title` | yes | yes | choose what the terminal window's title shows |
| `/statusline` | yes | yes | choose what the status line shows |
| `/theme` | yes | no | choose the syntax colours, with a live preview: `ansi` (your terminal's colours, the default) or the engine's `catppuccin-mocha` / `catppuccin-latte`; saved as `tui.theme`. A theme `ad` doesn't ship shows as `ansi` in `ad` (the engine's own UI still uses it) |
| `/pets`, `/pet` | no | no | `ad` doesn't draw terminal pets (they need Kitty or Sixel images) |
| `/mcp` | yes | yes | MCP servers and their status: ad's own settings (the engine runs in an empty launch folder), plus a trusted project's once its conversation starts |
| `/apps` | not yet | yes | aren't planned for `ad` |
| `/plugins` | not yet | yes | aren't planned for `ad`. `/mcp` lists MCP servers; add one in the engine's settings file |
| `/logout` | yes | no | sign out in `ad`'s home |
| `/quit`, `/exit` | yes | yes | exit `ad` |
| `/feedback` | no | yes | for `ad` problems, open an issue on the `ad` repository; the engine's own UI uploads the whole conversation to OpenAI, `ad`'s memory context and `/private` prompts included |
| `/rollout` | yes | yes | the conversation's rollout file. A debug command of the engine's own UI: typed only |
| `/ps` | yes | yes | the background terminals the engine runs for this conversation (a dev server, a watcher), with their last output lines. See [Background terminals](tui.md#background-terminals) |
| `/stop`, `/clean` | yes | yes | stop all background terminals (the engine's experimental call, which only `ad tui` makes) |
| `/clear` | yes | no | clear the terminal (scrollback too) and start a new conversation |
| `/test-approval` | no | yes | a debug command of the engine's own UI |
| `/subagents` | yes | yes | the engine's **Subagents** picker; ad shows the agent's transcript live in a pager instead of switching the conversation. Alt+← / Alt+→ go round them |
| `/debug-m-drop`, `/debug-m-update` | no | no | debug commands of the engine's own UI |

`ad` also has commands of its own, with names the engine doesn't use: `/help`, `/remember`, `/memory`, `/private`, `/proposals`, `/loop`, `/team`, `/schedule`, `/tools`, `/login`, `/account`, `/ad`, `/image`, `/undo`, `/fallback`, `/retry`, `/terminal-setup`. (Typing the removed `/codex` hand-off answers what to use instead.) See [tui.md](tui.md#slash-commands).

## `ad fallback`

The fallback order in a terminal; `/fallback` is the same in the TUI ([tui.md](tui.md#automatic-fallback)). Changes refuse in the agent's own shell. Exit codes: 0 ok, 1 refused or invalid, 2 usage.

| Command | What it does |
|---|---|
| `ad fallback` / `ad fallback list [--json]` | the order, what can continue a task now, and why not |
| `ad fallback add <account>[:<model>] [--model <m>] [--effort <e>] [--at <N>]` | add a target (the account's default model if none); a trial or free-tier endpoint asks first, in your own terminal only (`--yes` skips the question there) |
| `ad fallback remove <N>` | remove row N |
| `ad fallback order <N> <N> …` · `ad fallback move <N> <M>` | a new order (every row once) · move one row |
| `ad fallback set cost freeOnly\|noExtraSpend` | free models only, or free models plus plans you already pay for |
| `ad fallback set on <classes>` | which failures switch: `quotaExhausted rateLimit transientNetwork provider5xx` |
| `ad fallback set max-hops <1-5>` · `set max-switches <1-20>` · `set give-up <seconds>` | targets per task · switches per hour · how long to keep trying |
| `ad fallback set trial ask\|never\|allow` | trial and free-tier endpoints |
| `ad fallback set keep-running "<command>" …` | long-running commands a switch may leave running (nothing: clear the list) |
| `ad fallback preview [--error <class>] [--from <N>]` | what would happen now, step by step |
| `ad fallback test [--live] [--json]` | each target checked without sending anything; `--live` sends one tiny request to each API account (your own terminal only; asks first, or `--yes`) |
| `ad fallback enable [--yes]` · `ad fallback disable` | show every destination, then turn it on, in your own terminal only (`--yes`: no question, the text goes to stderr) · turn it off |

## Keys

`ad` uses the engine's names for the key actions it has, and the engine's default keys:

| Action | Keys |
|---|---|
| the transcript | Ctrl+T |
| edit the prompt in your editor | Ctrl+G |
| copy the last answer | Ctrl+O |
| the last answer as plain text | Alt+R |
| the warnings | F2 |
| redraw (the engine's own UI: clear) | Ctrl+L |
| interrupt the turn | Esc |
| reasoning effort down / up | Alt+, / Alt+. (or Shift+↓ / Shift+↑) |
| queue for after this turn | Tab |
| the shortcuts | `?` |
| transcript pager | ↑ ↓ (`k` `j`), PgUp / PgDn, Shift+Space / Space, Ctrl+B / Ctrl+F, Ctrl+U / Ctrl+D, Home, End, `q` |

Keys you set in the engine's settings file under `[tui.keymap]` apply in `ad` for these actions. `ad` never changes them itself. Two-key chords (`"ctrl-x ctrl-s"`) and the leader key (`"leader c"`, with `global.leader`, default `ctrl-x`) work as in the engine's own UI: see [Settings in the engine's settings file](tui.md#settings-in-the-engines-settings-file). A key setting `ad` can't use (not a key, a key that would mean two things, one of the prompt's editing keys, or a leader it can't take) is skipped and its default kept: `/warnings` sums them up in one line, and `/keymap` lists each. Shift+Tab never queues.

## Settings shared with the engine's own UI

These live in the engine's `config.toml` in `ad`'s engine home (`~/.agent-daemon/engine`, never your `~/.codex`), with the engine's names and values, so the engine's own UI shows the same:

| Setting | Set with | Notes |
|---|---|---|
| `tui.status_line` | `/statusline` | the engine's item ids; `[]` turns the status line off. An item `ad` can't show stays in the setting and `/warnings` lists it |
| `tui.terminal_title` | `/title` | the window title's items; `[]` leaves the title alone |
| `tui.keymap` | `[tui.keymap]` in the settings file | read by `ad`, never written; chords and the leader key work |
| `tui.theme` | `/theme` | the syntax colours |
| `tui.vim_mode_default` | the settings file | starts the prompt in Vim mode |
| `tui.fullscreen_transcript` | `/tui` | fullscreen from the next start (early); inline is the default |
| `tui.alternate_screen` | the settings file | `"never"` keeps `ad` inline for good; `ad tui --no-alt-screen` does it for one run |
| `tui.mouse_scroll_speed` | the settings file | fullscreen: rows per wheel notch |
| `tui.copy_on_select`, `tui.copy_on_select_clear_selection` | the settings file | fullscreen: copy a selection when you let go of the mouse (`"always"` / `"never"`), and clear it after |
| `tui.right_click_paste` | the settings file | fullscreen: a right-click with no selection pastes into the prompt (never over SSH) |

`ad`'s own preferences, for what the engine has no setting for, are in `~/.agent-daemon/tui/prefs.json` (for example `"clear.keepScrollback": true`).
