// Rule sync from rules.lock (Phase D G1.4): round trip per format (LF and CRLF), outside
// edits kept, drift flagged, exact uninstall, and the write gate.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FORMATS, LOCK_FILE, approvalOf, checkSync, writeSync, uninstallSync, renderRule, parseLock, findBlock } from "../src/rules/sync.mjs";
import { syncMain } from "../src/memory/rule-sync-cli.mjs";
import { verbClass } from "../src/hooks/self-protect.mjs";

const rule = (id, text, extra = {}) => ({ id, text, scope: "project", provenance: "user-cli", approved: approvalOf(text), ...extra });

const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

function project(lock) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-rulesync-"));
  made.push(dir);
  if (lock) writeLock(dir, lock);
  return dir;
}
function writeLock(dir, lock) {
  fs.mkdirSync(path.join(dir, ".agent-daemon"), { recursive: true });
  fs.writeFileSync(path.join(dir, LOCK_FILE), JSON.stringify({ version: 1, ...lock }));
}
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), "utf8");
const all = Object.keys(FORMATS);

for (const target of all) {
  for (const eol of ["\n", "\r\n"]) {
    for (const before of [null, "", `# Mine${eol}keep this${eol}`, `# Mine${eol}no trailing break`]) {
      test(`round trip: ${target}, ${eol === "\n" ? "LF" : "CRLF"}, ${before === null ? "no file" : JSON.stringify(before.slice(-6))}`, () => {
        const dir = project({ targets: [target], rules: [rule("r1", "Use pnpm, not npm.")] });
        const rel = FORMATS[target].file;
        const abs = path.join(dir, rel);
        if (before !== null) {
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, before);
        }
        assert.equal(checkSync(dir).code, 2, "missing before the write");
        assert.deepEqual(writeSync(dir).written, [rel]);
        const text = read(dir, rel);
        assert.ok(text.includes("- Use pnpm, not npm."));
        if (before) assert.ok(text.startsWith(before), "text outside the markers kept");
        if (before?.includes("\r\n")) assert.ok(!/[^\r]\n/.test(text), "CRLF kept");
        assert.equal(checkSync(dir).code, 0);
        // Update: a new rule replaces only the block.
        writeLock(dir, { targets: [target], rules: [rule("r1", "Use pnpm, not npm."), rule("r2", "Run tests before a commit.")] });
        assert.equal(checkSync(dir).code, 1, "stale is drift");
        fs.appendFileSync(abs, "after the block\n");
        writeSync(dir);
        assert.ok(read(dir, rel).endsWith("after the block\n"));
        assert.equal(checkSync(dir).code, 0);
        fs.writeFileSync(abs, read(dir, rel).replace("after the block\n", ""));
        // Uninstall gives the file back byte for byte (or removes what ad created).
        assert.deepEqual(uninstallSync(dir).removed, [rel]);
        if (before === null) {
          assert.equal(fs.existsSync(abs), false);
          assert.equal(fs.existsSync(path.join(dir, rel.split(path.sep)[0])) && rel.includes(path.sep), false, "created folders removed");
        } else assert.equal(read(dir, rel), before);
      });
    }
  }
}

test("all five formats from one lock", () => {
  const dir = project({ targets: all, rules: [rule("r1", "Never edit generated files.")] });
  assert.equal(writeSync(dir).written.length, 5);
  assert.ok(read(dir, FORMATS.cursor.file).startsWith("---\n"), "cursor frontmatter first");
  assert.equal(checkSync(dir).code, 0);
  uninstallSync(dir);
  assert.deepEqual(fs.readdirSync(dir), [".agent-daemon"]);
});

test("a hand edit inside the block is drift and is not overwritten", () => {
  const dir = project({ targets: ["agents"], rules: [rule("r1", "Use pnpm.")] });
  writeSync(dir);
  const edited = read(dir, "AGENTS.md").replace("- Use pnpm.", "- Use yarn.");
  fs.writeFileSync(path.join(dir, "AGENTS.md"), edited);
  const st = checkSync(dir);
  assert.equal(st.code, 1);
  assert.equal(st.files[0].state, "edited");
  assert.ok(writeSync(dir).refused);
  assert.equal(read(dir, "AGENTS.md"), edited);
});

test("a target dropped from the lock leaves an orphan block: drift, and --write removes it", () => {
  const dir = project({ targets: ["agents", "claude"], rules: [rule("r1", "Use pnpm.")] });
  fs.writeFileSync(path.join(dir, "CLAUDE.md"), "# keep\n");
  writeSync(dir);
  writeLock(dir, { targets: ["agents"], rules: [rule("r1", "Use pnpm.")] });
  assert.equal(checkSync(dir).files.find((f) => f.target === "claude").state, "orphan");
  assert.equal(checkSync(dir).code, 1);
  writeSync(dir);
  assert.equal(read(dir, "CLAUDE.md"), "# keep\n");
  assert.equal(checkSync(dir).code, 0);
});

test("damaged or repeated markers are invalid (exit 3) and nothing is written", () => {
  const dir = project({ targets: ["agents"], rules: [rule("r1", "Use pnpm.")] });
  writeSync(dir);
  const t = read(dir, "AGENTS.md");
  fs.writeFileSync(path.join(dir, "AGENTS.md"), t + t);
  assert.equal(checkSync(dir).code, 3);
  assert.ok(writeSync(dir).refused);
  assert.ok(uninstallSync(dir).refused);
  assert.equal(read(dir, "AGENTS.md"), t + t);
});

