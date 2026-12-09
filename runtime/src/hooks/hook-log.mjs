// The hook log (plan L2): one line for each thing a hook couldn't do, so
// `ad doctor` can show what went wrong where the host shows nothing (not
// every host surfaces systemMessage, and a failed hook is quiet everywhere).
//
//   adRoot()/hooks/hook.log   "<ISO time> <event> <message>"
//
// Never the prompt, the command or a file's contents: events and reasons only.
// Kept under 256 KB by dropping the older half. Best-effort: never throws.

import fs from "node:fs";
import path from "node:path";
import { adRoot } from "../ad-root.mjs";
import { appendFileNoFollow, lstatOrNull, writeFileNoFollow } from "../stamp.mjs";

const MAX_BYTES = 256 * 1024;

export const hookLogPath = (root = adRoot()) => path.join(root, "hooks", "hook.log");

/** Append one line. */
export function hookLog(event, message, { root = adRoot(), now = new Date() } = {}) {
  try {
    const file = hookLogPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // (A link at the log's path is never written through; the log is skipped.)
    const st = lstatOrNull(file);
    if (st && !st.isFile()) return;
    if (st && st.size > MAX_BYTES) {
      const text = fs.readFileSync(file, "utf8");
      const half = text.slice(Math.floor(text.length / 2));
      writeFileNoFollow(file, half.slice(half.indexOf("\n") + 1));
    }
    const clean = String(message ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
    appendFileNoFollow(file, `${now.toISOString()} ${String(event || "hook").slice(0, 40)} ${clean}\n`);
  } catch {
    // The log is a convenience: a hook never fails because of it.
  }
}

/** The last n lines (oldest first). */
export function hookLogTail(n = 5, { root = adRoot() } = {}) {
  try {
    return fs.readFileSync(hookLogPath(root), "utf8").split("\n").filter(Boolean).slice(-n);
  } catch {
    return [];
  }
}

// The tool.before lines that mean the rules check didn't decide a call: it crashed, couldn't
// read the call, or ran into its time limit. The check fails open, so each of these let a
// call run unchecked. The kind comes first in each line: hookLog cuts a line at 300
// characters, and an error naming a long module path would push anything after it out.
const CHECK_FAILED = /^(failed:|tool\.before failed\b|couldn't check a call|couldn't read a call|timed out)/;

/** How many times the rules check failed in the last `windowMs` (default 24 h). */
export function recentCheckFailures({ root = adRoot(), now = Date.now(), windowMs = 24 * 3_600_000 } = {}) {
  let text;
  try {
    text = fs.readFileSync(hookLogPath(root), "utf8");
  } catch {
    return 0;
  }
  let n = 0;
  for (const line of text.split("\n")) {
    const m = /^(\S+) tool\.before (.*)$/.exec(line);
    if (!m || !CHECK_FAILED.test(m[2])) continue;
    const at = Date.parse(m[1]);
    if (Number.isFinite(at) && at <= now && now - at <= windowMs) n++;
  }
  return n;
}

/**
 * How many times the memory package failed to load or run in a hook in the last `windowMs`
 * (default 24 h), and the last reason. The dispatcher logs "<event> failed in the memory
 * package: <why>" and carries on without the package's steps (prompt recall, session brief,
 * capture), so `ad doctor` is where it shows.
 */
export function recentPackageFailures({ root = adRoot(), now = Date.now(), windowMs = 24 * 3_600_000 } = {}) {
  let text;
  try {
    text = fs.readFileSync(hookLogPath(root), "utf8");
  } catch {
    return { count: 0, last: null };
  }
  let count = 0;
  let last = null;
  for (const line of text.split("\n")) {
    const m = /^(\S+) \S+ \S+ failed in the memory package[^:]*: (.*)$/.exec(line);
    if (!m) continue;
    const at = Date.parse(m[1]);
    if (Number.isFinite(at) && at <= now && now - at <= windowMs) {
      count++;
      last = m[2];
    }
  }
  return { count, last };
}

/**
 * Whether to tell the user now: true at most once in `everyMs` (default 24 h), recorded in a
 * marker file next to the hook log, written without following a link. Best-effort: a marker
 * that can't be written (or is a link) means no notice.
 */
export function noticeDue(name, { root = adRoot(), now = Date.now(), everyMs = 24 * 3_600_000 } = {}) {
  try {
    const marker = path.join(root, "hooks", `${name}.notice`);
    // (lstat: a link planted at the marker is refused, never followed or written through.)
    const st = lstatOrNull(marker);
    if (st && !st.isFile()) return false;
    if (st && now - st.mtimeMs < everyMs && st.mtimeMs <= now) return false;
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    return writeFileNoFollow(marker, new Date(now).toISOString() + "\n");
  } catch {
    return false;
  }
}
