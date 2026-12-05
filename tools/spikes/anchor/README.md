# Spike S-ANCHOR: code-anchored memory

Question for G2.2 (code-anchored memory): how does a learning point at code,
and can every anchored note be re-checked after HEAD moves within 500 ms for
1,000 notes?

Answer: **go**. An anchor is a file path plus a symbol name plus a hash of the
symbol's whitespace-normalised body (name masked out), with the line range and git blob id kept
as hints. Re-checking 1,000 notes after a mixed change set takes 44 to 144 ms
(p50, across runs on a loaded Linux machine), and every incremental verdict
matched ground truth on a synthetic repo (unique names, disjoint changes).

Run it yourself:

```sh
node tools/spikes/anchor/s-anchor.mjs [--notes 1000] [--runs 7] [--json out.json]
```

It needs only node and git. It builds a throwaway repo under the OS temp
directory with a throwaway HOME and deletes it at the end.

## Options compared

| Option | Survives line shifts | Survives renames and moves | Notices an edit | Cost to re-check | Verdict |
|---|---|---|---|---|---|
| Path plus line range | No | No | No | Lowest | Hint only |
| Git blob id of the file | Yes (detects any change) | No, the path is needed to find the new blob | Too eagerly: any edit in the file flags it | One diff | Fast-path filter only |
| Path plus symbol name | Yes | Renames via git's rename detection; moves via a name lookup | No | Read the changed files | Needed, not enough |
| **Path plus symbol plus body hash** | Yes | Yes | Yes, per symbol | Read the changed files | **Chosen** |
| Tree-sitter or LSP symbols | Yes | Yes | Yes | A parser per language, a native dependency | Later, if the heuristic proves too weak |
| Fuzzy text context (before and after snippets) | Mostly | Mostly | Partly | Fuzzy matching on every note | Rejected: slower, no clear verdict |

### How others do it

Not fetched in this spike, so each claim below is UNVERIFIED and must be
checked against primary sources before G2.2 cites it.

- Code-review comments on hosted git services are tied to a commit, a path
  and a line, and are shown as "outdated" once the line changes, not carried
  forward (UNVERIFIED).
- Editor-side code annotation tools re-anchor notes with the git diff and fall
  back to fuzzy text context when a line moves (UNVERIFIED).
- Code-intelligence indexes key on a symbol identifier per language and
  re-index per commit (UNVERIFIED).

The pattern across all three is the same as the chosen format: a stable key
(symbol), a cheap filter (diff), and an explicit "outdated" state rather than
silent drift.

### What the spike verified

- One `git diff --name-status -M -z -l0 <old> <new>` gives renames, edits and
  deletes in a single call (VERIFIED by the spike: 30 renamed files all
  resolved).
- One `git cat-file --batch` process reads every changed blob (VERIFIED).
- A regex declaration match plus brace balance finds JS symbols and their
  extent with no parser (VERIFIED on the synthetic repo only; see limits).

## Chosen anchor format

```json
{
  "path": "src/memory/recall.mjs",
  "symbol": "rankResults",
  "symbol_kind": "function",
  "body_hash": "sha256 of the whitespace-normalised body with the symbol name masked, first 16 hex",
  "line_start": 41,
  "line_end": 77,
  "blob": "git blob id of the file at capture",
  "commit": "HEAD at capture"
}
```

`path`, `symbol` and `body_hash` decide the verdict. `line_*`, `blob` and
`commit` are hints: the commit is the diff base, the lines are for display.
A note with no symbol (a file-level note) anchors on `path` and `blob` only.

### Verdicts after HEAD moves

| Status | Meaning | What recall does |
|---|---|---|
| `valid` | Same path, same body (lines may have shifted) | Serve as is, update the lines |
| `relocated` | Same body at a new path (file renamed or symbol moved) | Serve, rewrite the anchor |
| `changed` | Symbol found, body differs | Serve with a "code changed since" flag; queue for review |
| `detached` | Symbol gone | Hide from default recall; keep for history |

## Re-validation algorithm

1. Diff the last validated commit against the new HEAD, rename-aware.
2. Notes whose path is untouched are `valid` with no read.
3. Read every changed or added file once with `git cat-file --batch`, index
   its symbols.
