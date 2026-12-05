// Episodic memory CRUD over the SQLite schema.
//
// Higher-level layer over runtime/src/memory/sqlite.mjs. The digest pipeline
// writes here; session-start reads here for retrieval-augmented context loading.
//
// Two retrieval paths:
//   - searchLearnings(query, opts)  →  BM25 over learnings.text via FTS5
//   - listRecentLearnings(opts)     →  most-recent N by created_at
//
// All writes use prepared statements + transactions for safety.
//
// Plan H2: the code lives in ./episodic/<area>.mjs; this file re-exports all of it so
// every caller keeps one import path.

export * from "./episodic/connection.mjs";
export * from "./episodic/sessions.mjs";
export * from "./episodic/learnings-write.mjs";
export * from "./episodic/learnings-read.mjs";
export * from "./episodic/skills.mjs";
export * from "./episodic/stats.mjs";
export * from "./episodic/user-facts.mjs";
export * from "./episodic/ranking.mjs";
export * from "./episodic/representation.mjs";
export * from "./episodic/retrieval.mjs";
export * from "./episodic/helpers.mjs";
export * from "./episodic/routes.mjs";