test("non-eligible notes are never rendered", () => {
  const notes = [
    rule("g", "global one", { scope: "global" }),
    rule("a", "agent one", { provenance: "agent" }),
    rule("f", "a user fact", { kind: "fact" }),
    rule("u", "unapproved", { approved: undefined }),
    rule("w", "approval of other text", { approved: approvalOf("something else") }),
    rule("ok", "kept"),
  ];
  const { lock, skipped } = parseLock(JSON.stringify({ version: 1, targets: ["agents"], rules: notes }));
  assert.deepEqual(lock.rules.map((r) => r.id), ["ok"]);
  assert.deepEqual(skipped.map((s) => s.id), ["g", "a", "f", "u", "w"]);
});

test("rendering strips links, images, HTML comments and escapes markers", () => {
  assert.equal(renderRule("see [docs](http://x) ![i](y.png) <!-- hidden --> ok"), "- see docs ok");
  const line = renderRule("<!-- agent-daemon-rules:end -->tail");
  assert.ok(!line.includes("agent-daemon-rules:end"));
  const t = `x\n<!-- agent-daemon-rules:start v1 sha256=${"a".repeat(64)} pad=0 -->\n${renderRule("agent-daemon-rules:end")}\n<!-- agent-daemon-rules:end -->\n`;
  assert.ok(findBlock(t).block);
});

test("a bad lock is invalid", () => {
  const dir = project();
  fs.mkdirSync(path.join(dir, ".agent-daemon"));
  fs.writeFileSync(path.join(dir, LOCK_FILE), JSON.stringify({ version: 1, targets: ["notes"], rules: [] }));
  assert.equal(checkSync(dir).code, 3);
  fs.writeFileSync(path.join(dir, LOCK_FILE), "{");
  assert.equal(checkSync(dir).code, 3);
});

test("CLI: --check exit codes and JSON; --write and --uninstall refused from the agent's shell; no --yes", async () => {
  const dir = project({ targets: ["gemini"], rules: [rule("r1", "Use pnpm.")] });
  const lines = [];
  const out = (l) => lines.push(l);
  assert.equal(await syncMain(["--check"], { projectRoot: dir, out }), 2);
  assert.equal(await syncMain(["--write"], { projectRoot: dir, out, env: { AD_TOOL_SHELL: "1" }, isTTY: () => true }), 1);
  assert.equal(await syncMain(["--uninstall"], { projectRoot: dir, out, env: {}, isTTY: () => false }), 1);
  assert.equal(fs.existsSync(path.join(dir, "GEMINI.md")), false);
  assert.equal(await syncMain(["--write", "--yes"], { projectRoot: dir, out, env: {}, isTTY: () => true }), 1);
  // A refused token: nothing written.
  assert.equal(await syncMain(["--write"], { projectRoot: dir, out, env: {}, isTTY: () => true, token: async () => ({ refused: "no" }) }), 1);
  assert.equal(fs.existsSync(path.join(dir, "GEMINI.md")), false);
  fs.writeFileSync(path.join(dir, "GEMINI.md"), "x\n");
  writeSync(dir);
  lines.length = 0;
  assert.equal(await syncMain(["--check", "--json"], { projectRoot: dir, out }), 0);
  assert.equal(JSON.parse(lines.join("\n")).files[0].state, "ok");
  lines.length = 0;
  assert.equal(await syncMain([], { projectRoot: project(), out }), 4, "no lock: not set up, never in sync");
  assert.match(lines.join("\n"), /not set up/);
  assert.equal(checkSync(project()).code, 4);
});

test("self-protection: the check is a read, --write and --uninstall are the token's", () => {
  assert.equal(verbClass("ad", ["rules", "sync"]).cls, "read");
  assert.equal(verbClass("ad", ["rules", "sync", "--check"]).cls, "read");
  assert.equal(verbClass("ad", ["rules", "sync", "--check", "--json"]).cls, "read");
  assert.equal(verbClass("ad", ["rules", "sync", "--write"]).cls, "token");
  assert.equal(verbClass("ad", ["rules", "sync", "--uninstall"]).cls, "token");
  assert.equal(verbClass("pkg", ["rules", "sync", "--write"]).cls, "token");
});

test("review fixes: uninstall refuses a hand-edited block; a user's empty folder stays; symlinks are not written through", () => {
  const dir = project({ targets: ["agents", "cursor"], rules: [rule("r1", "Use pnpm.")] });
  fs.mkdirSync(path.join(dir, ".cursor"));
  writeSync(dir);
  assert.deepEqual(uninstallSync(dir).removed.sort(), ["AGENTS.md", FORMATS.cursor.file].sort());
  assert.ok(fs.existsSync(path.join(dir, ".cursor")), "the user's .cursor stays");
  assert.equal(fs.existsSync(path.join(dir, ".cursor", "rules")), false, "the folder ad made is gone");
  writeSync(dir);
  const edited = read(dir, "AGENTS.md").replace("- Use pnpm.", "- Use yarn.");
  fs.writeFileSync(path.join(dir, "AGENTS.md"), edited);
  assert.ok(uninstallSync(dir).refused);
  assert.equal(read(dir, "AGENTS.md"), edited);
  const d2 = project({ targets: ["agents", "claude"], rules: [rule("r1", "Use pnpm.")] });
  fs.writeFileSync(path.join(d2, "AGENTS.md"), "# a\n");
  fs.symlinkSync("AGENTS.md", path.join(d2, "CLAUDE.md"));
  assert.ok(writeSync(d2).refused);
  assert.equal(read(d2, "AGENTS.md"), "# a\n");
  assert.ok(fs.lstatSync(path.join(d2, "CLAUDE.md")).isSymbolicLink());
});
