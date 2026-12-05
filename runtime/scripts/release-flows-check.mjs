#!/usr/bin/env node
// F1r, the release check for flows (FINAL-PLAN A9; plugin-skills-workflows FD36).
// The flows layer is built on a held branch and must not reach the beta, the RC or
// the launch release. After a release build this reads every artifact it left in
// out/ (the unpacked trees, the npm tarball, every zip) and fails on:
//   - the flows source folder: a path with src/flows/ in it
//   - a flows CLI verb: `command|cmd|verb === "flows"`, `case "flows":`, or a flows-* command
//   - flows' self-protection entries: refs/flows/, flows/runs/, .flows-meta
//   - the <flows> plugin's own artifact paths (F1b): server/flows.mjs, bin/flows-apply and
//     bin/flows-pointer-check, workflows/<preset>-run.js, a plugins/flow/ folder, and its run
//     guard hook (flows.mjs guard|post) in any hooks file
//   - the packs (F1g): a plugins/flow-<name>/ folder and the flows/packs/ source folder
// It covers the launch line only: versions up to LAUNCH_VERSION. Until the launch is
// tagged (LAUNCH_VERSION null) every version is the launch line; set it to the launch
// version right after the launch tag, so the first minor after it may carry flows.
//   node runtime/scripts/release-flows-check.mjs --out <release build out/> [--version <v>]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, inflateRawSync } from "node:zlib";

/** The launch version, once tagged (e.g. "3.4.0"); null before the launch. */
export const LAUNCH_VERSION = null;

const MAX_TEXT = 64 * 1024 * 1024;

