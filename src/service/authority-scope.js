import { createHash } from "node:crypto";

// The one constructor for authority scopes persisted by the ledger-backed
// authority stores (semantic review, BDD coverage, write intents,
// preservation receipts). Every builder must produce this exact shape:
// { project, repository, spec, topic } with repository bound from the
// worktree's repo URL (sha256 hex, identical to repositoryBindingId).
export function authorityScope({ project, spec, topic, worktree }) {
  return { project, repository: createHash("sha256").update(String(worktree.repoUrl), "utf8").digest("hex"), spec, topic };
}

// Same persisted shape for callers that already hold the bound repository
// id (ledger keys, transfer slots): one owner for the exact field set.
export function authorityScopeParts({ project, repository, spec, topic }) {
  return { project, repository, spec, topic };
}