4. For each note on a changed, renamed or deleted path: look the symbol up in
   its file (following the rename); else in any changed file by name, then
   by body hash (catches moves); else `detached`.
5. If the old commit is unknown (shallow clone, rewritten history), fall back
   to a full scan of the tree at HEAD.

It runs detached from the hook path (in the daemon or after the session), per
the G2.2 row, so the hook never waits on it.

## Measured numbers

Linux, node 26, git 2.56, temp dir on local disk. 200 files, 5 symbols each,
one note per symbol. Change set: 20 file renames, 10 renames with one edit,
15 symbol moves, 30 body edits, 10 symbol deletes, 5 file deletes, 5 symbol
renames with the body unchanged, 40 files with lines shifted. The change set
is a fixed count, so it touches 55% of files at 1,000 notes and 5.5% at
10,000. Two runs on the same machine, second with the rename case added:

| Path | Notes | p50 | Max | Correct |
|---|---|---|---|---|
| Incremental | 1,000 | 43.5 / 144.1 ms | 50.8 / 161.9 ms | 1,000 / 1,000 |
| Full scan | 1,000 | 43.0 / 124.0 ms | 51.1 / 146.3 ms | 1,000 / 995 (misses the 5 symbol renames: it looks up by name only) |
| No change (same commit) | 1,000 | 6.0 / 14.1 ms | | |
| Incremental | 10,000 | 77 / 51.5 ms | 105 / 52.8 ms | 10,000 / 10,000 |
| Full scan | 10,000 | 648 / 415.5 ms | 708 / 444 ms | 10,000 / 9,995 |

Budget is 500 ms for 1,000 notes: the incremental path stays under a third
of it even on a loaded machine. At 1,000 notes, with half the files changed,
incremental is no faster than the full scan; it pays off on large trees with
small diffs (the 10,000 rows). The full scan grows with the tree, so it is
the fallback only. Windows was not measured here: process spawns cost more
there, but the path spawns only two git processes.

## Schema proposal for G2.2

A proposal, not a migration. One table beside the learnings, so a learning can
have several anchors and the episodic code is untouched.

```sql
CREATE TABLE IF NOT EXISTS learning_anchors (
  id           INTEGER PRIMARY KEY,
  learning_id  INTEGER NOT NULL,
  path         TEXT NOT NULL,
  symbol       TEXT,             -- NULL for a file-level anchor
  symbol_kind  TEXT,
  body_hash    TEXT,
  line_start   INTEGER,
  line_end     INTEGER,
  blob         TEXT,
  commit_sha   TEXT NOT NULL,    -- last commit this anchor was validated at
  status       TEXT NOT NULL DEFAULT 'valid'
               CHECK (status IN ('valid','relocated','changed','detached')),
  validated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_anchors_path ON learning_anchors(path);
CREATE INDEX IF NOT EXISTS idx_anchors_learning ON learning_anchors(learning_id);
```

Plus one key per repo for the last validated HEAD, so the next run knows its
diff base.

## Limits and risks

- Symbol names are assumed unique within the changed files. Duplicate names
  (two `render` functions) need a tie-break: same directory first, then the
  body hash, else `changed`. G2.2 fixtures must cover this.
- The regex covers JS and TS declarations. Python, Go and others need their
  own declaration patterns (indent-based extent for Python). That is a small
  table, still parser-free.
- A symbol rename with an unchanged body is caught by the body hash, because
  the name is masked before hashing (tested: 5 cases). A rename plus edit
  comes out `detached`. Acceptable: it is the honest answer.
- Not tested: duplicate names, a move plus an edit, a rename plus a move.
  The `byName` map keeps the last match, so duplicates can give a wrong
  `relocated` or `changed`.
- The synthetic repo is regular. The plan row's "prototype on 5 histories"
  (real repos) is the G2.2 fixture step, not done here.

## Go or fallback

**Go** with path plus symbol plus body hash, incremental diff re-validation,
full scan as fallback. Fallback if real histories show poor symbol accuracy:
add tree-sitter for the top languages behind the same table, no format change.
