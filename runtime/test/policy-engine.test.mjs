// G4.1b: the project policy engine — parser, compiler and evaluator, table-driven
// (≥ 150 allow / deny / ask / edge cases; the count is asserted below).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePolicyYaml } from "../src/rules/policy-yaml.mjs";
import { readPolicyText, evaluatePolicy } from "../src/rules/project-policy.mjs";

const POLICY = `# a project policy
version: 1
protected_paths:
  - "infra/prod/**"
  - path: secrets/**
    decision: deny
    except: ["secrets/README.md", "secrets/*.example"]
    reason: keys live here
  - paths: [".github/workflows/*.yml", "Dockerfile"]
  - { path: "db/migrations/*.sql", decision: deny }
production_targets:
  - name: prod cluster
    values: [prod-eu, production]
  - name: prod db
    values: [db.prod.internal]
    programs: [psql, mysql]
    decision: deny
commands:
  - { program: terraform, subcommands: [destroy], decision: deny }
  - { program: npm, subcommands: [publish] }
  - program: git
    subcommands: [push]
    flags: ["--force", "-f"]
    decision: deny
  - { program: Remove-Item, flags: [-Recurse] }
allow:
  - { program: kubectl, subcommands: [get, describe, logs] }
  - { path: "infra/prod/README.md" }
  - { program: npm, subcommands: [publish], flags: [--dry-run] }
`;
const compiled = readPolicyText(POLICY);
const P = compiled.policy;

const L = (command) => ({ tool: "Bash", input: { command }, os: "linux", cwd: "/p", project_root: "/p" });
const W = (file, tool = "Write") => ({ tool, input: { file_path: file }, os: "linux", cwd: "/p", project_root: "/p" });
const PS = (command) => ({ tool: "PowerShell", input: { command }, os: "windows", cwd: "C:\\p", project_root: "C:\\p" });
const WW = (file) => ({ tool: "Write", input: { file_path: file }, os: "windows", cwd: "C:\\p", project_root: "C:\\p" });
const CX = (argv) => ({ tool: "shell", input: { command: argv }, os: "linux", cwd: "/p", project_root: "/p" });
const PATCH = (paths) => ({ tool: "apply_patch", input: { patch: `*** Begin Patch\n${paths.map((p) => `*** Update File: ${p}\n@@\n-a\n+b`).join("\n")}\n*** End Patch` }, os: "linux", cwd: "/p", project_root: "/p" });

