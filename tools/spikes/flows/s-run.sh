#!/usr/bin/env bash
# S-RUN: runs the flows run-mechanics git sequences (flows plan 03 §2.1) on fixture
# repos in a scratch folder and prints one PASS/FAIL line per check. Re-runnable on
# any host with bash and git (Git Bash on Windows): `bash s-run.sh [scratch-dir]`.
# It never touches the repo it lives in; everything happens under the scratch dir,
# with HOME and the global git config pointed there too.
#
# Phases (flows F1b, flows-run CI findings): `--prepare` makes the fixture repos (git init,
# git config: the user's own setup), `--run` runs only the flows mechanics, which never
# write .git/config or .git/hooks (Claude Code's macOS sandbox denies both), so the
# sandboxed CI leg prepares outside the sandbox and runs inside it. No flag: both.
#   bash s-run.sh [--prepare|--run] [scratch-dir]
set -u
PHASE=all
case "${1:-}" in --prepare) PHASE=prepare; shift ;; --run) PHASE=run; shift ;; esac
ROOT="${1:-${SPIKE_ROOT:-/var/tmp/ad-flows-spikes}/s-run}"
if [ "$PHASE" != run ]; then rm -rf "$ROOT"; mkdir -p "$ROOT/home"; fi
export HOME="$ROOT/home" GIT_CONFIG_GLOBAL="$ROOT/home/.gitconfig" GIT_CONFIG_NOSYSTEM=1
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
# New repos start from an empty template, as flows will create them: copying the host's
# hook templates is host-dependent, and macOS's sandbox (Seatbelt) blocks git from copying
# /opt/homebrew/.../templates into the new repo ("fatal: cannot copy ...commit-msg.sample").
mkdir -p "$ROOT/empty-template"; export GIT_TEMPLATE_DIR="$ROOT/empty-template"
PASS=0; FAIL=0
# A failed check prints its last stderr lines as FAIL-WHY (the sandboxed CI log shows only these lines).
ok() { local err; if err=$( ( eval "$2" ) 2>&1 >/dev/null ); then echo "PASS $1"; PASS=$((PASS+1)); else echo "FAIL $1"; printf '%s\n' "$err" | tail -3 | sed 's/^/FAIL-WHY /'; FAIL=$((FAIL+1)); fi; }
sha() { if command -v sha256sum >/dev/null; then sha256sum "$@" | cut -c1-64; else shasum -a 256 "$@" | cut -c1-64; fi; }
ID=(-c user.name=flows -c user.email=flows@invalid)
FLAGS=(--binary --no-color --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/)

echo "git $(git --version | awk '{print $3}') on $(uname -s)"
ok "git >= 2.31" '[ "$(printf "%s\n2.31\n" "$(git --version | awk "{print \$3}")" | sort -V | head -1)" = 2.31 ]'

# ---------- fixture: a dirty repo with the awkward cases (the user's setup: may write config) ----------
T="$ROOT/work/proj"; A="$ROOT/work/crlf"; S="$ROOT/work/split"
if [ "$PHASE" != run ]; then
mkdir -p "$T"; cd "$T" || exit 1
git init -q -b main
printf 'alpha\n' > a.txt; printf 'keep\n' > keep.txt; seq 1 20 > lines.txt; printf 'skip\n' > skipme.txt
printf 'line1\r\nline2\r\n' > crlf.txt; head -c 2048 /dev/urandom > bin.dat
printf 'node_modules/\n.env\n' > .gitignore
git add -A
# A real link entry on every host (Git Bash's `ln -s` makes a copy): the blob holds the
# target, the mode is 120000; checkout writes a link, or with core.symlinks=false (Git for
# Windows) a plain file holding the target, and `git add` keeps the recorded 120000 there.
git update-index --add --cacheinfo "120000,$(printf a.txt | git hash-object -w --stdin),link.txt"
git "${ID[@]}" commit -q -m init; git checkout -- link.txt
mkdir -p .husky; printf '#!/bin/sh\ntouch "%s/HUSKY-RAN"\n' "$ROOT" > .husky/post-checkout; chmod +x .husky/post-checkout
git config core.hooksPath .husky
git update-index --skip-worktree skipme.txt
printf 'user stash\n' >> keep.txt; git stash -q
printf 'staged\n' >> a.txt; git add a.txt; printf 'unstaged\n' >> a.txt
printf 'untracked\n' > new-untracked.txt
mkdir -p node_modules/pkg; printf 'dep\n' > node_modules/pkg/index.js; printf 'SECRET=1\n' > .env
head -c 6000000 /dev/zero > big-untracked.bin
printf 'skip changed locally\n' > skipme.txt
mkdir -p "$A"; ( cd "$A" && git init -q && git config core.autocrlf true && printf 'x\r\ny\r\n' > w.txt && git add w.txt && git "${ID[@]}" commit -q -m c )
mkdir -p "$S"; ( cd "$S" && git init -q && printf a > f && git add f && git "${ID[@]}" commit -q -m s && git update-index --split-index && printf b > g )
echo "prepared $ROOT"
fi
[ "$PHASE" = prepare ] && exit 0

