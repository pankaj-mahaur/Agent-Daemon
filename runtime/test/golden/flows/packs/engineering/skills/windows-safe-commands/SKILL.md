---
name: windows-safe-commands
description: "Use when a command is handed to a Windows user or run on a Windows machine, or a PowerShell error follows a bash-style command: one-line PowerShell-safe commands and the Git Bash traps."
---
# Windows-safe commands

Agents think in bash. A bash command pasted into PowerShell fails in ways that look like a broken tool rather than a wrong dialect, and it costs real time.

## When to use

- Any command you hand the user to run on Windows.
- Any command you run in a shell tool on a Windows machine: know which shell that tool is.
- The user pastes an error that smells of dialect: `&&` not valid, `export` not recognised, `'` quoting, a path split at a space.

## Procedure

1. **Say which shell** when it is not PowerShell: "In Git Bash:", "In WSL:". Otherwise assume the user pastes into PowerShell.
2. **One line per command.** No backslash continuations, no heredocs. If it needs several steps, give several single-line blocks, each in its own code fence.
3. **Translate the dialect:**

   | bash | PowerShell |
   |---|---|
   | `VAR=x cmd` | `$env:VAR = 'x'; cmd` |
   | `export VAR=x` | `$env:VAR = 'x'` |
   | `cmd1 && cmd2` | fine in PowerShell 7; in Windows PowerShell 5 use `cmd1; if ($?) { cmd2 }` |
   | `rm -rf dir` | `Remove-Item -Recurse -Force dir` |
   | `mkdir -p a/b` | `New-Item -ItemType Directory -Force a/b` |
   | `cat f \| head -20` | `Get-Content f -TotalCount 20` |
   | `which x` | `(Get-Command x).Source` |
   | `2>/dev/null` | `2>$null` |
   | `~/x` inside quotes | `$HOME\x` |
   | `touch f` | `New-Item -ItemType File f` (never with `-Force` on an existing file: it empties it) |

4. **Quote every path with a space** in double quotes. Project folders often sit under a folder with spaces in its name.
5. **Quote comma lists and anything starting with `-` or `@`** passed to a native tool, or PowerShell splits or interprets it.
6. **Use the user's real values.** No `<placeholder>` they have to notice and edit; if one is unavoidable, name it in the sentence before the command.
7. **Line endings.** A shell script written on Windows and run on Linux needs LF endings. Say so when you create one.
8. **Linux-only tools** (apt, systemctl, most install scripts): do not translate. Say "this runs on the server" or "open WSL first".
9. **Use hostnames and SSH aliases**, not raw IPv4 addresses, where a name exists; some networks reach hosts only by name.

## When the agent itself runs commands on the machine

The list above is about commands handed to the user. These are the traps on the agent's side.

- **Git Bash rewrites a leading-slash argument** into a Windows path before a container or remote tool sees it, so an absolute Linux path arrives prefixed with the Git install folder. Set `MSYS_NO_PATHCONV=1` for that command, or use a relative path. When every test fails at once after a path change, open one output before believing in N regressions.
- **Do not write file content through a heredoc.** Backslashes are halved and escapes can become real control bytes. Use the editor tools.
- **A running interpreter locks its virtual environment.** Stop the process before reinstalling or deleting the environment.
- **Choose the interpreter version explicitly** for machine-learning stacks; the newest Python often has no wheels yet.
- **A temp folder under the user profile can still pick up the profile's agent instruction file.** For an isolated spike, use a root outside the profile.
- **Set UTF-8** for a console that defaults to a legacy code page before printing non-ASCII text, or the output is garbled and looks like a data bug.
- **Find the process behind a port before acting on it**: read the listener's process and command line. A stale server answering for the new build is a classic false pass.
- **Tools needed by a child process must be on that process's PATH.** A binary in a project's `node_modules` is not on PATH for a tool launched elsewhere.
- **Scripts written here for Linux need LF line endings**, or the first line fails with a bad-interpreter error.

## Examples

- Wrong for PowerShell: `NODE_ENV=production npm run build`. Right: `$env:NODE_ENV = 'production'; npm run build`.
- **A second GitHub account.** One key per account, named for the account, and a host alias per account in the SSH config; the remote URL uses the alias. Give each step as one PowerShell-safe line.

## Anti-patterns

- A multi-line bash block for someone who will paste it into PowerShell.
- `ssh host "long command"` broken across lines.
- An IPv4 literal where a hostname exists. It times out and looks like a firewall.
- Assuming the shell tool you are using is the shell the user is using.
- "Just use WSL" for something that has a one-line PowerShell form.
