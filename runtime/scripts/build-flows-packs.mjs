// F1g: buildFlowsPacks(), called additively from build-host-packages.mjs (`--target flows-packs`).
// Builds the four packs (engineering, security, release, frontend) as plugins of one preview
// marketplace, each with its own README, LICENSE and NOTICE (provenance, FD10):
//   <out>/flows-packs: .claude-plugin/marketplace.json, README.md
//     plugins/flow-<name>/{.claude-plugin/plugin.json, skills/, README.md, LICENSE, NOTICE}
// Like the flows plugin it is built only on request and never with the memory targets;
// release-flows-check.mjs fails any launch-line build that holds one.

import fs from "node:fs";
import path from "node:path";
import { checkPack, localPersonalTerms, loadPacks, packMarketplaceEntry, packNotice, renderPack } from "../src/flows/packs.mjs";

/** Pack plugin text, sans the pack's own content: the marketplace and the plugin manifests. */
function packReadme(pack, { listed, marketplace, version }) {
  const typed = pack.items.filter((i) => i.kind !== "skill");
  const skills = pack.items.filter((i) => i.kind === "skill");
  const row = (i) => `- \`${i.kind === "skill" ? "" : `/${pack.plugin}:`}${i.id}\`: ${i.front.description}`;
  return `# ${listed}: ${pack.name} pack (preview)

${pack.description}

Version ${version}. Preview: not part of the launch release.

\`\`\`
/plugin marketplace add <the preview marketplace repository>
/plugin install ${pack.plugin}@${marketplace}
\`\`\`

${typed.length ? `## Typed commands\n\n${typed.map(row).join("\n")}\n\n` : ""}${skills.length ? `## Skills (the model uses them when the situation fits)\n\n${skills.map(row).join("\n")}\n\n` : ""}Anything here that ships work only prints the push command: nothing pushes for you.

MIT licensed; see LICENSE and NOTICE for where each item came from.
`;
}

/**
 * @param {string} out build output folder
 * @param {string} version
 * @param {{ writeJson, author, repository, marketplace, listed, product, iconPng, license, packsDir? }} ctx helpers from build-host-packages.mjs
 */
export function buildFlowsPacks(out, version, ctx) {
  const packs = loadPacks(ctx.packsDir);
  const extraTerms = localPersonalTerms(process.env.AD_PACK_PERSONAL_TERMS);
  const root = path.join(out, "flows-packs");
  const rendered = packs.map((p) => ({ pack: p, tree: renderPack(p) }));
  for (const { pack, tree } of rendered) {
    const findings = checkPack(pack, tree, { others: packs.filter((o) => o !== pack), extraTerms });
    if (findings.length) throw new Error(`flows pack ${pack.name}:\n  ${findings.map((f) => `${f.file}${f.line ? `:${f.line}` : ""} [${f.rule}] ${f.message}`).join("\n  ")}`);
  }
  ctx.writeJson(path.join(root, ".claude-plugin", "marketplace.json"), {
    name: ctx.marketplace,
    owner: { name: ctx.author.name, url: ctx.author.url },
    metadata: { description: `${ctx.listed} packs: preview.`, version },
    plugins: packs.map((p) => packMarketplaceEntry(p, version)),
  });
  for (const { pack, tree } of rendered) {
    const plugin = path.join(root, "plugins", pack.plugin);
    ctx.writeJson(path.join(plugin, ".claude-plugin", "plugin.json"), {
      name: pack.plugin,
      version,
      description: `${ctx.listed}: ${pack.description}`,
      author: ctx.author,
      homepage: ctx.repository,
      repository: ctx.repository,
      license: "MIT",
      keywords: pack.keywords,
    });
    for (const [rel, text] of Object.entries(tree)) {
      const dest = path.join(plugin, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, text);
    }
    fs.writeFileSync(path.join(plugin, "README.md"), packReadme(pack, { listed: ctx.listed, marketplace: ctx.marketplace, version }));
    fs.writeFileSync(path.join(plugin, ".claude-plugin", "icon.png"), ctx.iconPng());
    fs.copyFileSync(ctx.license, path.join(plugin, "LICENSE"));
    fs.writeFileSync(path.join(plugin, "NOTICE"), packNotice(pack, { listed: ctx.listed, version, repository: ctx.repository, copyright: "Copyright (c) 2025-2026 Pankaj Kumar (Pankaj Mahaur)" }));
  }
  fs.writeFileSync(
    path.join(root, "README.md"),
    `# ${ctx.listed} packs (preview marketplace)\n\n\`\`\`\n/plugin marketplace add <this repository>\n${packs.map((p) => `/plugin install ${p.plugin}@${ctx.marketplace}`).join("\n")}\n\`\`\`\n\nFour packs, each its own plugin: ${packs.map((p) => p.name).join(", ")}.\n\nGenerated from ${ctx.repository} (version ${version}); don't edit here.\n`
  );
  return root;
}
