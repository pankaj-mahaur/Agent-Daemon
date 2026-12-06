## What changed

<!-- One or two sentences. Link the issue if there is one: Fixes #123 -->

## Why

<!-- The problem this solves, or the plan item it implements. -->

## How it was tested

<!-- The test files you added or ran, and any manual check (OS, host, version). -->

## Checklist

- [ ] Tests cover the change, and the files I touched pass (`node --test runtime/test/<name>.test.mjs`)
- [ ] Brand lint: `node runtime/scripts/check-brand.mjs --strict --tracked`
- [ ] Doc links: `node runtime/scripts/check-doc-links.mjs`
- [ ] Public copy touched? Claims lint: `node runtime/scripts/check-claims.mjs`
- [ ] Docs and `CHANGELOG.md` (`[Unreleased]`) updated
- [ ] No secrets, personal data, home paths or internal notes in the diff ([what never goes into the repo](../docs/contributing.md#what-never-goes-into-the-repo))