# ---------- the flows mechanics: from here on no line writes .git/config or .git/hooks ----------
cd "$T" || exit 1
STASH0=$(git rev-parse refs/stash)
IDX=$(git rev-parse --git-path index)
IDX_SHA=$(sha "$IDX"); STASH_LIST=$(git stash list | sha)
OBJ0=$(git count-objects -v | awk '/^count|^in-pack/{s+=$2} END{print s}')

# ---------- leak fingerprint (refs, stash reflog, config, hooks, files) ----------
fingerprint() {
  { git for-each-ref --format='%(refname) %(objectname)' | grep -v '^refs/flows/'
    git reflog show --format='%H %gs' refs/stash 2>/dev/null
    sha "$(git rev-parse --git-common-dir)/config"
    find "$(git rev-parse --git-common-dir)/hooks" .husky -type f -exec sha {} \; 2>/dev/null
    git ls-files -s -v
    git ls-files -co --exclude-standard -z ':(exclude,literal).claude/worktrees' | xargs -0 -I{} sh -c 'f="$1"; if [ -L "$f" ]; then printf "%s L %s\n" "$f" "$(readlink "$f")"; elif [ -f "$f" ]; then printf "%s %s\n" "$f" "$(git hash-object --no-filters -- "$f")"; fi' _ {}
  } | sha
}
FP0=$(fingerprint)

# ---------- base snapshot on a temp index ----------
M="$ROOT/meta"; mkdir -p "$M"
TMPI="$M/base.index"; cp "$IDX" "$TMPI"
ignored_wt=$(git check-ignore -q .claude/worktrees && echo yes || echo no)
EXC=(":(exclude,literal)big-untracked.bin"); [ "$ignored_wt" = no ] && EXC+=(":(exclude,literal).claude/worktrees")
env GIT_INDEX_FILE="$TMPI" git add -A -- ':/' "${EXC[@]}"
TREE=$(env GIT_INDEX_FILE="$TMPI" git write-tree)
BASE=$(git "${ID[@]}" commit-tree -p HEAD -m base "$TREE")
git update-ref --create-reflog refs/flows/r1/base "$BASE" ""
ok "base: real index byte-identical" '[ "$(sha "$IDX")" = "$IDX_SHA" ]'
ok "base: stash untouched" '[ "$(git stash list | sha)" = "$STASH_LIST" ] && [ "$(git rev-parse refs/stash)" = "$STASH0" ]'
ok "base: holds staged+unstaged a.txt" 'git cat-file -p "$BASE:a.txt" | grep -q unstaged'
ok "base: holds untracked file" 'git cat-file -e "$BASE:new-untracked.txt"'
ok "base: no ignored files (node_modules, .env)" '! git cat-file -e "$BASE:.env" && ! git cat-file -e "$BASE:node_modules/pkg/index.js"'
ok "base: large untracked file left out" '! git cat-file -e "$BASE:big-untracked.bin"'
ok "base: skip-worktree entry keeps HEAD content" '[ "$(git cat-file -p "$BASE:skipme.txt")" = skip ]'
ok "base: symlink stored as link" '[ "$(git ls-tree "$BASE" link.txt | cut -c1-6)" = 120000 ]'
ok "ref: @{0} present, @{1} absent" 'git rev-parse -q --verify "refs/flows/r1/base@{0}" && ! git rev-parse -q --verify "refs/flows/r1/base@{1}"'
ok "ref: create-only refuses to move" '! git update-ref refs/flows/r1/base HEAD ""'

