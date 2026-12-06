// F7, cross-vendor review (plugin-skills-workflows 05 §6, O10 = yes on 6 Dec 2026, FD23): the
// `critique` preset may ask the OTHER vendor's CLI, already installed and signed in on the user's
// machine, for a second opinion, read-only, through the host's shell:
//   from a Claude Code run: codex exec --sandbox read-only (prompt on stdin, an empty folder as cwd)
//   from a Codex run:       claude -p with every tool denied (Read, Edit, Write, Bash …)
//
//   flows second-opinion                 show the setting (off by default)
//   flows second-opinion on|off          the user's, from their own terminal (the write verbs' gate)
//   flows second-opinion run --from <claude|codex> --diff <file> [--lens <file>]
//
// `run` is what the preset calls. It sends only the run's diff and the lens text, with secrets
// masked (redactSecrets), within a size and a time budget, and prints the other CLI's findings
// labelled as that vendor's, for critique's validators: they are merged into the report, never
// applied. Off, missing, not signed in, failed, timed out or over budget: it says so and exits 0,
// so critique continues without it.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { redactSecrets } from "../security/secret-patterns.mjs";
import { resolveCommand, spawnResolved } from "../safe-spawn.mjs";

/** The diff and lens budgets (bytes), the time budget (ms), and the most output kept (bytes). */
export const SECOND_OPINION_LIMITS = Object.freeze({ diffBytes: 200 * 1024, lensBytes: 8 * 1024, timeoutMs: 180e3, outBytes: 64 * 1024 });

/** Which CLI a run on each host asks: the other vendor's. */
export const OTHER = Object.freeze({
  claude: { name: "codex", label: "Codex", overrideVar: "AD_CODEX_BIN" },
  codex: { name: "claude", label: "Claude Code", overrideVar: "AD_CLAUDE_BIN" },
});

/** The argv for the other CLI: read-only, no write tools, prompt on stdin. */
export function secondArgs(cli) {
  if (cli === "codex") return ["exec", "--sandbox", "read-only", "--skip-git-repo-check", "--color", "never", "-"];
  // No tools at all: the diff is in the prompt, so nothing needs reading from disk.
  return ["-p", "--output-format", "text", "--disallowedTools", "Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch,Read,Grep,Glob,Task"];
}

export function secondPrompt(lens, diff) {
  return [
    "You are giving a second-opinion code review. Read only: change nothing, run nothing.",
    "Review the diff below through the lens given. For each finding give: severity (critical, high, medium, low), file:line, the defect, and a failure scenario. If you find nothing, say \"no findings\".",
    "",
    "## Lens",
    lens || "correctness, security and tests",
    "",
    "## Diff",
    diff,
  ].join("\n");
}

const CONTROL = /[\u{0}-\u{8}\u{b}-\u{1f}\u{7f}-\u{9f}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{feff}]/gu;
const NOT_SIGNED_IN = /not (logged|signed) in|log ?in|sign ?in|unauthori[sz]ed|authenticat|api key|\b401\b/i;

/**
 * Run the other CLI once. → { status: "ok", text } | { status: "missing"|"signin"|"failed"|"timeout" , detail? }
 * @param {{cli: string, overrideVar: string, prompt: string, env: object, timeoutMs: number, outBytes: number}} o
 */
