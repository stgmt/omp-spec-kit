import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { startService } from "../../src/service/index.js";
import { GitClient } from "../../src/service/git.js";
import { readBddCoverageAuthority } from "../../src/service/bdd-authority.js";
import { readSemanticReviewAuthority } from "../../src/service/semantic-authority.js";
import { repositoryBindingId } from "../../src/service/migration-snapshot.js";
import { noResetObstacles, protectedWorktreeDigest } from "../../src/service/worktree-safety.js";
import { seedSpecBranch } from "./lib/spec-repo.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";

const exec = promisify(execFile);
const project = "stgmt/alpha";
const spec = "combined-cancel";
const stories = `Feature: User stories
  @story:US-1
  Rule: Review proposed edits
    Actor: Author
    Goal: Inspect a diff
    Benefit: Avoid unexpected edits
    @id:SCEN-preview
    Scenario: Show a diff
      Given one current snapshot
      When the author previews an edit
      Then a diff is returned
`;
const cases = `Feature: Use cases
  @case:UC-1 @story:US-1
  Rule: Preview proposed edits
    Actor: Author
    Boundary: MCP
    Trigger: Preview request
    Precondition: A current snapshot exists
    Success: A diff is returned
    Step: check | Check the proposed references
    Branch: valid | check | The edit is valid | A diff is returned | end
    Branch: invalid | check | The anchor is broken | The proposal is refused | end
    ScenarioRef: valid | SCEN-preview
    ScenarioRef: invalid | SCEN-refusal
    @id:SCEN-refusal @feature1
    Scenario: Refuse an invalid edit
      Given a proposed edit with a broken anchor
      When the author previews it
      Then the proposal is refused
`;
const map = { schema: "omp-spec-kit/bdd-coverage@1", outcomes: {
  valid: { requirements: ["FR-1"], criteria: ["AC-1.1"], rule: "UC-1", outcome: "valid" },
  invalid: { requirements: ["FR-1"], criteria: ["AC-1.2"], rule: "UC-1", outcome: "invalid" },
}, scopes: { preview: { requirements: ["FR-1"], outcomes: ["valid", "invalid"] } } };

