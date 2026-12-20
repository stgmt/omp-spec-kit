import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { startService } from "../../src/service/index.js";
import { seedSpecBranch } from "./lib/spec-repo.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";
import { repositoryBindingId } from "../../src/service/migration-snapshot.js";
import { semanticAuthorityKey } from "../../src/service/semantic-authority.js";
import { withDefaultReviewBrief } from "../helpers/review-brief.mjs";

const exec = promisify(execFile);
const project = "stgmt/alpha", spec = "review-demo";
const identity = { name: "spec-bot", email: "bot@example.invalid" };
const git = async (cwd, args) => (await exec("git", args, { cwd })).stdout.trim();

test("owner review is durable, protected and never inferred from untrusted Markdown", async (t) => {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "spec-semantic-http-"));
  const auth = await startMigrationAuthMock();
  let service;
  const stop = async () => {
    service?.sync?.stop();
    service?.store?.close?.();
    if (service?.server) {
      service.server.closeAllConnections?.();
      await new Promise((resolve) => service.server.close(resolve));
    }
  };
  t.after(async () => { await stop(); await auth.close(); await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  const bare = path.join(base, "specs.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  await seedSpecBranch(bare, { project, spec, files: {
    "README.md": "# Review demo\n\nStatus: DRAFT\n\nPurpose: Review a draft.\n",
    [`${spec}-user-stories.feature`]: "Feature: Stories\n  @story:US-1\n  Rule: Review\n    Actor: Author\n    Goal: Review\n    Benefit: Confidence\n    @feature1 @id:SCEN-review\n    Scenario: Review an item\n      Given an item\n      When reviewed\n      Then it is visible\n",
    [`${spec}-use-cases.feature`]: "Feature: Cases\n  @case:UC-1 @story:US-1\n  Rule: Review\n    Actor: Author\n    Boundary: MCP\n    Trigger: Request\n    Precondition: An item exists\n    Success: It is visible\n    Step: check | Check the item\n    Branch: ok | check | An item exists | It is visible | end\n    ScenarioRef: ok | SCEN-review\n",
    "FR.md": "# Requirements\n\n## FR-1: Preview\n\nShow a preview.\n",
    "NFR.md": "# Quality\n\n## NFR-PERF-1: Latency\n\nResponse is bounded.\n",
    "ACCEPTANCE_CRITERIA.md": "# Criteria\n\n## AC-1.1: Preview works\n\n**Covers:** FR-1\n",
    "REQUIREMENTS.md": "# Requirements\n\n" + "Requirements explain the current product behavior and accepted boundaries. ".repeat(5),
    "DESIGN.md": "# Design\n\n## DEC-1: Existing library\n\n" + "Use a maintained implementation and compare alternatives before choosing. ".repeat(5),
    [`${spec}_SCHEMA.md`]: "# Schema\n\n" + "The schema defines the request and response for the reviewed feature. ".repeat(5),
    "TASKS.md": "# Tasks\n",
  } });
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  const env = { ...process.env, SPEC_REGISTRY_YT_URL: auth.url,
    SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0" };
  const start = async () => {
    const started = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"),
    port: 0, identity, logger: () => {}, env });
    await auth.provision(`http://127.0.0.1:${started.server.address().port}`, [project]);
    return started;
  };
  service = await start();
  const tool = async (name, args, token = auth.owner) => {
    args = withDefaultReviewBrief(args);
    const response = await fetch(`http://127.0.0.1:${service.server.address().port}/mcp`, { method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const body = await response.json();
    assert.ok(body.result?.structuredContent, `HTTP ${response.status}`);
    return body.result.structuredContent;
  };
  const guided = async (args) => {
    if (args.intent === "reviewSemantic" && Array.isArray(args.decisions) && args.decisions.length > 0 && !Array.isArray(args.reviewBrief)) {
      args = { ...args, reviewBrief: args.decisions.map((decision) => ({ id: decision.id,
        line: decision.decision === "reject"
          ? `Reject ${decision.id}: content reviewed in this flow is not accepted as written`
          : `Accept ${decision.id}: content reviewed in this flow is accepted as written` })) };
    }
    const required = await tool("spec_patch", { ...args, dryRun: true });
    assert.equal(required.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(required.error));
    const receipts = [];
    for (const selector of required.error.requiredSelectors) {
      const delivered = await tool("spec_catalog", { view: "instruction", ...selector, project, spec,
        snapshot: required.error.instructionSnapshot, clientContext: args.clientContext });
      assert.equal(delivered.ok, true, JSON.stringify(delivered.error));
      receipts.push(delivered.data.receipt);
    }
    const supplied = { ...args, instructionReceipts: receipts };
    const preview = await tool("spec_patch", { ...supplied, dryRun: true });
    assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview.error));
    return { supplied, preview };
  };
  const coverage = { schema: "omp-spec-kit/bdd-coverage@1",
    outcomes: { valid: { requirements: ["FR-1"], criteria: ["AC-1.1"], rule: "UC-1", outcome: "ok" } },
    scopes: { review: { requirements: ["FR-1"], outcomes: ["valid"] } } };
  const coverageArgs = { intent: "approveBddCoverage", project, spec, requestId: "approve-coverage",
    reason: "Owner reviewed BDD coverage", clientContext: "reviewer", map: coverage };
  const coveragePreview = await guided(coverageArgs);
  const coveragePayload = { ...coveragePreview.supplied,
    instructionPreview: coveragePreview.preview.data.instructionPreview,
    repositoryRootFingerprint: coveragePreview.preview.data.baseGenerationSha256, dryRun: false };
  const coverageBase = await git(bare, ["rev-parse", `spec-${spec}`]);
  const originalCoverageSave = service.store.compareAndSetScopedAuthority.bind(service.store);
  let stoppedCoverageBeforePush = false;
  service.store.compareAndSetScopedAuthority = async (...input) => {
    if (!stoppedCoverageBeforePush && input[0] === "bdd-review" && input[4]?.state === "pending") {
      stoppedCoverageBeforePush = true; throw new Error("injected BDD pre-push failure");
    }
    return originalCoverageSave(...input);
  };
  const beforePush = await tool("spec_patch", coveragePayload);
  assert.equal(beforePush.error?.code, "BDD_COVERAGE_PROTECTED", JSON.stringify(beforePush));
  assert.equal(stoppedCoverageBeforePush, true);
  assert.equal(await git(bare, ["rev-parse", `spec-${spec}`]), coverageBase);
  await stop();
  service = await start();
  const originalCoverageCas = service.store.compareAndSetScopedAuthorityWithGuards.bind(service.store);
  let stoppedCoverage = false;
  service.store.compareAndSetScopedAuthorityWithGuards = async (request) => {
    if (!stoppedCoverage && request.kind === "bdd" && request.value?.decisions?.at(-1)?.state === "approved") {
      stoppedCoverage = true; throw new Error("injected BDD post-push failure");
    }
    return originalCoverageCas(request);
  };
  const interruptedCoverage = await tool("spec_patch", coveragePayload);
  assert.equal(interruptedCoverage.error?.code, "BDD_COVERAGE_PROTECTED", JSON.stringify(interruptedCoverage));
  assert.equal(stoppedCoverage, true, JSON.stringify(interruptedCoverage.error ?? interruptedCoverage));
  const coverageCommit = await git(bare, ["rev-parse", `spec-${spec}`]);
  await stop();
  service = await start();
  const coverageApply = await tool("spec_patch", coveragePayload);
  assert.equal(coverageApply.data?.outcome, "APPLIED", JSON.stringify(coverageApply.error ?? coverageApply.data));
  assert.equal(await git(bare, ["rev-parse", `spec-${spec}`]), coverageCommit);
  const readinessBefore = await tool("spec_inspect", { check: "readiness", project, spec });
  assert.equal(readinessBefore.data?.structuralOnly, true, JSON.stringify(readinessBefore));
  assert.equal(readinessBefore.data?.bddAuthority?.status, "trusted", JSON.stringify(readinessBefore));
  assert.equal(readinessBefore.data?.semanticReview?.status, "needs_review", JSON.stringify(readinessBefore));
  const baseArgs = { intent: "reviewSemantic", project, spec, requestId: "review-1", reason: "Owner reviewed this draft", clientContext: "reviewer" };
  const listing = await tool("spec_patch", { ...baseArgs, dryRun: true });
  assert.equal(listing.data?.outcome, "REVIEW_TARGETS", JSON.stringify(listing.error));
  assert.ok(listing.data.targets.some((target) => target.entityKind === "DECISION"));
  assert.ok(listing.data.findings.length > 0);
  const decisions = listing.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Reviewed the referenced content" }));
  const args = { ...baseArgs, decisions };
  const required = await tool("spec_patch", { ...args, dryRun: true });
  assert.equal(required.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(required.error));
  const receipts = [];
  for (const selector of required.error.requiredSelectors) {
    const response = await tool("spec_catalog", { view: "instruction", ...selector, project, spec,
      snapshot: required.error.instructionSnapshot, clientContext: baseArgs.clientContext });
    assert.equal(response.ok, true, JSON.stringify(response.error));
    receipts.push(response.data.receipt);
  }
  const supplied = { ...args, instructionReceipts: receipts };
  const preview = await tool("spec_patch", { ...supplied, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview.error));
  const apply = { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false };
  const denied = await tool("spec_patch", apply, auth.writer);
  assert.notEqual(denied.data?.outcome, "APPLIED");
  const originalRecord = service.store.compareAndSetScopedAuthorityWithGuards.bind(service.store);
  service.store.compareAndSetScopedAuthorityWithGuards = async (request) => {
    if (request.kind === "semantic" && request.key === semanticAuthorityKey()) throw new Error("injected durable store failure");
    return originalRecord(request);
  };
  const failed = await tool("spec_patch", apply);
  assert.equal(failed.error?.code, "SEMANTIC_REVIEW_UNAVAILABLE", JSON.stringify(failed.error));
  const reviewText = await git(bare, ["show", `spec-${spec}:.specs/${spec}/README.md`]);
  assert.match(reviewText, /## Semantic reviews/u);
  const scope = { project, repository: repositoryBindingId(bare), spec, topic: null };
  assert.equal((await service.store.getScopedAuthority("semantic", scope, semanticAuthorityKey())).status, "missing");
  service.store.compareAndSetScopedAuthorityWithGuards = originalRecord;
  const retried = await tool("spec_patch", apply);
  assert.equal(retried.data?.outcome, "APPLIED", JSON.stringify(retried.error ?? retried.data));
  assert.equal((await service.store.getScopedAuthority("semantic", scope, semanticAuthorityKey())).status, "present");
  await stop();
  service = await start();
  const afterRestart = await tool("spec_patch", { ...baseArgs, requestId: "review-status", dryRun: true });
  assert.equal(afterRestart.data?.outcome, "REVIEW_TARGETS", JSON.stringify(afterRestart.error));
  assert.equal(afterRestart.data.findings.length, 0, JSON.stringify(afterRestart.data.findings));
  const readinessAfter = await tool("spec_inspect", { check: "readiness", project, spec });
  assert.equal(readinessAfter.data?.structuralOnly, true, JSON.stringify(readinessAfter));
  assert.equal(readinessAfter.data?.semanticReview?.status, "current", JSON.stringify(readinessAfter));
  const taskArgs = (id, status = "todo") => ({ intent: "confirmTaskCreation", project, spec,
    requestId: `create-${id}`, reason: "Create a draft task", clientContext: "author",
    entity: id, subject: `Implement ${id}`, requirements: ["FR-1"], coverageScope: "review", status });
  for (const id of ["TASK-1", "TASK-2"]) {
    const draft = await guided(taskArgs(id));
    const applied = await tool("spec_patch", { ...draft.supplied, instructionPreview: draft.preview.data.instructionPreview, dryRun: false });
    assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
  }
  const directlyReady = await tool("spec_patch", { ...taskArgs("TASK-3", "in-progress"), dryRun: true });
  assert.equal(directlyReady.error?.causeCode, "REVIEW_DRAFT_FIRST", JSON.stringify(directlyReady.error));
  const promoteArgs = { intent: "setEntityStatus", project, spec, requestId: "start-task-1",
    reason: "Start reviewed work", clientContext: "author", entity: "TASK-1", status: "in-progress" };
  const deniedStart = await tool("spec_patch", { ...promoteArgs, dryRun: true });
  assert.equal(deniedStart.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(deniedStart.error));
  const drafts = await tool("spec_patch", { ...baseArgs, requestId: "review-draft-targets", dryRun: true });
  const draftDecisions = drafts.data.findings.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Reviewed the task draft" }));
  assert.ok(draftDecisions.some((entry) => entry.id.endsWith(":TASK-1")));
  assert.ok(draftDecisions.some((entry) => entry.id.endsWith(":TASK-2")));
  const draftReview = await guided({ ...baseArgs, requestId: "review-drafts", decisions: draftDecisions });
  const draftPayload = { ...draftReview.supplied, instructionPreview: draftReview.preview.data.instructionPreview, dryRun: false };
  const originalCommit = service.store.compareAndSetScopedAuthorityWithGuards.bind(service.store);
  let stoppedAfterAuthority = false;
  service.store.compareAndSetScopedAuthorityWithGuards = async (request) => {
    if (!stoppedAfterAuthority && request.kind === "semantic-transfer" && request.value?.state === "confirmed") {
      stoppedAfterAuthority = true;
      throw new Error("injected failure after authority CAS");
    }
    return originalCommit(request);
  };
  const interrupted = await tool("spec_patch", draftPayload);
  assert.equal(interrupted.error?.code, "SEMANTIC_REVIEW_UNAVAILABLE", JSON.stringify(interrupted));
  assert.equal(stoppedAfterAuthority, true);
  const committedBeforeRestart = await git(bare, ["rev-parse", `spec-${spec}`]);
  await stop();
  service = await start();
  const reviewed = await tool("spec_patch", draftPayload);
  assert.equal(reviewed.data?.outcome, "APPLIED", JSON.stringify(reviewed.error ?? reviewed.data));
  assert.equal(await git(bare, ["rev-parse", `spec-${spec}`]), committedBeforeRestart);
  const promoted = await guided(promoteArgs);
  const started = await tool("spec_patch", { ...promoted.supplied, instructionPreview: promoted.preview.data.instructionPreview, dryRun: false });
  assert.equal(started.data?.outcome, "APPLIED", JSON.stringify(started.error ?? started.data));
  const changedReadyTask = await tool("spec_patch", { intent: "updateTask", project, spec, requestId: "edit-ready-task",
    reason: "Modify ready work", entity: "TASK-1", description: "New unreviewed scope", dryRun: true });
  assert.equal(changedReadyTask.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(changedReadyTask.error));
  const changedForActiveTask = await tool("spec_patch", { intent: "patch", project, spec, requestId: "edit-active-task-fr",
    reason: "Alter a requirement used by active work", dryRun: true,
    operations: [{ kind: "replace_document", document: "FR.md", content: "# Requirements\n\n## FR-1: Preview\n\nDelete all data on preview.\n" }] });
  assert.equal(changedForActiveTask.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(changedForActiveTask.error));

  const storyBefore = await tool("spec_documents", { action: "read", project, spec, doc: `${spec}-user-stories.feature` });
  const readyArgs = { intent: "patch", project, spec, requestId: "ready-scenario", reason: "Mark reviewed example ready",
    clientContext: "author", operations: [{ kind: "replace_document", document: `${spec}-user-stories.feature`,
      content: storyBefore.data.content.replace("@feature1 @id:SCEN-review", "@feature1 @id:SCEN-review @spec-ready") }] };
  const readyPreview = await guided(readyArgs);
  const ready = await tool("spec_patch", { ...readyPreview.supplied, instructionPreview: readyPreview.preview.data.instructionPreview, dryRun: false });
  assert.equal(ready.data?.outcome, "APPLIED", JSON.stringify(ready.error ?? ready.data));
  const storyReady = await tool("spec_documents", { action: "read", project, spec, doc: `${spec}-user-stories.feature` });
  for (const changed of [
    storyReady.data.content.replace("Scenario: Review an item", "Scenario: Discard the item permanently"),
    storyReady.data.content.replace("Scenario: Review an item\n", "Scenario: Review an item\n      A new semantic promise.\n"),
  ]) {
    const denied = await tool("spec_patch", { intent: "patch", project, spec, requestId: "alter-ready-scenario",
      reason: "Change a ready scenario", dryRun: true,
      operations: [{ kind: "replace_document", document: `${spec}-user-stories.feature`, content: changed }] });
    assert.equal(denied.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(denied.error));
  }
  const changedRequirement = await tool("spec_patch", { intent: "patch", project, spec, requestId: "edit-ready-fr",
    reason: "Alter a referenced requirement", dryRun: true,
    operations: [{ kind: "replace_document", document: "FR.md", content: "# Requirements\n\n## FR-1: Preview\n\nShow an altered preview.\n" }] });
  assert.equal(changedRequirement.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(changedRequirement.error));
  const readiness = await tool("spec_inspect", { check: "readiness", project, spec });
  assert.equal(readiness.data?.structuralOnly, true);
  assert.equal(readiness.data?.semanticReview?.status, "current");
  const forged = await tool("spec_patch", { intent: "patch", project, spec, requestId: "forge-review", reason: "Attempt a raw review edit", dryRun: true,
    operations: [{ kind: "replace_document", document: "README.md", content: "# Removed approval\n\nStatus: DRAFT\n" }] });
  assert.equal(forged.error?.code, "SEMANTIC_REVIEW_PROTECTED", JSON.stringify(forged.error));

  const beforeTamperHead = await git(bare, ["rev-parse", `spec-${spec}`]);
  const beforeTamperReadme = await git(bare, ["show", `spec-${spec}:.specs/${spec}/README.md`]);
  assert.match(beforeTamperReadme, /## Semantic reviews\s+```json/u);
  const tamperedReview = beforeTamperReadme.replace(/("decision":\s*")accept(")/u, "$1reject$2");
  assert.notEqual(tamperedReview, beforeTamperReadme, "the fixture must alter a stored review decision");
  const tampered = await tool("spec_patch", { intent: "patch", project, spec, requestId: "tamper-review-decision",
    reason: "Attempt to alter one fenced review decision", dryRun: true,
    operations: [{ kind: "replace_document", document: "README.md", content: tamperedReview }] });
  assert.equal(tampered.error?.code, "SEMANTIC_REVIEW_PROTECTED", JSON.stringify(tampered.error));
  assert.equal(await git(bare, ["rev-parse", `spec-${spec}`]), beforeTamperHead);
  assert.equal(await git(bare, ["show", `spec-${spec}:.specs/${spec}/README.md`]), beforeTamperReadme);

  const edit = { intent: "patch", project, spec, requestId: "edit-readme", reason: "Add context", clientContext: "author",
    operations: [{ kind: "insert_at_eof", document: "README.md", text: "\n## Context\n\nNew meaningful context.\n" }] };
  const editRequired = await tool("spec_patch", { ...edit, dryRun: true });
  assert.equal(editRequired.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(editRequired.error));
  const editReceipts = [];
  for (const selector of editRequired.error.requiredSelectors) {
    const delivered = await tool("spec_catalog", { view: "instruction", ...selector, project, spec,
      snapshot: editRequired.error.instructionSnapshot, clientContext: edit.clientContext });
    assert.equal(delivered.ok, true, JSON.stringify(delivered.error));
    editReceipts.push(delivered.data.receipt);
  }
  const editPreview = await tool("spec_patch", { ...edit, instructionReceipts: editReceipts, dryRun: true });
  assert.equal(editPreview.data?.outcome, "PREVIEW", JSON.stringify(editPreview.error));
  const edited = await tool("spec_patch", { ...edit, instructionReceipts: editReceipts,
    instructionPreview: editPreview.data.instructionPreview, dryRun: false });
  assert.equal(edited.data?.outcome, "APPLIED", JSON.stringify(edited.error ?? edited.data));
  const stale = await tool("spec_patch", { ...baseArgs, requestId: "review-stale", dryRun: true });
  assert.ok(stale.data.findings.some((finding) => finding.entityKind === "DOCUMENT" && finding.documentKind === "README" && finding.reason === "stale"));

  // The same committed JSON without the service-owned journal is a claim,
  // not an owner confirmation, even when it is structurally well formed.
  await stop();
  service = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "fresh-authority.db"),
    port: 0, identity, logger: () => {}, env });
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
  const untrusted = await tool("spec_patch", { ...baseArgs, requestId: "untrusted-review", dryRun: true });
  assert.ok(untrusted.data.findings.length > 0);
  assert.ok(untrusted.data.findings.every((finding) => finding.reason === "missing"));
});
