// G3.3 personal sync: two machines (two temp homes, two stores) and one local bare git repo.
//   - push sends accepted notes only, redacted, as this machine's own file;
//   - pull lands the other machine's notes in review (pending), never accepted;
//   - a second pull adds nothing; a second push with no change makes no commit;
//   - no credentials in the remote, no other project's notes, no secret-shaped values;
//   - init, push and pull refuse outside your own terminal.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const ROOT = mkdtempSync(path.join(tmpdir(), "ad-g3-sync-"));
process.env.HOME = path.join(ROOT, "home-a");
process.env.USERPROFILE = process.env.HOME;
for (const k of ["AD_ROOT", "AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR", "AD_TOOL_SHELL"]) delete process.env[k];

const { open, normKey } = await import("../src/memory/sqlite.mjs");
const ep = await import("../src/memory/episodic.mjs");
const svc = await import("../src/memory/review-service.mjs");
const { syncMain } = await import("../src/memory/sync-cli.mjs");
const S = await import("../src/memory/sync.mjs");
const { testReviewToken } = await import("../testkit/memory-trust.mjs");

const opened = [];
after(() => {
  for (const h of opened) {
    try {
      h.close();
    } catch {
      // closed already
    }
  }
  ep.closeDb();
  rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const BARE = path.join(ROOT, "remote.git");
execFileSync("git", ["init", "-q", "--bare", BARE]);
const NOW = new Date("2026-12-05T10:00:00Z");
const TOKEN = async () => ({ token: testReviewToken() });
const NO_TOKEN = async () => ({ refused: "an agent's shell" });

async function machine(label) {
  const home = path.join(ROOT, `home-${label}`);
  const cwd = path.join(home, "work", "shop");
  mkdirSync(cwd, { recursive: true });
  const h = await open({ dbPath: path.join(home, "episodic.db") });
  opened.push(h);
  const slug = ep.projectSlug(cwd);
  const pid = "prj_shop0000000000000000";
  return { label, home, cwd, h, slug, pid, keys: [slug, pid], env: { ...process.env, HOME: home, USERPROFILE: home, AD_ROOT: path.join(home, ".agent-daemon") } };
}
let n = 0;
function note(m, text, { status = "pending", slug = m.slug, pid = m.pid } = {}) {
  return Number(m.h.run(
    "INSERT INTO learnings (project_slug, project_id, category, text, confidence, status, content_hash, norm_key, provenance, origin) VALUES (?, ?, 'correction', ?, 0.9, ?, ?, ?, 'user', 'user')",
    [slug, pid, text, status, `h-${++n}`, normKey(text)]
  ).lastInsertRowid);
}
const accept = (m, id) => svc.acceptLearning(m.h, testReviewToken(), id, { now: NOW });
async function sync(m, argv, extra = {}) {
  const lines = [];
  const code = await syncMain(argv, { out: (l) => lines.push(l), cwd: m.cwd, env: m.env, handle: m.h, keys: m.keys, home: m.home, token: TOKEN, now: NOW, ...extra });
  return { code, text: lines.join("\n") };
}
const rows = (m) => m.h.all("SELECT text, status FROM learnings WHERE provenance = 'import' ORDER BY text");
const commits = () => Number(execFileSync("git", ["--git-dir", BARE, "rev-list", "--count", "main"], { encoding: "utf8" }).trim());

test("two-machine round trip: accepted notes go up, come down into review, never accepted", async () => {
  const A = await machine("a");
  const B = await machine("b");
  accept(A, note(A, "use pnpm, not npm"));
  accept(A, note(A, `read the notes in ${A.home}/work/shop/README first`));
  note(A, "CANARY pending note");
  accept(A, note(A, "CANARY other project's note", { slug: "-other", pid: "prj_other000000000000000" }));
  accept(B, note(B, "write tests first"));

  for (const m of [A, B]) assert.equal((await sync(m, ["init", BARE])).code, 0);
  const pa = await sync(A, ["push"]);
  assert.equal(pa.code, 0, pa.text);
  assert.match(pa.text, /Pushed 2 accepted notes for "shop"/);
  assert.equal((await sync(B, ["push"])).code, 0);
  assert.equal(commits(), 2);

  // What went up: only accepted notes of this project, redacted, no identity.
  const tree = execFileSync("git", ["--git-dir", BARE, "ls-tree", "-r", "--name-only", "main"], { encoding: "utf8" }).trim().split("\n");
  assert.equal(tree.length, 2);
  for (const f of tree) assert.match(f, /^learnings\/shop\/m-[0-9a-f]{12}\.json$/);
  const all = tree.map((f) => execFileSync("git", ["--git-dir", BARE, "show", `main:${f}`], { encoding: "utf8" })).join("\n");
  assert.doesNotMatch(all, /CANARY|home-a|home-b|prj_/);
  assert.match(all, /~\/work\/shop\/README/);
  const log = execFileSync("git", ["--git-dir", BARE, "log", "--format=%an <%ae>", "main"], { encoding: "utf8" });
  assert.doesNotMatch(log, new RegExp(process.env.USER || "no-such-user-name"));

  // B pulls A's notes: they wait for review.
  const pb = await sync(B, ["pull"]);
  assert.equal(pb.code, 0, pb.text);
  assert.match(pb.text, /from 1 other machine, 2 notes wait for your review/);
  assert.deepEqual(rows(B).map((r) => r.status), ["pending", "pending"]);
  assert.ok(rows(B).every((r) => r.status !== "accepted" && r.status !== "active"));

  // A pulls B's note; a second pull adds nothing.
  assert.match((await sync(A, ["pull"])).text, /1 note wait/);
  assert.deepEqual(rows(A).map((r) => [r.text, r.status]), [["write tests first", "pending"]]);
  assert.match((await sync(A, ["pull"])).text, /0 notes wait.*1 you already have/);

  // No change, no commit.
  assert.match((await sync(A, ["push"])).text, /Already up to date/);
  assert.equal(commits(), 2);

  // Another project on A called "shop" too can't take over A's file.
  const clash = await sync(A, ["push"], { keys: ["-elsewhere-shop", "prj_else0000000000000000"] });
  assert.equal(clash.code, 1);
  assert.match(clash.text, /already belongs to another project/);

  // A third machine sees both.
  const C = await machine("c");
  assert.equal((await sync(C, ["init", BARE])).code, 0);
  assert.match((await sync(C, ["pull"])).text, /from 2 other machines, 3 notes wait/);
});

test("own terminal only; credentials and command transports refused; status prints no secret", async () => {
  const D = await machine("d");
  for (const argv of [["init", BARE], ["push"], ["pull"]]) {
    const r = await sync(D, argv, { token: NO_TOKEN });
    assert.equal(r.code, 2, `${argv[0]}: ${r.text}`);
  }
  assert.match((await sync(D, ["init", "https://me:ghp_abc123@example.com/x.git"])).text, /password or token/);
  assert.match((await sync(D, ["init", "https://ghp_abc123@example.com/x.git"])).text, /password or token/);
  assert.match((await sync(D, ["init", "ext::sh -c touch% /tmp/pwned"])).text, /command transports/);
  assert.equal(S.readConfig(D.env), null);
  assert.equal((await sync(D, ["init", "ssh://me@example.com/x.git"])).code, 0);
  const st = await sync(D, ["status"]);
  assert.match(st.text, /ssh:\/\/\*\*\*@example\.com/);
  assert.doesNotMatch(st.text, /me@/);
  assert.match((await sync(D, ["push", "--name", "../x"])).text, /sync name/);
  assert.deepEqual(readdirSync(path.join(D.home, ".agent-daemon", "sync")).sort(), ["config.json"]);
  assert.equal(JSON.parse(readFileSync(path.join(D.home, ".agent-daemon", "sync", "config.json"), "utf8")).branch, "main");
});