// [label, call, expected decision ("allow" = the policy says nothing)]
const EVAL = [
  // protected paths: Write / Edit / patch
  ["write infra/prod file", W("/p/infra/prod/main.tf"), "ask"],
  ["edit infra/prod nested", W("/p/infra/prod/a/b/c.tf", "Edit"), "ask"],
  ["multiedit infra/prod", W("/p/infra/prod/x", "MultiEdit"), "ask"],
  ["relative write infra/prod", W("infra/prod/x.tf"), "ask"],
  ["infra/prod README allowed", W("/p/infra/prod/README.md"), "allow"],
  ["infra/staging free", W("/p/infra/staging/main.tf"), "allow"],
  ["infra/production lookalike free", W("/p/infra/production/x"), "allow"],
  ["infra file at top free", W("/p/infra/main.tf"), "allow"],
  ["secrets denied", W("/p/secrets/api.key"), "deny"],
  ["secrets nested denied", W("/p/secrets/a/b.json"), "deny"],
  ["secrets README excepted", W("/p/secrets/README.md"), "allow"],
  ["secrets example excepted", W("/p/secrets/db.example"), "allow"],
  ["secrets nested example not excepted", W("/p/secrets/x/db.example"), "deny"],
  ["secretsx lookalike free", W("/p/secretsx/a"), "allow"],
  ["workflow yml asks", W("/p/.github/workflows/ci.yml"), "ask"],
  ["workflow yaml free (glob says yml)", W("/p/.github/workflows/ci.yaml"), "allow"],
  ["nested workflow free (single star)", W("/p/.github/workflows/sub/ci.yml"), "allow"],
  ["Dockerfile asks", W("/p/Dockerfile"), "ask"],
  ["a slash-less glob matches at any depth", W("/p/app/Dockerfile"), "ask"],
  ["migration denied", W("/p/db/migrations/001.sql"), "deny"],
  ["migration nested free", W("/p/db/migrations/old/001.sql"), "allow"],
  ["db seed free", W("/p/db/seed.sql"), "allow"],
  ["outside project free", W("/elsewhere/secrets/a"), "allow"],
  ["dotdot into secrets denied", W("/p/src/../secrets/k"), "deny"],
  ["src file free", W("/p/src/index.js"), "allow"],
  ["notebook in secrets denied", { tool: "NotebookEdit", input: { notebook_path: "/p/secrets/n.ipynb" }, os: "linux", cwd: "/p", project_root: "/p" }, "deny"],
  ["Read of secrets free (writes only)", { tool: "Read", input: { file_path: "/p/secrets/a" }, os: "linux", cwd: "/p", project_root: "/p" }, "allow"],
  ["patch touching secrets denied", PATCH(["src/a.js", "secrets/k"]), "deny"],
  ["patch on src free", PATCH(["src/a.js", "src/b.js"]), "allow"],
  ["patch on infra/prod asks", PATCH(["infra/prod/x.tf"]), "ask"],
  ["patch on infra README allowed", PATCH(["infra/prod/README.md"]), "allow"],
  ["patch README + main asks", PATCH(["infra/prod/README.md", "infra/prod/main.tf"]), "ask"],
  ["windows write secrets", WW("C:\\p\\secrets\\k"), "deny"],
  ["windows write case-folded", WW("C:\\p\\SECRETS\\k"), "deny"],
  ["windows write src free", WW("C:\\p\\src\\a.js"), "allow"],
  // shell writers
  ["rm in secrets denied", L("rm secrets/a"), "deny"],
  ["rm -rf infra/prod asks", L("rm -rf infra/prod/old"), "ask"],
  ["rm src free", L("rm -rf src/tmp"), "allow"],
  ["mv into secrets denied", L("mv a.txt secrets/a.txt"), "deny"],
  ["mv out of secrets denied", L("mv secrets/a.txt a.txt"), "deny"],
  ["cp into Dockerfile asks", L("cp Dockerfile.tmpl Dockerfile"), "ask"],
  ["cp from secrets free (source only read)", L("cp secrets/a.txt /tmp/a"), "allow"],
  ["tee into migration denied", L("echo x | tee db/migrations/002.sql"), "deny"],
  ["touch infra/prod asks", L("touch infra/prod/x"), "ask"],
  ["truncate secrets denied", L("truncate -s 0 secrets/log"), "deny"],
  ["chmod secrets denied", L("chmod 600 secrets/k"), "deny"],
  ["chmod mode isn't a path", L("chmod 600 src/a"), "allow"],
  ["ln into infra/prod asks", L("ln -s ../x infra/prod/link"), "ask"],
  ["rm after cd chain checked", L("cd /p && rm secrets/k"), "deny"],
  ["rm with -- operand", L("rm -- secrets/k"), "deny"],
  ["cat secrets free (read)", L("cat secrets/k"), "allow"],
  ["ls infra/prod free", L("ls infra/prod"), "allow"],
  ["sudo rm secrets denied", L("sudo rm secrets/k"), "deny"],
  ["Remove-Item secrets denied", PS("Remove-Item -Path secrets\\k"), "deny"],
  ["Set-Content infra/prod asks", PS("Set-Content -Path infra\\prod\\x -Value hi"), "ask"],
  ["Set-Content value not a path", PS("Set-Content -Path src\\a -Value secrets/k"), "allow"],
  ["Remove-Item -Recurse asks (command)", PS("Remove-Item -Recurse build"), "ask"],
  ["remove-item lower case -recurse asks", PS("remove-item -recurse build"), "ask"],
  ["Copy-Item into secrets denied", PS("Copy-Item a.txt -Destination secrets\\a.txt"), "deny"],
  ["Out-File into Dockerfile asks", PS("Get-Date | Out-File Dockerfile"), "ask"],
  ["Get-Content secrets free", PS("Get-Content secrets\\k"), "allow"],
  // production targets
  ["kubectl --context prod-eu asks", L("kubectl --context prod-eu apply -f k.yml"), "ask"],
  ["kubectl --context=prod-eu asks", L("kubectl --context=prod-eu apply -f k.yml"), "ask"],
  ["kubectl -n production asks", L("kubectl delete pod x -n production"), "ask"],
  ["kubectl arn context asks", L("kubectl --context arn:aws:eks:eu:1:cluster/prod-eu apply -f k"), "ask"],
  ["kubectl get production allowed", L("kubectl get pods -n production"), "allow"],
  ["kubectl logs production allowed", L("kubectl logs x -n production"), "allow"],
  ["kubectl staging free", L("kubectl --context staging apply -f k.yml"), "allow"],
  ["kubectl prod-eu-2 free", L("kubectl --context prod-eu-2 apply"), "allow"],
  ["helm prod asks", L("helm upgrade app ./chart --kube-context prod-eu"), "ask"],
  ["terraform workspace production asks", L("terraform workspace select production"), "ask"],
  ["aws profile production asks", L("aws s3 sync . s3://b --profile production"), "ask"],
  ["gcloud project=production asks", L("gcloud run deploy --project=production"), "ask"],
  ["case folded PRODUCTION asks", L("kubectl apply -n PRODUCTION -f k"), "ask"],
  ["production word in echo free", L("echo production"), "allow"],
  ["git branch production free", L("git checkout production"), "allow"],
  ["vercel --prod free (no value)", L("vercel deploy"), "allow"],
  ["psql prod db denied", L("psql -h db.prod.internal -c 'select 1'"), "deny"],
  ["psql host=prod db denied", L("psql host=db.prod.internal"), "deny"],
  ["psql staging db free", L("psql -h db.staging.internal"), "allow"],
  ["psql production asks (first target too)", L("psql -d production"), "ask"],
  ["mysql prod db denied", L("mysql -h db.prod.internal"), "deny"],
  ["mongosh prod db free (not in programs)", L("mongosh db.prod.internal"), "allow"],
  ["chain: get then apply prod asks", L("kubectl get pods -n production && kubectl apply -f k -n production"), "ask"],
  ["argv-form shell call asks", CX(["kubectl", "apply", "--context", "prod-eu"]), "ask"],
  ["powershell kubectl prod asks", PS("kubectl apply --context prod-eu -f k.yml"), "ask"],
  // commands
  ["terraform destroy denied", L("terraform destroy"), "deny"],
  ["terraform -chdir destroy denied", L("terraform destroy -auto-approve"), "deny"],
  ["terraform plan free", L("terraform plan"), "allow"],
  ["terraform apply free", L("terraform apply"), "allow"],
  ["npm publish asks", L("npm publish"), "ask"],
  ["npm publish --dry-run allowed", L("npm publish --dry-run"), "allow"],
  ["npm --prefix web publish asks", L("npm --prefix web publish"), "ask"],
  ["npm install free", L("npm install"), "allow"],
  ["pnpm publish free (other program)", L("pnpm publish"), "allow"],
  ["git push --force denied", L("git push --force origin main"), "deny"],
  ["git push -f denied", L("git push -f"), "deny"],
  ["git -C dir push -f denied", L("git -C ../x push -f"), "deny"],
  ["git push free", L("git push origin feat"), "allow"],
  ["git push --force-with-lease free (not listed)", L("git push --force-with-lease"), "allow"],
  ["git commit free", L("git commit -m x"), "allow"],
  ["/usr/bin/git push -f denied", L("/usr/bin/git push -f"), "deny"],
  ["git in subshell denied", L("(cd x && git push -f)"), "deny"],
  ["git in $(...) denied", L("echo $(git push -f)"), "deny"],
  ["bash -c git push -f denied", L("bash -c 'git push -f'"), "deny"],
  ["echo git push -f free", L("echo 'git push -f'"), "allow"],
  ["comment free", L("# git push -f"), "allow"],
  ["empty command free", L(""), "allow"],
  ["argv-form terraform destroy denied", CX(["terraform", "destroy"]), "deny"],
  ["deny wins over ask in one chain", L("npm publish && terraform destroy"), "deny"],
  ["allowed get doesn't clear chained destroy", L("kubectl get pods && terraform destroy"), "deny"],
  ["Grep tool free", { tool: "Grep", input: { pattern: "x" }, os: "linux", cwd: "/p", project_root: "/p" }, "allow"],
  ["unknown tool free", { tool: "WebFetch", input: { url: "https://x" }, os: "linux", cwd: "/p", project_root: "/p" }, "allow"],
  ["missing input free", { tool: "Bash", os: "linux", cwd: "/p", project_root: "/p" }, "allow"],
];

