import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createStore } from "../../../src/service/ledger.js";
import { withAuthorityRunnerLease } from "../../../src/service/authority-runner.js";
import { repositoryBindingId } from "../../../src/service/migration-snapshot.js";
import { proposedMigrationReviewKey, reserveProposedMigrationReview,
  confirmProposedMigrationReview } from "../../../src/service/proposed-migration-authority.js";
import { semanticAuthorityKey } from "../../../src/service/semantic-authority.js";

const hash = (value) => value.repeat(64);
const oid = (value) => value.repeat(40);
const cleanup = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };

async function fixture(t, driver) {
  const root = await mkdtemp(path.join(tmpdir(), "proposed-review-guards-"));
  const file = path.join(root, "registry.db");
  const store = await createStore({ file, driver });
  const other = await createStore({ file, driver });
  t.after(async () => { await store.close(); await other.close(); await rm(root, cleanup); });
  const repoUrl = "fixture-repository";
  const scope = { project: "team/project", repository: repositoryBindingId(repoUrl), spec: "demo", topic: null };
  const semanticRequestHash = hash("1"), requestHash = hash("2");
  const baseCommit = oid("3"), targetCommit = oid("4"), targetTree = oid("5");
  const proof = { candidateHash: hash("6"), decisionsHash: hash("7"), guideSetHash: hash("8"), principal: hash("9") };
  const key = proposedMigrationReviewKey(proof), ref = "refs/heads/spec-demo";
  const worktree = { repoUrl, cwd: root, git: {
    lsRemote: async () => new Map([[ref, targetCommit]]), objectId: async () => targetTree,
  } };
  const reviewed = { schema: "omp-spec-kit/proposed-migration-review@1", ...proof,
    sourceSnapshot: "source-snapshot", mappingHash: hash("a"), baseCommit, state: "reviewed" };
  const pending = { state: "locked", targetCommit, targetTree, reviewer: proof.principal };
  const reserve = { store, scope, proof, requestHash, semanticRequestHash, sourceSnapshot: reviewed.sourceSnapshot,
    mappingHash: reviewed.mappingHash, baseCommit, targetCommit, targetTree };
  const lease = { store, scope, requestHash: semanticRequestHash, ref, baseCommit, targetCommit };
  return { store, other, scope, proof, requestHash, semanticRequestHash, key, baseCommit, targetCommit,
    targetTree, worktree, reviewed, pending, reserve, lease };
}

async function insert(store, kind, scope, key, value) {
  const result = await store.compareAndSetScopedAuthority(kind, scope, key, null, value);
  assert.equal(result.ok, true);
}

for (const driver of ["sqlite", "jsonl"]) {
  test(`${driver}: proposed review cannot reserve over a changed semantic reservation`, async (t) => {
    const f = await fixture(t, driver);
    await insert(f.store, "migration-review", f.scope, f.key, f.reviewed);
    await insert(f.store, "semantic-transfer", f.scope, f.semanticRequestHash, f.pending);
    const compare = f.store.compareAndSetScopedAuthorityWithGuards.bind(f.store);
    let changed = false;
    f.store.compareAndSetScopedAuthorityWithGuards = async (operation) => {
      if (!changed && operation.kind === "migration-review") {
        changed = true;
        const old = await f.other.getScopedAuthority("semantic-transfer", f.scope, f.semanticRequestHash);
        const update = await f.other.compareAndSetScopedAuthority("semantic-transfer", f.scope, f.semanticRequestHash,
          old.digest, { ...old.value, reviewer: hash("b") });
        assert.equal(update.ok, true);
      }
      return compare(operation);
    };
    await withAuthorityRunnerLease(f.lease, async (lease) => {
      const result = await reserveProposedMigrationReview({ ...f.reserve, lease });
      assert.equal(changed, true);
      assert.equal(result.code, "PROPOSED_REVIEW_CONFLICT");
      assert.equal((await f.store.getScopedAuthority("migration-review", f.scope, f.key)).value.state, "reviewed");
    });
  });

  test(`${driver}: confirmation requires a reservation and the unchanged semantic authority`, async (t) => {
    const f = await fixture(t, driver);
    await withAuthorityRunnerLease(f.lease, async (lease) => {
      const confirm = { store: f.store, scope: f.scope, proof: f.proof, requestHash: f.requestHash,
        semanticRequestHash: f.semanticRequestHash, worktree: f.worktree, lease };
      assert.equal((await confirmProposedMigrationReview(confirm)).code, "PROPOSED_REVIEW_MISMATCH");
      await insert(f.store, "migration-review", f.scope, f.key, f.reviewed);
      await insert(f.store, "semantic-transfer", f.scope, f.semanticRequestHash, f.pending);
      assert.equal((await reserveProposedMigrationReview({ ...f.reserve, lease })).ok, true);
      const authority = { requestHash: f.semanticRequestHash, commit: f.targetCommit, reviewer: f.proof.principal };
      await insert(f.store, "semantic", f.scope, semanticAuthorityKey(), authority);
      const compare = f.store.compareAndSetScopedAuthorityWithGuards.bind(f.store);
      let changed = false;
      f.store.compareAndSetScopedAuthorityWithGuards = async (operation) => {
        if (!changed && operation.kind === "migration-review") {
          changed = true;
          const old = await f.other.getScopedAuthority("semantic", f.scope, semanticAuthorityKey());
          const update = await f.other.compareAndSetScopedAuthority("semantic", f.scope, semanticAuthorityKey(),
            old.digest, { ...old.value, reviewer: hash("b") });
          assert.equal(update.ok, true);
        }
        return compare(operation);
      };
      const result = await confirmProposedMigrationReview(confirm);
      assert.equal(changed, true);
      assert.equal(result.code, "PROPOSED_REVIEW_CONFLICT");
      assert.equal((await f.store.getScopedAuthority("migration-review", f.scope, f.key)).value.state, "reserved");
      f.store.compareAndSetScopedAuthorityWithGuards = compare;
      const changedAuthority = await f.other.getScopedAuthority("semantic", f.scope, semanticAuthorityKey());
      assert.equal((await f.other.compareAndSetScopedAuthority("semantic", f.scope, semanticAuthorityKey(),
        changedAuthority.digest, authority)).ok, true);
      assert.equal((await confirmProposedMigrationReview(confirm)).ok, true);
      assert.equal((await f.store.getScopedAuthority("migration-review", f.scope, f.key)).value.state, "confirmed");
    });
  });
}
