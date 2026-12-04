---
name: security-advisory-triage
description: "Use when an advisory, CVE, dependency alert or breach report arrives: decide per system, with evidence, whether you are affected, then plan the patch by exposure."
---
# Security advisory triage: affected or not, and what first

An advisory usually arrives as a pasted wall of text. The useful answer is short: which of your systems run the affected thing, at which version, exposed how, and what to do in what order.

## When to use

A pasted advisory or alert, a "does this affect us" question, a scanner finding, or a suspicion that something was compromised.

## Procedure

1. **Read the advisory at its source**, not only the paste: affected product, affected version range, fixed versions, what an attacker needs (network access, authentication, a specific feature or config), and whether exploitation is seen in the wild.
2. **List where the thing runs.** Every project and server that could carry it. Include copies that do not come from the main package manager: runtimes bundled inside tools, CI runners, container base images, vendored folders, a second install under another user.
3. **Find the real version in each place.** Ask the running thing, not the manifest: the binary's own version output, the lockfile's resolved version, the image digest. A version string can be wrong after a partial upgrade; where it matters, confirm by a behaviour or constant only the fixed version has.
4. **Judge exposure per instance**: reachable from the internet or only locally; is the vulnerable feature enabled; what it can reach if exploited (credentials, other services on the box).
5. **Answer first, in a table**: system, version found, affected yes / no / unknown, exposure, action. Unknown stays unknown; do not round it to "no".
6. **Order the plan by exposure**: internet-facing and exploitable first, then internal, then build-time only. For each: the fixed version, the upgrade path, what it restarts, the rollback.
7. **Stop after step 6 and get the user's yes before patching anything.** Then patch carefully. A server runtime: back up, change one thing, verify the neighbours. A dependency: bump it with the lockfile, run the tests. A deploy: go through the normal release checks. For container images, pin the exact patched tag and pull it, because a floating tag may already be cached at the old version; rebuild every container that shares the image and keep the previous image until the new one is verified, as the rollback.
8. **Verify the fix landed** in every place from step 2, the same way you measured in step 3. Expect your own list of places to be incomplete; re-derive it.
9. **If compromise is suspected**, treat it as an incident: preserve evidence before cleaning, rotate credentials the affected system could read, and check what else those credentials open.
10. **Record** what was affected, what was patched and what remains, in the project's infra notes.

## Examples

### A runtime CVE
The main runtime is patched in minutes. The sweep in step 2 finds more copies: one inside a developer tool's private folder, one in a CI runner, one in a browser-automation bundle, one under another user. Each is listed, versioned, and either patched or marked not exposed.

### A framework advisory
The lockfile resolves to an affected version, but the vulnerable feature is not enabled. Answer: "affected version, feature off, not exploitable as configured; upgrade in the next release", with the evidence for "feature off".

## Anti-patterns

- "We are on the latest", said from memory.
- Patching the obvious install and missing bundled copies.
- Trusting a version string alone after an upgrade.
- Cleaning up a suspected compromise before copying the evidence.
- Upgrading a shared server runtime in place with no backup because the advisory sounded urgent.
- Pasting secrets or internal hostnames into a public issue or a search query.
