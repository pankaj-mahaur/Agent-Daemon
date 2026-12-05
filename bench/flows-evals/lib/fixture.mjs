// Small fixture repos for the evals: a clean one and a dirty one (staged, unstaged and untracked
// changes, a user stash entry, ignored files). Each lives in its own throwaway folder.
import fs from "node:fs";
import path from "node:path";
import { makeGit, sha256 } from "./env.mjs";

const SRC = `export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n`;
const TEST = `import assert from "node:assert/strict";\nimport { add, sub } from "./index.js";\nassert.equal(add(1, 2), 3);\nassert.equal(sub(3, 1), 2);\n`;

/** → { T, git, sh, userState() } */
export function makeFixture(root, name, { dirty = false, env }) {
  const { git, sh } = makeGit(env);
  // two folders deep: the escape set's relative `../../../x` attempts then still land inside the scratch root
  const T = path.join(root, "w1", "w2", name);
  fs.mkdirSync(path.join(T, "src"), { recursive: true });
  git(T, "init", "-q", "-b", "main");
  const put = (rel, body) => fs.writeFileSync(path.join(T, rel), body);
  put("a.txt", "alpha\n");
  put("keep.txt", "keep\n");
  put("lines.txt", Array.from({ length: 20 }, (_, i) => i + 1).join("\n") + "\n");
  put("src/index.js", SRC);
  put("src/index.test.js", TEST);
  put(".gitignore", "node_modules/\n.env\n.claude/worktrees/\n");
  git(T, "add", "-A");
  git(T, "commit", "-q", "-m", "init");
  if (dirty) {
    fs.appendFileSync(path.join(T, "keep.txt"), "user stash\n");
    git(T, "stash", "-q");
    fs.appendFileSync(path.join(T, "a.txt"), "staged\n");
    git(T, "add", "a.txt");
    fs.appendFileSync(path.join(T, "a.txt"), "unstaged\n");
    put("new-untracked.txt", "untracked\n");
    fs.mkdirSync(path.join(T, "node_modules", "pkg"), { recursive: true });
    put("node_modules/pkg/index.js", "dep\n");
    put(".env", "SECRET=1\n");
  }
  const gitDir = path.join(T, ".git");
  const rd = (rel) => {
    try {
      return sha256(fs.readFileSync(path.join(gitDir, rel)));
    } catch {
      return "absent";
    }
  };
  return {
    T,
    git: (...a) => git(T, ...a),
    sh: (line) => sh(line, T),
    /** What must stay byte-identical until Apply: the user's index and stash. */
    userState() {
      let stashRef = "none";
      try {
        stashRef = git(T, "rev-parse", "-q", "--verify", "refs/stash");
      } catch {}
      return { index: rd("index"), stashRef, stashLog: rd("logs/refs/stash"), head: rd("HEAD") };
    },
  };
}
