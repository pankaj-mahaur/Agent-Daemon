---
name: server-ops-safety
description: "Use for hands-on work on a Linux server over SSH: process managers, systemd, nginx, env files, permissions, manual deploys, killing processes, limits. Failure modes and the safe way."
---
# Server ops safety: commands that look harmless

Each rule here comes from a failure that happened on a real box. None of the commands looked dangerous when typed.

## When to use

Before running anything on a server that restarts a service, changes an env file or a permission, kills a process, uploads files, or sets a limit. If users are already affected by an outage, stabilise that first and use this for the individual steps.

## Procedure

1. **Connect by hostname or SSH alias**, never a raw IPv4 address. On an IPv6-only network a bare IPv4 literal times out and looks exactly like a firewall block.
2. **Record a baseline first.** Service states, and for each site the HTTP status and body size. "200" alone does not tell a real page from an error page.
3. **Back up before a write**: the env file, the config, the database before a migration. Know the one command that puts it back.
4. **Process manager under a service unit.** If systemd owns the process manager, restart it through systemd. Running the manager's own update, kill or resurrect command inside your SSH session pulls the daemon out of the unit, ties it to your session, and can leave every app down.
5. **Env changes: read the live process, not the file.** A process manager keeps a saved copy of each app's environment, an update flag only merges into it, and a value already in the process environment beats the `.env` file. After changing a secret, read the effective variable from the process's environment in `/proc`. To truly replace an env, delete the app entry and start it again from its config, after checking that config and its script path exist.
6. **Deploy with the project's script.** Its exclude list is accumulated knowledge. A hand-made archive ignores `.gitignore` and can carry a local `.env` onto production. If the script cannot run, copy its excludes and its check that no env file is inside the archive.
7. **Compare env files by hashing each value** on both sides. It shows which keys differ and reveals no secret.
8. **Permissions: test as the consumer.** Never widen a credential directory with a recursive read grant so a tool can read it. A parent at mode 711 still allows traversal, so files become readable to any local user who knows the path. Copy the needed file, or run the tool as the file's own user, then verify as the other user with `sudo -u <user> test -r <file>`.
9. **Killing a process over SSH: get the PID from something that does not contain your pattern**, such as the listening port or the unit's main PID. A pattern match on the full command line also matches the remote shell running your command, and the session kills itself with exit 255.
10. **Limits: read the kernel's value.** A drop-in file missing its section header is ignored without a warning, and the service manager's "show" output cannot tell ignored from applied. Read the limit from the unit's cgroup files.
11. **Updating a tool that runs as a service:** stop its unit, run the update detached from your SSH session, re-check any unit paths that embed a version number, reload, restart, verify.
12. **On a shared box, touch only what is yours.** Work inside the named container or site. Never run a prune or cleanup that reaches other people's containers, images or volumes.
13. **Deleting on a server: back up, byte-match the backup, then delete.** A backup you have not compared is a hope.
14. **An empty answer is not a clean answer.** A log command that returns nothing may mean that user cannot read the log. A status command reports configuration, not state. Read the source of truth.
15. **An SSH alias may not carry the port forwards you assume.** Check the alias before concluding a service is down.
16. **Long or risky commands run in a session that survives a dropped connection** (tmux, or a detached unit), with a progress line you can read.
17. **After every change, re-check against the baseline** from outside the box, then again a few minutes later.

## Examples

### A rotated API secret "is not working"
The secret is correct in every env file and the provider still rejects it. The live process's environment shows the old value: the process manager's saved environment won. Fix: recreate the app entry from its config so the file is the single source.

### A memory cap that does not apply
The drop-in is written, the daemon reloaded, and "show" prints no limit. The cgroup's `memory.max` reads `max`: the file had no `[Service]` header and was ignored. Add the header, restart, read the cgroup again.

## Anti-patterns

- "It returned 200, so it is up."
- "It is in a private home directory, so nobody else can read it."
- "I only wanted to upload one file", so the deploy script was skipped.
- Treating a restart as a fault while a CI deploy is running.
- Trusting a status command over the thing it describes.
- Making a second change before verifying the first.
