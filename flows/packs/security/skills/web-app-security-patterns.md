---
name: web-app-security-patterns
description: "Use when building or reviewing auth, sessions, public forms, rate limits, admin actions, callbacks or paid API calls in a web app: language-neutral patterns for mistakes that pass review."
---
# Web app security patterns: mistakes that pass review

Generic checklists exist. These are specific mistakes that get past review and tests, written to apply in any language.

## When to use

While planning or building an auth flow, a write path, a public form, a limiter or a paid integration, and as the security lens of a final review. For a pasted advisory or CVE, triage it as an advisory instead.

## Patterns

**Sessions and identity**
1. **Never create a session from a cross-site callback alone.** A callback proves a provider said something, not that the browser receiving it started the flow. Bind it to a state that same browser was given before it left.
2. **A cast is not validation.** Converting a hostile shape (an array, an object, a float) to an integer can produce a valid id and act on the wrong row. Check the shape first, then cast. Ask what the old code did with that input before "fixing" it.
3. **On a non-unique key, refuse; do not pick.** If a lookup can return two rows, an action that takes "the first" acts on someone else's record.
4. **An identifier taken from the request is untrusted even when it looks internal**: a profile id, an order id in a hidden field. Check ownership on the server for every read and write.

**Guards**
5. **A write handler on a public page must reproduce every part of the guard** the protected helper performs: login, session freshness, role, token. Checking "is logged in" alone skips the rest.
6. **Guard first, before anything that can fail.** A page that includes a file and then checks access can answer with a body and a success status when the include breaks.
7. **Emitting a token is not enforcing it.** Before switching enforcement on, confirm every form on those pages carries the token, or real users are locked out.
8. **A decoy must cover the next step too.** If an unknown account gets the same reply as a known one at step one, step two must not reveal the difference.

**Limits and cost**
9. **Rate-limit per identifier and globally.** A per-account limiter does nothing against one attempt on each of ten thousand accounts.
10. **Partition rate-limit buckets; never share one global counter.** If one global counter can lock everyone out, an attacker only has to fill it: key buckets by client and endpoint. Decide deliberately what happens when the limiter's own store fails, and fail closed on login and payment paths.
11. **Anything that costs money per request needs a limit before it is public**: geocoding, SMS, email, model calls. The bill is an attack surface.
12. **Counters that can be refunded must be signed**, or the decrement is silently rejected.

**Input and output**
13. **Validate the raw value; escape the validator's output.** Sanitising first can turn a hostile value into a valid-looking one.
14. **An allow-list keyed on a name also allows its value.** An exemption for a placeholder must match the placeholder, not the field that holds it.
15. **Validation asymmetry is a smell.** One field pattern-checked while its neighbour is only truncated is usually an oversight. Anything later rendered without escaping needs a character whitelist.

**Testing it**
16. **A test must not print the secret it checks.** Assert on a hash or a length.
17. **Test the authorised path as well as the refusal**, and enumerate the guarded set from disk rather than a hardcoded list; the forgotten page is the one not on the list.
18. **Prove injection is closed with a control**: hostile input must return the same as nonsense input, not the full list.
19. **A concurrency test can be serialised by a session lock** and pass for that reason. Use one session per thread, and break the lock once to see the test fail.

## Before signing off a new write path

1. **Who can reach it?** List the pages that submit the fields the handler requires. If none does, the only caller is a forged request.
2. **Does it write anything shared?** A row keyed on a client-supplied value that other users' rows point at has no ownership check.
3. **Is it authenticated, and is it rate-limited?** A write reachable from a public form is reachable by anyone, at volume.

## Anti-patterns

- Widening a check to make a bug go away: a looser CORS list, a disabled validator, a removed auth check.
- A fix that is worse than the bug, shipped because the test for the bug passes.
- One global limiter bucket that a single client can fill to lock everyone out.
- Security review done by reading only, with no request ever sent.
- A key in page source reported as a leak without asking what protects it, or accepted without checking it never reached git history.