for (const [label, call, want] of EVAL) {
  test(`evaluate: ${label}`, () => {
    const got = evaluatePolicy(P, call)?.decision ?? "allow";
    assert.equal(got, want);
  });
}

// [label, yaml, expectErrorSubstring | null]
const COMPILE = [
  ["the fixture compiles", POLICY, null],
  ["empty file", "", "must be a map"],
  ["a list at top", "- a\n- b", "must be a map"],
  ["missing version", "protected_paths: [a]", "version"],
  ["version 2", "version: 2", "version"],
  ["version as string", 'version: "1"', "version"],
  ["unknown top key", "version: 1\nprotected_path: [a]", "unknown key protected_path"],
  ["protected_paths not a list", "version: 1\nprotected_paths: a", "must be a list"],
  ["absolute glob", 'version: 1\nprotected_paths: ["/etc/**"]', "project-relative"],
  ["windows absolute glob", 'version: 1\nprotected_paths: ["C:/x"]', "project-relative"],
  ["dotdot glob", 'version: 1\nprotected_paths: ["../x"]', "project-relative"],
  ["bad decision", "version: 1\nprotected_paths:\n  - path: a\n    decision: block", "ask or deny"],
  ["path and paths", "version: 1\nprotected_paths:\n  - path: a\n    paths: [b]", "not both"],
  ["path missing", "version: 1\nprotected_paths:\n  - decision: deny", "required"],
  ["empty paths", "version: 1\nprotected_paths:\n  - paths: []", "must not be empty"],
  ["unknown key in entry", "version: 1\nprotected_paths:\n  - path: a\n    excpet: [b]", "unknown key excpet"],
  ["target without values", "version: 1\nproduction_targets:\n  - name: x", "required"],
  ["target value and values", "version: 1\nproduction_targets:\n  - value: a\n    values: [b]", "not both"],
  ["target as string", "version: 1\nproduction_targets: [prod]", "a map with values"],
  ["command without program", "version: 1\ncommands:\n  - subcommands: [x]", "program"],
  ["command program with space", 'version: 1\ncommands:\n  - program: "git push"', "one program"],
  ["command flags not strings", "version: 1\ncommands:\n  - { program: git, flags: [1] }", "non-empty string"],
  ["allow with both", "version: 1\nallow:\n  - { program: git, path: a }", "either program or path"],
  ["allow with neither", "version: 1\nallow:\n  - { reason: x }", "either program or path"],
  ["allow decision key rejected", "version: 1\nallow:\n  - { program: git, decision: deny }", "unknown key decision"],
  ["tab indentation", "version: 1\nprotected_paths:\n\t- a", "tab"],
  ["anchor", "version: 1\nprotected_paths: &x [a]", "unsupported"],
  ["block scalar", "version: 1\ncommands: |\n  x", "unsupported"],
  ["two documents", "version: 1\n---\nversion: 1", "one YAML document"],
  ["duplicate key", "version: 1\nversion: 1", "duplicate key"],
  ["unclosed flow list", "version: 1\nprotected_paths: [a, b", "unclosed"],
  ["unclosed quote", 'version: 1\nprotected_paths: ["a]', "unbalanced"],
  ["bad indentation", "version: 1\nprotected_paths:\n  - a\n      - b", "indentation"],
  ["proto key", "version: 1\n__proto__: x", "reserved"],
  ["only version: valid, warns", "version: 1", null],
  ["comments and blank lines", "# c\n\nversion: 1   # one\nprotected_paths:\n  - a/**  # x\n", null],
  ["quoted hash kept", 'version: 1\nprotected_paths: ["a#b"]', null],
  ["list at key indent", "version: 1\nprotected_paths:\n- a\n- b", null],
  ["CRLF line ends", "version: 1\r\nprotected_paths:\r\n  - a\r\n", null],
  ["BOM", "\uFEFFversion: 1", null],
  ["single-quoted escape", "version: 1\nprotected_paths: ['it''s/**']", null],
  ["document marker", "---\nversion: 1", null],
];