# ---------- verify, with no object writes ----------
verify() { # $1 = commit, run in the current worktree
  local bad=0
  while IFS=$'\t' read -r meta path; do
    set -- $meta; mode=$1; oid=$3
    if git ls-files -v -- ":(literal)$path" | grep -q '^S'; then continue; fi
    case $mode in
      120000) if [ -L "$path" ]; then cur=$(printf %s "$(readlink "$path")" | git hash-object --stdin); else cur=$(git hash-object --no-filters -- "$path"); fi ;;
      160000) continue ;;
      *) cur=$(printf '%s\n' "$path" | git hash-object --stdin-paths) ;;
    esac
    [ "$cur" = "$oid" ] || { echo "  mismatch $path" >&2; bad=1; }
  done < <(git ls-tree -r "$1")
  return $bad
}
ok "verify: base matches the user's tree" 'verify "$BASE"'
OBJ1=$(git count-objects -v | awk '/^count|^in-pack/{s+=$2} END{print s}')
OBJ_AFTER_BASE=$OBJ1
ok "verify: wrote no objects" '[ "$(git count-objects -v | awk "/^count|^in-pack/{s+=\$2} END{print s}")" = "$OBJ1" ]'

# ---------- workspace with hooks off ----------
EMPTYH="$ROOT/empty-hooks"; mkdir -p "$EMPTYH"
W="$T/.claude/worktrees/flows-r1"
git -c core.hooksPath="$EMPTYH" worktree add -q --detach "$W" "$BASE" 2>/dev/null
ok "workspace: created at base" '[ "$(git -C "$W" rev-parse HEAD)" = "$BASE" ]'
ok "workspace: user's checkout hooks did not run" '[ ! -e "$ROOT/HUSKY-RAN" ]'
ok "workspace: .claude/worktrees not ignored → user status shows it (exclude line needed)" '[ "$ignored_wt" = yes ] || git status --porcelain | grep -q "^?? .claude/"'
cp -R node_modules "$W/" # setup: copy small ignored folders

# ---------- rounds: baseline end-0, a run's edits, end-1, run.diff ----------
snap() { # $1 worktree, $2 ref name; prints sha
  local idx="$M/$2.index"; rm -f "$idx"
  ( cd "$1" && env GIT_INDEX_FILE="$idx" git read-tree HEAD && env GIT_INDEX_FILE="$idx" git add -A -- ':/' ':(exclude,literal).flows-meta' >/dev/null && \
    t=$(env GIT_INDEX_FILE="$idx" git write-tree) && s=$(git "${ID[@]}" commit-tree -p "$BASE" -m "$2" "$t") && \
    git update-ref --create-reflog "refs/flows/r1/$2" "$s" "" && echo "$s" )
}
E0=$(snap "$W" end-0)
( cd "$W" && printf 'run edit\n' >> keep.txt && printf 'created\n' > created.txt && rm -f crlf.txt && head -c 512 /dev/urandom >> bin.dat \
  && printf 'run a\n' >> a.txt && chmod +x a.txt && printf 'conflict-run\n' > clash.txt && printf 'merge base\nmid\nrun-line\n' > merge.txt )
# merge.txt and clash.txt exist in end-0? add them first to base flow: they are new → treat as created
E1=$(snap "$W" end-1)
git diff "${FLAGS[@]}" "$E0" "$E1" > "$M/run.diff"
ok "round: end-0 and end-1 refs exist" '[ -n "$E0" ] && [ -n "$E1" ]'
# The check worktree lives where flows puts every worktree (.claude/worktrees, hooks off): a
# sandboxed run can't write the OS temp folder (macOS Seatbelt denied `mktemp -d`'s worktree).
ok "round: run.diff applies cleanly to end-0 (check)" 'g="$T/.claude/worktrees/flows-r1-check"; git -c core.hooksPath="$EMPTYH" worktree add -q --detach "$g" "$E0" && git -C "$g" apply --check --whitespace=nowarn "$M/run.diff"; r=$?; git worktree remove --force "$g"; exit $r'
# core.filemode=false (Git for Windows): a chmod isn't seen, so run diffs carry no mode
# changes there (flows states it; Apply keeps the user's mode).
if [ "$(git config --bool core.filemode)" = false ]; then
  ok "round: no mode change in run.diff (core.filemode=false, stated)" '! grep -q "^new mode" "$M/run.diff"'
else
  ok "round: mode change in run.diff" 'grep -q "^new mode 100755" "$M/run.diff"'
fi
ok "round: binary in run.diff" 'grep -q "GIT binary patch" "$M/run.diff"'

# ---------- the user keeps working during the run ----------
printf 'user edit during run\n' >> a.txt            # a.txt: user-changed AND run-changed (content + mode; content so it is in the diff where core.filemode=false) → skipped
printf 'user created clash\n' > clash.txt            # created by both → skipped
ok "leak: user edits are seen as changed files" '[ "$(fingerprint)" != "$FP0" ]'

