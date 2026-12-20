import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { startService } from "../../src/service/index.js";
import { coverageRegion } from "../../src/authoring/bdd-coverage.js";
import { seedSpecBranch } from "./lib/spec-repo.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";

const exec = promisify(execFile);
const project = "stgmt/alpha";
const spec = "gherkin-review";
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

test("spec-ready merge requires current semantic review and approved BDD examples", async (t) => {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "spec-semantic-ready-"));
  const auth = await startMigrationAuthMock();
  let service;
  t.after(async () => {
    service?.sync?.stop(); service?.store?.close?.();
    if (service?.server) { service.server.closeAllConnections?.(); await new Promise((resolve) => service.server.close(resolve)); }
    await auth.close();
    await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const bare = path.join(base, "specs.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  const fill = "A proposed change shows its exact effect before any edit is committed. ".repeat(5);
  await seedSpecBranch(bare, { project, spec, files: {
    "README.md": "# Gherkin review\n\nStatus: DRAFT\n",
    "REQUIREMENTS.md": `# Index\n\n${fill}\n`,
    "FR.md": "# Behavior\n\n## FR-1: Preview\n\nA proposal can be previewed.\n\n## FR-2: Apply\n\nAn approved proposal can be applied.\n",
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
    const requested = { project, spec, clientContext: "semantic-ready-owner", ...args };
    const required = await call("spec_patch", { ...requested, dryRun: true });
    assert.equal(required.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(required.error));
    const receipts = [];
    for (const selector of required.error.requiredSelectors) {
      const guide = await call("spec_catalog", { view: "instruction", ...selector, project, spec: requested.spec,
        ...(requested.topic ? { topic: requested.topic } : {}), snapshot: required.error.instructionSnapshot, clientContext: requested.clientContext });
      assert.equal(guide.ok, true, JSON.stringify(guide.error));
      receipts.push(guide.data.receipt);
    }
    const supplied = { ...requested, instructionReceipts: receipts };
    const preview = await call("spec_patch", { ...supplied, dryRun: true });
    assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview.error));
    return { supplied, preview };
  };
  const approval = await guided({ intent: "approveBddCoverage", requestId: "bdd-before-ready", reason: "Owner reviewed BDD outcomes", map });
  const approved = await call("spec_patch", { ...approval.supplied, instructionPreview: approval.preview.data.instructionPreview,
    repositoryRootFingerprint: approval.preview.data.baseGenerationSha256, dryRun: false });
  assert.equal(approved.data?.outcome, "APPLIED", JSON.stringify(approved.error ?? approved.data));
  const topic = "promote-example";
  const branch = await call("spec_branch", { action: "create", project, spec, topic });
  assert.equal(branch.ok, true, JSON.stringify(branch.error));
  const reviewArgs = { intent: "reviewSemantic", project, spec, topic, requestId: "review-before-ready", reason: "Owner reviewed this example", clientContext: "semantic-ready-owner" };
  const targets = await call("spec_patch", { ...reviewArgs, dryRun: true });
  assert.equal(targets.data?.outcome, "REVIEW_TARGETS", JSON.stringify(targets.error));
  const review = await guided({ ...reviewArgs, decisions: targets.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Reviewed" })) });
  const reviewed = await call("spec_patch", { ...review.supplied, instructionPreview: review.preview.data.instructionPreview, dryRun: false });
  assert.equal(reviewed.data?.outcome, "APPLIED", JSON.stringify(reviewed.error ?? reviewed.data));

  // Simulate an agent editing the topic directly; the merge must enforce both
  // the existing BDD map and the new semantic-review boundary.
  const work = path.join(base, "work");
  await exec("git", ["clone", "--branch", branch.data.branch, bare, work]);
  const casePath = path.join(work, ".specs", spec, `${spec}-use-cases.feature`);
  const before = await readFile(casePath, "utf8");
  await writeFile(casePath, before.replace("@id:SCEN-refusal @feature1", "@id:SCEN-refusal @feature1 @spec-ready"));
  await exec("git", ["-C", work, "add", "."]);
  await exec("git", ["-C", work, "-c", "user.name=writer", "-c", "user.email=writer@example.invalid", "commit", "-m", "promote reviewed example"]);
  await exec("git", ["-C", work, "push", "origin", `HEAD:refs/heads/${branch.data.branch}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });
  const head = (await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim();
  const canonicalCases = (await exec("git", ["show", `${head}:.specs/${spec}/${spec}-use-cases.feature`], { cwd: bare })).stdout;
  const neighbors = [`${spec}-user-stories.feature`, "ACCEPTANCE_CRITERIA.md"];
  const neighborIds = await Promise.all(neighbors.map(async (name) =>
    (await exec("git", ["rev-parse", `${head}:.specs/${spec}/${name}`], { cwd: bare })).stdout.trim()));
  const denied = await call("spec_branch", { action: "merge", project, spec, topic, requestId: "no-transfer" });
  assert.equal(denied.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(denied.error));
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), head);
  const merged = await call("spec_branch", { action: "merge", project, spec, topic, transferReviews: true, requestId: "ready-transfer" });
  assert.equal(merged.ok, true, JSON.stringify(merged.error));
  const published = (await exec("git", ["show", `refs/heads/spec-${spec}:.specs/${spec}/${spec}-use-cases.feature`], { cwd: bare })).stdout;
  assert.match(published, /@id:SCEN-refusal @feature1 @spec-ready/u);
  assert.equal(published.replace(" @spec-ready", ""), canonicalCases);
  for (let index = 0; index < neighbors.length; index++) {
    const actual = (await exec("git", ["rev-parse", `refs/heads/spec-${spec}:.specs/${spec}/${neighbors[index]}`], { cwd: bare })).stdout.trim();
    assert.equal(actual, neighborIds[index], `${neighbors[index]} must retain its exact Git blob`);
  }

  // A ready task covers FR-1. A change to unrelated FR-2 may merge as draft,
  // but a change to the task's untagged SCEN-preview must be re-reviewed.
  const unrelatedTopic = "unrelated-change";
  const unrelated = await call("spec_branch", { action: "create", project, spec, topic: unrelatedTopic });
  assert.equal(unrelated.ok, true, JSON.stringify(unrelated.error));
  const currentFr = await call("spec_documents", { action: "read", project, spec, topic: unrelatedTopic, doc: "FR.md" });
  assert.equal(currentFr.ok, true, JSON.stringify(currentFr.error));
  const unrelatedEdit = await guided({ intent: "patch", topic: unrelatedTopic, requestId: "edit-unrelated-fr", reason: "Edit a different requirement",
    operations: [{ kind: "replace_document", document: "FR.md", content: currentFr.data.content.replace("An approved proposal can be applied.", "An approved proposal can be applied to the selected result.") }] });
  const unrelatedApplied = await call("spec_patch", { ...unrelatedEdit.supplied, instructionPreview: unrelatedEdit.preview.data.instructionPreview, dryRun: false });
  assert.equal(unrelatedApplied.data?.outcome, "APPLIED", JSON.stringify(unrelatedApplied.error ?? unrelatedApplied.data));
  const unrelatedMerged = await call("spec_branch", { action: "merge", project, spec, topic: unrelatedTopic, requestId: "merge-unrelated" });
  assert.equal(unrelatedMerged.ok, true, JSON.stringify(unrelatedMerged.error));
  const dependentTopic = "change-task-example";
  const dependent = await call("spec_branch", { action: "create", project, spec, topic: dependentTopic });
  assert.equal(dependent.ok, true, JSON.stringify(dependent.error));
  const currentStories = await call("spec_documents", { action: "read", project, spec, topic: dependentTopic, doc: `${spec}-user-stories.feature` });
  assert.equal(currentStories.ok, true, JSON.stringify(currentStories.error));
  const dependentEdit = await guided({ intent: "patch", topic: dependentTopic, requestId: "edit-task-example", reason: "Draft an updated task example",
    operations: [{ kind: "replace_document", document: `${spec}-user-stories.feature`, content: currentStories.data.content.replace("Then a diff is returned", "Then the new diff is returned") }] });
  const dependentApplied = await call("spec_patch", { ...dependentEdit.supplied, instructionPreview: dependentEdit.preview.data.instructionPreview, dryRun: false });
  assert.equal(dependentApplied.data?.outcome, "APPLIED", JSON.stringify(dependentApplied.error ?? dependentApplied.data));
  const beforeDependent = (await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim();
  const dependentBlocked = await call("spec_branch", { action: "merge", project, spec, topic: dependentTopic, requestId: "merge-unreviewed-task-example" });
  assert.ok(["SEMANTIC_REVIEW_REQUIRED", "BDD_COVERAGE_INCOMPLETE"].includes(dependentBlocked.error?.code), JSON.stringify(dependentBlocked.error));
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), beforeDependent);

  // Owner needs a supported path to review a changed example before it is
  // allowed to replace the already spec-ready canonical version.
  const updateTopic = "change-ready-example";
  const updateBranch = await call("spec_branch", { action: "create", project, spec, topic: updateTopic });
  assert.equal(updateBranch.ok, true, JSON.stringify(updateBranch.error));
  const updateWork = path.join(base, "update-work");
  await exec("git", ["clone", "--branch", updateBranch.data.branch, bare, updateWork]);
  const updateCasePath = path.join(updateWork, ".specs", spec, `${spec}-use-cases.feature`);
  const oldCase = await readFile(updateCasePath, "utf8");
  assert.match(oldCase, /Then the proposal is refused/u);
  await writeFile(updateCasePath, oldCase.replace("Then the proposal is refused", "Then the error is returned"));
  await exec("git", ["-C", updateWork, "add", "."]);
  await exec("git", ["-C", updateWork, "-c", "user.name=writer", "-c", "user.email=writer@example.invalid", "commit", "-m", "draft updated example"]);
  await exec("git", ["-C", updateWork, "push", "origin", `HEAD:refs/heads/${updateBranch.data.branch}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });
  const oldCoverageText = (await exec("git", ["show", `refs/heads/spec-${spec}:.specs/${spec}/ACCEPTANCE_CRITERIA.md`], { cwd: bare })).stdout;
  const topicBdd = await guided({ intent: "approveBddCoverage", topic: updateTopic, requestId: "review-bdd-on-topic",
    reason: "Owner reviews the updated outcome", map });
  const topicBddApplied = await call("spec_patch", { ...topicBdd.supplied, instructionPreview: topicBdd.preview.data.instructionPreview,
    repositoryRootFingerprint: topicBdd.preview.data.baseGenerationSha256, dryRun: false });
  assert.equal(topicBddApplied.data?.outcome, "APPLIED", JSON.stringify(topicBddApplied.error ?? topicBddApplied.data));
  const topicCoverageText = (await exec("git", ["show", `refs/heads/${updateBranch.data.branch}:.specs/${spec}/ACCEPTANCE_CRITERIA.md`], { cwd: bare })).stdout;
  assert.notDeepEqual(coverageRegion(topicCoverageText).map, coverageRegion(oldCoverageText).map);
  const changedReview = { intent: "reviewSemantic", project, spec, topic: updateTopic, requestId: "review-changed-example",
    reason: "Owner reviews the proposed changed example", clientContext: "semantic-ready-owner" };
  const changedTargets = await call("spec_patch", { ...changedReview, dryRun: true });
  assert.equal(changedTargets.data?.outcome, "REVIEW_TARGETS", JSON.stringify(changedTargets.error));
  const changedApproval = await guided({ ...changedReview, decisions: changedTargets.data.targets.map(({ id, sha256 }) => ({
    id, sha256, decision: "accept", reason: "Owner reviewed the proposed content",
  })) });
  const changedReviewed = await call("spec_patch", { ...changedApproval.supplied, instructionPreview: changedApproval.preview.data.instructionPreview, dryRun: false });
  assert.equal(changedReviewed.data?.outcome, "APPLIED", JSON.stringify(changedReviewed.error ?? changedReviewed.data));
  const transferArgs = { action: "merge", project, spec, topic: updateTopic, transferReviews: true,
    transferCoverage: true, requestId: "merge-new-example" };
  const beforeTransfer = (await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim();
  const writerTransfer = await call("spec_branch", transferArgs, auth.writer);
  assert.equal(writerTransfer.error?.code, "FORBIDDEN_ROLE", JSON.stringify(writerTransfer.error));
  await exec("git", ["-C", updateWork, "fetch", "origin"]);
  await exec("git", ["-C", updateWork, "merge", "--ff-only", `origin/${updateBranch.data.branch}`]);
  await writeFile(updateCasePath, (await readFile(updateCasePath, "utf8")).replace("Then the error is returned", "Then an altered error is returned"));
  await exec("git", ["-C", updateWork, "add", "."]);
  await exec("git", ["-C", updateWork, "-c", "user.name=writer", "-c", "user.email=writer@example.invalid", "commit", "-m", "stale review after approval"]);
  await exec("git", ["-C", updateWork, "push", "origin", `HEAD:refs/heads/${updateBranch.data.branch}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });
  const staleTransfer = await call("spec_branch", transferArgs);
  assert.ok(["BDD_COVERAGE_PROTECTED", "BDD_COVERAGE_INCOMPLETE", "SEMANTIC_REVIEW_REQUIRED"].includes(staleTransfer.error?.code), JSON.stringify(staleTransfer.error));
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), beforeTransfer);
  await exec("git", ["-C", updateWork, "-c", "user.name=writer", "-c", "user.email=writer@example.invalid", "revert", "--no-edit", "HEAD"]);
  await exec("git", ["-C", updateWork, "push", "origin", `HEAD:refs/heads/${updateBranch.data.branch}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });

  // Exercise cancellation from the real MCP boundary while another hosted
  // service holds the runner, then after an external topic update.
  const cancelArgs = { ...transferArgs, action: "cancelTransfer", requestId: "cancel-stale-transfer" };
  const cancelMerge = { ...cancelArgs, action: "merge" };
  let resumeRunner, signalRunner;
  const runnerPaused = new Promise((resolve) => { signalRunner = resolve; });
  const runnerRelease = new Promise((resolve) => { resumeRunner = resolve; });
  const originalAuthority = service.store.compareAndSetScopedAuthorityWithGuards.bind(service.store);
  let pauseOnce = true;
  service.store.compareAndSetScopedAuthorityWithGuards = async (entry) => {
    if (pauseOnce && entry.kind === "bdd" && entry.scope.topic === null && entry.value?.decisions?.at(-1)?.state === "pending") {
      pauseOnce = false; signalRunner(); await runnerRelease; throw new Error("injected partial reservation");
    }
    return originalAuthority(entry);
  };
  const inflight = call("spec_branch", cancelMerge);
  await runnerPaused;
  const rivalService = await startService({ configPath, cloneDir: path.join(base, "rival-clone"), storeFile: path.join(base, "registry.db"), port: 0,
    identity: { name: "spec-bot", email: "bot@example.invalid" }, logger: () => {},
    env: { ...process.env, SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0", SPEC_REGISTRY_FETCH_TTL_MS: "0" } });
  await auth.provision(`http://127.0.0.1:${rivalService.server.address().port}`, [project]);
  const rivalUrl = `http://127.0.0.1:${rivalService.server.address().port}/mcp`;
  const rivalCall = async (args, token = auth.owner) => {
    const response = await fetch(rivalUrl, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "spec_branch", arguments: args } }) });
    return (await response.json()).result.structuredContent;
  };
  try {
    const wrongOwnerCancel = await rivalCall(cancelArgs, auth.secondOwner);
    assert.equal(wrongOwnerCancel.error?.code, "BRANCH_TRANSFER_NOT_FOUND", JSON.stringify(wrongOwnerCancel.error));
    const wrongPayloadCancel = await rivalCall({ ...cancelArgs, transferCoverage: false });
    assert.equal(wrongPayloadCancel.error?.code, "BRANCH_TRANSFER_NOT_FOUND", JSON.stringify(wrongPayloadCancel.error));
    const busyCancel = await rivalCall(cancelArgs);
    assert.equal(busyCancel.error?.code, "AUTHORITY_RUNNER_BUSY", JSON.stringify(busyCancel.error));
  } finally {
    resumeRunner();
    rivalService.sync?.stop(); rivalService.server.closeAllConnections?.();
    await new Promise((resolve) => rivalService.server.close(resolve)); rivalService.store.close?.();
  }
  const heldResult = await inflight;
  assert.equal(heldResult.error?.code, "BDD_COVERAGE_UNAVAILABLE", JSON.stringify(heldResult.error));
  service.store.compareAndSetScopedAuthorityWithGuards = originalAuthority;
  const externalPath = path.join(updateWork, ".specs", spec, "FR.md");
  const externalBefore = await readFile(externalPath, "utf8");
  await writeFile(externalPath, `${externalBefore}\nExternal topic work remains intact.\n`);
  await exec("git", ["-C", updateWork, "add", "."]);
  await exec("git", ["-C", updateWork, "-c", "user.name=writer", "-c", "user.email=writer@example.invalid", "commit", "-m", "external work after interrupted transfer"]);
  await exec("git", ["-C", updateWork, "push", "origin", `HEAD:refs/heads/${updateBranch.data.branch}`]);
  const newTopic = (await exec("git", ["rev-parse", `refs/heads/${updateBranch.data.branch}`], { cwd: bare })).stdout.trim();
  const canonicalWorktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const originalCheckoutHead = (await exec("git", ["-C", canonicalWorktree.cwd, "rev-parse", "HEAD"])).stdout.trim();
  const userTracked = path.join(canonicalWorktree.cwd, ".specs", spec, "NFR.md");
  const trackedBefore = await readFile(userTracked);
  const userBytes = Buffer.from("\nUser work stays byte for byte.\n");
  await writeFile(userTracked, Buffer.concat([trackedBefore, userBytes]));
  const userUntracked = path.join(canonicalWorktree.cwd, "private-note.txt");
  await writeFile(userUntracked, "An unrelated user note.\n");
  const writerCancel = await call("spec_branch", cancelArgs, auth.writer);
  assert.equal(writerCancel.error?.code, "FORBIDDEN_ROLE", JSON.stringify(writerCancel.error));
  const cancelled = await call("spec_branch", cancelArgs);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled.error));
  assert.equal(cancelled.data.checkoutRestored, false);
  assert.deepEqual(await readFile(userTracked), Buffer.concat([trackedBefore, userBytes]));
  assert.equal(await readFile(userUntracked, "utf8"), "An unrelated user note.\n");
  assert.equal((await exec("git", ["rev-parse", `refs/heads/${updateBranch.data.branch}`], { cwd: bare })).stdout.trim(), newTopic);
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), beforeTransfer);
  assert.equal((await exec("git", ["-C", canonicalWorktree.cwd, "rev-parse", cancelled.data.recoveryRef])).stdout.trim(), cancelled.data.commit);
  await writeFile(userTracked, trackedBefore);
  await rm(userUntracked);
  const cleanCancelled = await call("spec_branch", cancelArgs);
  assert.equal(cleanCancelled.ok, true, JSON.stringify(cleanCancelled.error));
  assert.equal(cleanCancelled.data.checkoutRestored, false);
  assert.equal(cleanCancelled.data.checkoutHead, originalCheckoutHead);
  assert.equal(cleanCancelled.data.expectedBase, beforeTransfer);
  assert.match(cleanCancelled.data.next, /reconcile this checkout manually/iu);
  assert.equal((await exec("git", ["-C", canonicalWorktree.cwd, "rev-parse", "HEAD"])).stdout.trim(), originalCheckoutHead);
  assert.equal((await exec("git", ["-C", canonicalWorktree.cwd, "rev-parse", cancelled.data.recoveryRef])).stdout.trim(), cancelled.data.commit);
  await exec("git", ["-C", updateWork, "-c", "user.name=writer", "-c", "user.email=writer@example.invalid", "revert", "--no-edit", "HEAD"]);
  await exec("git", ["-C", updateWork, "push", "origin", `HEAD:refs/heads/${updateBranch.data.branch}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });

  // A failure between durable intent and the two BDD barriers must resume the
  // exact reservation, without trusting the Markdown section by itself.
  const compareAuthority = service.store.compareAndSetScopedAuthorityWithGuards.bind(service.store);
  let failBddBarrier = true;
  service.store.compareAndSetScopedAuthorityWithGuards = async (entry) => {
    if (failBddBarrier && entry.kind === "bdd" && entry.scope.topic === null && entry.value?.decisions?.at(-1)?.state === "pending") {
      failBddBarrier = false;
      throw new Error("injected between BDD barriers");
    }
    return compareAuthority(entry);
  };
  const partialBdd = await call("spec_branch", transferArgs);
  assert.equal(partialBdd.error?.code, "BDD_COVERAGE_UNAVAILABLE", JSON.stringify(partialBdd.error));
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), beforeTransfer);
  service.store.compareAndSetScopedAuthorityWithGuards = compareAuthority;

  let semanticBarriers = 0;
  service.store.compareAndSetScopedAuthorityWithGuards = async (entry) => {
    if (entry.kind === "semantic" && entry.value?.state === "held" && ++semanticBarriers === 2) {
      throw new Error("injected between semantic barriers");
    }
    return compareAuthority(entry);
  };
  const partialSemantic = await call("spec_branch", transferArgs);
  assert.equal(partialSemantic.error?.code, "SEMANTIC_REVIEW_UNAVAILABLE", JSON.stringify(partialSemantic.error));
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), beforeTransfer);
  service.store.compareAndSetScopedAuthorityWithGuards = compareAuthority;

  // Fail after both reservations, before the runner starts the push. Only the
  // exact owner and payload can resume; another owner cannot borrow the lease.
  const compareScoped = service.store.compareAndSetScopedAuthority.bind(service.store);
  let failBeforePush = true;
  service.store.compareAndSetScopedAuthority = async (kind, scope, key, digest, value) => {
    if (failBeforePush && kind === "authority-runner" && value?.phase === "pushing") {
      failBeforePush = false;
      throw new Error("injected before Git push");
    }
    return compareScoped(kind, scope, key, digest, value);
  };
  const interrupted = await call("spec_branch", transferArgs);
  assert.ok(["GIT_MERGE_FAILED", "AUTHORITY_RUNNER_UNAVAILABLE"].includes(interrupted.error?.code), JSON.stringify(interrupted.error));
  service.store.compareAndSetScopedAuthority = compareScoped;
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), beforeTransfer);
  const otherOwner = await call("spec_branch", transferArgs, auth.secondOwner);
  assert.equal(otherOwner.error?.code, "CONFLICT", JSON.stringify(otherOwner.error));
  const otherPayload = await call("spec_branch", { ...transferArgs, transferReviews: false });
  assert.equal(otherPayload.error?.code, "CONFLICT", JSON.stringify(otherPayload.error));

  // Lose the BDD journal write after Git has accepted the merge. An exact
  // retry must confirm the same commit and both authorities without replaying.
  let failJournal = true;
  service.store.compareAndSetScopedAuthorityWithGuards = async (entry) => {
    if (failJournal && entry.kind === "bdd" && entry.scope.topic === null && entry.value?.decisions?.at(-1)?.state === "approved") {
      failJournal = false;
      throw new Error("injected after Git push");
    }
    return compareAuthority(entry);
  };
  const unconfirmed = await call("spec_branch", transferArgs);
  assert.equal(unconfirmed.error?.code, "BDD_COVERAGE_UNAVAILABLE", JSON.stringify(unconfirmed.error));
  service.store.compareAndSetScopedAuthorityWithGuards = compareAuthority;
  const landed = (await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim();
  assert.notEqual(landed, beforeTransfer);
  const updated = await call("spec_branch", transferArgs);
  assert.equal(updated.ok, true, JSON.stringify(updated.error));
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), landed);
  const mergedCoverageText = (await exec("git", ["show", `refs/heads/spec-${spec}:.specs/${spec}/ACCEPTANCE_CRITERIA.md`], { cwd: bare })).stdout;
  assert.deepEqual(coverageRegion(mergedCoverageText).map, coverageRegion(topicCoverageText).map);
  const mergedCase = (await exec("git", ["show", `refs/heads/spec-${spec}:.specs/${spec}/${spec}-use-cases.feature`], { cwd: bare })).stdout;
  assert.match(mergedCase, /Then the error is returned/u);

  // Even an owner semantic review cannot make an out-of-date BDD map current
  // for an untagged scenario used by a ready task at the publication boundary.
  const publicationWork = path.join(base, "publication-work");
  await exec("git", ["clone", "--branch", `spec-${spec}`, bare, publicationWork]);
  const publicationReadme = path.join(publicationWork, ".specs", spec, "README.md");
  const publicationStories = path.join(publicationWork, ".specs", spec, `${spec}-user-stories.feature`);
  await writeFile(publicationReadme, (await readFile(publicationReadme, "utf8")).replace("Status: DRAFT", "Status: ACTIVE\nVersion: 9.0.0"));
  await writeFile(publicationStories, (await readFile(publicationStories, "utf8")).replace("Then a diff is returned", "Then the changed diff is returned"));
  await exec("git", ["-C", publicationWork, "add", "."]);
  await exec("git", ["-C", publicationWork, "-c", "user.name=external", "-c", "user.email=external@example.invalid", "commit", "-m", "change task dependency outside MCP"]);
  await exec("git", ["-C", publicationWork, "push", "origin", `HEAD:refs/heads/spec-${spec}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });
  const pubArgs = { intent: "reviewSemantic", project, spec, requestId: "review-stale-bdd-publication",
    reason: "Review current content", clientContext: "semantic-ready-owner" };
  const pubTargets = await call("spec_patch", { ...pubArgs, dryRun: true });
  assert.equal(pubTargets.data?.outcome, "REVIEW_TARGETS", JSON.stringify(pubTargets.error));
  const pubReview = await guided({ ...pubArgs, decisions: pubTargets.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Reviewed" })) });
  const pubApplied = await call("spec_patch", { ...pubReview.supplied, instructionPreview: pubReview.preview.data.instructionPreview, dryRun: false });
  assert.equal(pubApplied.data?.outcome, "APPLIED", JSON.stringify(pubApplied.error ?? pubApplied.data));
  const publication = await service.publisher.publishSpec(project, spec);
  assert.equal(publication.code, "BDD_COVERAGE_INCOMPLETE", JSON.stringify(publication));
  assert.equal((await exec("git", ["tag", "-l"], { cwd: bare })).stdout.trim(), "");
  const activeBdd = await guided({ intent: "approveBddCoverage", requestId: "review-active-bdd",
    reason: "Review the exact active coverage", map });
  const activeBddApplied = await call("spec_patch", { ...activeBdd.supplied, instructionPreview: activeBdd.preview.data.instructionPreview,
    repositoryRootFingerprint: activeBdd.preview.data.baseGenerationSha256, dryRun: false });
  assert.equal(activeBddApplied.data?.outcome, "APPLIED", JSON.stringify(activeBddApplied.error));
  const reviewsAfterBdd = await call("spec_patch", { ...pubArgs, requestId: "semantic-after-active-bdd", dryRun: true });
  assert.deepEqual(reviewsAfterBdd.data?.findings, [], JSON.stringify(reviewsAfterBdd.error ?? reviewsAfterBdd.data));
  const criteria = await call("spec_documents", { action: "read", project, spec, doc: "ACCEPTANCE_CRITERIA.md", readForEdit: true });
  const headAfterBdd = (await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim();
  const tampered = await call("spec_patch", { intent: "patch", project, spec, requestId: "tamper-active-bdd", reason: "Test BDD protection", dryRun: true,
    operations: [{ kind: "replace_document", document: "ACCEPTANCE_CRITERIA.md", content: criteria.data.content.replace("## BDD coverage", "## Concealed coverage") }] });
  assert.equal(tampered.error?.code, "BDD_COVERAGE_PROTECTED", JSON.stringify(tampered));
  const changedCriterion = await call("spec_patch", { intent: "patch", project, spec, requestId: "change-active-criterion", reason: "Test review boundary", dryRun: true,
    operations: [{ kind: "replace_document", document: "ACCEPTANCE_CRITERIA.md", content: criteria.data.content.replace("Valid preview", "Delete all records") }] });
  assert.equal(changedCriterion.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(changedCriterion));
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), headAfterBdd);

  // A historical done task remains an immutable fact when an owner drafts a
  // new version of the underlying requirement; it is not reset to todo.
  const historic = "done-history";
  const historicTask = "# Tasks\n\n## TASK-1: Earlier delivery\n\n**Status:** done\n\n**Requirements:** FR-1\n";
  await seedSpecBranch(bare, { project, spec: historic, files: {
    "README.md": "# Historical work\n\nStatus: DRAFT\n", "FR.md": "# Requirements\n\n## FR-1: Preview\n\nOld agreed behavior.\n",
    "TASKS.md": historicTask, [`${historic}-user-stories.feature`]: stories, [`${historic}-use-cases.feature`]: cases,
  } });
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });
  const historyTopic = "new-draft";
  const historyBranch = await call("spec_branch", { action: "create", project, spec: historic, topic: historyTopic });
  assert.equal(historyBranch.ok, true, JSON.stringify(historyBranch.error));
  const historicRead = await call("spec_documents", { action: "read", project, spec: historic, topic: historyTopic, doc: "FR.md" });
  assert.equal(historicRead.ok, true, JSON.stringify(historicRead.error));
  const historicEdit = await guided({ intent: "patch", spec: historic, topic: historyTopic, requestId: "draft-after-done", reason: "Draft new behavior without changing history",
    operations: [{ kind: "replace_document", document: "FR.md", content: historicRead.data.content.replace("Old agreed behavior.", "New draft behavior.") }] });
  const historicApplied = await call("spec_patch", { ...historicEdit.supplied, instructionPreview: historicEdit.preview.data.instructionPreview, dryRun: false });
  assert.equal(historicApplied.data?.outcome, "APPLIED", JSON.stringify(historicApplied.error ?? historicApplied.data));
  const taskBefore = (await exec("git", ["rev-parse", `refs/heads/spec-${historic}:.specs/${historic}/TASKS.md`], { cwd: bare })).stdout.trim();
  const historicMerge = await call("spec_branch", { action: "merge", project, spec: historic, topic: historyTopic, requestId: "merge-draft-after-done" });
  assert.equal(historicMerge.ok, true, JSON.stringify(historicMerge.error));
  const taskAfter = (await exec("git", ["rev-parse", `refs/heads/spec-${historic}:.specs/${historic}/TASKS.md`], { cwd: bare })).stdout.trim();
  assert.equal(taskAfter, taskBefore, "the historical done task must remain byte-for-byte unchanged");
});