for (const outcome of ["resume-staged", "cancel-staged", "cancel-staged-different-head", "resume", "cancel", "cancel-move-interrupted"]) {
test(`exact MCP transfer can ${outcome} between simultaneous BDD and semantic barriers`, async (t) => {
  isolateGitEnvironment();
  const tempRoot = await realpath(tmpdir());
  const base = await mkdtemp(path.join(tempRoot, "spec-combined-cancel-"));
  const auth = await startMigrationAuthMock();
  let service;
  t.after(async () => {
    service?.sync?.stop(); service?.store?.close?.();
    if (service?.server) { service.server.closeAllConnections?.(); await new Promise((resolve) => service.server.close(resolve)); }
    await auth.close();
    const info = await lstat(base);
    assert.ok(info.isDirectory() && !info.isSymbolicLink());
    const target = await realpath(base);
    assert.equal(path.dirname(target), tempRoot);
    assert.ok(path.basename(target).startsWith("spec-combined-cancel-"));
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const bare = path.join(base, "specs.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  const fill = "A proposed change shows its exact effect before any edit is committed. ".repeat(5);
  await seedSpecBranch(bare, { project, spec, files: {
    "README.md": "# Review\n\nStatus: DRAFT\n",
    "REQUIREMENTS.md": `# Index\n\n${fill}\n`,
    "FR.md": "# Behavior\n\n## FR-1: Preview\n\nA proposal can be previewed.\n",
    "NFR.md": "# Quality\n\n## NFR-PERF-1: Latency\n\nRequest latency is bounded.\n",
    "ACCEPTANCE_CRITERIA.md": "# Criteria\n\n## AC-1.1: Valid preview\n\n**Covers:** FR-1\n\n## AC-1.2: Refused preview\n\n**Covers:** FR-1\n",
    "DESIGN.md": `# Design\n\n${fill}\n`, [`${spec}_SCHEMA.md`]: `# Schema\n\n${fill}\n`,
    "TASKS.md": "# Tasks\n\n## TASK-1: Implement preview\n\n**Status:** ready\n\n**Requirements:** FR-1\n\n**Coverage scope:** preview\n",
    [`${spec}-user-stories.feature`]: stories, [`${spec}-use-cases.feature`]: cases,
  } });
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  service = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0,
    identity: { name: "spec-bot", email: "bot@example.invalid" }, logger: () => {},
    env: { ...process.env, SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0", SPEC_REGISTRY_FETCH_TTL_MS: "0" } });
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
  const url = `http://127.0.0.1:${service.server.address().port}/mcp`;
  const call = async (name, args, token = auth.owner) => {
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const body = await response.json();
    assert.ok(body.result?.structuredContent, JSON.stringify(body.error));
    return body.result.structuredContent;
  };
  const guided = async (args) => {
    if (args.intent === "reviewSemantic" && Array.isArray(args.decisions) && args.decisions.length > 0 && !Array.isArray(args.reviewBrief)) {
      args = { ...args, reviewBrief: args.decisions.map((decision) => ({ id: decision.id,
        line: decision.decision === "reject"
          ? `Reject ${decision.id}: content reviewed in this flow is not accepted as written`
          : `Accept ${decision.id}: content reviewed in this flow is accepted as written` })) };
    }
    const requested = { project, spec, clientContext: "combined-owner", ...args };
    const required = await call("spec_patch", { ...requested, dryRun: true });
    assert.equal(required.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(required.error));
    const receipts = [];
    for (const selector of required.error.requiredSelectors) {
      const guide = await call("spec_catalog", { view: "instruction", ...selector, project, spec,
        ...(requested.topic ? { topic: requested.topic } : {}), snapshot: required.error.instructionSnapshot, clientContext: requested.clientContext });
      assert.equal(guide.ok, true, JSON.stringify(guide.error));
      receipts.push(guide.data.receipt);
    }
    const supplied = { ...requested, instructionReceipts: receipts };
    const preview = await call("spec_patch", { ...supplied, dryRun: true });
    assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview.error));
    return { supplied, preview };
  };
  const approveBdd = async (topic, requestId) => {
    const approval = await guided({ intent: "approveBddCoverage", ...(topic ? { topic } : {}), requestId,
      reason: "Owner reviews these BDD outcomes", map });
    const applied = await call("spec_patch", { ...approval.supplied, instructionPreview: approval.preview.data.instructionPreview,
      repositoryRootFingerprint: approval.preview.data.baseGenerationSha256, dryRun: false });
    assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
  };
  const approveSemantic = async (topic, requestId) => {
    const request = { intent: "reviewSemantic", project, spec, ...(topic ? { topic } : {}), requestId,
      reason: "Owner reviews current content", clientContext: "combined-owner" };
    const targets = await call("spec_patch", { ...request, dryRun: true });
    assert.equal(targets.data?.outcome, "REVIEW_TARGETS", JSON.stringify(targets.error));
    const approval = await guided({ ...request, decisions: targets.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Owner reviewed" })) });
    const applied = await call("spec_patch", { ...approval.supplied, instructionPreview: approval.preview.data.instructionPreview, dryRun: false });
    assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
  };

  await approveBdd(null, "canonical-bdd");
  await approveSemantic(null, "canonical-semantic");
  const topic = "reviewed-change";
  const branch = await call("spec_branch", { action: "create", project, spec, topic });
  assert.equal(branch.ok, true, JSON.stringify(branch.error));
  const external = path.join(base, "topic");
  await exec("git", ["clone", "--branch", branch.data.branch, bare, external]);
  const scenario = path.join(external, ".specs", spec, `${spec}-user-stories.feature`);
  await writeFile(scenario, (await readFile(scenario, "utf8")).replace("Then a diff is returned", "Then the selected diff is returned"));
  await exec("git", ["-C", external, "add", "."]);
  await exec("git", ["-C", external, "-c", "user.name=writer", "-c", "user.email=writer@example.invalid", "commit", "-m", "change reviewed example"]);
  await exec("git", ["-C", external, "push", "origin", `HEAD:refs/heads/${branch.data.branch}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });
  await approveBdd(topic, "topic-bdd");
  await approveSemantic(topic, "topic-semantic");
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });

  const canonicalRef = `refs/heads/spec-${spec}`;
  const topicRef = `refs/heads/${branch.data.branch}`;
  const baseCommit = (await exec("git", ["rev-parse", canonicalRef], { cwd: bare })).stdout.trim();
  const topicCommit = (await exec("git", ["rev-parse", topicRef], { cwd: bare })).stdout.trim();
  const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const originalCheckoutHead = (await exec("git", ["-C", worktree.cwd, "rev-parse", "HEAD"])).stdout.trim();
  const scope = { project, repository: repositoryBindingId(worktree.repoUrl), spec, topic: null };
  const readAll = async () => {
    const canonical = { ...worktree, head: baseCommit };
    const source = { ...worktree, head: topicCommit };
    const [canonicalBdd, topicBdd, canonicalSemantic, topicSemantic] = await Promise.all([
      readBddCoverageAuthority({ store: service.store, project, spec, topic: null, worktree: canonical }),
      readBddCoverageAuthority({ store: service.store, project, spec, topic, worktree: source }),
      readSemanticReviewAuthority({ store: service.store, project, spec, topic: null, worktree: canonical }),
      readSemanticReviewAuthority({ store: service.store, project, spec, topic, worktree: source }),
    ]);
    return { canonicalBdd, topicBdd, canonicalSemantic, topicSemantic };
  };
  const approved = await readAll();
  for (const state of Object.values(approved)) assert.equal(state.status, "trusted", JSON.stringify(state));
  assert.notDeepEqual(approved.canonicalBdd.map, approved.topicBdd.map, "topic review must approve the changed example");

  const merge = { action: "merge", project, spec, topic, transferReviews: true, transferCoverage: true, requestId: "combined-transfer" };
  const cancel = { ...merge, action: "cancelTransfer" };
  const isStaged = outcome === "resume-staged" || outcome.startsWith("cancel-staged");
  const scopedCas = service.store.compareAndSetScopedAuthority.bind(service.store);
  let stopBeforePush = true;
  let preparedIntent = null;
  service.store.compareAndSetScopedAuthority = async (kind, itemScope, key, digest, value) => {
    if (kind === "branch-transfer" && value?.state === "prepared") preparedIntent = value;
    if (!isStaged && stopBeforePush && kind === "authority-runner" && value?.phase === "pushing") {
      stopBeforePush = false; throw new Error("injected before transfer push");
    }
    return scopedCas(kind, itemScope, key, digest, value);
  };
  const gitRunBeforeCommit = GitClient.prototype.run;
  let stoppedAtCommit = false;
  if (isStaged) GitClient.prototype.run = async function (args, options) {
    if (!stoppedAtCommit && args.includes("commit") && args.includes("--no-edit")) {
      stoppedAtCommit = true; throw new Error("injected after the staged tree was saved");
    }
    return gitRunBeforeCommit.call(this, args, options);
  };
  let stopped;
  try { stopped = await call("spec_branch", merge); }
  finally { GitClient.prototype.run = gitRunBeforeCommit; }
  assert.equal(stopped.error?.code, isStaged ? "GIT_MERGE_FAILED" : "AUTHORITY_RUNNER_UNAVAILABLE", JSON.stringify(stopped.error));
  service.store.compareAndSetScopedAuthority = scopedCas;
  if (isStaged) {
    assert.equal(stoppedAtCommit, true);
    assert.ok(preparedIntent?.stagedTree && !preparedIntent.worktreeCommit);
    const note = path.join(worktree.cwd, "late-staged-note.txt");
    await writeFile(note, "Data created after the staged transfer.\n");
    if (outcome.startsWith("cancel-staged")) {
      const checkout = await realpath(worktree.cwd), fixture = await realpath(base);
      const relative = path.relative(fixture, checkout);
      assert.ok(relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
      assert.equal((await lstat(worktree.cwd)).isSymbolicLink(), false);
      const headRef = (await exec("git", ["-C", checkout, "symbolic-ref", "HEAD"])).stdout.trim();
      assert.match(headRef, /^refs\/heads\/work\/spec-/u);
      assert.notEqual(topicCommit, baseCommit);
      const firstHead = outcome === "cancel-staged" ? baseCommit : topicCommit;
      await exec("git", ["-C", checkout, "update-ref", headRef, firstHead, originalCheckoutHead]);
      const tracked = path.join(checkout, ".specs", spec, "FR.md");
      const trackedBefore = await readFile(tracked);
      const userBytes = Buffer.concat([trackedBefore, Buffer.from("\r\nUser's uncommitted bytes.\r\n")]);
      await writeFile(tracked, userBytes);
      const wrong = await call("spec_branch", { ...cancel, requestId: "other-staged-request" });
      assert.equal(wrong.error?.code, "BRANCH_TRANSFER_NOT_FOUND", JSON.stringify(wrong.error));
      const cancelled = await call("spec_branch", cancel);
      assert.equal(cancelled.ok, true, JSON.stringify(cancelled.error));
      assert.equal(cancelled.data.commit, null);
      assert.equal(cancelled.data.checkoutRestored, firstHead === baseCommit);
      if (firstHead !== baseCommit) {
        assert.equal(cancelled.data.worktree, worktree.cwd);
        assert.equal(cancelled.data.checkoutHead, firstHead);
        assert.equal(cancelled.data.expectedBase, baseCommit);
        assert.match(cancelled.data.next, /reconcile this checkout manually/iu);
      }
      assert.equal((await exec("git", ["-C", worktree.cwd, "cat-file", "-t", cancelled.data.recoveryRef])).stdout.trim(), "tree");
      assert.equal(await readFile(note, "utf8"), "Data created after the staged transfer.\n");
      assert.deepEqual(await readFile(tracked), userBytes);
      assert.equal((await exec("git", ["-C", checkout, "rev-parse", "HEAD"])).stdout.trim(), firstHead);
      const nextHead = firstHead === baseCommit ? topicCommit : baseCommit;
      await exec("git", ["-C", checkout, "update-ref", headRef, nextHead, firstHead]);
      const again = await call("spec_branch", cancel);
      assert.equal(again.ok, true, JSON.stringify(again.error));
      assert.equal(again.data.recoveryRef, cancelled.data.recoveryRef);
      assert.equal(again.data.checkoutRestored, nextHead === baseCommit);
      if (nextHead !== baseCommit) {
        assert.equal(again.data.worktree, worktree.cwd);
        assert.equal(again.data.checkoutHead, nextHead);
        assert.equal(again.data.expectedBase, baseCommit);
        assert.match(again.data.next, /reconcile this checkout manually/iu);
      }
      assert.deepEqual(await readFile(tracked), userBytes);
      assert.equal(await readFile(note, "utf8"), "Data created after the staged transfer.\n");
      assert.equal((await exec("git", ["-C", checkout, "rev-parse", "HEAD"])).stdout.trim(), nextHead);
      assert.equal((await exec("git", ["rev-parse", canonicalRef], { cwd: bare })).stdout.trim(), baseCommit);
      assert.equal((await exec("git", ["rev-parse", topicRef], { cwd: bare })).stdout.trim(), topicCommit);
      await exec("git", ["-C", checkout, "update-ref", headRef, originalCheckoutHead, nextHead]);
      await writeFile(tracked, trackedBefore);
      await rm(note);
      const fresh = await call("spec_branch", { ...merge, requestId: "fresh-after-staged-cancel" });
      assert.equal(fresh.ok, true, JSON.stringify(fresh.error));
      return;
    }
    const resumed = await call("spec_branch", merge);
    assert.equal(resumed.ok, true, JSON.stringify(resumed.error));
    const actual = resumed.data.commit;
    assert.equal((await exec("git", ["-C", worktree.cwd, "rev-parse", `${actual}^{tree}`])).stdout.trim(), preparedIntent.stagedTree);
    assert.equal((await exec("git", ["-C", worktree.cwd, "rev-parse", `${actual}^1`])).stdout.trim(), baseCommit);
    assert.equal((await exec("git", ["-C", worktree.cwd, "rev-parse", `${actual}^2`])).stdout.trim(), topicCommit);
    assert.equal((await exec("git", ["rev-parse", canonicalRef], { cwd: bare })).stdout.trim(), actual);
    assert.equal((await exec("git", ["-C", worktree.cwd, "rev-parse", "HEAD"])).stdout.trim(), originalCheckoutHead);
    assert.equal(await readFile(note, "utf8"), "Data created after the staged transfer.\n");
    return;
  }
  const commit = stopped.error?.commit ?? stopped.error?.targetCommit;
  assert.match(commit ?? "", /^[a-f0-9]{40,64}$/u, JSON.stringify(stopped.error));
  assert.equal((await exec("git", ["-C", worktree.cwd, "rev-parse", "HEAD"])).stdout.trim(), originalCheckoutHead);
  const message = (await exec("git", ["-C", worktree.cwd, "show", "-s", "--format=%B", commit])).stdout;
  const requestHash = /^Spec-Semantic-Transfer-Request-Hash: ([a-f0-9]{64})$/mu.exec(message)?.[1];
  assert.ok(requestHash);
  const pending = await readAll();
  assert.equal(pending.canonicalBdd.reason, "pending");
  assert.equal(pending.topicBdd.reason, "pending");
  assert.equal(pending.canonicalSemantic.status, "pending");
  assert.equal(pending.topicSemantic.status, "pending");
  if (outcome === "resume") {
    const note = path.join(worktree.cwd, "late-user-note.txt");
    await writeFile(note, "User data created after the interrupted transfer.\n");
    const resumed = await call("spec_branch", merge);
    assert.equal(resumed.ok, true, JSON.stringify(resumed.error));
    assert.equal(resumed.data.commit, commit);
    assert.equal((await exec("git", ["rev-parse", canonicalRef], { cwd: bare })).stdout.trim(), commit);
    assert.equal((await exec("git", ["-C", worktree.cwd, "rev-parse", "HEAD"])).stdout.trim(), originalCheckoutHead);
    assert.equal(await readFile(note, "utf8"), "User data created after the interrupted transfer.\n");
    const resumedTree = { ...worktree, head: commit };
    const bdd = await readBddCoverageAuthority({ store: service.store, project, spec, topic: null, worktree: resumedTree });
    const semantic = await readSemanticReviewAuthority({ store: service.store, project, spec, topic: null, worktree: resumedTree });
    assert.equal(bdd.status, "trusted", JSON.stringify(bdd));
    assert.equal(semantic.status, "trusted", JSON.stringify(semantic));
    return;
  }
  // Model an upgrade with a transfer prepared by the old implementation,
  // which did leave its merge commit in the managed checkout. This reset is
  // confined to the newly created synthetic fixture, before any user data is
  // added, and the legacy cancellation below must still preserve late edits.
  const fixture = await realpath(base);
  const checkout = await realpath(worktree.cwd);
  const insideFixture = path.relative(fixture, checkout);
  assert.ok(insideFixture && insideFixture !== ".." && !insideFixture.startsWith(`..${path.sep}`) && !path.isAbsolute(insideFixture));
  assert.equal((await exec("git", ["-C", checkout, "status", "--porcelain=v1", "--untracked-files=all"])).stdout, "");
  assert.equal((await exec("git", ["-C", checkout, "ls-files", "--others", "--ignored", "--exclude-standard"])).stdout, "");
  await exec("git", ["-C", checkout, "reset", "--hard", commit]);
  const legacy = await service.store.getScopedAuthority("branch-transfer", scope, requestHash);
  const legacyDigest = await protectedWorktreeDigest({ git: worktree.git, cwd: checkout, spec });
  assert.ok(legacyDigest);
  assert.equal((await scopedCas("branch-transfer", scope, requestHash, legacy.digest, { ...legacy.value, worktreeDigest: legacyDigest })).ok, true);

  const otherOwner = await call("spec_branch", cancel, auth.secondOwner);
  assert.equal(otherOwner.error?.code, "BRANCH_TRANSFER_NOT_FOUND", JSON.stringify(otherOwner.error));
  const differentPayload = await call("spec_branch", { ...cancel, transferCoverage: false });
  assert.equal(differentPayload.error?.code, "BRANCH_TRANSFER_NOT_FOUND", JSON.stringify(differentPayload.error));
  const writer = await call("spec_branch", cancel, auth.writer);
  assert.equal(writer.error?.code, "FORBIDDEN_ROLE", JSON.stringify(writer.error));

  const runner = await service.store.getScopedAuthority("authority-runner", scope, requestHash);
  assert.equal(runner.status, "present");
  const pushing = { ...runner.value, state: "held", phase: "pushing", pushMode: "bounded" };
  const injected = await scopedCas("authority-runner", scope, requestHash, runner.digest, pushing);
  assert.equal(injected.ok, true);
  const unknown = await call("spec_branch", cancel);
  assert.equal(unknown.error?.code, "AUTHORITY_RUNNER_RECONCILE_REQUIRED", JSON.stringify(unknown.error));
  assert.equal(unknown.error.phase, "pushing");
  const stillPending = await readAll();
  assert.equal(stillPending.canonicalBdd.reason, "pending");
  assert.equal(stillPending.topicBdd.reason, "pending");
  assert.equal(stillPending.canonicalSemantic.status, "pending");
  assert.equal(stillPending.topicSemantic.status, "pending");
  assert.deepEqual(stillPending, pending, "refused cancellation must not change either pending authority");
  assert.equal((await exec("git", ["rev-parse", canonicalRef], { cwd: bare })).stdout.trim(), baseCommit);
  assert.equal((await exec("git", ["rev-parse", topicRef], { cwd: bare })).stdout.trim(), topicCommit);
  assert.equal((await scopedCas("authority-runner", scope, requestHash, injected.digest, runner.value)).ok, true);

  const tracked = path.join(worktree.cwd, ".specs", spec, "NFR.md");
  const originalTracked = await readFile(tracked);
  const changedTracked = Buffer.concat([originalTracked, Buffer.from("\nPreserve this user change.\n")]);
  await writeFile(tracked, changedTracked);
  const untracked = path.join(worktree.cwd, "user-note.txt");
  const note = Buffer.from("The owner's file must remain byte-for-byte.\n");
  await writeFile(untracked, note);
  const guardedCas = service.store.compareAndSetScopedAuthorityWithGuards.bind(service.store);
  let interruptBddCancel = true;
  service.store.compareAndSetScopedAuthorityWithGuards = async (entry) => {
    if (interruptBddCancel && entry.kind === "bdd" && entry.scope.topic === null && entry.value?.decisions?.at(-1)?.state === "approved") {
      interruptBddCancel = false; throw new Error("injected after semantic cancellation before BDD cancellation");
    }
    return guardedCas(entry);
  };
  const partial = await call("spec_branch", cancel);
  assert.equal(partial.error?.code, "BDD_COVERAGE_UNAVAILABLE", JSON.stringify(partial.error));
  service.store.compareAndSetScopedAuthorityWithGuards = guardedCas;
  const midway = await readAll();
  assert.equal(midway.canonicalSemantic.status, "trusted");
  assert.equal(midway.topicSemantic.status, "trusted");
  assert.equal(midway.canonicalSemantic.digest, approved.canonicalSemantic.digest);
  assert.equal(midway.topicSemantic.digest, approved.topicSemantic.digest);
  assert.equal(midway.canonicalBdd.reason, "pending");
  assert.equal(midway.topicBdd.reason, "pending");
  assert.deepEqual(await readFile(tracked), changedTracked);
  assert.deepEqual(await readFile(untracked), note);
  assert.equal((await exec("git", ["rev-parse", canonicalRef], { cwd: bare })).stdout.trim(), baseCommit);
  assert.equal((await exec("git", ["rev-parse", topicRef], { cwd: bare })).stdout.trim(), topicCommit);
  assert.equal((await exec("git", ["-C", worktree.cwd, "rev-parse", `refs/omp-spec-kit/cancelled/${requestHash}`])).stdout.trim(), commit);

  const cancelled = await call("spec_branch", cancel);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled.error));
  assert.equal(cancelled.data.checkoutRestored, false);
  assert.equal(cancelled.data.commit, commit);
  assert.equal((await exec("git", ["-C", worktree.cwd, "rev-parse", cancelled.data.recoveryRef])).stdout.trim(), commit);
  const after = await readAll();
  for (const [name, state] of Object.entries(after)) {
    assert.equal(state.status, "trusted", `${name}: ${JSON.stringify(state)}`);
    assert.deepEqual(state.map, approved[name].map, `${name} must retain its original owner decision`);
    assert.equal(state.digest ?? state.authorityDigest, approved[name].digest ?? approved[name].authorityDigest, `${name} journal digest changed`);
  }
  assert.deepEqual(await readFile(tracked), changedTracked);
  assert.deepEqual(await readFile(untracked), note);
  const again = await call("spec_branch", cancel);
  assert.equal(again.ok, true, JSON.stringify(again.error));
  assert.equal(again.data.recoveryRef, cancelled.data.recoveryRef);
  assert.equal(again.data.checkoutRestored, false);
  await writeFile(tracked, originalTracked);
  await rm(untracked);
  const trackedRelative = `.specs/${spec}/NFR.md`;
  await exec("git", ["-C", worktree.cwd, "update-index", "--assume-unchanged", trackedRelative]);
  await writeFile(tracked, changedTracked);
  assert.equal((await exec("git", ["-C", worktree.cwd, "status", "--porcelain=v1"])).stdout, "");
  const hidden = await call("spec_branch", cancel);
  assert.equal(hidden.ok, true, JSON.stringify(hidden.error));
  assert.equal(hidden.data.checkoutRestored, false);
  assert.deepEqual(await readFile(tracked), changedTracked);
  assert.equal((await exec("git", ["-C", worktree.cwd, "rev-parse", "HEAD"])).stdout.trim(), commit);
  await exec("git", ["-C", worktree.cwd, "update-index", "--no-assume-unchanged", trackedRelative]);
  await writeFile(tracked, originalTracked);

  const ignored = path.join(worktree.cwd, "outside-ignored.txt");
  await writeFile(path.join(worktree.mirrorDir, "info", "exclude"), "outside-ignored.txt\n");
  await writeFile(ignored, "Ignored user data must survive cancellation.\n");
  assert.equal((await exec("git", ["-C", worktree.cwd, "status", "--porcelain=v1"])).stdout, "");
  const ignoredCancel = await call("spec_branch", cancel);
  assert.equal(ignoredCancel.ok, true, JSON.stringify(ignoredCancel.error));
  assert.equal(ignoredCancel.data.checkoutRestored, false);
  assert.equal(await readFile(ignored, "utf8"), "Ignored user data must survive cancellation.\n");
  assert.equal((await exec("git", ["-C", worktree.cwd, "rev-parse", "HEAD"])).stdout.trim(), commit);
  await rm(ignored);
  await writeFile(path.join(worktree.mirrorDir, "info", "exclude"), "outside-ignored.txt\nlate-ignored.txt\n");
  const beforeMove = await service.store.getScopedAuthority("branch-transfer", scope, requestHash);
  const currentDigest = await protectedWorktreeDigest({ git: worktree.git, cwd: worktree.cwd, spec });
  assert.equal(currentDigest, beforeMove.value.worktreeDigest, `legacy checkout digest mismatch: ${JSON.stringify({ currentDigest, saved: beforeMove.value.worktreeDigest })}`);
  assert.equal(await noResetObstacles({ git: worktree.git, cwd: worktree.cwd, target: baseCommit }), true);
  const gitRun = worktree.git.run.bind(worktree.git);
  if (outcome === "cancel-move-interrupted") {
    let moved = null;
    const lateBytes = Buffer.from("User data written during checkout retirement.\r\n");
    worktree.git.run = async (args, options) => {
      const result = await gitRun(args, options);
      if (!moved && args[0] === "worktree" && args[1] === "move" && args[2] === checkout) {
        moved = await realpath(args[3]);
        assert.equal(path.dirname(moved), await realpath(path.join(worktree.cwd, "..", "..", "retired-worktrees")));
        await writeFile(path.join(moved, "late-user-note.txt"), lateBytes);
        throw new Error("injected after successful checkout move");
      }
      return result;
    };
    let interrupted;
    try { interrupted = await call("spec_branch", cancel); }
    finally { worktree.git.run = gitRun; }
    assert.ok(moved, "fault injection must run after the actual Git move");
    assert.equal(interrupted.ok, false, JSON.stringify(interrupted));
    assert.equal(interrupted.error?.code, "SPEC_WORKTREE_STATE_UNKNOWN", JSON.stringify(interrupted.error));
    assert.equal(interrupted.error.retryable, false);
    assert.equal(interrupted.error.transferCancelled, true);
    assert.equal(interrupted.error.recoveryRef, cancelled.data.recoveryRef);
    assert.equal(interrupted.error.retainedCheckout?.worktree, moved);
    assert.equal(interrupted.error.worktree, undefined);
    assert.match(interrupted.error.next, /manually/iu);
    const claim = interrupted.error.retirementClaim;
    assert.equal(path.dirname(await realpath(claim)), await realpath(path.join(worktree.cwd, "..", "..", "retirement-pending")));
    assert.deepEqual(await readFile(path.join(moved, "late-user-note.txt")), lateBytes);
    assert.equal((await exec("git", ["--git-dir", worktree.mirrorDir, "rev-parse", cancelled.data.recoveryRef])).stdout.trim(), commit);
    assert.equal((await exec("git", ["rev-parse", canonicalRef], { cwd: bare })).stdout.trim(), baseCommit);
    assert.equal((await exec("git", ["rev-parse", topicRef], { cwd: bare })).stdout.trim(), topicCommit);
    const repeated = await call("spec_branch", cancel);
    assert.equal(repeated.error?.code, "SPEC_WORKTREE_STATE_UNKNOWN", JSON.stringify(repeated.error));
    assert.equal(repeated.error.retryable, false);
    assert.equal(repeated.error.transferCancelled, true);
    assert.equal(repeated.error.recoveryRef, cancelled.data.recoveryRef);
    assert.equal(repeated.error.retirementClaim, claim);
    assert.equal(repeated.error.retainedCheckout?.worktree, moved);
    assert.match(repeated.error.next, /manually/iu);
    assert.deepEqual(await readFile(path.join(moved, "late-user-note.txt")), lateBytes);
    const foreignOwner = await call("spec_branch", cancel, auth.secondOwner);
    assert.equal(foreignOwner.error?.code, "BRANCH_TRANSFER_NOT_FOUND", JSON.stringify(foreignOwner.error));
    assert.equal(foreignOwner.error.retainedCheckout, undefined);
    const claimBytes = await readFile(claim);
    try {
      const changedClaim = JSON.parse(claimBytes.toString("utf8"));
      changedClaim.destination = path.join(base, "unverified-destination");
      await writeFile(claim, `${JSON.stringify(changedClaim)}\n`);
      const unverified = await call("spec_branch", cancel);
      assert.equal(unverified.error?.code, "SPEC_WORKTREE_STATE_UNKNOWN", JSON.stringify(unverified.error));
      assert.equal(unverified.error.retainedCheckout, undefined);
      assert.equal(unverified.error.recoveryRef, cancelled.data.recoveryRef);
      assert.deepEqual(await readFile(path.join(moved, "late-user-note.txt")), lateBytes);
    } finally { await writeFile(claim, claimBytes); }
    return;
  }
  let addedDuringMove = false;
  worktree.git.run = async (args, options) => {
    if (args[0] === "branch" && args[1] === "-m") {
      addedDuringMove = true;
      await writeFile(path.join(worktree.cwd, "late-ignored.txt"), "A late user edit.\n");
    }
    return gitRun(args, options);
  };
  let clean;
  try { clean = await call("spec_branch", cancel); }
  finally { worktree.git.run = gitRun; }
  assert.equal(clean.ok, true, JSON.stringify(clean.error));
  assert.equal(clean.data.checkoutRestored, true);
  assert.equal(addedDuringMove, true);
  assert.equal(await readFile(path.join(clean.data.retainedCheckout.worktree, "late-ignored.txt"), "utf8"), "A late user edit.\n");
  assert.equal((await exec("git", ["-C", worktree.cwd, "rev-parse", "HEAD"])).stdout.trim(), baseCommit);
  assert.equal((await exec("git", ["-C", worktree.cwd, "rev-parse", cancelled.data.recoveryRef])).stdout.trim(), commit);
  const fresh = await call("spec_branch", { ...merge, requestId: "new-transfer-after-cancel" });
  assert.equal(fresh.ok, true, JSON.stringify(fresh.error));
});
}
