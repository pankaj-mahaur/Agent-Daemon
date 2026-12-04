---
name: figma-page
description: "Build a page to match a Figma design exactly, section by section, checked in a browser at desktop, tablet and mobile before you look, with a stop for your approval after each section. Typed only."
argument-hint: "[Figma links or frames]"
disable-model-invocation: true
---
# Figma page: match the frames, section by section

Target: $ARGUMENTS

**Use when** you hand over Figma links or frames and want the page to match them.
**Not when** there is no design to match and the direction is open. Use the ui-build preset for that.

## Phases

| # | Phase | Do | Gate to pass |
|---|---|---|---|
| 1 | Place | Confirm the repo and a fresh branch from the default branch; load the project's own design-system notes if it has any | You know where the work lives |
| 2 | Read the design | With the Figma connector if available (otherwise ask for exports), fetch each node: desktop first, then mobile. Record tokens, spacing scale, type scale and the assets needed. List the sections in order | A numbered section list you can see |
| 3 | Map to the system | For each section: which existing components and tokens fit, what is new. Prefer system tokens when visually equal; keep exact values when the design demands them | No section starts from zero by accident |
| 4 | Per section: build | Re-fetch the node first, then build with real content. If you parallelise, one worker per section, each given only its node, tokens and files | Renders with real content |
| 5 | Per section: check | A browser check at **desktop, tablet and mobile**. Compare with the frame: wrapper, nesting, gaps, type, states. Check computed styles for classes that silently did nothing | Matches at all three widths |
| 6 | Per section: your look | Show screenshots next to the frame. Apply corrections literally | **You say ok / next** |
| 7 | Per section: close | Offer a commit point; report "section N of M" | Progress line given |
| 8 | Whole page | Read the full diff, run an accessibility pass (contrast on real backgrounds, focus order, labels, reduced motion), run the build | Build green, no AA failure |
| 9 | Share | Prepare a preview or a static build for whoever must see it, and print the command for the user to run; you never run a publish or tunnel yourself | An artefact exists |
| 10 | Close | Summary and a suggested commit message; no commit unless you ask | Summary handed over |

Phases 4 to 7 repeat per section, without waiting between sections unless you asked to step through.

## Extraction traps

- **A metadata read lists children only.** An image-filled frame can read as empty, and its position can ignore flips. Also use the asset download and the design-context read.
- **The raw image is the uploaded bitmap, not what the node draws.** The node's crop and mirror are absent from it, and a rectangle is reported before its transform. Export the node as rendered.
- **Asset export has traps.** Screenshots never exceed 1x; a plain HTTP client can receive an empty body from an asset URL; only the export itself tells you what the asset contains.
- **A replaced node can measure the same as an empty placeholder.** Tracking a slot by id misses artwork that arrived later.
- **A band's contents can be rebuilt while its frame id stays the same.** A signed-off page can go stale. Re-fetch before each section; do not trust an earlier read.
- **A node handed over for one page can belong to another.** Only its geometry against every candidate page decides.
- **The artboard width is the one safe width.** Layout solved at the artboard width and gated on a breakpoint breaks in between, where the file has no artboard. Treat those widths as undesigned and check them in the browser.

## Rules

- Never claim a match from the code. Compare the rendered page with the frame.
- The tablet width is the one that gets forgotten. Check it every time.
- An animation that works on localhost can fail through a tunnel. Test it through the link you hand over.
- A worker that goes quiet is checked, not waited on.
- Missing asset, or two frames that disagree: ask which is the target. Do not infer.
- Commit only when asked, staging files by name. Pushing is yours: print the command for you to run; never run it.

## Stop and ask

Design ambiguity, missing assets, and before any commit.

## Done means

It matches the frames at all three widths, you have seen it, the build passes, and a shareable artefact exists.
