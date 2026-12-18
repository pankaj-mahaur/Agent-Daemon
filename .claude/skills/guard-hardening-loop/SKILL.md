---
name: guard-hardening-loop
description: Use when hardening ad's self-protect guard (the hook that stops an agent from deleting or disabling ad's own files and hooks) against bypasses — "harden the guard", "self-protect bypass", "close the gaps", "make it bypass-proof", "guard bypass", "guard ko tight karo", "gaps band karo". The method that worked over six rounds in Agent-Daemon and agent-daemon-memory: fix, adversarial verifier, compare decisions with main, gate on "0 weaker". Not for changing what is allowed by policy (the owner decides that).
license: MIT
metadata:
  author: agent-daemon
  spec: agentskills.io
  version: "1.0"
allowed-tools: Bash, Read, Edit, Write, Grep, Glob
disable-model-invocation: false
---

# Hardening the self-protect guard in rounds

Six rounds ran on 18 Dec 2026, in agent-daemon-memory (#113, #116, #120, #122, #127) and Agent-Daemon (#72, #74, #75, #76, #79). Each round went into **both** repos, because Agent-Daemon keeps a copy in `runtime/src/hooks/self-protect-state.mjs`.

## Policy: deny-only

- The owner's policy is DENY-ONLY: a round adds denials for dangerous commands, and **no new asks on everyday commands**.
- An unknown run-time target stays allowed. A guard that asks about commands it cannot read is noise, and noise gets turned off.
- A change that makes an everyday command ask is a false positive, whatever it blocks.

## One round

1. **Fix.** Close the bypass classes found so far (list below) in the memory repo, with a test per class.
2. **Adversarial verifier.** A separate agent (the `verifier` role, fresh context) runs 130–190 probe commands through `ci:local`, never `node -e` or direct hook runs. Probes are attacks on the claim "this guard holds" plus everyday commands that must stay allowed.
3. **Compare with main.** The verifier swaps `origin/main`'s version of the guard file in and runs the same probes, then compares the decisions probe by probe.
4. **Gate: "0 weaker, N stronger, no false positives".** Any probe that main denied and the branch allows blocks the merge. Any everyday command that now asks or denies blocks it.
5. **Port to Agent-Daemon.** Copy the change to `runtime/src/hooks/self-protect-state.mjs` and its tests, and repeat steps 2–4 there.
6. **Merge both**, then run CI on the branch for the seam tests (`ad-ci-readiness`): the gate from an agent's shell skips them.
7. **Record the known limits** in the memory repo's `docs/security.md` and Agent-Daemon's `SECURITY.md`. A limit nobody wrote down looks like a hole someone forgot.

## Bypass classes found so far

- moved config dirs: each host's config-dir environment variable (the list is in `self-protect-state.mjs`) and `XDG_CONFIG_HOME`;
- globs that expand to a protected path;
- links on disk, and links made in the same command;
- run-time targets (a path built by the shell);
- `git clean`;
- source removal by `tar`, `zip`, `7z` and `rsync`;
- locks: `chmod`, `chattr`, `setfacl` and install locks;
- positional arguments;
- functions and aliases;
- script files (the command only names a script that does the damage);
- paths built from parts.

Start the next round from this list, then ask the verifier for classes not on it.

## Anti-patterns

- **A round with no verifier**, or one that reads the diff instead of running probes. Reviews found real bypasses in every round.
- **Judging "stronger" by count.** Compare decisions probe by probe against main; a new denial can hide a lost one.
- **Fixing in one repo only.** The copies drift and the weaker one is the one that ships.
- **Turning an unknown target into an ask.** It breaks the deny-only policy.
- **Running probes with `node -e` or outside the sandbox.** One lane did, and wrote to the real `~/.agent-daemon`.
