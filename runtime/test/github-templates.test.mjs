// A8: the beta's GitHub forms. No YAML parser in deps, so this checks the shape by line:
// required top-level keys, unique field ids, and that the weekly-numbers form matches what
// `report --share-link` sends (its category and the `body` field the link prefills).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SHARE_CATEGORY, shareTemplate } from "agent-daemon-memory/src/memory/weekly.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFileSync(path.join(REPO, rel), "utf8");
const topKeys = (src) => src.split(/\r?\n/).filter((l) => /^[a-z_]+:/.test(l)).map((l) => l.split(":")[0]);
const ids = (src) => [...src.matchAll(/^\s+id:\s*(\S+)\s*$/gm)].map((m) => m[1]);

function checkForm(src, required) {
  const keys = topKeys(src);
  for (const k of required) assert.ok(keys.includes(k), `missing top-level ${k}`);
  assert.ok(!/\t/.test(src), "tabs are not valid YAML indentation");
  const list = ids(src);
  assert.ok(list.length > 0, "no fields");
  assert.equal(new Set(list).size, list.length, `duplicate ids: ${list}`);
  return list;
}

test("beta feedback issue form has its keys and fields", () => {
  const list = checkForm(read(".github/ISSUE_TEMPLATE/beta-feedback.yml"), ["name", "description", "body"]);
  for (const id of ["tried", "happened", "expected", "host", "version", "os", "doctor"]) assert.ok(list.includes(id), id);
});

test("weekly-numbers discussion form matches the share link", () => {
  const src = read(`.github/DISCUSSION_TEMPLATE/${SHARE_CATEGORY}.yml`);
  const list = checkForm(src, ["body"]);
  // The link's `body` query param fills the field with id `body`.
  for (const id of ["body", "hosts", "os", "notes"]) assert.ok(list.includes(id), id);
  // The placeholder shows the same lines the link fills in.
  for (const line of shareTemplate().split("\n").filter((l) => l.startsWith("- "))) {
    assert.ok(src.includes(line.replace(/\{\w+\}/, "0")), line);
  }
  assert.ok(!/email|name:\s|handle|username/i.test(src.replace(/^labels:.*$/m, "")), "asks for no personal data");
});