export function askOther({ cli, overrideVar, prompt, env, timeoutMs, outBytes }) {
  const r = resolveCommand(cli, { env, overrideVar });
  if (!r.cmd) return Promise.resolve({ status: "missing" });
  // An empty private folder as cwd: the other CLI sees the prompt, not the repo or the user's files.
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ad-second-"));
  const clean = () => fs.rmSync(cwd, { recursive: true, force: true });
  return new Promise((resolve) => {
    let child;
    try {
      // Its own process group on POSIX, so a timeout kills a shim's children too.
      child = spawnResolved(r, secondArgs(cli), { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
    } catch (e) {
      clean();
      resolve({ status: e?.code === "ENOENT" ? "missing" : "failed", detail: e?.message });
      return;
    }
    let out = "";
    let err = "";
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clean();
      resolve(v);
    };
    const timer = setTimeout(() => {
      try {
        if (process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {}
      }
      finish({ status: "timeout" });
    }, timeoutMs);
    child.stdout.on("data", (b) => {
      if (out.length < outBytes) out += b.toString("utf8");
    });
    child.stderr.on("data", (b) => {
      if (err.length < 4096) err += b.toString("utf8");
    });
    child.on("error", (e) => finish({ status: e?.code === "ENOENT" ? "missing" : "failed", detail: e?.message }));
    child.on("close", (code) => {
      if (code === 0 && out.trim()) return finish({ status: "ok", text: out.slice(0, outBytes) });
      if (NOT_SIGNED_IN.test(err) || NOT_SIGNED_IN.test(out)) return finish({ status: "signin" });
      finish({ status: "failed", detail: `exit ${code}${err.trim() ? `: ${err.trim().split("\n")[0].slice(0, 200)}` : ""}` });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
  });
}

function readCapped(file, max) {
  let st;
  try {
    // lstat: a symlink is refused, so the path can't point the other CLI at another file.
    st = fs.lstatSync(file);
  } catch {
    return { error: "can't be read" };
  }
  if (!st.isFile()) return { error: "isn't a file" };
  if (st.size > max) return { error: `is ${st.size} bytes, over the ${max}-byte budget` };
  return { text: fs.readFileSync(file, "utf8") };
}

function parseRun(words) {
  const o = {};
  for (let i = 0; i < words.length; i += 2) {
    const k = words[i];
    const v = words[i + 1];
    if (!["--from", "--diff", "--lens"].includes(k) || v === undefined) return { error: "flows second-opinion run --from <claude|codex> --diff <file> [--lens <file>]" };
    o[k.slice(2)] = v;
  }
  if (!o.from || !o.diff) return { error: "flows second-opinion run --from <claude|codex> --diff <file> [--lens <file>]" };
  return o;
}

/** The flows config (<ad root>/flows/config.json, cli.mjs's format) as an object; {} when absent or unreadable. */
export function readFlowsConfig(root) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(root, "flows", "config.json"), "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

const SKIP = (out, why) => {
  out(`second opinion: skipped, ${why}. critique continues without it.`);
  return 0;
};

/** `flows second-opinion run`: never fails critique; prints the labelled findings or why there are none. */
export async function runSecondOpinion(words, { out, env, config, limits = SECOND_OPINION_LIMITS, ask = askOther }) {
  const a = parseRun(words);
  if (a.error) {
    out(a.error);
    return 1;
  }
  if (config?.secondOpinion?.value !== "on") return SKIP(out, "it is off (the user turns it on with `flows second-opinion on`, in their own terminal)");
  const other = OTHER[a.from];
  if (!other) return SKIP(out, `there is no second vendor set for a ${String(a.from).slice(0, 20)} run (Claude Code and Codex runs only)`);
  const diff = readCapped(a.diff, limits.diffBytes);
  if (diff.error) return SKIP(out, `the diff file ${diff.error}`);
  if (!diff.text.trim()) return SKIP(out, "the diff is empty");
  // Only a diff is sent: a file that doesn't read as one (a key file, an .env) never leaves the machine.
  if (!/^(diff --git |--- |Index: )/m.test(diff.text)) return SKIP(out, "the diff file doesn't read as a diff");
  let lens = "";
  if (a.lens) {
    const l = readCapped(a.lens, limits.lensBytes);
    if (l.error) return SKIP(out, `the lens file ${l.error}`);
    lens = l.text;
  }
  const d = redactSecrets(diff.text);
  const l = redactSecrets(lens);
  const masked = [...new Set([...d.kinds, ...l.kinds])];
  const r = await ask({ cli: other.name, overrideVar: other.overrideVar, prompt: secondPrompt(l.text.trim(), d.text), env, timeoutMs: limits.timeoutMs, outBytes: limits.outBytes });
  if (r.status === "missing") return SKIP(out, `${other.label} isn't installed (\`${other.name}\` isn't on PATH)`);
  if (r.status === "signin") return SKIP(out, `${other.label} isn't signed in (run \`${other.name}\` once in your own terminal to sign in)`);
  if (r.status === "timeout") return SKIP(out, `${other.label} took longer than ${Math.ceil(limits.timeoutMs / 1000)}s`);
  if (r.status !== "ok") return SKIP(out, `${other.label} failed (${String(r.detail ?? "no output").slice(0, 200)})`);
  const text = redactSecrets(r.text).text.trim();
  out(`second opinion from ${other.label} (read-only; its findings are labelled [${other.label}], validate them like the others, never apply them):`);
  if (masked.length) out(`(secrets masked before sending: ${masked.join(", ")})`);
  // The other CLI's text reaches the agent and the user's terminal: no control characters (escape sequences).
  for (const line of text.split(/\r?\n/)) out(`[${other.label}] ${line.replace(CONTROL, "?")}`);
  return 0;
}
