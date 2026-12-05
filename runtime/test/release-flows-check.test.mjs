// F1r, the release check for flows (FINAL-PLAN A9; plugin-skills-workflows FD36):
// a launch-line release (beta, RC, launch) whose artifacts hold anything of flows
// fails; a clean build passes; a minor after the launch version is out of scope.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync, gzipSync } from "node:zlib";
import { checkRelease, flowsHits, inLaunchLine, LAUNCH_VERSION, readTgz, readZip } from "../scripts/release-flows-check.mjs";
import { build as buildHosts } from "../scripts/build-host-packages.mjs";

const WORKFLOWS = new URL("../../.github/workflows/", import.meta.url);

// A small tar.gz writer for fixtures, as npm pack writes them: ustar, and a pax
// "x" header before an entry whose name is too long for one.
function tgzOf(files) {
  const header = (name, size, type) => {
    const h = Buffer.alloc(512);
    h.write(name.slice(0, 100), 0);
    h.write("0000644\0", 100);
    h.write("0000000\0", 108);
    h.write("0000000\0", 116);
    h.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
    h.write("00000000000\0", 136);
    h.write(type, 156);
    h.write("ustar\0", 257);
    h.write("00", 263);
    h.fill(32, 148, 156);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    return h;
  };
  const pad = (b) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
  const blocks = [];
  for (const { name, data } of files) {
    const body = Buffer.from(data);
    if (Buffer.byteLength(name) > 100) {
      const rec = ` path=${name}\n`;
      let len = rec.length + 2;
      while (`${len}${rec}`.length !== len) len++;
      const pax = Buffer.from(`${len}${rec}`);
      blocks.push(header("PaxHeader", pax.length, "x"), pad(pax));
    }
    blocks.push(header(name.slice(0, 100), body.length, "0"), pad(body));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

// A small zip writer for fixtures: entry 0 stored, the rest deflated.
function zipOf(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  files.forEach(({ name, data }, i) => {
    const raw = Buffer.from(data);
    const method = i === 0 ? 0 : 8;
    const body = method ? deflateRawSync(raw) : raw;
    const n = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc32(raw), 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc32(raw), 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(n.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, n, body);
    central.push(ch, n);
    offset += lh.length + n.length + body.length;
  });
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const CLEAN_SERVER = "export const tools = ['memory_search'];\n// workflows and OAuth flows are words, not the flows layer\n";

// A release build's out/ folder, as release-memory-build.mjs leaves it.
function fixture(extra = {}) {
  const out = mkdtempSync(join(tmpdir(), "ad-flowscheck-"));
  const put = (rel, text) => {
    mkdirSync(dirname(join(out, rel)), { recursive: true });
    writeFileSync(join(out, rel), text);
  };
  put("npm/package.json", JSON.stringify({ name: "agent-daemon-memory", version: extra.version ?? "3.2.1" }));
  put("npm/dist/src/mcp/memory-server.mjs", CLEAN_SERVER);
  put("hosts/claude-code/plugins/agent-daemon-memory/server/server.mjs", CLEAN_SERVER);
  put("listing/README.md", "# agent-daemon memory\n");
  const tgz = [
    { name: "package/package.json", data: "{}" },
    { name: "package/dist/src/mcp/memory-server.mjs", data: CLEAN_SERVER },
    ...(extra.tgz ?? []),
  ];
  put("dist/agent-daemon-memory-3.2.1.tgz", tgzOf(tgz));
  put("dist/agent-daemon-memory-cursor-3.2.1.zip", zipOf([{ name: "agent-daemon-memory/README.md", data: "hi" }, { name: "agent-daemon-memory/server.mjs", data: CLEAN_SERVER }, ...(extra.zip ?? [])]));
  for (const [rel, text] of Object.entries(extra.files ?? {})) put(rel, text);
  return out;
}

const run = (out, opts = {}) => checkRelease({ out, ...opts });

test("a clean build passes", () => {
  const out = fixture();
  try {
    const r = run(out);
    assert.equal(r.ok, true, JSON.stringify(r.hits));
    assert.equal(r.version, "3.2.1");
    assert.ok(r.scanned > 6, `scanned ${r.scanned}`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("runtime/src/flows/ in a tree, in the npm tarball, or in a zip fails", () => {
  for (const extra of [
    { files: { "npm/dist/src/flows/run.mjs": "export {}\n" } },
    { tgz: [{ name: "package/dist/src/flows/state.mjs", data: "export {}\n" }] },
    { zip: [{ name: "agent-daemon-memory/src/flows/apply.mjs", data: "export {}\n" }] },
  ]) {
    const out = fixture(extra);
    try {
      const r = run(out);
      assert.equal(r.ok, false, JSON.stringify(extra));
      assert.ok(r.hits.some((h) => h.why === "the flows source folder"), JSON.stringify(r.hits));
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }
});

test("a flows CLI verb or flows' self-protection entries fail, inside a bundled file too", () => {
  const cases = [
    ['if (command === "flows") return runFlows(rest);', "a flows CLI verb"],
    ["switch (verb) { case 'flows': return 1; }", "a flows CLI verb"],
    ['"bin": { "flows-apply": "bin/flows-apply.mjs" }', "a flows command"],
    ["const PROTECTED = [join(adRoot, 'flows/runs/'), 'refs/flows/'];", "a flows self-protection entry"],
    ['const META = ".flows-meta/";', "a flows self-protection entry"],
  ];
  for (const [text, why] of cases) {
    for (const extra of [
      { zip: [{ name: "agent-daemon-memory/server/server.mjs", data: `${CLEAN_SERVER}${text}\n` }] },
      { files: { "hosts/claude-code/plugins/agent-daemon-memory/server/server.mjs": `${CLEAN_SERVER}${text}\n` } },
    ]) {
      const out = fixture(extra);
      try {
        const r = run(out);
        assert.equal(r.ok, false, text);
        assert.ok(r.hits.some((h) => h.why === why && /server\.mjs/.test(h.where)), `${text} → ${JSON.stringify(r.hits)}`);
      } finally {
        rmSync(out, { recursive: true, force: true });
      }
    }
  }
});

test("F1b's plugin paths and its guard hook fail a launch-line build", () => {
  const cases = [
    [{ files: { "hosts/flows/plugins/flow/server/flows.mjs": "export {}\n" } }, "the flows server entry"],
    [{ files: { "hosts/x/bin/flows-pointer-check": "#!/bin/sh\n" } }, "a flows bin command"],
    [{ zip: [{ name: "x/workflows/iterate-run.js", data: "x" }] }, "a flows workflow script"],
    [{ tgz: [{ name: "package/plugins/flow/README.md", data: "hi" }] }, "the flows plugin"],
    [{ files: { "hosts/claude-code/plugins/agent-daemon-memory/hooks/hooks.json": JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/server/flows.mjs", "guard"] }] }] } }) } }, "the flows run guard hook"],
  ];
  for (const [extra, why] of cases) {
    const out = fixture(extra);
    try {
      const r = run(out);
      assert.equal(r.ok, false, why);
      assert.ok(r.hits.some((h) => h.why === why), `${why}: ${JSON.stringify(r.hits)}`);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }
});

test("F1g: a pack plugin or the packs' source folder in any artifact fails a launch-line build", () => {
  const cases = [
    [{ files: { "hosts/flows-packs/plugins/flow-security/skills/server-ops-safety/SKILL.md": "---\nname: x\n---\n" } }, "a flows pack plugin (F1g)"],
    [{ zip: [{ name: "x/plugins/flow-engineering/NOTICE", data: "x" }] }, "a flows pack plugin (F1g)"],
    [{ tgz: [{ name: "package/flows/packs/release/pack.json", data: "{}" }] }, "the flows packs' source folder (F1g)"],
  ];
  for (const [extra, why] of cases) {
    const out = fixture(extra);
    try {
      for (const version of ["3.2.1", "3.3.0-beta.1", "3.4.0-rc.1"]) {
        const r = run(out, { version });
        assert.equal(r.ok, false, `${version}: ${why}`);
        assert.ok(r.hits.some((h) => h.why === why), `${why}: ${JSON.stringify(r.hits)}`);
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }
});

// The memory build is branch-aware (option b, 28 Nov 2026): on main it carries nothing of flows
// and passes; on the held flows/preview branch (where runtime/src/flows/ exists) F1s's
// self-protection entries ship in memory's tool.before on purpose (03 §1: live for every memory
// user from the minor that carries flows), so a launch-line memory build from that branch must
// FAIL: that failure is what stops a memory release from the preview branch. After the launch
// tag (LAUNCH_VERSION set), the same build at a later minor is out of scope and passes.
const FLOWS_BRANCH = existsSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "flows"));

test("a real `--target flows` build fails the check; the memory targets' build passes it on main and fails it on the preview branch", () => {
  const out = mkdtempSync(join(tmpdir(), "flows-build-f1r-"));
  try {
    buildHosts({ out: join(out, "hosts"), targets: ["flows"] });
    const r = run(out, { version: "3.2.1" });
    assert.equal(r.ok, false);
    for (const why of ["the flows server entry", "a flows bin command", "a flows workflow script", "the flows plugin", "the flows run guard hook", "the flows source folder"]) assert.ok(r.hits.some((h) => h.why === why), why);
    rmSync(join(out, "hosts"), { recursive: true, force: true });
    buildHosts({ out: join(out, "hosts") });
    const mem = run(out, { version: "3.2.1" });
    if (FLOWS_BRANCH) {
      assert.equal(mem.ok, false, "a launch-line memory build from the preview branch must fail F1r");
      assert.ok(mem.hits.every((h) => /(?:^|\/)src\/(?:hooks|memory-install|flows)\//.test(h.where.replaceAll("\\", "/"))), `only flows code in shared modules: ${JSON.stringify(mem.hits.slice(0, 5))}`);
      assert.equal(run(out, { version: "3.3.0", launchVersion: "3.2.9" }).ok, true, "a minor after the launch is out of scope");
    } else assert.equal(mem.ok, true, JSON.stringify(mem.hits.slice(0, 5)));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("a minor after the launch version is out of scope; up to the launch version is checked", () => {
  assert.equal(inLaunchLine("3.2.1", null), true, "before the launch tag every version is the launch line");
  assert.equal(inLaunchLine("3.4.0", "3.4.0"), true);
  assert.equal(inLaunchLine("3.4.0-rc.1", "3.4.0"), true);
  assert.equal(inLaunchLine("3.5.0", "3.4.0"), false);
  assert.equal(inLaunchLine("4.0.0", "3.4.0"), false);
  const out = fixture({ version: "3.5.0", files: { "npm/dist/src/flows/run.mjs": "export {}\n" } });
  try {
    assert.equal(run(out, { launchVersion: "3.4.0" }).ok, true, "post-launch minor with flows passes");
    assert.equal(run(out, { launchVersion: "3.5.0" }).ok, false, "the launch version itself is checked");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
  assert.equal(LAUNCH_VERSION, null, "set LAUNCH_VERSION only once the launch is tagged");
});

test("the readers: tar (with a pax long name) and zip, stored and deflated", () => {
  const long = `package/${"d/".repeat(70)}src/flows/x.mjs`;
  const tar = readTgz(tgzOf([{ name: long, data: "a" }, { name: "package/b.txt", data: "bee" }]));
  assert.deepEqual(tar.map((e) => e.name).sort(), [long, "package/b.txt"].sort());
  assert.equal(tar.find((e) => e.name === "package/b.txt").data.toString(), "bee");
  const zip = readZip(zipOf([{ name: "a.txt", data: "stored" }, { name: "b.txt", data: "deflated ".repeat(50) }]));
  assert.deepEqual(zip.map((e) => [e.name, e.data.toString().slice(0, 9)]), [["a.txt", "stored"], ["b.txt", "deflated "]]);
  assert.deepEqual(flowsHits("x/src/flows", ""), [{ where: "x/src/flows", why: "the flows source folder" }]);
  assert.deepEqual(flowsHits("x/workflows/a.md", "OAuth flows; ad workflows"), []);
  // F1e/F1j text in the memory installer's shared files.
  assert.deepEqual(flowsHits("npm/dist/src/memory-install/codex-skills.mjs", 'const M = ".flows-skill.json";'), [{ where: "npm/dist/src/memory-install/codex-skills.mjs", why: "the flows skill marker" }]);
  assert.deepEqual(flowsHits("npm/dist/src/memory-install/ledger2.mjs", 'if (item.kind === "allow-rule") {}'), [{ where: "npm/dist/src/memory-install/ledger2.mjs", why: "a flows ledger kind" }]);
  assert.deepEqual(flowsHits("npm/dist/src/memory-install/ledger2.mjs", "an agent file; allow rules"), []);
});

test("release-memory.yml runs the check on the built artifacts, before they are uploaded", () => {
  const y = readFileSync(new URL("release-memory.yml", WORKFLOWS), "utf8");
  const build = y.indexOf("node runtime/scripts/release-memory-build.mjs");
  const check = y.indexOf("node runtime/scripts/release-flows-check.mjs --out \"$RUNNER_TEMP/out\"");
  const upload = y.indexOf("uses: actions/upload-artifact");
  assert.ok(build > 0 && check > build && upload > check, "build → flows check → upload");
});