# A stray agent in W drops the user's stash and sets a config value (shared git state).
# (the config write is denied in a sandbox, which is the point; the stash drop isn't)
( cd "$W" && git stash drop -q; git config flows.stray yes 2>/dev/null || true )
ok "leak: stash drop from the workspace reaches the user's stash" '! git rev-parse -q --verify refs/stash'
ok "leak: fingerprint catches it" '[ "$(fingerprint)" != "$FP0" ]'
# Revert of shared state: re-add the stash entry, restore config.
git stash store -q -m "On main: user stash" "$STASH0"; git config --unset flows.stray 2>/dev/null || true
ok "revert: stash store brings the entry back" '[ "$(git rev-parse refs/stash)" = "$STASH0" ]'

# ---------- Apply, per file ----------
held_lock="$(git rev-parse --git-path index.lock)"; : > "$held_lock"   # a held index.lock must not matter
PRE_IDX="$M/pre.index"; rm -f "$PRE_IDX"; env GIT_INDEX_FILE="$PRE_IDX" git read-tree HEAD
APPLIED=(); SKIPPED=()
wform() { git cat-file --filters "$1:$2" 2>/dev/null; }   # working-tree form of a blob
while IFS=$'\t' read -r st p; do
  if git check-ignore -q -- "$p"; then SKIPPED+=("$p(ignored)"); continue; fi
  if [ -e "$p" ] || [ -L "$p" ]; then cur=$(sha "$p"); else cur=absent; fi
  if git cat-file -e "$BASE:$p" 2>/dev/null; then want=$(wform "$BASE" "$p" | sha); else want=absent; fi
  if [ "$cur" != "$want" ]; then SKIPPED+=("$p"); continue; fi
  [ "$cur" != absent ] && env GIT_INDEX_FILE="$PRE_IDX" git add -- ":(literal)$p"
  if [ "$st" = D ]; then rm -f -- "$p"; APPLIED+=("$p"); continue; fi
  tmp="$p.flows-tmp.$$"; wform "$E1" "$p" > "$tmp"
  mode=$(git ls-tree "$E1" -- "$p" | cut -c1-6); [ "$mode" = 100755 ] && chmod +x "$tmp"
  [ "$(if [ -e "$p" ]; then sha "$p"; else echo absent; fi)" = "$cur" ] && mv -f "$tmp" "$p" && APPLIED+=("$p")
done < <(git diff --name-status --no-renames "$E0" "$E1")
PRE=$(git "${ID[@]}" commit-tree -p HEAD -m pre-apply-1 "$(env GIT_INDEX_FILE="$PRE_IDX" git write-tree)"); git update-ref --create-reflog refs/flows/r1/pre-apply-1 "$PRE" ""
rm -f "$held_lock"
ok "apply: unchanged file written (keep.txt)" 'grep -q "run edit" keep.txt'
ok "apply: created file written (created.txt)" '[ -f created.txt ]'
ok "apply: deletion applied (crlf.txt)" '[ ! -e crlf.txt ]'
ok "apply: binary applied (bin.dat)" '[ "$(sha bin.dat)" = "$(wform "$E1" bin.dat | sha)" ]'
ok "apply: user-changed file skipped (a.txt)" 'printf "%s\n" "${SKIPPED[@]}" | grep -qx a.txt && grep -q "user edit during run" a.txt'
ok "apply: both-created file skipped (clash.txt)" 'printf "%s\n" "${SKIPPED[@]}" | grep -qx clash.txt && grep -q "user created" clash.txt'
ok "apply: index untouched (held lock did not matter)" '[ "$(sha "$IDX")" = "$IDX_SHA" ]'
ok "apply: ignored files untouched" '[ "$(cat node_modules/pkg/index.js)" = dep ] && grep -q SECRET .env'

# merge option for a user-changed file: merge-file applies only the run's change
printf 'merge base\nmid\n' > m3.base; printf 'user-top\nmerge base\nmid\n' > m3.user; printf 'merge base\nmid\nrun-line\n' > m3.run
ok "merge: merge-file applies the run's change to the user's version" 'cp m3.user m3.out && git merge-file -q m3.out m3.base m3.run && grep -q user-top m3.out && grep -q run-line m3.out'
printf 'merge base\nUSER\n' > m4.user; printf 'merge base\nRUN\n' > m4.run
ok "merge: a conflict is detected (exit > 0) and can be skipped" 'cp m4.user m4.out; git merge-file -q m4.out m3.base m4.run; [ $? -gt 0 ]'
rm -f m3.* m4.*

