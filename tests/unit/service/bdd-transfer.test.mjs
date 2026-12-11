import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { replaceCoverageRegion } from "../../../src/authoring/bdd-coverage.js";
import { createStore } from "../../../src/service/ledger.js";
import { GitClient } from "../../../src/service/git.js";
import { repositoryBindingId } from "../../../src/service/migration-snapshot.js";
import { specBranchName, specWorkBranchName } from "../../../src/service/spec-binding.js";
import { withAuthorityRunnerLease } from "../../../src/service/authority-runner.js";
import { cancelBddReview, cancelBddTransfer, confirmBddReview, confirmBddTransfer, readBddCoverageAuthority, readReservedBddSource, recordTrustedBddCoverage, reserveBddReview, reserveBddTransfer, revokeTrustedBddCoverage } from "../../../src/service/bdd-authority.js";

const exec = promisify(execFile);
const git = async (cwd, ...args) => (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();
const cleanup = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };
const hash = (value) => value.repeat(64);
const reviewer = hash("d");
const map = (letter) => ({ schema: "omp-spec-kit/bdd-coverage@1", outcomes: { visible: {
  requirements: ["FR-1"], criteria: [], scenario: "SCEN-demo", approvedSourceSha256: hash("a"),
  approvedExamples: [{ ref: "SCEN-demo", sha256: hash(letter) }],
} }, scopes: {} });

async function fixture(t, driver) {
  const root = await mkdtemp(path.join(tmpdir(), "bdd-transfer-real-"));
  const bare = path.join(root, "remote.git"), cwd = path.join(root, "work"), file = path.join(root, "registry.db");
  const store = await createStore({ file, driver });
  const stores = [store];
  t.after(async () => { for (const owned of stores.reverse()) { try { await owned.close(); } catch {} } await rm(root, cleanup); });
  await git(root, "init", "--bare", bare);
  await git(root, "clone", bare, cwd);
  const canonical = specBranchName("demo"), topic = specWorkBranchName("demo", "draft");
  await git(cwd, "checkout", "-b", canonical);
  await git(cwd, "config", "user.name", "Test Owner");
  await git(cwd, "config", "user.email", "owner@example.invalid");
  const directory = path.join(cwd, ".specs", "demo");
  await mkdir(directory, { recursive: true });
  const criteria = path.join(directory, "ACCEPTANCE_CRITERIA.md");
  await writeFile(criteria, replaceCoverageRegion("# Criteria\n", map("b")));
  await git(cwd, "add", "."); await git(cwd, "commit", "-m", "canonical legacy coverage");
  const baseCommit = await git(cwd, "rev-parse", "HEAD");
  await git(cwd, "push", "origin", `${canonical}:${canonical}`);
  await git(cwd, "checkout", "-b", topic);
  await writeFile(criteria, replaceCoverageRegion("# Criteria\n", map("c")));
  await git(cwd, "add", "."); await git(cwd, "commit", "-m", "owner topic coverage");
  const sourceCommit = await git(cwd, "rev-parse", "HEAD");
  const sourceTree = await git(cwd, "rev-parse", `${sourceCommit}:.specs/demo`);
  await git(cwd, "push", "origin", `${topic}:${topic}`);
  const worktree = { repoUrl: bare, cwd, head: sourceCommit, git: new GitClient({ defaultCwd: cwd }) };
  const project = "team/project", repository = repositoryBindingId(bare), spec = "demo";
  const owner = await recordTrustedBddCoverage({ store, project, spec, topic: "draft", worktree, commit: sourceCommit,
    reviewer, requestHash: hash("1"), expectedDigest: null });
  assert.equal(owner.ok, true, JSON.stringify(owner));
  const source = await readBddCoverageAuthority({ store, project, spec, topic: "draft", worktree });
  assert.equal(source.status, "trusted");
  await git(cwd, "checkout", canonical);
  await git(cwd, "merge", "--no-ff", "-m", "merge approved topic", topic);
  const targetCommit = await git(cwd, "rev-parse", "HEAD");
  const targetTree = await git(cwd, "rev-parse", `${targetCommit}:.specs/demo`);
  const entry = { project, repository, spec, topic: null, requestHash: hash("2"), reviewer,
    sourceTopic: "draft", sourceCommit, sourceTree, sourceAuthorityDigest: source.authorityDigest,
    baseCommit, targetCommit, targetTree, expectedDigest: null };
  const leaseArgs = { store, scope: { project, repository, spec, topic: null }, requestHash: entry.requestHash,
    ref: `refs/heads/${canonical}`, baseCommit, targetCommit };
  return { root, bare, cwd, file, store, stores, canonical, topic, worktree, project, repository, spec, sourceCommit, targetCommit, entry, leaseArgs };
}

