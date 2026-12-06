// G2.3: hygiene proposals. Near-duplicates, notes whose code anchor changed or is gone,
// and expired notes come back as groups; nothing changes until the user accepts a group
// with a review token, the agent's shell is refused, and a merge keeps provenance.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const ROOT = mkdtempSync(path.join(tmpdir(), "ad-hygiene-"));
process.env.HOME = ROOT;
process.env.USERPROFILE = ROOT;
for (const k of ["AD_ROOT", "AD_MEMORY_DB", "AD_MEMORY_PROJECT", "CLAUDE_PROJECT_DIR"]) delete process.env[k];

const { open } = await import("../src/memory/sqlite.mjs");
const { hygieneGroups, applyHygieneGroup, hygieneHint } = await import("../src/memory/consolidate.mjs");
const { hygieneMain } = await import("../src/memory/consolidate.mjs");
const { checkReviewToken, supersededChain } = await import("../src/memory/review-service.mjs");
const { testReviewToken } = await import("../testkit/memory-trust.mjs");
const { verbClass } = await import("../src/hooks/self-protect.mjs");

const SLUG = "-work-hygiene";
const PID = "prj_hyg00000000000000000";
const opened = [];
after(() => {
  for (const h of opened) {
    try {
      h.close();
    } catch {
      // closed
    }
  }
  rmSync(ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

let n = 0;
async function store() {
  const h = await open({ dbPath: path.join(ROOT, `s-${++n}.db`) });
  opened.push(h);
  const note = (text, { confidence = 0.8, observed = 1, validUntil = null, slug = SLUG, accepted = true } = {}) =>
    Number(h.run(
      "INSERT INTO learnings (project_slug, project_id, category, text, confidence, observed_count, status, content_hash, origin, provenance, accepted_by, accepted_at, valid_until) VALUES (?, ?, 'correction', ?, ?, ?, ?, ?, 'user', 'user-cli', ?, ?, ?)",
      [slug, PID, text, confidence, observed, accepted ? "active" : "pending", `h-${n}-${text}`, accepted ? "review" : null, accepted ? new Date().toISOString() : null, validUntil]
    ).lastInsertRowid);
  const anchor = (id, status, p = "src/a.mjs") =>
    h.run("INSERT INTO learning_anchors (learning_id, path, status) VALUES (?, ?, ?)", [id, p, status]);
  const row = (id) => h.get("SELECT * FROM learnings WHERE id = ?", [id]);
  return { h, note, anchor, row };
}

async function seeded() {
  const s = await store();
  const ids = {
    keep: s.note("Always run the migrations before starting the backend server", { confidence: 0.9, observed: 3 }),
    dup: s.note("Always run the migrations before starting the backend server locally", { confidence: 0.6, observed: 2 }),
    changed: s.note("In src/a.mjs `alpha` must stay pure"),
    detached: s.note("In src/gone.mjs `beta` caches its result"),
    expired: s.note("The staging deploy freeze lasts until Friday", { validUntil: "2020-01-01T00:00:00.000Z" }),
    future: s.note("The release branch is cut every Monday morning", { validUntil: "2999-01-01T00:00:00.000Z" }),
    pendingOld: s.note("Pending notes are not hygiene's business", { validUntil: "2020-01-01T00:00:00.000Z", accepted: false }),
    other: s.note("A note in another project that expired already", { validUntil: "2020-01-01T00:00:00.000Z", slug: "-work-other" }),
  };
  s.anchor(ids.changed, "changed");
  s.anchor(ids.changed, "valid", "src/b.mjs");
  s.anchor(ids.detached, "detached");
  s.anchor(ids.detached, "changed", "src/c.mjs");
  return { ...s, ids };
}

const snapshot = (h) => JSON.stringify(h.all("SELECT id, status, superseded_by, observed_count FROM learnings ORDER BY id")) + JSON.stringify(h.all("SELECT * FROM learning_anchors ORDER BY id"));

test("grouping: one group per duplicate cluster, changed and detached anchors, expired; accepted notes of this project only", async () => {
  const { h, ids } = await seeded();
  const groups = await hygieneGroups(h, { projectSlug: SLUG });
  const by = Object.fromEntries(groups.map((g) => [g.kind, g]));
  assert.deepEqual(groups.map((g) => g.kind), ["consolidate", "anchors-changed", "anchors-detached", "expired"]);
  assert.equal(by.consolidate.survivor, ids.keep);
  assert.deepEqual(by.consolidate.notes.map((x) => x.id), [ids.keep, ids.dup]);
  assert.deepEqual(by["anchors-changed"].notes.map((x) => x.id), [ids.changed]);
  assert.deepEqual(by["anchors-detached"].notes.map((x) => x.id), [ids.detached], "the worse verdict wins");
  assert.deepEqual(by.expired.notes.map((x) => x.id), [ids.expired], "not the future one, the pending one or another project's");
  assert.deepEqual(by["anchors-changed"].actions, ["reanchor", "archive"]);
  for (const g of groups) assert.match(g.id, new RegExp(`^${g.kind}-[0-9a-f]{8}$`));
  // Stable ids: listing twice gives the same groups.
  assert.deepEqual((await hygieneGroups(h, { projectSlug: SLUG })).map((g) => g.id), groups.map((g) => g.id));
  // Every project: the other project's expired note joins the group.
  const all = await hygieneGroups(h, { projectSlug: null });
  assert.deepEqual(all.find((g) => g.kind === "expired").notes.map((x) => x.id), [ids.expired, ids.other]);
  assert.match(await hygieneHint(h, SLUG), /4 groups .*ad memory hygiene/);
  const empty = await store();
  assert.deepEqual(await hygieneGroups(empty.h, { projectSlug: SLUG }), []);
  assert.equal(await hygieneHint(empty.h, SLUG), null);
});

test("nothing applies without accept: listing, --json, a refused token and declining every group leave the store as it was", async () => {
  const { h } = await seeded();
  const before = snapshot(h);
  const lines = [];
  const out = (l) => lines.push(l);
  assert.equal(await hygieneMain({ handle: h, projectSlug: SLUG, out }), 0);
  assert.match(lines.join("\n"), /4 groups proposed\. Nothing changes until you accept a group/);
  assert.equal(await hygieneMain({ handle: h, projectSlug: SLUG, json: true, out }), 0);
  assert.equal(JSON.parse(lines.at(-1)).groups.length, 4);
  assert.equal(snapshot(h), before);
  // The agent's shell: the review service refuses the token.
  const refused = checkReviewToken({ env: { AD_TOOL_SHELL: "1" }, isTTY: () => true, ancestry: () => ({ verdict: "terminal" }) });
  assert.ok(refused.refused && !refused.token);
  let asked = 0;
  assert.equal(await hygieneMain({ handle: h, projectSlug: SLUG, accept: true, out, ask: async () => (asked++, "y"), getToken: async () => refused }), 2);
  assert.equal(asked, 0, "no group is offered without the token");
  // A token, but every answer is no (enter).
  assert.equal(await hygieneMain({ handle: h, projectSlug: SLUG, accept: true, out, ask: async () => "", getToken: async () => ({ token: testReviewToken() }) }), 0);
  assert.match(lines.at(-1), /0 of 4 groups applied/);
  assert.equal(snapshot(h), before);
  // The apply function itself throws without a real token.
  const [g] = await hygieneGroups(h, { projectSlug: SLUG });
  assert.throws(() => applyHygieneGroup(h, {}, g), /review token/);
  assert.throws(() => applyHygieneGroup(h, null, g), /review token/);
  assert.throws(() => applyHygieneGroup(h, testReviewToken(), g, "archive"), /not a choice/);
  assert.equal(snapshot(h), before);
});

test("refused from the agent's shell: `memory hygiene accept` is the token's, listing is a read", () => {
  assert.equal(verbClass("ad", ["memory", "hygiene", "accept"]).cls, "token");
  assert.equal(verbClass("ad", ["memory", "hygiene", "accept", "expired-0011aabb"]).cls, "token");
  assert.equal(verbClass("ad", ["memory", "--json", "hygiene", "accept"]).cls, "token");
  assert.equal(verbClass("ad", ["memory", "hygiene"]).cls, "read");
  assert.equal(verbClass("ad", ["memory", "hygiene", "--json"]).cls, "read");
});

test("accepting groups: consolidate keeps provenance, changed anchors re-anchor or archive, detached and expired archive", async () => {
  const { h, ids, row } = await seeded();
  const lines = [];
  const answers = { consolidate: "y", "anchors-changed": "r", "anchors-detached": "y", expired: "y" };
  const groups = await hygieneGroups(h, { projectSlug: SLUG });
  let i = 0;
  let after = 0;
  const code = await hygieneMain({
    handle: h, projectSlug: SLUG, accept: true, out: (l) => lines.push(l),
    ask: async () => answers[groups[i++].kind],
    getToken: async () => ({ token: testReviewToken() }),
    afterApply: async () => after++,
  });
  assert.equal(code, 0);
  assert.equal(after, 1, "the rules snapshot is rebuilt once");
  assert.match(lines.at(-1), /4 of 4 groups applied/);
  // Consolidate: the duplicate stays, superseded by the survivor, whose count took its own.
  assert.equal(row(ids.dup).status, "superseded");
  assert.equal(row(ids.dup).superseded_by, ids.keep);
  assert.equal(row(ids.keep).status, "active");
  assert.equal(row(ids.keep).observed_count, 5);
  assert.deepEqual(supersededChain(h, ids.keep).map((r) => r.id), [ids.dup], "the survivor's history names the merged note");
  assert.equal(supersededChain(h, ids.keep)[0].text, "Always run the migrations before starting the backend server locally");
  const ev = h.get("SELECT kind, actor, detail FROM events WHERE learning_id = ? AND kind = 'reviewed'", [ids.dup]);
  assert.deepEqual(JSON.parse(ev.detail), { hygiene: "consolidate", superseded_by: ids.keep });
  // Changed anchors: re-anchored (pending for the next pass), the note stays active.
  assert.equal(row(ids.changed).status, "active");
  assert.deepEqual(h.all("SELECT status FROM learning_anchors WHERE learning_id = ? ORDER BY id", [ids.changed]).map((r) => r.status), ["pending", "valid"]);
  // Detached and expired: archived, still listed.
  assert.equal(row(ids.detached).status, "archived");
  assert.equal(row(ids.expired).status, "archived");
  assert.equal(row(ids.future).status, "active");
  assert.equal(row(ids.other).status, "active", "another project's note is untouched");
  // Nothing left to tidy here.
  assert.deepEqual(await hygieneGroups(h, { projectSlug: SLUG }), []);
});

test("accept by id: only the named group applies; a group that changed since is reported, not applied", async () => {
  const { h, ids, row } = await seeded();
  const groups = await hygieneGroups(h, { projectSlug: SLUG });
  const expired = groups.find((g) => g.kind === "expired");
  const lines = [];
  const code = await hygieneMain({
    handle: h, projectSlug: SLUG, accept: true, ids: [expired.id, "consolidate-deadbeef"], out: (l) => lines.push(l),
    ask: async () => "y", getToken: async () => ({ token: testReviewToken() }),
  });
  assert.equal(code, 0);
  assert.match(lines.join("\n"), /No group consolidate-deadbeef now/);
  assert.equal(row(ids.expired).status, "archived");
  assert.equal(row(ids.dup).status, "active", "the consolidate group was not named");
  assert.equal(row(ids.detached).status, "active");
});

test("review fixes: a stale group changes only what is still active, a ruled note is never offered for archive, a merge cluster's notes wait for it", async () => {
  const { h, ids, row } = await seeded();
  const token = testReviewToken();
  const groups = await hygieneGroups(h, { projectSlug: SLUG });
  const merge = groups.find((g) => g.kind === "consolidate");
  // The duplicate changed since listing: the survivor's count and the events stay as they were.
  h.run("UPDATE learnings SET status = 'archived' WHERE id = ?", [ids.dup]);
  assert.equal(applyHygieneGroup(h, token, merge), 0);
  assert.equal(row(ids.keep).observed_count, 3);
  assert.equal(h.get("SELECT COUNT(*) AS n FROM events WHERE kind = 'reviewed'").n, 0);
  // A merge-cluster note that also expired is left to its merge group.
  const s = await store();
  const a = s.note("Use the staging token only from the vault service", { validUntil: "2020-01-01T00:00:00.000Z" });
  s.note("Use the staging token only from the vault service always");
  assert.deepEqual((await hygieneGroups(s.h, { projectSlug: SLUG })).map((g) => g.kind), ["consolidate"]);
  // Re-anchoring is recorded.
  const changed = groups.find((g) => g.kind === "anchors-changed");
  applyHygieneGroup(h, token, changed, "reanchor");
  assert.equal(JSON.parse(h.get("SELECT detail FROM events WHERE learning_id = ?", [ids.changed]).detail).action, "reanchor");
  assert.ok(a);
});

test("a note with a rule is never offered for archive, and a group listed before the rule was added does not archive it", async () => {
  const { h, ids, row } = await seeded();
  const token = testReviewToken();
  const before = await hygieneGroups(h, { projectSlug: SLUG });
  const rule = (learningId) =>
    h.run(
      "INSERT INTO rules (learning_id, project_id, scope, kind, decision, pattern, reason, approved_at) VALUES (?, ?, 'project', 'command', 'ask', ?, 'from the note', ?)",
      [learningId, PID, `rm -rf build-${learningId}`, new Date().toISOString()]
    );
  rule(ids.detached);
  rule(ids.expired);
  rule(ids.changed);
  const after = await hygieneGroups(h, { projectSlug: SLUG });
  const offered = after.flatMap((g) => g.notes.map((x) => x.id));
  for (const id of [ids.detached, ids.expired, ids.changed]) assert.ok(!offered.includes(id), `ruled note ${id} is not offered`);
  // The groups listed before the rules existed: accepting them archives nothing ruled.
  for (const kind of ["anchors-detached", "expired", "anchors-changed"]) {
    const g = before.find((x) => x.kind === kind);
    assert.ok(g, `a ${kind} group was listed before`);
    applyHygieneGroup(h, token, g, "archive");
  }
  for (const id of [ids.detached, ids.expired, ids.changed]) assert.equal(row(id).status, "active");
});