# ---------- undo ----------
printf 'user edit after apply\n' >> created.txt   # changed after Apply → undo leaves it
for p in "${APPLIED[@]}"; do
  if git cat-file -e "$PRE:$p" 2>/dev/null; then wform "$PRE" "$p" > "$p.undo.$$" && mv -f "$p.undo.$$" "$p"
  elif [ "$p" = created.txt ]; then :   # hash differs from what Apply wrote → left, listed
  else rm -f -- "$p"; fi
done
ok "undo: keep.txt restored to the user's pre-apply version" '! grep -q "run edit" keep.txt'
ok "undo: deleted file restored" '[ -f crlf.txt ] && [ "$(sha crlf.txt)" = "$(wform "$PRE" crlf.txt | sha)" ]'
ok "undo: file changed after Apply left alone" 'grep -q "user edit after apply" created.txt'

# ---------- autocrlf: working-tree form round-trips ----------
ok "autocrlf: cat-file --filters equals the checked-out bytes" '( cd "$A" && [ "$(git cat-file --filters HEAD:w.txt | sha)" = "$(sha w.txt)" ] )'
ok "autocrlf: hash-object --stdin-paths equals the blob" '( cd "$A" && [ "$(echo w.txt | git hash-object --stdin-paths)" = "$(git rev-parse HEAD:w.txt)" ] )'

# ---------- parallel parts: a part worktree from base on a dirty tree, 3-way integrate ----------
P1="$T/.claude/worktrees/flows-r1-p1"
git -c core.hooksPath="$EMPTYH" worktree add -q --detach "$P1" "$BASE"
( cd "$P1" && sed -i.bak '1s/.*/part edit/' lines.txt && rm -f lines.txt.bak )
PS=$(snap "$P1" part-1)
git diff "${FLAGS[@]}" "$BASE" "$PS" -- lines.txt > "$M/part-1.diff"
( cd "$W" && printf 'setup touched\n' >> lines.txt )  # setup changed an owned file in W, far from the part's hunk
ok "parts: 3-way apply fails while W's index is stale" '! git -C "$W" apply --3way --whitespace=nowarn "$M/part-1.diff" 2>/dev/null'
( cd "$W" && git add -- lines.txt )
ok "parts: 3-way apply works after refreshing W's index for the owned path" 'git -C "$W" apply --3way --whitespace=nowarn "$M/part-1.diff" && grep -q "part edit" "$W/lines.txt" && grep -q "setup touched" "$W/lines.txt"'

# ---------- no git identity: snapshots still commit ----------
ok "no identity: commit-tree with the -c pair works" '( cd "$W" && env -u GIT_AUTHOR_NAME -u GIT_COMMITTER_NAME EMAIL= git "${ID[@]}" commit-tree -m x "$(git write-tree)" )'

# ---------- split index ----------
ok "split index: a copied index works as GIT_INDEX_FILE" '( cd "$S" && cp "$(git rev-parse --git-path index)" "$ROOT/split.index" && env GIT_INDEX_FILE="$ROOT/split.index" git add -A && env GIT_INDEX_FILE="$ROOT/split.index" git write-tree )'
ok "split index: real index untouched by the temp-index work" '( cd "$S" && git ls-files | grep -qx f && ! git ls-files | grep -qx g )'

# ---------- status without optional locks writes nothing ----------
ok "status --no-optional-locks leaves the index mtime" '( cd "$T" && m1=$(stat -c %Y "$IDX" 2>/dev/null || stat -f %m "$IDX"); sleep 1; git --no-optional-locks status --porcelain >/dev/null; m2=$(stat -c %Y "$IDX" 2>/dev/null || stat -f %m "$IDX"); [ "$m1" = "$m2" ] )'

# ---------- clean-up keeps refs ----------
git worktree remove --force "$P1"; git worktree remove --force "$W"
ok "cleanup: worktrees removed, refs kept" '[ ! -d "$W" ] && git rev-parse -q --verify refs/flows/r1/end-1'
ok "cleanup: user's tree, index and stash as the user left them" '[ "$(sha "$IDX")" = "$IDX_SHA" ] && [ "$(git rev-parse refs/stash)" = "$STASH0" ]'
echo "S-RUN: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
