// Every table of ad's memory database, in one registry (P7.1a). Migration (project
// ids), export (P7.2) and import (P7.3) all read it; a test fails when a table in the
// schema is missing here, so a new table can't be forgotten by any of them.
//
//   export   rows     per-project rows, filtered by project
//            global   no project column; goes with global memory
//            exclude  machine-local or telemetry: never leaves this computer
//   projectColumn / slugColumn  the project id and the path-derived slug (null: none)
//   pathColumns      absolute paths of this machine (rewritten or dropped on import)
//   jsonPathColumns  JSON that may hold paths
//   textColumns      free text screened on import
//   parents          foreign keys, for remapping ids on import
//   importKey        what makes an imported row the same as one already here
//   rehash           columns recomputed on import, never taken from a bundle
//   screen           the screen imported rows pass (learning | fact | none)
//
// FTS shadow tables (learnings_fts*, messages_fts*) follow their base table and are
// rebuilt, never exported.

const t = (name, o = {}) =>
  Object.freeze({
    name,
    export: o.export ?? "exclude",
    projectColumn: o.projectColumn ?? null,
    slugColumn: o.slugColumn ?? null,
    pathColumns: o.pathColumns ?? [],
    jsonPathColumns: o.jsonPathColumns ?? [],
    textColumns: o.textColumns ?? [],
    parents: o.parents ?? [],
    importKey: o.importKey ?? null,
    rehash: o.rehash ?? [],
    screen: o.screen ?? "none",
  });

const P = { projectColumn: "project_id", slugColumn: "project_slug" };

export const TABLES = Object.freeze([
  t("sessions", { ...P, export: "rows", pathColumns: ["project_path", "transcript_path"], importKey: ["id"] }),
  t("messages", { export: "exclude", parents: [{ column: "session_id", table: "sessions", onDelete: "CASCADE" }] }),
  t("tool_calls", { export: "exclude", parents: [{ column: "session_id", table: "sessions", onDelete: "CASCADE" }, { column: "message_id", table: "messages" }] }),
  t("learnings", {
    ...P,
    export: "rows",
    pathColumns: ["project_path"],
    jsonPathColumns: ["tags"],
    textColumns: ["text", "evidence"],
    parents: [{ column: "session_id", table: "sessions", onDelete: "SET NULL" }],
    importKey: ["project_id", "norm_key"],
    rehash: ["content_hash", "norm_key"],
    screen: "learning",
  }),
  t("user_facts", { export: "rows", projectColumn: "project_ids", slugColumn: "projects", textColumns: ["text", "evidence"], importKey: ["content_hash"], rehash: ["content_hash"], screen: "fact" }),
  t("feedback", { ...P, export: "rows", parents: [{ column: "learning_id", table: "learnings" }], importKey: ["project_id", "learning_id", "verdict", "ts"] }),
  t("correction_events", { ...P, export: "rows", parents: [{ column: "learning_id", table: "learnings" }, { column: "matched_learning_id", table: "learnings" }], rehash: ["norm_key"] }),
  t("injections", { ...P, export: "rows", parents: [{ column: "learning_id", table: "learnings" }] }),
  t("capture_heartbeats", { ...P, export: "exclude" }),
  t("memory_maintenance", { export: "exclude" }),
  t("skill_executions", { export: "exclude", pathColumns: ["trace_path"], parents: [{ column: "session_id", table: "sessions", onDelete: "CASCADE" }] }),
  t("skill_variants", { export: "global" }),
  t("skill_route_events", { ...P, export: "exclude" }),
  t("retrieval_events", { ...P, export: "exclude" }),
  t("proposals", { export: "global" }),
  t("schema_version", { export: "exclude" }),
  t("project_keys", { export: "exclude" }),
  t("meta", { export: "exclude" }),
  t("import_rows", { export: "exclude" }),
  t("import_updates", { export: "exclude" }),
  // L4b (memory/proposal-tables.mjs, made by the imports): history sentences and import
  // records never leave this computer; project columns, so backfill and re-keying cover them.
  t("history_clusters", { ...P, export: "exclude" }),
  t("instruction_imports", { ...P, export: "exclude" }),
  t("instruction_import_notes", { export: "exclude" }),
  t("proposal_rejections", { ...P, export: "exclude" }),
  // L5 (l5-tables.mjs): machine-local audit and settings, never exported.
  // No projectColumn: project tables get id triggers that need a project_slug column (project-db.mjs).
  t("events", { export: "exclude", parents: [{ column: "learning_id", table: "learnings" }] }),
  t("memory_settings", { export: "exclude" }),
  // L7 (rules-tables.mjs): the user's rules. Export arrives with L8 (rules travel with their learning).
  t("rules", { export: "exclude", parents: [{ column: "learning_id", table: "learnings" }] }),
  // G2.0 (tool-events.mjs): the opt-in tool log, machine-local telemetry, never exported.
  t("tool_events", { export: "exclude" }),
  // G4.3 (session-extras.mjs): opt-in tests and files per session, machine-local, never exported.
  t("session_extras", { export: "exclude" }),
  // G3.2 (session-search.mjs): opt-in redacted session snippets, machine-local, never exported.
  t("session_snippets", { export: "exclude" }),
  // G2.2 (anchors/tables.mjs): code anchors are hints about this checkout; never exported.
  t("learning_anchors", { export: "exclude", parents: [{ column: "learning_id", table: "learnings" }] }),
  t("anchor_heads", { export: "exclude", pathColumns: ["repo"] }),
]);

/** Tables that carry project_slug and get a project_id column. */
export const PROJECT_TABLES = Object.freeze(TABLES.filter((x) => x.projectColumn === "project_id").map((x) => x.name));

/** FTS shadow tables: rebuilt from their base table. */
export const isShadowTable = (name) => /^(learnings|messages|session_snippets)_fts(_|$)/.test(name) || /^sqlite_/.test(name);

export const tableByName = (name) => TABLES.find((x) => x.name === name) ?? null;
