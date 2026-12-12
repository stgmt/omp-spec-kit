import { repositoryBindingId } from "./migration-snapshot.js";
import { authorityScopeParts } from "./authority-scope.js";
import { specBranchName, specWorkBranchName } from "./spec-binding.js";

// Service-internal authority only: callers must first prove preservation by
// compiling the migration against its source snapshot and signed preview.
// No caller-supplied MCP flag is evidence that a migration preserves meaning.
export async function reservePreservedMigration({ store, ...entry }) {
  if (typeof store?.reservePreservedMigration !== "function") {
    return { ok: false, code: "PRESERVATION_STORE_UNAVAILABLE" };
  }
  return store.reservePreservedMigration(entry);
}

// A pending receipt is never authority. Confirm only after reading the actual
// selected remote ref and computing the committed spec tree; a trailer or a
// claimed caller hash cannot prove the push. An unchanged confirmed receipt
// may be replayed, but still has to match the current remote head and tree.
export async function confirmPreservedMigration({ store, project, repository, spec, topic = null, requestHash, principal, worktree }) {
  if (typeof store?.getPreservedMigration !== "function" || typeof store?.confirmPreservedMigration !== "function" ||
      !worktree?.git || typeof worktree.repoUrl !== "string" || !worktree.repoUrl || !worktree.cwd) {
    return { ok: false, code: "PRESERVATION_STORE_UNAVAILABLE" };
  }
  try {
    if (repositoryBindingId(worktree.repoUrl) !== repository) return { ok: false, code: "PRESERVATION_SCOPE_MISMATCH" };
    const scope = authorityScopeParts({ project, repository, spec, topic });
    const receipt = await store.getPreservedMigration(scope, requestHash);
    if (!receipt || !["pending", "confirmed"].includes(receipt.state)) {
      return { ok: false, code: "PRESERVATION_RECEIPT_MISSING" };
    }
    if (typeof principal !== "string" || receipt.principal !== principal) {
      return { ok: false, code: "PRESERVATION_PRINCIPAL_MISMATCH" };
    }
    const branch = topic === null ? specBranchName(spec) : specWorkBranchName(spec, topic);
    const ref = `refs/heads/${branch}`;
    const refs = await worktree.git.lsRemote(ref, { cwd: worktree.cwd });
    if (!(refs instanceof Map) || refs.get(ref) !== receipt.targetCommit) {
      return { ok: false, code: "PRESERVATION_REMOTE_MISMATCH" };
    }
    const tree = await worktree.git.objectId(receipt.targetCommit, `.specs/${spec}`, { cwd: worktree.cwd });
    if (tree !== receipt.targetTree) return { ok: false, code: "PRESERVATION_TREE_MISMATCH" };
    // Narrow the remote race window; later consumers also check the selected
    // head and tree against this exact receipt before trusting it.
    const again = await worktree.git.lsRemote(ref, { cwd: worktree.cwd });
    if (!(again instanceof Map) || again.get(ref) !== receipt.targetCommit) {
      return { ok: false, code: "PRESERVATION_REMOTE_MISMATCH" };
    }
    return await store.confirmPreservedMigration(scope, requestHash, principal);
  } catch {
    return { ok: false, code: "PRESERVATION_CONFIRM_UNAVAILABLE" };
  }
}

// `head` and `tree` are resolved by the service from the selected Git branch,
// never accepted as a claim from the MCP client. Fail closed on an absent,
// malformed or ambiguous journal record.
export async function trustedPreservedMigration({ store, project, repository, spec, topic = null, head, tree, requestHash = null, strict = false }) {
  if (typeof store?.getPreservedMigration !== "function" || typeof head !== "string" || typeof tree !== "string") return null;
  try {
    const scope = authorityScopeParts({ project, repository, spec, topic });
    const result = await store.getPreservedMigration(scope, requestHash);
    const records = requestHash === null ? result : result ? [result] : [];
    if (!Array.isArray(records)) return null;
    const digest = /^[a-f0-9]{64}$/u;
    const matches = records.filter((receipt) => receipt.state === "confirmed" &&
      digest.test(receipt.principal ?? "") && digest.test(receipt.requestHash ?? "") &&
      digest.test(receipt.sourceSnapshot ?? "") && digest.test(receipt.mappingHash ?? "") &&
      digest.test(receipt.guideSetHash ?? "") && receipt.targetCommit === head && receipt.targetTree === tree);
    return matches.length === 1 ? matches[0] : null;
  } catch (error) {
    if (strict) throw error;
    return null;
  }
}
