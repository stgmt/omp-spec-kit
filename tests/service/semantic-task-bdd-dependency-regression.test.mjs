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

test("active task BDD case and scenario require review with and without coverageScope", async (t) => {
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
  const coverageApply = await tool("spec_patch", { ...coveragePreview.supplied,
    instructionPreview: coveragePreview.preview.data.instructionPreview,
    repositoryRootFingerprint: coveragePreview.preview.data.baseGenerationSha256, dryRun: false });
  assert.equal(coverageApply.data?.outcome, "APPLIED", JSON.stringify(coverageApply.error ?? coverageApply.data));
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
  const authorityScope = { project, repository: repositoryBindingId(bare), spec, topic: null };
  const originalCas = service.store.compareAndSetScopedAuthorityWithGuards.bind(service.store);
  let injected = false;
  service.store.compareAndSetScopedAuthorityWithGuards = async (request) => {
    if (request.kind === "semantic" && request.key === semanticAuthorityKey()) {
      injected = true;
      throw new Error("injected durable authority failure");
    }
    return originalCas(request);
  };
  const failed = await tool("spec_patch", apply);
  assert.equal(injected, true, "the actual post-push semantic authority CAS must fail");
  assert.equal(failed.error?.code, "SEMANTIC_REVIEW_UNAVAILABLE", JSON.stringify(failed.error));
  const reviewText = await git(bare, ["show", `spec-${spec}:.specs/${spec}/README.md`]);
  assert.match(reviewText, /## Semantic reviews/u);
  assert.equal((await service.store.getScopedAuthority("semantic", authorityScope, semanticAuthorityKey())).status, "missing");
  service.store.compareAndSetScopedAuthorityWithGuards = originalCas;
  const retried = await tool("spec_patch", apply);
  assert.equal(retried.data?.outcome, "APPLIED", JSON.stringify(retried.error ?? retried.data));
  assert.equal((await service.store.getScopedAuthority("semantic", authorityScope, semanticAuthorityKey())).status, "present");
  await stop();
  service = await start();
  const afterRestart = await tool("spec_patch", { ...baseArgs, requestId: "review-status", dryRun: true });
  assert.equal(afterRestart.data?.outcome, "REVIEW_TARGETS", JSON.stringify(afterRestart.error));
  assert.equal(afterRestart.data.findings.length, 0, JSON.stringify(afterRestart.data.findings));
  const taskArgs = (id, status = "todo") => ({ intent: "confirmTaskCreation", project, spec,
    requestId: `create-${id}`, reason: "Create a draft task", clientContext: "author",
    entity: id, subject: `Implement ${id}`, requirements: ["FR-1"], coverageScope: id === "TASK-2" ? undefined : "review", status });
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
  const reviewed = await tool("spec_patch", { ...draftReview.supplied,
    instructionPreview: draftReview.preview.data.instructionPreview, dryRun: false });
  assert.equal(reviewed.data?.outcome, "APPLIED", JSON.stringify(reviewed.error ?? reviewed.data));
  const promoted = await guided(promoteArgs);
  const started = await tool("spec_patch", { ...promoted.supplied, instructionPreview: promoted.preview.data.instructionPreview, dryRun: false });
  assert.equal(started.data?.outcome, "APPLIED", JSON.stringify(started.error ?? started.data));


  const branchRef = `refs/heads/spec-${spec}`;
  const storyDoc = `${spec}-user-stories.feature`;
  const caseDoc = `${spec}-use-cases.feature`;
  const readDoc = async (doc) => (await tool("spec_documents", { action: "read", project, spec, doc })).data.content;
  let story = await readDoc(storyDoc);
  let cases = await readDoc(caseDoc);
  assert.ok(!story.includes("@spec-ready"));
  let candidateCase = cases.replace("Branch: ok | check | An item exists | It is visible | end", "Branch: ok | check | An item exists | A redacted preview is visible | end");
  let candidateStory = story.replace("Then it is visible", "Then it is removed");
  assert.notEqual(candidateCase, cases);
  assert.notEqual(candidateStory, story);
  const blockChange = async (document, content, requestId) => {
    const originalHead = await git(bare, ["rev-parse", branchRef]);
    const originalBlob = await git(bare, ["rev-parse", `${branchRef}:.specs/${spec}/${document}`]);
    const before = await readDoc(document);
    const denied = await tool("spec_patch", { intent: "patch", project, spec, requestId,
      reason: "Change example used by an active task", clientContext: "author", dryRun: true,
      operations: [{ kind: "replace_document", document, content }] });
    assert.equal(denied.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(denied.error ?? denied.data));
    assert.equal(await git(bare, ["rev-parse", branchRef]), originalHead);
    assert.equal(await git(bare, ["rev-parse", `${branchRef}:.specs/${spec}/${document}`]), originalBlob);
    assert.equal(await readDoc(document), before);
  };
  const applyGuided = async (args) => {
    const prepared = await guided(args);
    const response = await tool("spec_patch", { ...prepared.supplied, instructionPreview: prepared.preview.data.instructionPreview, dryRun: false });
    assert.equal(response.data?.outcome, "APPLIED", JSON.stringify(response.error ?? response.data));
  };
  const reviewBddAndContent = async (round) => {
    const coverageReview = await guided({ ...coverageArgs, requestId: `bdd-updated-${round}` });
    const bddApplied = await tool("spec_patch", { ...coverageReview.supplied, instructionPreview: coverageReview.preview.data.instructionPreview,
      repositoryRootFingerprint: coverageReview.preview.data.baseGenerationSha256, dryRun: false });
    assert.equal(bddApplied.data?.outcome, "APPLIED", JSON.stringify(bddApplied.error ?? bddApplied.data));
    const targets = await tool("spec_patch", { ...baseArgs, requestId: `review-targets-${round}`, dryRun: true });
    assert.equal(targets.data?.outcome, "REVIEW_TARGETS", JSON.stringify(targets.error));
    assert.ok(targets.data.findings.some((item) => item.id === `${spec}:UC-1` && item.reason === "stale"));
    const newDecisions = targets.data.findings.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Reviewed changed BDD outcome" }));
    await applyGuided({ ...baseArgs, requestId: `review-changed-${round}`, decisions: newDecisions });
  };
  await blockChange(caseDoc, candidateCase, "blocked-uc-scoped");
  await blockChange(storyDoc, candidateStory, "blocked-scenario-scoped");
  await applyGuided({ ...promoteArgs, requestId: "demote-scoped-task", reason: "Return to draft before changing case", status: "todo" });
  await applyGuided({ intent: "patch", project, spec, requestId: "edit-draft-case-first", reason: "Change draft outcome", clientContext: "author",
    operations: [{ kind: "replace_document", document: caseDoc, content: candidateCase }] });
  await reviewBddAndContent("scoped");
  await applyGuided({ ...promoteArgs, requestId: "start-unscoped-task", entity: "TASK-2", reason: "Start reviewed unscoped task" });
  cases = await readDoc(caseDoc);
  story = await readDoc(storyDoc);
  candidateCase = cases.replace("A redacted preview is visible", "A fully redacted preview is visible");
  candidateStory = story.replace("Then it is visible", "Then it is removed");
  assert.notEqual(candidateCase, cases);
  assert.notEqual(candidateStory, story);
  await blockChange(caseDoc, candidateCase, "blocked-uc-unscoped");
  await blockChange(storyDoc, candidateStory, "blocked-scenario-unscoped");
  await applyGuided({ ...promoteArgs, requestId: "demote-unscoped-task", entity: "TASK-2", reason: "Return to draft before another change", status: "todo" });
  await applyGuided({ intent: "patch", project, spec, requestId: "edit-draft-case-second", reason: "Change draft outcome", clientContext: "author",
    operations: [{ kind: "replace_document", document: caseDoc, content: candidateCase }] });
  await reviewBddAndContent("unscoped");
  await applyGuided({ ...promoteArgs, requestId: "resume-unscoped-task", entity: "TASK-2", reason: "Resume work after owner review" });
  const finalTask = await readDoc("TASKS.md");
  assert.match(finalTask, /in-progress/u);
});
