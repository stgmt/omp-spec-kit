import { canonicalJson, sha256 } from "../authoring/transactions.js";
import { repositoryBindingId } from "./migration-snapshot.js";
import { semanticAuthorityKey } from "./semantic-authority.js";
import { specBranchName, specWorkBranchName } from "./spec-binding.js";
import { assertAuthorityRunnerLease } from "./authority-runner.js";

export function proposedMigrationReviewKey({ candidateHash, decisionsHash, guideSetHash, principal }) {
  return sha256(canonicalJson({ candidateHash, decisionsHash, guideSetHash, principal }));
}

// This internal transition follows successful proposal compilation and guide
// verification; none of its authority comes from a caller-supplied flag.
export async function reserveProposedMigrationReview({ store, scope, proof, requestHash, semanticRequestHash,
  sourceSnapshot, mappingHash, baseCommit, targetCommit, targetTree, lease }) {
  try {
    await assertAuthorityRunnerLease(lease, { store, scope, requestHash: semanticRequestHash });
    const key = proposedMigrationReviewKey(proof);
    const entry = await store.getScopedAuthority("migration-review", scope, key);
    if (entry.status !== "present" || entry.value?.schema !== "omp-spec-kit/proposed-migration-review@1" ||
        entry.value.candidateHash !== proof.candidateHash || entry.value.decisionsHash !== proof.decisionsHash ||
        entry.value.guideSetHash !== proof.guideSetHash || entry.value.principal !== proof.principal ||
        entry.value.sourceSnapshot !== sourceSnapshot || entry.value.mappingHash !== mappingHash ||
        entry.value.baseCommit !== baseCommit) return { ok: false, code: "PROPOSED_REVIEW_MISMATCH" };
    const value = { ...entry.value, state: "reserved", requestHash, semanticRequestHash, targetCommit, targetTree };
    if (entry.value.state === "reserved" || entry.value.state === "confirmed") {
      return canonicalJson({ ...entry.value, state: "reserved" }) === canonicalJson(value)
        ? { ok: true, reused: true } : { ok: false, code: "PROPOSED_REVIEW_CONFLICT" };
    }
    if (entry.value.state !== "reviewed") return { ok: false, code: "PROPOSED_REVIEW_CONFLICT" };
    const pending = await store.getScopedAuthority("semantic-transfer", scope, semanticRequestHash);
    if (pending.status !== "present" || pending.value?.state !== "locked" ||
        pending.value.targetCommit !== targetCommit || pending.value.targetTree !== targetTree ||
        pending.value.reviewer !== proof.principal) return { ok: false, code: "PROPOSED_REVIEW_CONFLICT" };
    const result = await store.compareAndSetScopedAuthorityWithGuards({
      guards: [{ kind: "semantic-transfer", scope, key: semanticRequestHash, expectedDigest: pending.digest }],
      kind: "migration-review", scope, key, expectedDigest: entry.digest, value,
    });
    return result.ok ? { ok: true, reused: result.reused }
      : { ok: false, code: result.conflict ? "PROPOSED_REVIEW_CONFLICT" : "PROPOSED_REVIEW_UNAVAILABLE" };
  } catch { return { ok: false, code: "PROPOSED_REVIEW_UNAVAILABLE" }; }
}

export async function confirmProposedMigrationReview({ store, scope, proof, requestHash, semanticRequestHash, worktree, lease }) {
  try {
    await assertAuthorityRunnerLease(lease, { store, scope, requestHash: semanticRequestHash });
    if (scope.repository !== repositoryBindingId(worktree.repoUrl)) return { ok: false, code: "PROPOSED_REVIEW_MISMATCH" };
    const key = proposedMigrationReviewKey(proof);
    const entry = await store.getScopedAuthority("migration-review", scope, key);
    const value = entry.value;
    if (entry.status !== "present" || value?.principal !== proof.principal || value.requestHash !== requestHash ||
        value.semanticRequestHash !== semanticRequestHash || !["reserved", "confirmed"].includes(value.state)) {
      return { ok: false, code: "PROPOSED_REVIEW_MISMATCH" };
    }
    const ref = `refs/heads/${scope.topic === null ? specBranchName(scope.spec) : specWorkBranchName(scope.spec, scope.topic)}`;
    const remote = async () => (await worktree.git.lsRemote(ref, { cwd: worktree.cwd })).get(ref);
    if (await remote() !== value.targetCommit ||
        await worktree.git.objectId(value.targetCommit, `.specs/${scope.spec}`, { cwd: worktree.cwd }) !== value.targetTree ||
        await remote() !== value.targetCommit) return { ok: false, code: "PROPOSED_REVIEW_REMOTE_MISMATCH" };
    const authority = await store.getScopedAuthority("semantic", scope, semanticAuthorityKey());
    if (authority.status !== "present" || authority.value?.requestHash !== semanticRequestHash ||
        authority.value.commit !== value.targetCommit || authority.value.reviewer !== proof.principal) {
      return { ok: false, code: "PROPOSED_REVIEW_CONFLICT" };
    }
    const result = await store.compareAndSetScopedAuthorityWithGuards({
      guards: [{ kind: "semantic", scope, key: semanticAuthorityKey(), expectedDigest: authority.digest }],
      kind: "migration-review", scope, key, expectedDigest: entry.digest, value: { ...value, state: "confirmed" },
    });
    return result.ok ? { ok: true, reused: result.reused }
      : { ok: false, code: result.conflict ? "PROPOSED_REVIEW_CONFLICT" : "PROPOSED_REVIEW_UNAVAILABLE" };
  } catch { return { ok: false, code: "PROPOSED_REVIEW_UNAVAILABLE" }; }
}