const PATH_RULES = [
  [/(?:^|\/)src\/flows(?:\/|$)/, "the flows source folder"],
  [/(?:^|\/)server\/flows\.mjs$/, "the flows server entry"],
  [/(?:^|\/)bin\/flows-(?:apply|pointer-check)$/, "a flows bin command"],
  [/(?:^|\/)workflows\/(?:build|iterate|critique|parallel|fix|project)-run\.js$/, "a flows workflow script"],
  [/(?:^|\/)plugins\/flow(?:\/|$)/, "the flows plugin"],
  [/(?:^|\/)plugins\/flow-[a-z]+(?:\/|$)/, "a flows pack plugin (F1g)"],
  [/(?:^|\/)flows\/packs(?:\/|$)/, "the flows packs' source folder (F1g)"],
];
const TEXT_RULES = [
  [/\b(?:command|cmd|verb)\s*===\s*["'`]flows["'`]/, "a flows CLI verb"],
  [/\bcase\s+["'`]flows["'`]\s*:/, "a flows CLI verb"],
  [/(?<![\w./-])flows-(?:apply|pointer-check|state)\b/, "a flows command"],
  [/(?<![\w-])refs\/flows\/|(?<![\w-])flows\/runs\b|\.flows-meta\b/, "a flows self-protection entry"],
  [/flows\.mjs["']?\s*,\s*["'](?:guard|post)["']|flows\.mjs"?\s+(?:guard|post)\b/, "the flows run guard hook"],
  // F1e/F1j: the memory installer's shared files learn flows' skill marker and ledger kinds.
  [/\.flows-skill\.json\b/, "the flows skill marker"],
  [/["'`](?:agent-file|allow-rule)["'`]/, "a flows ledger kind"],
];

/** → [{where, why}] for one artifact entry (its path, and its text when it has one). */
export function flowsHits(where, text) {
  const name = where.replaceAll("\\", "/");
  const hits = PATH_RULES.filter(([re]) => re.test(name)).map(([, why]) => ({ where, why }));
  if (text) for (const [re, why] of TEXT_RULES) if (re.test(text)) hits.push({ where, why });
  return hits;
}

const parts = (v) => {
  const m = /^(\d+)\.(\d+)\.(\d+)(-.+)?$/.exec(String(v).trim());
  if (!m) throw new Error(`not a version: ${JSON.stringify(v)}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? ""];
};

/** Is `version` in the launch line (at or below the launch version, or no launch yet)? */
export function inLaunchLine(version, launchVersion = LAUNCH_VERSION) {
  if (!launchVersion) return true;
  const a = parts(version);
  const b = parts(launchVersion);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return true; // the launch version itself, or one of its pre-releases
}

// --- readers: gzip'd tar (npm pack) and zip (stored or deflated), no dependency ---

const cstr = (buf, start, len) => {
  const s = buf.subarray(start, start + len);
  const z = s.indexOf(0);
  return (z < 0 ? s : s.subarray(0, z)).toString("utf8");
};

/** → [{name, data}] for the regular files of a .tgz. */
export function readTgz(buffer) {
  const tar = gunzipSync(buffer);
  const out = [];
  let next = null; // a long name from a pax "x" or GNU "L" header, for the next entry
  for (let off = 0; off + 512 <= tar.length; ) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const size = parseInt(cstr(h, 124, 12).trim() || "0", 8);
    const type = String.fromCharCode(h[156] || 48);
    const body = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") {
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString("utf8"));
      if (m) next = m[1];
      continue;
    }
    if (type === "L") {
      next = cstr(body, 0, body.length);
      continue;
    }
    if (type === "g") continue;
    const prefix = cstr(h, 345, 155);
    const name = next ?? (prefix ? `${prefix}/${cstr(h, 0, 100)}` : cstr(h, 0, 100));
    next = null;
    if (type === "0" || type === "7") out.push({ name, data: Buffer.from(body) });
    else out.push({ name, data: null });
  }
  return out;
}

/** → [{name, data}] for the entries of a .zip (no zip64). */
export function readZip(buffer) {
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("not a zip (no end of central directory)");
  const count = buffer.readUInt16LE(end + 10);
  let p = buffer.readUInt32LE(end + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(p) !== 0x02014b50) throw new Error("a broken zip central directory");
    const method = buffer.readUInt16LE(p + 10);
    const csize = buffer.readUInt32LE(p + 20);
    const nlen = buffer.readUInt16LE(p + 28);
    const xlen = buffer.readUInt16LE(p + 30);
    const clen = buffer.readUInt16LE(p + 32);
    const local = buffer.readUInt32LE(p + 42);
    const name = buffer.subarray(p + 46, p + 46 + nlen).toString("utf8");
    p += 46 + nlen + xlen + clen;
    if (csize === 0xffffffff || local === 0xffffffff) throw new Error(`zip64 isn't read here: ${name}`);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + csize);
    const data = name.endsWith("/") ? null : method === 0 ? Buffer.from(raw) : method === 8 ? inflateRawSync(raw) : null;
    if (data === null && !name.endsWith("/")) throw new Error(`zip method ${method} isn't read here: ${name}`);
    out.push({ name, data });
  }
  return out;
}

const textOf = (data) => (data && data.length <= MAX_TEXT && !data.subarray(0, 8192).includes(0) ? data.toString("utf8") : "");

/** Every file under dir as [relative path, absolute path]. */
function walk(dir, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(dir, r));
    else if (e.isFile()) out.push([r, path.join(dir, r)]);
  }
  return out;
}

/** → { ok, version, inScope, scanned, hits } for a release build's out/ folder. */
export function checkRelease({ out, version, launchVersion = LAUNCH_VERSION }) {
  if (!out || !fs.existsSync(out)) throw new Error(`--out ${out ?? "(missing)"}: no release build there`);
  const v = version ?? JSON.parse(fs.readFileSync(path.join(out, "npm", "package.json"), "utf8")).version;
  if (!inLaunchLine(v, launchVersion)) return { ok: true, version: v, inScope: false, scanned: 0, hits: [] };
  const hits = [];
  let scanned = 0;
  for (const [rel, abs] of walk(out)) {
    scanned++;
    const data = fs.readFileSync(abs);
    hits.push(...flowsHits(rel, textOf(data)));
    const inner = rel.endsWith(".tgz") ? readTgz(data) : rel.endsWith(".zip") ? readZip(data) : [];
    for (const e of inner) {
      scanned++;
      hits.push(...flowsHits(`${rel}!${e.name}`, textOf(e.data)));
    }
  }
  return { ok: hits.length === 0, version: v, inScope: true, scanned, hits };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined);
  try {
    const r = checkRelease({ out: arg("--out"), version: arg("--version") });
    if (!r.inScope) console.log(`flows check: ${r.version} is after the launch version ${LAUNCH_VERSION}: out of scope`);
    else if (r.ok) console.log(`flows check: ${r.version}: nothing of flows in ${r.scanned} files`);
    else {
      for (const h of r.hits) console.error(`::error::flows in a launch-line release (${r.version}): ${h.why} in ${h.where}`);
      process.exit(1);
    }
  } catch (e) {
    console.error(`::error::flows check: ${e.message}`);
    process.exit(1);
  }
}
