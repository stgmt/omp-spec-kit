import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { startService } from "../../src/service/index.js";
import { GitClient } from "../../src/service/git.js";
import { repositoryBindingId } from "../../src/service/migration-snapshot.js";
import { withAuthorityRunnerLease } from "../../src/service/authority-runner.js";
import { confirmSemanticReview, semanticAuthorityKey } from "../../src/service/semantic-authority.js";
import { seedSpecBranch } from "./lib/spec-repo.mjs";
import { serviceKernelFixture } from "./lib/service-kernel-fixture.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";
import { holdAuthorityLock } from "./lib/hold-authority-lock.mjs";
import { withDefaultReviewBrief } from "../helpers/review-brief.mjs";

const exec = promisify(execFile);
const git = async (cwd, ...args) => (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();
const project = "stgmt/alpha", spec = "authority-edges";

async function fixture(t, { active = false, ready = false, driver = null } = {}) {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "authority-edges-"));
  const auth = await startMigrationAuthMock();
  let service;
  t.after(async () => {
    service?.sync?.stop(); service?.store?.close?.();
    if (service?.server) { service.server.closeAllConnections?.(); await new Promise((resolve) => service.server.close(resolve)); }
    await auth.close();
    await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const bare = path.join(base, "specs.git");
  await git(base, "init", "--bare", "--initial-branch=main", bare);
  const files = await serviceKernelFixture(spec);
  files["README.md"] = `# Example\n\nStatus: ${active ? "ACTIVE" : "DRAFT"}\nVersion: 8.0.0\n`;
  if (ready) {
    const filename = `${spec}-user-stories.feature`;
    const changed = files[filename].replace("@id:SCEN-pure-read-only-boundary", "@spec-ready @id:SCEN-pure-read-only-boundary");
    assert.notEqual(changed, files[filename]);
    files[filename] = changed;
  }
  await seedSpecBranch(bare, { project, spec, files });
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  service = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0,
    identity: { name: "spec-bot", email: "bot@example.invalid" }, logger: () => {}, env: { ...process.env,
      SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789",
      SPEC_REGISTRY_PROJECTION: "0", SPEC_REGISTRY_FETCH_TTL_MS: "0",
      ...(driver ? { SPEC_REGISTRY_STORE_DRIVER: driver } : {}) } });
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
  const call = async (name, args, token = auth.owner) => {
    args = withDefaultReviewBrief(args);
    const response = await fetch(`http://127.0.0.1:${service.server.address().port}/mcp`, { method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    return (await response.json()).result.structuredContent;
  };
  const prepareReview = async (requestId, topic = null) => {
    const request = { intent: "reviewSemantic", project, spec, ...(topic ? { topic } : {}), requestId,
      reason: "Owner reviews the specification", clientContext: requestId };
    const targets = await call("spec_patch", { ...request, dryRun: true });
    assert.equal(targets.data?.outcome, "REVIEW_TARGETS", JSON.stringify(targets));
    const decisions = targets.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Reviewed by owner" }));
    const proposed = { ...request, decisions };
    const required = await call("spec_patch", { ...proposed, dryRun: true });
    assert.equal(required.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(required));
    const receipts = [];
    for (const selector of required.error.requiredSelectors) {
      const guide = await call("spec_catalog", { view: "instruction", ...selector, project, spec, ...(topic ? { topic } : {}),
        snapshot: required.error.instructionSnapshot, clientContext: request.clientContext });
      assert.equal(guide.ok, true, JSON.stringify(guide));
      receipts.push(guide.data.receipt);
    }
    const supplied = { ...proposed, instructionReceipts: receipts };
    const preview = await call("spec_patch", { ...supplied, dryRun: true });
    assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
    return { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false };
  };
  return { service, bare, call, prepareReview };
}

test("invalid BDD authority blocks publication even after owner semantic review", { timeout: 60000 }, async (t) => {
  const { service, bare, call, prepareReview } = await fixture(t, { active: true, ready: true });
  const applied = await call("spec_patch", await prepareReview("publication-review"));
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const scope = { project, repository: repositoryBindingId(worktree.repoUrl), spec, topic: null };
  const current = await service.store.getScopedAuthority("bdd", scope, "0".repeat(64));
  assert.equal(current.status, "missing");
  const record = { schema: "omp-spec-kit/bdd-authority@1", scope, decisions: [{ state: "revoked",
    sectionSha256: "a".repeat(64), commit: worktree.head, reviewer: "b".repeat(64), requestHash: "c".repeat(64) }] };
  assert.equal((await service.store.compareAndSetScopedAuthority("bdd", scope, "0".repeat(64), null, record)).ok, true);
  const readiness = await call("spec_inspect", { project, spec, check: "readiness" });
  assert.equal(readiness.data?.semanticReview?.status, "current", JSON.stringify(readiness));
  assert.equal(readiness.data?.bddAuthority?.status, "invalid", JSON.stringify(readiness));
  const publication = await service.publisher.publishSpec(project, spec);
  assert.equal(publication.code, "BDD_COVERAGE_INCOMPLETE", JSON.stringify(publication));
  assert.equal(await git(bare, "tag", "-l"), "");
});

test("held review is pending at MCP and cannot confirm against a different remote commit", { timeout: 60000 }, async (t) => {
  const { service, bare, call, prepareReview } = await fixture(t);
  const apply = await prepareReview("held-review");
  const initialHead = await git(bare, "rev-parse", `refs/heads/spec-${spec}`);
  const compare = service.store.compareAndSetScopedAuthority.bind(service.store);
  const guarded = service.store.compareAndSetScopedAuthorityWithGuards.bind(service.store);
  let reservation;
  service.store.compareAndSetScopedAuthorityWithGuards = async (entry) => {
    if (entry.kind === "semantic-transfer" && entry.value?.state === "locked") reservation = entry;
    return guarded(entry);
  };
  service.store.compareAndSetScopedAuthority = async (kind, scope, key, digest, value) => {
    if (kind === "authority-runner" && value?.phase === "pushing") throw new Error("stop before push");
    return compare(kind, scope, key, digest, value);
  };
  const stopped = await call("spec_patch", apply);
  service.store.compareAndSetScopedAuthority = compare;
  service.store.compareAndSetScopedAuthorityWithGuards = guarded;
  assert.equal(stopped.error?.code, "CONFLICT", JSON.stringify(stopped));
  assert.ok(reservation, "the test must acquire a real held barrier");
  const readiness = await call("spec_inspect", { project, spec, check: "readiness" });
  assert.equal(readiness.data?.semanticReview?.status, "pending", JSON.stringify(readiness));
  const saved = await service.store.getScopedAuthority("semantic-transfer", reservation.scope, reservation.key);
  assert.equal(saved.value.state, "locked");
  assert.notEqual(saved.value.targetCommit, initialHead);
  const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const heldRunner = await service.store.getScopedAuthority("authority-runner", reservation.scope, reservation.key);
  assert.equal(heldRunner.status, "present");
  // Simulate the original server process having died after the held review
  // was journaled: the lease is durably bound to its full Git operation.
  const deadOwner = await service.store.compareAndSetScopedAuthority("authority-runner", reservation.scope, reservation.key,
    heldRunner.digest, { ...heldRunner.value, pid: 0x7fffffff });
  assert.equal(deadOwner.ok, true);
  const result = await withAuthorityRunnerLease({ store: service.store, scope: reservation.scope, requestHash: reservation.key,
    ref: `refs/heads/spec-${spec}`, baseCommit: saved.value.baseCommit, targetCommit: saved.value.targetCommit,
    targetTree: heldRunner.value.targetTree, targetKind: heldRunner.value.targetKind ?? "spec", tag: heldRunner.value.tag ?? null, worktree },
  (lease) => confirmSemanticReview({ store: service.store, project, spec, worktree, requestHash: reservation.key,
    reviewer: saved.value.reviewer, lease }));
  assert.equal(result.code, "SEMANTIC_REVIEW_REMOTE_MISMATCH", JSON.stringify(result));
  assert.equal((await service.store.getScopedAuthority("semantic", reservation.scope, semanticAuthorityKey())).status, "missing");
  assert.equal(await git(bare, "rev-parse", `refs/heads/spec-${spec}`), initialHead);
});

test("transfer recovery refuses a different snapshot and only the original request can cancel", { timeout: 60000 }, async (t) => {
  const { service, bare, call, prepareReview } = await fixture(t);
  const topic = "draft";
  const branch = await call("spec_branch", { action: "create", project, spec, topic });
  assert.equal(branch.ok, true, JSON.stringify(branch));
  const reviewed = await call("spec_patch", await prepareReview("topic-review", topic));
  assert.equal(reviewed.data?.outcome, "APPLIED", JSON.stringify(reviewed));
  const request = { action: "merge", project, spec, topic, transferReviews: true, requestId: "transfer-exact" };
  const before = await git(bare, "rev-parse", `refs/heads/spec-${spec}`);
  const compare = service.store.compareAndSetScopedAuthority.bind(service.store);
  service.store.compareAndSetScopedAuthority = async (kind, scope, key, digest, value) => {
    if (kind === "authority-runner" && value?.phase === "pushing") throw new Error("stop transfer before push");
    return compare(kind, scope, key, digest, value);
  };
  const stopped = await call("spec_branch", request);
  service.store.compareAndSetScopedAuthority = compare;
  assert.ok(["GIT_MERGE_FAILED", "AUTHORITY_RUNNER_UNAVAILABLE"].includes(stopped.error?.code), JSON.stringify(stopped));
  const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const scope = { project, repository: repositoryBindingId(worktree.repoUrl), spec, topic: null };
  // The runner journal retains the prepared merge commit even after the
  // checkout is restored to base on interruption.
  const runnerRow = service.store.db.prepare(`SELECT record_key FROM scoped_authority_records
    WHERE kind='authority-runner' AND project=? AND spec=? AND topic=''`).get(project, spec);
  assert.ok(runnerRow?.record_key, "the interrupted transfer must journal its runner");
  const runner = await service.store.getScopedAuthority("authority-runner", scope, runnerRow.record_key);
  const target = runner.value?.targetCommit ?? await git(worktree.cwd, "rev-parse", "HEAD");
  assert.notEqual(target, before);
  const authorityBefore = await service.store.getScopedAuthority("semantic", scope, semanticAuthorityKey());
  for (const requestId of [undefined, "different-request"]) {
    const cancel = await call("spec_branch", { ...request, action: "cancelTransfer", requestId });
    assert.equal(cancel.ok, false, JSON.stringify(cancel));
    assert.ok(["INVALID_REQUEST", "BRANCH_TRANSFER_NOT_FOUND"].includes(cancel.error?.code), JSON.stringify(cancel));
    assert.deepEqual(await service.store.getScopedAuthority("semantic", scope, semanticAuthorityKey()), authorityBefore);
    assert.equal(await git(bare, "rev-parse", `refs/heads/spec-${spec}`), before);
  }
  const showBytes = GitClient.prototype.showBytes;
  let injected = false;
  GitClient.prototype.showBytes = async function (commit, file, options) {
    const bytes = await showBytes.call(this, commit, file, options);
    if (commit === target && file === `.specs/${spec}/FR.md`) {
      injected = true;
      return Buffer.concat([bytes, Buffer.from("\nAn unreviewed snapshot change.\n")]);
    }
    return bytes;
  };
  let recovered;
  try { recovered = await call("spec_branch", request); }
  finally { GitClient.prototype.showBytes = showBytes; }
  assert.equal(injected, true, "the test must alter the reconstructed snapshot used by recovery");
  assert.equal(recovered.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(recovered));
  assert.equal(await git(bare, "rev-parse", `refs/heads/spec-${spec}`), before);
  assert.deepEqual(await service.store.getScopedAuthority("semantic", scope, semanticAuthorityKey()), authorityBefore);
});

test("a locked preservation receipt becomes a retryable MCP refusal instead of an absent receipt", { timeout: 60000 }, async (t) => {
  const { service, bare, call } = await fixture(t);
  const topic = "preservation-lock";
  const branch = await call("spec_branch", { action: "create", project, spec, topic });
  assert.equal(branch.ok, true, JSON.stringify(branch));
  const external = path.join(path.dirname(bare), "external-preservation");
  await git(path.dirname(bare), "clone", "--branch", branch.data.branch, bare, external);
  const readme = path.join(external, ".specs", spec, "README.md");
  await writeFile(readme, `${await readFile(readme, "utf8")}\nTopic change.\n`);
  await git(external, "add", ".");
  await git(external, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "topic update");
  await git(external, "push", "origin", `HEAD:refs/heads/${branch.data.branch}`);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });
  const before = await git(bare, "rev-parse", `refs/heads/spec-${spec}`);
  const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const scope = { project, repository: repositoryBindingId(worktree.repoUrl), spec, topic };
  const receipt = { ...scope, requestHash: "1".repeat(64), sourceSnapshot: "2".repeat(64), mappingHash: "3".repeat(64),
    baseCommit: before, targetCommit: await git(external, "rev-parse", "HEAD"), targetTree: "4".repeat(40),
    guideSetHash: "5".repeat(64), principal: "6".repeat(64) };
  assert.equal((await service.store.reservePreservedMigration(receipt)).ok, true);
  // SQLite authority is journaled in the registry DB (JSONL file locks are
  // not available for registry auth). Simulate the same busy lock outcome at
  // the store boundary and require the MCP merge to surface a retryable
  // refusal without consuming or dropping the pending receipt.
  const readPreserved = service.store.getPreservedMigration.bind(service.store);
  service.store.getPreservedMigration = async () => {
    throw Object.assign(new Error("authority store lock is held; retry later"), { code: "SEMANTIC_STORE_BUSY" });
  };
  const request = { action: "merge", project, spec, topic, requestId: "merge-with-locked-receipt" };
  let unavailable;
  try { unavailable = await call("spec_branch", request); }
  finally { service.store.getPreservedMigration = readPreserved; }
  assert.equal(unavailable.error?.code, "PRESERVATION_STORE_UNAVAILABLE", JSON.stringify(unavailable));
  assert.equal(unavailable.error?.causeCode, "SEMANTIC_STORE_BUSY");
  assert.equal(unavailable.error?.retryable, true);
  assert.equal(await git(bare, "rev-parse", `refs/heads/spec-${spec}`), before);
  assert.equal((await service.store.getPreservedMigration(scope, receipt.requestHash)).state, "pending");
  const retried = await call("spec_branch", request);
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.notEqual(await git(bare, "rev-parse", `refs/heads/spec-${spec}`), before);
});
