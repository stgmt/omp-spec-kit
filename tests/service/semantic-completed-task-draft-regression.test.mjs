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

test("completed task history permits a reviewed future draft on a topic", async (t) => {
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
        snapshot: required.error.instructionSnapshot, clientContext: args.clientContext, ...(args.topic ? { topic: args.topic } : {}) });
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
  const reviewed = await tool("spec_patch", { ...draftReview.supplied,
    instructionPreview: draftReview.preview.data.instructionPreview, dryRun: false });
  assert.equal(reviewed.data?.outcome, "APPLIED", JSON.stringify(reviewed.error ?? reviewed.data));
  const promoted = await guided(promoteArgs);
  const started = await tool("spec_patch", { ...promoted.supplied, instructionPreview: promoted.preview.data.instructionPreview, dryRun: false });
  assert.equal(started.data?.outcome, "APPLIED", JSON.stringify(started.error ?? started.data));


  const finish = await guided({ ...promoteArgs, requestId: "complete-reviewed-task", reason: "Complete reviewed work", status: "done" });
  const completed = await tool("spec_patch", { ...finish.supplied, instructionPreview: finish.preview.data.instructionPreview, dryRun: false });
  assert.equal(completed.data?.outcome, "APPLIED", JSON.stringify(completed.error ?? completed.data));
  const canonicalTasks = (await tool("spec_documents", { action: "read", project, spec, doc: "TASKS.md" })).data.content;
  assert.match(canonicalTasks, /done/u);
  const topic = "next-release";
  const branch = await tool("spec_branch", { action: "create", project, spec, topic, requestId: "future-draft-branch" });
  assert.equal(branch.ok, true, JSON.stringify(branch.error));
  const canonicalRef = `refs/heads/spec-${spec}`;
  const initialCanonical = await git(bare, ["rev-parse", canonicalRef]);
  const initialTopic = await git(bare, ["rev-parse", `refs/heads/${branch.data.branch}`]);
  const oldFr = (await tool("spec_documents", { action: "read", project, spec, topic, doc: "FR.md" })).data.content;
  const revised = oldFr.replace("Show a preview.", "Show a redacted preview.");
  assert.notEqual(revised, oldFr);
  const futureArgs = { intent: "patch", project, spec, topic, requestId: "future-requirement-draft", reason: "Save an updated requirement as draft", clientContext: "author",
    operations: [{ kind: "replace_document", document: "FR.md", content: revised }] };
  const futurePreview = await guided(futureArgs);
  assert.equal(await git(bare, ["rev-parse", canonicalRef]), initialCanonical);
  assert.equal(await git(bare, ["rev-parse", `refs/heads/${branch.data.branch}`]), initialTopic);
  const futureApplied = await tool("spec_patch", { ...futurePreview.supplied, instructionPreview: futurePreview.preview.data.instructionPreview, dryRun: false });
  assert.equal(futureApplied.data?.outcome, "APPLIED", JSON.stringify(futureApplied.error ?? futureApplied.data));
  assert.equal(await git(bare, ["rev-parse", canonicalRef]), initialCanonical);
  assert.equal((await tool("spec_documents", { action: "read", project, spec, topic, doc: "TASKS.md" })).data.content, canonicalTasks);
  assert.equal((await tool("spec_documents", { action: "read", project, spec, topic, doc: "FR.md" })).data.content, revised);
  const topicArgs = { ...baseArgs, topic, requestId: "future-topic-targets", reason: "Inspect the future draft" };
  const targets = await tool("spec_patch", { ...topicArgs, dryRun: true });
  assert.equal(targets.data?.outcome, "REVIEW_TARGETS", JSON.stringify(targets.error));
  assert.ok(targets.data.findings.some((finding) => finding.id === `${spec}:FR-1` && ["missing", "stale"].includes(finding.reason)));
  const decisionsForTopic = targets.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Reviewed the future draft" }));
  const topicReview = await guided({ ...topicArgs, requestId: "future-topic-review", decisions: decisionsForTopic });
  const topicApproved = await tool("spec_patch", { ...topicReview.supplied, instructionPreview: topicReview.preview.data.instructionPreview, dryRun: false });
  assert.equal(topicApproved.data?.outcome, "APPLIED", JSON.stringify(topicApproved.error ?? topicApproved.data));
  const merged = await tool("spec_branch", { action: "merge", project, spec, topic, transferReviews: true, requestId: "future-reviewed-merge" });
  assert.equal(merged.ok, true, JSON.stringify(merged.error ?? merged.data));
  assert.notEqual(await git(bare, ["rev-parse", canonicalRef]), initialCanonical);
  assert.equal((await tool("spec_documents", { action: "read", project, spec, doc: "FR.md" })).data.content, revised);
  assert.equal((await tool("spec_documents", { action: "read", project, spec, doc: "TASKS.md" })).data.content, canonicalTasks);
});