for (const driver of ["sqlite", "jsonl"]) {
  test(`${driver}: pending transfer blocks legacy fallback and confirms exact source after push`, async (t) => {
    const f = await fixture(t, driver);
    await withAuthorityRunnerLease(f.leaseArgs, async (lease) => {
      const reserved = await reserveBddTransfer({ store: f.store, worktree: f.worktree, lease, ...f.entry });
      assert.equal(reserved.ok, true, JSON.stringify(reserved));
      assert.equal((await reserveBddTransfer({ store: f.store, worktree: f.worktree, lease, ...f.entry })).reused, true);
      const frozen = await f.store.getScopedAuthority("bdd", f.leaseArgs.scope, hash("0"));
      const altered = await f.store.compareAndSetScopedAuthority("bdd", f.leaseArgs.scope, hash("0"), frozen.digest,
        { ...frozen.value, decisions: frozen.value.decisions.slice(0, -1) });
      assert.equal(altered.ok, true);
      assert.equal((await reserveBddTransfer({ store: f.store, worktree: f.worktree, lease, ...f.entry })).ok, false);
      assert.equal((await f.store.compareAndSetScopedAuthority("bdd", f.leaseArgs.scope, hash("0"), altered.digest, frozen.value)).ok, true);
      assert.equal((await readBddCoverageAuthority({ store: f.store, project: f.project, spec: f.spec, topic: null,
        worktree: { ...f.worktree, head: f.entry.baseCommit } })).reason, "pending");
      assert.equal((await readBddCoverageAuthority({ store: f.store, project: f.project, spec: f.spec, topic: "draft",
        worktree: { ...f.worktree, head: f.sourceCommit } })).reason, "pending");
      const source = await readReservedBddSource({ store: f.store, ...f.entry, worktree: f.worktree, lease });
      assert.equal(source.ok, true, JSON.stringify(source));
      assert.deepEqual(source.map, map("c"));
      assert.equal((await readReservedBddSource({ store: f.store, ...f.entry, worktree: f.worktree, lease: {} })).ok, false);
      const revoked = await revokeTrustedBddCoverage({ store: f.store, project: f.project, spec: f.spec, topic: "draft",
        worktree: f.worktree, commit: f.sourceCommit, reviewer, requestHash: hash("3"), expectedDigest: f.entry.sourceAuthorityDigest });
      assert.equal(revoked.code, "BDD_TRANSFER_PENDING");
      assert.equal((await confirmBddTransfer({ store: f.store, ...f.entry, worktree: f.worktree, lease })).ok, false);
      await lease.runPush(() => git(f.cwd, "push", "origin", `${f.canonical}:${f.canonical}`));
      // Even after the Git push and before the journal is confirmed, the new
      // coverage cannot be mistaken for a pre-journal canonical legacy map.
      assert.equal((await readBddCoverageAuthority({ store: f.store, project: f.project, spec: f.spec, topic: null,
        worktree: { ...f.worktree, head: f.targetCommit } })).reason, "pending");
      const confirmed = await confirmBddTransfer({ store: f.store, ...f.entry, worktree: f.worktree, lease });
      assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
      assert.equal((await readBddCoverageAuthority({ store: f.store, project: f.project, spec: f.spec, topic: null,
        worktree: { ...f.worktree, head: f.targetCommit } })).status, "trusted");
      assert.equal((await readBddCoverageAuthority({ store: f.store, project: f.project, spec: f.spec, topic: "draft",
        worktree: { ...f.worktree, head: f.sourceCommit } })).status, "trusted");
      assert.equal((await confirmBddTransfer({ store: f.store, ...f.entry, worktree: f.worktree, lease })).reused, true);
      assert.equal((await reserveBddTransfer({ store: f.store, worktree: f.worktree, lease, ...f.entry })).code, "BDD_TRANSFER_ALREADY_CONFIRMED");
    });
  });

  test(`${driver}: exact owner cancel before push restores legacy without manufacturing approval`, async (t) => {
    const f = await fixture(t, driver);
    await withAuthorityRunnerLease(f.leaseArgs, async (lease) => {
      assert.equal((await reserveBddTransfer({ store: f.store, worktree: f.worktree, lease, ...f.entry })).ok, true);
      const wrong = await cancelBddTransfer({ store: f.store, worktree: f.worktree, lease, ...f.entry, reviewer: hash("e") });
      assert.equal(wrong.ok, false);
      const result = await cancelBddTransfer({ store: f.store, worktree: f.worktree, lease, ...f.entry });
      assert.equal(result.ok, true, JSON.stringify(result));
      const legacy = await readBddCoverageAuthority({ store: f.store, project: f.project, spec: f.spec, topic: null,
        worktree: { ...f.worktree, head: f.entry.baseCommit } });
      assert.equal(legacy.status, "legacy");
      assert.deepEqual(legacy.map, map("b"));
      assert.equal((await readBddCoverageAuthority({ store: f.store, project: f.project, spec: f.spec, topic: "draft",
        worktree: { ...f.worktree, head: f.sourceCommit } })).status, "trusted");
      assert.equal((await reserveBddTransfer({ store: f.store, worktree: f.worktree, lease, ...f.entry })).code, "BDD_TRANSFER_CANCELLED");
    });
  });

  for (const uncertainPush of [false, true]) {
    test(`${driver}: partial source barrier ${uncertainPush ? "cannot cancel an uncertain push" : "releases without overwriting newer canonical decisions"}`, async (t) => {
      const f = await fixture(t, driver);
      const guarded = f.store.compareAndSetScopedAuthorityWithGuards.bind(f.store);
      let raced, revoked, cancelling = false;
      f.store.compareAndSetScopedAuthorityWithGuards = async (args) => {
        if (cancelling && !revoked && args.kind === "bdd" && args.scope.topic === "draft") {
          revoked = await revokeTrustedBddCoverage({ store: f.store, project: f.project, spec: f.spec, topic: null,
            worktree: f.worktree, commit: f.entry.baseCommit, reviewer, requestHash: hash("5"), expectedDigest: raced.authorityDigest });
        }
        const result = await guarded(args);
        if (!raced && result.ok && args.kind === "bdd" && args.scope.topic === "draft" && args.value.decisions.at(-1).state === "pending") {
          raced = await recordTrustedBddCoverage({ store: f.store, project: f.project, spec: f.spec, topic: null,
            worktree: f.worktree, commit: f.entry.baseCommit, reviewer, requestHash: hash("4"), expectedDigest: null });
        }
        return result;
      };
      await withAuthorityRunnerLease(f.leaseArgs, async (lease) => {
        const reservation = await reserveBddTransfer({ store: f.store, worktree: f.worktree, lease, ...f.entry });
        assert.equal(raced.ok, true, JSON.stringify(raced));
        assert.equal(reservation.code, "BDD_TRANSFER_CONFLICT");
        assert.equal((await readBddCoverageAuthority({ store: f.store, project: f.project, spec: f.spec, topic: "draft",
          worktree: { ...f.worktree, head: f.sourceCommit } })).reason, "pending");
        await assert.rejects(withAuthorityRunnerLease(f.leaseArgs, async () => {}), { code: "AUTHORITY_RUNNER_BUSY" });
      });
      const operation = withAuthorityRunnerLease(f.leaseArgs, async (lease) => {
        if (uncertainPush) {
          await assert.rejects(lease.runPush(async () => { throw new Error("push outcome unknown"); }));
          assert.equal((await cancelBddTransfer({ store: f.store, worktree: f.worktree, lease, ...f.entry })).code,
            "AUTHORITY_RUNNER_RECONCILE_REQUIRED");
          return;
        }
        cancelling = true;
        const staleCancel = await cancelBddTransfer({ store: f.store, worktree: f.worktree, lease, ...f.entry });
        assert.equal(revoked.ok, true, JSON.stringify(revoked));
        assert.equal(staleCancel.code, "BDD_TRANSFER_CONFLICT");
        const cancelled = await cancelBddTransfer({ store: f.store, worktree: f.worktree, lease, ...f.entry });
        assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
        const source = await readBddCoverageAuthority({ store: f.store, project: f.project, spec: f.spec, topic: "draft",
          worktree: { ...f.worktree, head: f.sourceCommit } });
        assert.equal(source.status, "trusted");
        assert.equal(source.authorityDigest, f.entry.sourceAuthorityDigest);
        const canonical = await readBddCoverageAuthority({ store: f.store, project: f.project, spec: f.spec, topic: null,
          worktree: { ...f.worktree, head: f.entry.baseCommit } });
        assert.equal(canonical.reason, "revoked");
        assert.equal(canonical.authorityDigest, revoked.authorityDigest);
        assert.equal((await f.store.getScopedAuthority("bdd-transfer", f.leaseArgs.scope, f.entry.requestHash)).value.state, "cancelled");
      });
      if (uncertainPush) await assert.rejects(operation, { code: "AUTHORITY_RUNNER_RECONCILE_REQUIRED" });
      else await operation;
    });
  }

  test(`${driver}: owner review of a topic survives push and can be retried exactly`, async (t) => {
    const f = await fixture(t, driver);
    await git(f.cwd, "checkout", f.topic);
    const criteria = path.join(f.cwd, ".specs", "demo", "ACCEPTANCE_CRITERIA.md");
    await writeFile(criteria, replaceCoverageRegion("# Criteria\n", map("e")));
    await git(f.cwd, "add", "."); await git(f.cwd, "commit", "-m", "new owner topic review");
    const targetCommit = await git(f.cwd, "rev-parse", "HEAD");
    const targetTree = await git(f.cwd, "rev-parse", `${targetCommit}:.specs/demo`);
    const entry = { project: f.project, repository: f.repository, spec: f.spec, topic: "draft", requestHash: hash("7"), reviewer,
      baseCommit: f.sourceCommit, targetCommit, targetTree, expectedDigest: f.entry.sourceAuthorityDigest };
    const leaseArgs = { store: f.store, scope: { project: f.project, repository: f.repository, spec: f.spec, topic: "draft" },
      requestHash: entry.requestHash, ref: `refs/heads/${f.topic}`, baseCommit: entry.baseCommit, targetCommit };
    await withAuthorityRunnerLease(leaseArgs, async (lease) => {
      assert.equal((await reserveBddReview({ store: f.store, worktree: f.worktree, lease, ...entry })).ok, true);
      assert.equal((await reserveBddReview({ store: f.store, worktree: f.worktree, lease, ...entry })).reused, true);
      const frozen = await f.store.getScopedAuthority("bdd", leaseArgs.scope, hash("0"));
      const altered = await f.store.compareAndSetScopedAuthority("bdd", leaseArgs.scope, hash("0"), frozen.digest,
        { ...frozen.value, decisions: frozen.value.decisions.slice(0, -1) });
      assert.equal(altered.ok, true);
      assert.equal((await reserveBddReview({ store: f.store, worktree: f.worktree, lease, ...entry })).ok, false);
      assert.equal((await f.store.compareAndSetScopedAuthority("bdd", leaseArgs.scope, hash("0"), altered.digest, frozen.value)).ok, true);
      assert.equal((await readBddCoverageAuthority({ store: f.store, project: f.project, spec: f.spec, topic: "draft",
        worktree: { ...f.worktree, head: f.sourceCommit } })).reason, "pending");
      assert.equal((await confirmBddReview({ store: f.store, worktree: f.worktree, lease, ...entry })).ok, false);
      await lease.runPush(() => git(f.cwd, "push", "origin", `${f.topic}:${f.topic}`));
      assert.equal((await readBddCoverageAuthority({ store: f.store, project: f.project, spec: f.spec, topic: "draft",
        worktree: { ...f.worktree, head: targetCommit } })).reason, "pending");
      const confirmed = await confirmBddReview({ store: f.store, worktree: f.worktree, lease, ...entry });
      assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
      const read = await readBddCoverageAuthority({ store: f.store, project: f.project, spec: f.spec, topic: "draft",
        worktree: { ...f.worktree, head: targetCommit } });
      assert.equal(read.status, "trusted");
      assert.deepEqual(read.map, map("e"));
      assert.equal((await confirmBddReview({ store: f.store, worktree: f.worktree, lease, ...entry })).reused, true);
      assert.equal((await reserveBddReview({ store: f.store, worktree: f.worktree, lease, ...entry })).code, "BDD_REVIEW_ALREADY_CONFIRMED");
    });
  });

  test(`${driver}: cancel of a prepared topic review preserves the earlier owner decision`, async (t) => {
    const f = await fixture(t, driver);
    await git(f.cwd, "checkout", f.topic);
    const criteria = path.join(f.cwd, ".specs", "demo", "ACCEPTANCE_CRITERIA.md");
    await writeFile(criteria, replaceCoverageRegion("# Criteria\n", map("e")));
    await git(f.cwd, "add", "."); await git(f.cwd, "commit", "-m", "new owner topic review");
    const targetCommit = await git(f.cwd, "rev-parse", "HEAD");
    const targetTree = await git(f.cwd, "rev-parse", `${targetCommit}:.specs/demo`);
    const entry = { project: f.project, repository: f.repository, spec: f.spec, topic: "draft", requestHash: hash("8"), reviewer,
      baseCommit: f.sourceCommit, targetCommit, targetTree, expectedDigest: f.entry.sourceAuthorityDigest };
    const leaseArgs = { store: f.store, scope: { project: f.project, repository: f.repository, spec: f.spec, topic: "draft" },
      requestHash: entry.requestHash, ref: `refs/heads/${f.topic}`, baseCommit: entry.baseCommit, targetCommit };
    await withAuthorityRunnerLease(leaseArgs, async (lease) => {
      assert.equal((await reserveBddReview({ store: f.store, worktree: f.worktree, lease, ...entry })).ok, true);
      assert.equal((await cancelBddReview({ store: f.store, worktree: f.worktree, lease, ...entry })).ok, true);
      const old = await readBddCoverageAuthority({ store: f.store, project: f.project, spec: f.spec, topic: "draft",
        worktree: { ...f.worktree, head: f.sourceCommit } });
      assert.equal(old.status, "trusted");
      assert.deepEqual(old.map, map("c"));
      assert.equal((await reserveBddReview({ store: f.store, worktree: f.worktree, lease, ...entry })).ok, false);
    });
  });

  for (const failAt of ["intent", "source-barrier", "target-barrier", "target-authority", "reservation-confirm"]) {
    test(`${driver}: exact transfer resumes after ${failAt} persistence failure and store reopen`, async (t) => {
      const f = await fixture(t, driver);
      const originalGuarded = f.store.compareAndSetScopedAuthorityWithGuards.bind(f.store);
      const originalCas = f.store.compareAndSetScopedAuthority.bind(f.store);
      let guardedCalls = 0, injected = false;
      f.store.compareAndSetScopedAuthorityWithGuards = async (args) => {
        const result = await originalGuarded(args);
        if (result.ok && !injected && ((failAt === "source-barrier" && ++guardedCalls === 1) ||
            (failAt === "target-barrier" && ++guardedCalls === 2) ||
            (failAt === "target-authority" && args.kind === "bdd" && args.scope.topic === null && args.value.decisions.at(-1).state === "approved"))) {
          injected = true;
          throw new Error("injected failure after durable write");
        }
        return result;
      };
      f.store.compareAndSetScopedAuthority = async (...args) => {
        if (!injected && failAt === "intent" && args[0] === "bdd-transfer" && args[4]?.state === "intent") {
          const result = await originalCas(...args);
          if (result.ok) { injected = true; throw new Error("injected failure after durable intent"); }
          return result;
        }
        if (!injected && failAt === "reservation-confirm" && args[0] === "bdd-transfer" && args[4]?.state === "confirmed") {
          injected = true;
          throw new Error("injected failure before reservation confirmation");
        }
        return originalCas(...args);
      };
      const afterPush = ["target-authority", "reservation-confirm"].includes(failAt);
      await withAuthorityRunnerLease(f.leaseArgs, async (lease) => {
        const reserved = await reserveBddTransfer({ store: f.store, worktree: f.worktree, lease, ...f.entry });
        if (!afterPush) {
          assert.equal(reserved.ok, false);
          return;
        }
        assert.equal(reserved.ok, true, JSON.stringify(reserved));
        await lease.runPush(() => git(f.cwd, "push", "origin", `${f.canonical}:${f.canonical}`));
        const failed = await confirmBddTransfer({ store: f.store, ...f.entry, worktree: f.worktree, lease });
        assert.equal(failed.ok, false);
      });
      assert.equal(injected, true);
      await f.store.close();
      const reopened = await createStore({ file: f.file, driver });
      f.stores.push(reopened);
      const recoveredIntent = await reopened.getScopedAuthority("bdd-transfer", f.leaseArgs.scope, f.entry.requestHash);
      assert.equal(recoveredIntent.status, "present");
      assert.equal(recoveredIntent.value.baseCommit, f.entry.baseCommit);
      assert.equal(recoveredIntent.value.targetCommit, f.entry.targetCommit);
      assert.equal(recoveredIntent.value.sourceAuthorityDigest, f.entry.sourceAuthorityDigest);
      await withAuthorityRunnerLease({ ...f.leaseArgs, store: reopened }, async (lease) => {
        if (!afterPush) {
          const resumed = await reserveBddTransfer({ store: reopened, worktree: f.worktree, lease, ...f.entry });
          assert.equal(resumed.ok, true, JSON.stringify(resumed));
          await lease.runPush(() => git(f.cwd, "push", "origin", `${f.canonical}:${f.canonical}`));
        }
        const confirmed = await confirmBddTransfer({ store: reopened, ...f.entry, worktree: f.worktree, lease });
        assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
        assert.equal((await readBddCoverageAuthority({ store: reopened, project: f.project, spec: f.spec, topic: null,
          worktree: { ...f.worktree, head: f.targetCommit } })).status, "trusted");
        assert.equal((await readBddCoverageAuthority({ store: reopened, project: f.project, spec: f.spec, topic: "draft",
          worktree: { ...f.worktree, head: f.sourceCommit } })).status, "trusted");
      });
    });
  }
}
