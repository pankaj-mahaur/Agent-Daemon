---
name: server-change
description: "Change something on a live server on purpose without breaking it: audit first, name the risks, back up, change one thing, verify every neighbour, write the runbook. Typed only."
argument-hint: "[what to change on which server]"
disable-model-invocation: true
---
# Server change: nothing must break

Target: $ARGUMENTS

**Use when** something on a server has to change on purpose: a runtime upgrade, a config change, a new service, a resource limit, a cleanup.
**Not when** the server is already broken for users (stabilise that first as an outage) or it is an application release.

Start read-only. Leave that mode only when you say go.

## Phases

| # | Phase | Do | Gate to pass |
|---|---|---|---|
| 1 | Audit, edit nothing | What runs on the box; what shares the thing to be touched (other containers, sites, users, ports, volumes); current versions; disk and memory headroom. Baseline every site: HTTP status and body size | A map of neighbours |
| 2 | Risks and questions | What can break and how you would know. Numbered questions so you can answer by number | **You say go** |
| 3 | Back up | The config, the env file, the database or volume. Write the restore command and read it back | Backup named, restore command known |
| 4 | Change | One change at a time, in a session that survives a dropped connection (tmux or a detached unit), with a progress line for anything long | The change applied and observed |
| 5 | Verify the neighbours | Every dependent service against the baseline, from outside the box; again a few minutes later | Nothing drifted |
| 6 | Explain | Four lines: what changed, how to check it, what you own now, what to do if it misbehaves | The summary is handed over |
| 7 | Runbook | The steps as done, the backup location, the rollback, and any gotcha, in the project's infra notes | A future session could repeat or undo it |

## Rules

- "Nothing must break" is the brief. If a step cannot be made reversible, say so before doing it.
- Steps only you can do (a provider console, a DNS panel, a two-factor prompt) are given as a short numbered walkthrough, one step at a time.
- Connect by hostname or SSH alias, not a raw IPv4 address: on an IPv6-only network a bare literal times out and looks like a firewall block.
- A failed probe is checked before it is believed: a raw address, or a command that killed its own session, looks like a blocked server.
- Restart a process manager through the service unit that owns it, never with the manager's own update or kill command inside your session.
- After an env change, read the effective variable from the live process, not the file.
- Never widen a permission or open a port to make the change easier.
- Shared hosts: touch only the container or site named. Never run a prune or cleanup that can reach other containers, images or volumes.
- Delete only after the backup is byte-compared with the original.
- Never paste secrets or internal hostnames into logs, tickets or search queries.
- Commit only when asked. Anything that would go to a remote is printed for you, never run.

## Stop and ask

- After the audit, always.
- Before any restart that affects more than the named service.
- If the backup cannot be made.
- If headroom is too low.

## Done means

The change is verified from outside against the baseline, the backup is named, the rollback is written down, and the runbook exists.