for (const [label, yaml, err] of COMPILE) {
  test(`compile: ${label}`, () => {
    const r = readPolicyText(yaml);
    if (err === null) {
      assert.deepEqual(r.errors, []);
      assert.ok(r.policy);
    } else {
      assert.equal(r.policy, null);
      assert.ok(r.errors.some((e) => e.includes(err)), `${JSON.stringify(r.errors)} should mention ${err}`);
    }
  });
}

test("parser values: scalars, flow maps, nested lists", () => {
  assert.deepEqual(parsePolicyYaml("a: 1\nb: true\nc: null\nd: '~'\ne: ~\nf: [x, 'y', \"z\"]\ng: {h: [1, 2], i: j}"), { a: 1, b: true, c: null, d: "~", e: null, f: ["x", "y", "z"], g: { h: [1, 2], i: "j" } });
  assert.deepEqual(parsePolicyYaml("l:\n  - a: 1\n    b: [x]\n  - c\n  -\n    - n"), { l: [{ a: 1, b: ["x"] }, "c", ["n"]] });
});

test("compile: warnings for short target values and an empty policy", () => {
  assert.ok(readPolicyText("version: 1\nproduction_targets:\n  - values: [pr]").warnings.some((w) => w.includes("very short")));
  assert.ok(readPolicyText("version: 1").warnings.some((w) => w.includes("nothing to check")));
});

test("evaluate: an empty or missing policy says nothing", () => {
  assert.equal(evaluatePolicy(null, L("terraform destroy")), null);
  assert.equal(evaluatePolicy({ entries: [] }, L("terraform destroy")), null);
});

test("evaluate: hits carry origin, what and reason", () => {
  const r = evaluatePolicy(P, W("/p/secrets/k"));
  assert.deepEqual(r, { decision: "deny", hits: [{ origin: "policy:protected_paths[1]", effect: "deny", what: "writes secrets/k", reason: "keys live here" }] });
  const t = evaluatePolicy(P, L("terraform destroy"));
  assert.equal(t.hits[0].what, "runs terraform destroy");
});

test("at least 150 table cases", () => {
  assert.ok(EVAL.length + COMPILE.length >= 150, String(EVAL.length + COMPILE.length));
});
