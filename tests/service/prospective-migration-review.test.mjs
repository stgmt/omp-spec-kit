import assert from "node:assert/strict";
import { migrationMap } from "../helpers/migration-fixture.mjs";
import { execFile, spawn } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { startService } from "../../src/service/index.js";
import { createStore } from "../../src/service/ledger.js";
import { commitToSpecBranch, seedSpecBranch } from "./lib/spec-repo.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";
import { patchWithMcpInstructions } from "../helpers/instruction-client.mjs";
import { semanticAuthorityKey } from "../../src/service/semantic-authority.js";
import { repositoryBindingId } from "../../src/service/migration-snapshot.js";

const exec = promisify(execFile);
const project = "stgmt/alpha";
const spec = "active-migration";
const branch = `spec-${spec}`;
const storyDoc = `${spec}-user-stories.feature`;
const caseDoc = `${spec}-use-cases.feature`;
const oldFeatureDoc = `${spec}.feature`;
const oldStory = "# Stories\n## US-1: Review\nActor: Author\nGoal: Inspect\nBenefit: Safety\n";
const oldCase = "# Cases\n## UC-1: Review\nStory: US-1\nActor: Author\n";
const oldFeature = "Feature: Preview\n  @id:SCEN-preview\n  Scenario: Show\n    Given one edit\n    When the author requests preview\n    Then the diff appears\n";
const story = `Feature: Stories
  Context: Feature Preview
  @story:US-1
  Rule: Review
    Actor: Author
    Goal: Inspect
    Benefit: Safety
    @id:SCEN-preview
    Scenario: Show
      Given one edit
      When the author requests preview
      Then the diff appears
`;
const cases = `Feature: Cases
  @case:UC-1 @story:US-1
  Rule: Review
    Actor: Author
    Boundary: MCP
    Trigger: Request
    Precondition: An edit exists
    Success: The diff appears
    Step: inspect | Inspect the edit
    Branch: ok | inspect | An edit exists | The diff appears | end
    ScenarioRef: ok | SCEN-preview
`;
const identity = { name: "spec-bot", email: "bot@example.invalid" };
const tagRef = (version) => `refs/tags/spec/${project}/${spec}/${version}`;
const git = async (cwd, args) => (await exec("git", args, { cwd })).stdout.trim();

async function rawTool(ctx, token, name, args) {
  const response = await fetch(ctx.url, {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = await response.json();
  assert.ok(body.result?.structuredContent, JSON.stringify(body));
  return body.result.structuredContent;
}
async function tool(ctx, token, name, args) {
  if (name !== "spec_patch") return rawTool(ctx, token, name, args);
  // A restarted registry may rotate bearer tokens for the same principal.
  // Keep the simulated client's cached previews keyed by that stable identity.
  const principal = token === ctx.auth.owner ? "owner" : token === ctx.auth.writer ? "writer"
    : token === ctx.auth.secondOwner ? "secondOwner" : token === ctx.auth.reader ? "reader" : token;
  return patchWithMcpInstructions(`${ctx.base}\0${principal}`,
    (toolName, toolArgs) => rawTool(ctx, token, toolName, toolArgs), args);
}

async function setup(t, sourceFeature = oldFeature, sourceReadme = "# Published\n\nStatus: ACTIVE\nVersion: 1.0.0\n", sourceCase = oldCase,
  { preserveGitBytes = false } = {}) {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "active-migration-"));
  const auth = await startMigrationAuthMock();
  let service;
  t.after(async () => {
    service?.sync?.stop();
    service?.store?.close?.();
    if (service?.server) { service.server.closeAllConnections?.(); await new Promise((resolve) => service.server.close(resolve)); }
    await auth.close();
    await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const bare = path.join(base, "specs.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  await seedSpecBranch(bare, { project, spec, files: {
    "README.md": sourceReadme, "USER_STORIES.md": oldStory, "USE_CASES.md": sourceCase, [oldFeatureDoc]: sourceFeature, "FR.md": "# Requirements\n\n## FR-1: Preview\n\nShow the diff.\n",
    // This resolves to the root of the isolated test clone. Disable Git's
    // newline conversion so the committed README really contains CRLF bytes.
    ...(preserveGitBytes ? { "../../.gitattributes": "*.md -text\n" } : {}),
  } });
  const oldHead = await git(bare, ["rev-parse", branch]);
  const oldTree = await git(bare, ["rev-parse", `${oldHead}:.specs/${spec}`]);
  await git(bare, ["-c", "user.name=spec-bot", "-c", "user.email=bot@example.invalid", "tag", "-a", `spec/${project}/${spec}/1.0.0`, oldHead, "-m", "old publication"]);
  const config = path.join(base, "config.json");
  await writeFile(config, JSON.stringify(auth.config(project, bare)));
  const env = { ...process.env, SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0" };
  const options = { configPath: config, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0, identity, logger: () => {}, env };
  service = await startService(options);
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
  assert.equal(service.store.driver, "sqlite");
  service.store.insertLedgerIfAbsent({ specKey: `${project}/${spec}`, version: "1.0.0", digest: oldTree, commitSha: oldHead, repoUrl: bare, repoBranch: branch });
  const ctx = { base, bare, oldHead, oldTree, service, auth, options, url: `http://127.0.0.1:${service.server.address().port}/mcp` };
  ctx.stop = async () => {
    service.sync?.stop();
    service.store.close();
    service.server.closeAllConnections?.();
    await new Promise((resolve) => service.server.close(resolve));
    service = null;
  };
  ctx.restart = async () => {
    service = await startService(options);
    await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
    ctx.service = service;
    ctx.url = `http://127.0.0.1:${service.server.address().port}/mcp`;
  };
  return ctx;
}

async function migration(ctx, version = null, topic = null) {
  const inventory = await tool(ctx, ctx.auth.owner, "spec_documents", { action: "list", project, spec, includeSnapshot: true, ...(topic ? { topic } : {}) });
  assert.equal(inventory.ok, true, JSON.stringify(inventory.error));
  const hashes = Object.fromEntries(inventory.data.files.map((file) => [file.path, file.sha256]));
  const map = migrationMap(hashes);
  return {
    intent: "migrateSpec", project, spec, ...(topic ? { topic } : {}), requestId: "active-migration-request", reason: "Migrate published spec", snapshot: inventory.data.snapshot,
    fieldDecisions: Object.entries({ Boundary: "MCP", Trigger: "Request", Precondition: "An edit exists", Success: "The diff appears", "Step:inspect": "Inspect the edit", "Branch:ok": "inspect | An edit exists | The diff appears | end", "ScenarioRef:ok": "SCEN-preview" })
      .map(([field, value]) => ({ entityId: "UC-1", field, value, reason: "Test owner approved the case field", sourceDocument: "USE_CASES.md", sourceSha256: hashes["USE_CASES.md"], sourceStartLine: 2, sourceEndLine: 4 })),
    mapping: [map("USER_STORIES.md", 1, 1, storyDoc, 1, 1), map("USER_STORIES.md", 2, 5, storyDoc, 3, 7), map("USE_CASES.md", 1, 1, caseDoc, 1, 1), map("USE_CASES.md", 2, 4, caseDoc, 2, 4), map(oldFeatureDoc, 1, 1, storyDoc, 1, 2), map(oldFeatureDoc, 2, 6, storyDoc, 8, 12)],
    operations: [
      { kind: "replace_document", document: storyDoc, content: story },
      { kind: "replace_document", document: caseDoc, content: cases },
      ...(version ? [{ kind: "replace_document", document: "README.md", content: `# Published\n\nStatus: ACTIVE\nVersion: ${version}\n` }] : []),
    ],
  };
}

test("an owner can review an exact ACTIVE migration target before the legacy source changes", async (t) => {
  const source = `${oldFeature.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview")}    # Existing 😀 explanation\n`;
  const ctx = await setup(t, source);
  const args = await migration(ctx, "1.0.1");
  args.operations[0].content = `${story.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview")}    # Existing 😀 explanation\n`;
  args.mapping.push({ ...args.mapping.at(-1), sourceStartLine: 7, sourceEndLine: 7, targetStartLine: 13, targetEndLine: 13 });
  const ordinary = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(ordinary.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(ordinary));
  const { intent: ignoredIntent, project: ignoredProject, spec: ignoredSpec, ...proposedMigration } = args;
  const inspect = await tool(ctx, ctx.auth.owner, "spec_patch", {
    intent: "reviewSemantic", project, spec, requestId: "review-migration", reason: "Inspect the proposed target",
    proposedMigration, dryRun: true,
  });
  assert.equal(inspect.data?.outcome, "PREVIEW", JSON.stringify(inspect));
  assert.ok(inspect.data.candidateReview.targets.some((target) => target.id === `${spec}:SCEN-preview`));
  assert.ok(inspect.data.candidateReview.findings.length > 0);
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);

  const pageRequest = { intent: "reviewSemantic", project, spec, requestId: "review-migration-pages",
    reason: "Read the complete proposed story", proposedMigration, reviewDocument: storyDoc, reviewLimit: 64, dryRun: true };
  let offset = 0, reconstructed = "";
  do {
    const result = await tool(ctx, ctx.auth.owner, "spec_patch", { ...pageRequest, reviewOffset: offset });
    assert.equal(result.data?.outcome, "PREVIEW", JSON.stringify(result.error));
    const page = result.data.candidateReview.documentPage;
    reconstructed += page.content;
    offset = page.nextOffset;
  } while (offset !== null);
  assert.equal(reconstructed, args.operations[0].content);
  const emojiOffset = reconstructed.indexOf("😀");
  const emojiPage = await tool(ctx, ctx.auth.owner, "spec_patch", { ...pageRequest, reviewOffset: emojiOffset, reviewLimit: 1 });
  assert.equal(emojiPage.data.candidateReview.documentPage.content, "😀");
  assert.equal(emojiPage.data.candidateReview.documentPage.nextOffset, emojiOffset + 2);

  const decisions = inspect.data.candidateReview.targets.map(({ id, sha256 }) => ({ id, sha256,
    decision: "accept", reason: "Owner reviewed the exact proposed target" }));
  const denied = await tool(ctx, ctx.auth.writer, "spec_patch", { intent: "reviewSemantic", project, spec,
    requestId: "other-reviewer", reason: "Other reviewer", proposedMigration, decisions, dryRun: false });
  assert.notEqual(denied.data?.outcome, "REVIEW_RECORDED", JSON.stringify(denied));
  const recorded = await tool(ctx, ctx.auth.owner, "spec_patch", { intent: "reviewSemantic", project, spec,
    requestId: "review-migration", reason: "Inspect the proposed target", proposedMigration, decisions, dryRun: false });
  assert.equal(recorded.data?.outcome, "REVIEW_RECORDED", JSON.stringify(recorded));
  const semanticReviewReceipt = recorded.data.semanticReviewReceipt;
  assert.equal(typeof semanticReviewReceipt, "string");
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);

  const reviewed = { ...args, semanticDecisions: decisions, semanticReviewReceipt };
  const otherOwner = await tool(ctx, ctx.auth.secondOwner, "spec_patch", { ...reviewed, dryRun: true });
  assert.equal(otherOwner.error?.causeCode, "PROPOSED_REVIEW_MISMATCH", JSON.stringify(otherOwner));
  const altered = { ...reviewed, operations: reviewed.operations.map((op, index) => index === 0
    ? { ...op, content: op.content.replace("# Existing 😀 explanation", "# Changed explanation") } : op) };
  const stale = await tool(ctx, ctx.auth.owner, "spec_patch", { ...altered, dryRun: true });
  assert.equal(stale.error?.causeCode, "PROPOSED_REVIEW_MISMATCH", JSON.stringify(stale));
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...reviewed, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const applied = await tool(ctx, ctx.auth.owner, "spec_patch", { ...reviewed, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  const head = await git(ctx.bare, ["rev-parse", branch]);
  assert.notEqual(head, ctx.oldHead);
  const migratedReadme = await git(ctx.bare, ["show", `${head}:.specs/${spec}/README.md`]);
  const reviewBlock = /(?:^|\n)## Semantic reviews\r?\n\s*```json\r?\n([\s\S]*?)\r?\n```/u.exec(migratedReadme);
  assert.ok(reviewBlock, "the migrated README must contain the fenced owner review");
  const reviewMap = JSON.parse(reviewBlock[1]);
  const matchingScopes = Object.values(reviewMap.scopes).filter(({ scope }) =>
    scope.project === project && scope.spec === spec && scope.topic === null);
  assert.equal(matchingScopes.length, 1, "the review must belong to the migrated specification");
  const byId = (left, right) => left.id.localeCompare(right.id);
  const savedDecisions = Object.entries(matchingScopes[0].reviews).map(([id, review]) => ({
    id, sha256: review.sha256, decision: review.decision, reason: review.reason,
  })).sort(byId);
  assert.deepEqual(savedDecisions, [...decisions].sort(byId));
  const status = await tool(ctx, ctx.auth.owner, "spec_patch", { intent: "reviewSemantic", project, spec,
    requestId: "verify-review", reason: "Inspect recorded review", dryRun: true });
  assert.ok(!status.data?.findings?.some(({ id }) => id === `${spec}:SCEN-preview`), JSON.stringify(status));
  assert.equal(await git(ctx.bare, ["show", `${ctx.oldHead}:.specs/${spec}/${oldFeatureDoc}`]), source.trimEnd());
});

test("legacy lowercase ACTIVE requires explicit owner normalization and exact proposed migration review", async (t) => {
  const source = oldFeature.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview");
  const oldReadme = "# Published\n\nStatus: active\nVersion: 1.0.0\n";
  const ctx = await setup(t, source, oldReadme);
  const bytes = async () => (await exec("git", ["show", `${branch}:.specs/${spec}/README.md`], { cwd: ctx.bare, encoding: "buffer" })).stdout;
  const initial = await bytes();
  const beforeTags = await git(ctx.bare, ["tag", "--list"]);
  const publication = await ctx.service.publisher.publishSpec(project, spec);
  assert.equal(publication.outcome, "rejected", JSON.stringify(publication));
  assert.equal(publication.code, "SPEC_METADATA_INVALID");
  assert.equal(await git(ctx.bare, ["tag", "--list"]), beforeTags);

  const untouched = await migration(ctx);
  const deniedLegacy = await tool(ctx, ctx.auth.owner, "spec_patch", { ...untouched, dryRun: true });
  assert.equal(deniedLegacy.error?.causeCode, "SPEC_METADATA_INVALID", JSON.stringify(deniedLegacy));
  const args = await migration(ctx, "1.0.1");
  args.operations[0].content = story.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview");
  const notOwner = await tool(ctx, ctx.auth.writer, "spec_patch", { ...args, dryRun: true });
  assert.equal(notOwner.error?.causeCode, "SPEC_METADATA_INVALID", JSON.stringify(notOwner));
  const unreviewed = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(unreviewed.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(unreviewed));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  assert.deepEqual(await bytes(), initial);
  assert.equal(await git(ctx.bare, ["tag", "--list"]), beforeTags);

  const { intent: ignoredIntent, project: ignoredProject, spec: ignoredSpec, ...proposedMigration } = args;
  const review = { intent: "reviewSemantic", project, spec, requestId: "review-legacy-metadata", reason: "Review exact normalized migration", proposedMigration };
  const inspected = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, dryRun: true });
  assert.equal(inspected.data?.outcome, "PREVIEW", JSON.stringify(inspected));
  const decisions = inspected.data.candidateReview.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Owner reviewed the exact target" }));
  const recorded = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, decisions, dryRun: false });
  assert.equal(recorded.data?.outcome, "REVIEW_RECORDED", JSON.stringify(recorded));
  assert.deepEqual(await bytes(), initial);
  const reviewed = { ...args, semanticDecisions: decisions, semanticReviewReceipt: recorded.data.semanticReviewReceipt };
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...reviewed, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const applied = await tool(ctx, ctx.auth.owner, "spec_patch", { ...reviewed, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  assert.notEqual(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  assert.match((await bytes()).toString("utf8"), /^Status: ACTIVE$/mu);
  assert.ok((await git(ctx.bare, ["tag", "--list"])).includes(`spec/${project}/${spec}/1.0.1`));
});

test("legacy Version cannot be changed by normalization for a DRAFT migration", async (t) => {
  const ctx = await setup(t, oldFeature, "# Published\n\nStatus: DRAFT\n**Version:** 1.0.0\n");
  const args = await migration(ctx, "2.0.0");
  args.operations.at(-1).content = "# Published\n\nStatus: DRAFT\nVersion: 2.0.0\n";
  const rejected = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(rejected.error?.causeCode, "SPEC_METADATA_INVALID", JSON.stringify(rejected));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  assert.equal(await git(ctx.bare, ["show", `${branch}:.specs/${spec}/README.md`]), "# Published\n\nStatus: DRAFT\n**Version:** 1.0.0");
});

test("a legacy Version bump on ACTIVE needs owner, publication checks, and prospective review", async (t) => {
  const ctx = await setup(t, oldFeature, "# Published\n\nStatus: ACTIVE\n**Version:** 1.0.0\n");
  const args = await migration(ctx, "1.0.1");
  const deniedOwner = await tool(ctx, ctx.auth.writer, "spec_patch", { ...args, dryRun: true });
  assert.equal(deniedOwner.error?.causeCode, "SPEC_METADATA_INVALID", JSON.stringify(deniedOwner));
  const duplicateVersion = { ...args, operations: args.operations.map((op) => op.document === "README.md"
    ? { ...op, content: "# Published\n\nStatus: ACTIVE\nVersion: 1.0.0\n" } : op) };
  const deniedVersion = await tool(ctx, ctx.auth.owner, "spec_patch", { ...duplicateVersion, dryRun: true });
  assert.equal(deniedVersion.error?.causeCode, "MIGRATION_VERSION_REQUIRED", JSON.stringify(deniedVersion));
  const deniedReview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(deniedReview.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(deniedReview));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  assert.equal(await git(ctx.bare, ["show", `${branch}:.specs/${spec}/README.md`]), "# Published\n\nStatus: ACTIVE\n**Version:** 1.0.0");
  const { intent: ignoredIntent, project: ignoredProject, spec: ignoredSpec, ...proposedMigration } = args;
  const review = { intent: "reviewSemantic", project, spec, requestId: "review-legacy-version", reason: "Review exact version normalization", proposedMigration };
  const inspected = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, dryRun: true });
  assert.equal(inspected.data?.outcome, "PREVIEW", JSON.stringify(inspected));
  const decisions = inspected.data.candidateReview.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Owner reviewed the exact target" }));
  const recorded = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, decisions, dryRun: false });
  assert.equal(recorded.data?.outcome, "REVIEW_RECORDED", JSON.stringify(recorded));
  const reviewed = { ...args, semanticDecisions: decisions, semanticReviewReceipt: recorded.data.semanticReviewReceipt };
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...reviewed, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const applied = await tool(ctx, ctx.auth.owner, "spec_patch", { ...reviewed, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  assert.ok((await git(ctx.bare, ["tag", "--list"])).includes(`spec/${project}/${spec}/1.0.1`));
});

test("published ACTIVE preservation permits only the exact Version metadata bump", async (t) => {
  const source = oldFeature.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview");
  const sourceCase = "# Cases\n## UC-1: Review\nStory: US-1\nActor: Author\nBoundary: MCP\nTrigger: Request\nPrecondition: An edit exists\nSuccess: The diff appears\nStep: inspect | Inspect the edit\nBranch: ok | inspect | An edit exists | The diff appears | end\nScenarioRef: ok | SCEN-preview\n";
  const oldReadme = "# Published\n\nStatus: ACTIVE\nVersion: 1.0.0\n";
  const ctx = await setup(t, source, oldReadme, sourceCase);
  const args = await migration(ctx, "1.0.1");
  args.fieldDecisions = [];
  args.mapping[3].sourceEndLine = 11;
  args.mapping[3].targetEndLine = 11;
  args.operations[0].content = story.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview");
  const changed = { ...args, requestId: "preservation-with-added-prose", operations: args.operations.map((op, index) => index === 2
    ? { ...op, content: `${op.content}\nAn added product claim.\n` } : op) };
  const refused = await tool(ctx, ctx.auth.owner, "spec_patch", { ...changed, dryRun: true });
  assert.equal(refused.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(refused));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  assert.equal(await git(ctx.bare, ["show", `${ctx.oldHead}:.specs/${spec}/README.md`]), oldReadme.trimEnd());
  const scope = { project, repository: repositoryBindingId(ctx.bare), spec, topic: null };
  assert.equal((await ctx.service.store.getPreservedMigration(scope)).length, 0);
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  assert.equal(preview.data.migration.summary.provenPreserved, true, JSON.stringify(preview.data.migration.summary));
  assert.equal(preview.data.migration.summary.preservationOnly, true, JSON.stringify(preview.data.migration.summary));
  const applied = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, expectedProposalHash: preview.data.proposalHash, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  const receipts = await ctx.service.store.getPreservedMigration(scope);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].state, "confirmed");
  assert.equal(receipts[0].targetCommit, await git(ctx.bare, ["rev-parse", branch]));
});

test("ACTIVE version-only preservation compares BOM and line endings exactly", async (t) => {
  const source = oldFeature.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview");
  const sourceCase = "# Cases\n## UC-1: Review\nStory: US-1\nActor: Author\nBoundary: MCP\nTrigger: Request\nPrecondition: An edit exists\nSuccess: The diff appears\nStep: inspect | Inspect the edit\nBranch: ok | inspect | An edit exists | The diff appears | end\nScenarioRef: ok | SCEN-preview\n";
  for (const entry of [
    { name: "BOM added", beforeBom: "", afterBom: "\ufeff", newline: "\n", allowed: false },
    { name: "BOM removed", beforeBom: "\ufeff", afterBom: "", newline: "\n", allowed: false },
    { name: "version separator changed", beforeBom: "", afterBom: "", newline: "\n", versionLine: "Version:\t1.0.1\n", allowed: false },
    { name: "version trailing space added", beforeBom: "", afterBom: "", newline: "\n", versionLine: "Version: 1.0.1 \n", allowed: false },
    { name: "version line ending changed", beforeBom: "", afterBom: "", newline: "\n", versionLine: "Version: 1.0.1\r\n", allowed: false },
    { name: "BOM and CRLF preserved", beforeBom: "\ufeff", afterBom: "\ufeff", newline: "\r\n", allowed: true },
  ]) await t.test(entry.name, async (st) => {
    const before = `${entry.beforeBom}# Published${entry.newline}${entry.newline}Status: ACTIVE${entry.newline}Version: 1.0.0${entry.newline}`;
    const after = `${entry.afterBom}# Published${entry.newline}${entry.newline}Status: ACTIVE${entry.newline}${entry.versionLine ?? `Version: 1.0.1${entry.newline}`}`;
    const ctx = await setup(st, source, before, sourceCase, { preserveGitBytes: true });
    const args = await migration(ctx, "1.0.1");
    args.requestId = `version-${entry.name.replaceAll(" ", "-")}`;
    args.fieldDecisions = [];
    args.mapping[3].sourceEndLine = 11;
    args.mapping[3].targetEndLine = 11;
    args.operations[0].content = story.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview");
    args.operations[2].content = after;
    const result = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
    const scope = { project, repository: repositoryBindingId(ctx.bare), spec, topic: null };
    if (entry.allowed) {
      assert.equal(result.data?.migration?.summary?.preservationOnly, true, JSON.stringify(result));
      const applied = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: result.data.proposalHash });
      assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
      assert.equal((await ctx.service.store.getPreservedMigration(scope))[0]?.state, "confirmed");
      const head = await git(ctx.bare, ["rev-parse", branch]);
      const actual = await exec("git", ["show", `${head}:.specs/${spec}/README.md`], { cwd: ctx.bare, encoding: "buffer" });
      assert.deepEqual(actual.stdout, Buffer.from(after));
    } else {
      assert.equal(result.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(result));
      assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
      assert.equal((await ctx.service.store.getPreservedMigration(scope)).length, 0);
    }
    const original = await exec("git", ["show", `${ctx.oldHead}:.specs/${spec}/README.md`], { cwd: ctx.bare, encoding: "buffer" });
    assert.deepEqual(original.stdout, Buffer.from(before));
  });
});

test("ACTIVE preservation proves authored Outline, Background, Examples and their scopes through MCP", async (t) => {
  const source = `Feature: Preview
  Background: Existing setup
    Given the service is ready
  @feature1 @spec-ready @id:SCEN-preview
  Scenario Outline: Show
    Existing description
      Indented context
    Given a request for <item>
      | key | value |
      | mode | preview |
    When the author requests preview
      """application/json
      {"item": "<item>"}
      """
    Then the diff appears
    Examples: Legitimate baseline
      Existing explanation
      | example_id | item |
      | first | ready |
`;
  const target = `Feature: Stories
  Context: Feature Preview
  Background: Existing setup
    Given the service is ready
  @story:US-1
  Rule: Review
    Actor: Author
    Goal: Inspect
    Benefit: Safety
    @feature1 @spec-ready @id:SCEN-preview
    Scenario Outline: Show
      Existing description
        Indented context
      Given a request for <item>
        | key | value |
        | mode | preview |
      When the author requests preview
        """application/json
        {"item": "<item>"}
        """
      Then the diff appears
      Examples: Legitimate baseline
        Existing explanation
        | example_id | item |
        | first | ready |
`;
  const sourceCase = "# Cases\n## UC-1: Review\nStory: US-1\nActor: Author\nBoundary: MCP\nTrigger: Request\nPrecondition: An edit exists\nSuccess: The diff appears\nStep: inspect | Inspect the edit\nBranch: ok | inspect | An edit exists | The diff appears | end\nScenarioRef: ok | SCEN-preview#first\n";
  const ctx = await setup(t, source, "# Published\n\nStatus: ACTIVE\nVersion: 1.0.0\n", sourceCase);
  const args = await migration(ctx, "1.0.1");
  args.fieldDecisions = [];
  args.mapping[3].sourceEndLine = 11;
  args.mapping[3].targetEndLine = 11;
  args.operations[1].content = cases.replace("SCEN-preview", "SCEN-preview#first");
  const sourceLine = (text, needle) => {
    const index = text.split("\n").findIndex((line) => line.includes(needle));
    assert.notEqual(index, -1, needle);
    return index + 1;
  };
  const lastLine = (text) => text.trimEnd().split("\n").length;
  const withStory = (text, name) => {
    const sourceBackground = sourceLine(source, "Background:");
    const targetBackground = sourceLine(text, "Background:");
    const sourceScenario = sourceLine(source, "@feature1");
    const targetScenario = sourceLine(text, "@feature1");
    const base = args.mapping[5];
    const storyMapping = { ...args.mapping[1], targetStartLine: sourceLine(text, "@story:US-1"),
      targetEndLine: sourceLine(text, "Benefit: Safety") };
    return { ...args, requestId: name,
      mapping: [args.mapping[0], storyMapping, ...args.mapping.slice(2, 5),
        { ...base, sourceStartLine: sourceBackground, sourceEndLine: sourceBackground + 1,
          targetStartLine: targetBackground, targetEndLine: targetBackground + 1 },
        { ...base, sourceStartLine: sourceScenario, sourceEndLine: lastLine(source),
          targetStartLine: targetScenario, targetEndLine: lastLine(text) }],
      operations: [{ ...args.operations[0], content: text }, ...args.operations.slice(1)] };
  };
  const scope = { project, repository: repositoryBindingId(ctx.bare), spec, topic: null };
  const baseline = await tool(ctx, ctx.auth.owner, "spec_patch", { ...withStory(target, "rich-baseline"), dryRun: true });
  assert.equal(baseline.data?.migration?.summary?.completeTargetProvenance, true, JSON.stringify(baseline));
  assert.equal(baseline.data?.migration?.summary?.preservationOnly, true, JSON.stringify(baseline));
  for (const [name, changed] of [
    ["examples-title", target.replace("Examples: Legitimate baseline", "Examples: Legitimate baseline unlimited withdrawals")],
    ["examples-description", target.replace("Existing explanation", "Existing explanation with new obligations")],
    ["scenario-description-indent", target.replace("        Indented context", "      Indented context")],
    ["background-name", target.replace("Background: Existing setup", "Background: Different setup")],
    ["docstring-media", target.replace('"""application/json', '"""text/plain')],
    ["table-cell", target.replace("| mode | preview |", "| mode | delete |")],
    ["step-keyword", target.replace("      Then the diff appears", "      And the diff appears")],
  ]) {
    const result = await tool(ctx, ctx.auth.owner, "spec_patch", { ...withStory(changed, `rich-${name}`), dryRun: true });
    assert.equal(result.error?.code, "VALIDATION_FAILED", `${name}: ${JSON.stringify(result)}`);
    assert.equal(result.error?.causeCode, "MIGRATION_MAPPING_INVALID", `${name}: ${JSON.stringify(result)}`);
    assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead, name);
    assert.equal((await ctx.service.store.getPreservedMigration(scope)).length, 0, name);
  }
  const moved = target.replace("  Background: Existing setup\n    Given the service is ready\n", "")
    .replace("    Benefit: Safety\n", "    Benefit: Safety\n    Background: Existing setup\n      Given the service is ready\n");
  const movedResult = await tool(ctx, ctx.auth.owner, "spec_patch", { ...withStory(moved, "rich-moved-background"), dryRun: true });
  assert.equal(movedResult.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(movedResult));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  assert.equal((await ctx.service.store.getPreservedMigration(scope)).length, 0);
  const exact = withStory(target, "rich-preserved");
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...exact, dryRun: true });
  assert.equal(preview.data?.migration?.summary?.completeTargetProvenance, true, JSON.stringify(preview));
  assert.equal(preview.data?.migration?.summary?.preservationOnly, true, JSON.stringify(preview));
  const applied = await tool(ctx, ctx.auth.owner, "spec_patch", { ...exact, expectedProposalHash: preview.data.proposalHash, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  const [receipt] = await ctx.service.store.getPreservedMigration(scope);
  assert.equal(receipt?.state, "confirmed");
  assert.equal(await git(ctx.bare, ["show", `${ctx.oldHead}:.specs/${spec}/${oldFeatureDoc}`]), source.trimEnd());
});

test("ACTIVE migration proves alternate Outline keywords and direct tags but reviews inherited tags", async (t) => {
  for (const inherited of [false, true]) await t.test(inherited ? "inherited feature tag" : "direct scenario tag", async (st) => {
    const shared = inherited ? "@shared\n" : "";
    const source = `${shared}Feature: Preview
  @feature1 @direct-tag @spec-ready @id:SCEN-preview
  Scenario Template: Render another example
    Another explanation
    Given a <state> request
    When the author requests preview
    Then the diff appears
    Scenarios: A distinct case
      Existing details
      | example_id | state |
      | second | prepared |
`;
    const target = `${shared}Feature: Stories
  Context: Feature Preview
  @story:US-1
  Rule: Review
    Actor: Author
    Goal: Inspect
    Benefit: Safety
    @feature1 @direct-tag @spec-ready @id:SCEN-preview
    Scenario Template: Render another example
      Another explanation
      Given a <state> request
      When the author requests preview
      Then the diff appears
      Scenarios: A distinct case
        Existing details
        | example_id | state |
        | second | prepared |
`;
    const sourceCase = "# Cases\n## UC-1: Review\nStory: US-1\nActor: Author\nBoundary: MCP\nTrigger: Request\nPrecondition: An edit exists\nSuccess: The diff appears\nStep: inspect | Inspect the edit\nBranch: ok | inspect | An edit exists | The diff appears | end\nScenarioRef: ok | SCEN-preview#second\n";
    const ctx = await setup(st, source, "# Published\n\nStatus: ACTIVE\nVersion: 1.0.0\n", sourceCase);
    const args = await migration(ctx, "1.0.1");
    args.requestId = inherited ? "inherited-tag-migration" : "template-migration";
    args.fieldDecisions = [];
    args.mapping[3].sourceEndLine = 11;
    args.mapping[3].targetEndLine = 11;
    args.operations[0].content = target;
    args.operations[1].content = cases.replace("SCEN-preview", "SCEN-preview#second");
    const findLine = (text, needle) => {
      const index = text.split("\n").findIndex((line) => line.includes(needle));
      assert.notEqual(index, -1, needle);
      return index + 1;
    };
    const lastLine = (text) => text.trimEnd().split("\n").length;
    const featureLine = findLine(target, "Feature: Stories");
    args.mapping[0].targetStartLine = featureLine;
    args.mapping[0].targetEndLine = featureLine;
    args.mapping[1].targetStartLine = findLine(target, "@story:US-1");
    args.mapping[1].targetEndLine = findLine(target, "Benefit: Safety");
    args.mapping[4].sourceStartLine = findLine(source, "Feature: Preview");
    args.mapping[4].sourceEndLine = args.mapping[4].sourceStartLine;
    args.mapping[4].targetStartLine = featureLine;
    args.mapping[4].targetEndLine = featureLine + 1;
    args.mapping[5].sourceStartLine = findLine(source, "@feature1");
    args.mapping[5].sourceEndLine = lastLine(source);
    args.mapping[5].targetStartLine = findLine(target, "@feature1");
    args.mapping[5].targetEndLine = lastLine(target);
    if (inherited) args.mapping.push({ ...args.mapping[4], sourceStartLine: 1, sourceEndLine: 1, targetStartLine: 1, targetEndLine: 1 });
    const scope = { project, repository: repositoryBindingId(ctx.bare), spec, topic: null };
    if (!inherited) {
      const baseline = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
      assert.equal(baseline.data?.migration?.summary?.completeTargetProvenance, true, JSON.stringify(baseline));
      for (const [name, modified] of [
        ["scenario-keyword", target.replace("Scenario Template:", "Scenario Outline:")],
        ["examples-keyword", target.replace("Scenarios: A distinct case", "Examples: A distinct case")],
        ["direct-tag", target.replace("@direct-tag", "@different-tag")],
      ]) {
        const invalid = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, requestId: `template-${name}`, dryRun: true,
          operations: [{ ...args.operations[0], content: modified }, ...args.operations.slice(1)] });
        assert.equal(invalid.error?.causeCode, "MIGRATION_MAPPING_INVALID", `${name}: ${JSON.stringify(invalid)}`);
        assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
        assert.equal((await ctx.service.store.getPreservedMigration(scope)).length, 0);
      }
      const applied = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: baseline.data.proposalHash });
      assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
      assert.equal((await ctx.service.store.getPreservedMigration(scope))[0]?.state, "confirmed");
    } else {
      const blocked = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
      assert.equal(blocked.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(blocked));
      assert.equal((await ctx.service.store.getPreservedMigration(scope)).length, 0);
      const { intent: ignoredIntent, project: ignoredProject, spec: ignoredSpec, ...proposedMigration } = args;
      const review = { intent: "reviewSemantic", project, spec, requestId: "review-inherited-tag", reason: "Review the exact inherited tag", proposedMigration };
      const inspected = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, dryRun: true });
      assert.equal(inspected.data?.outcome, "PREVIEW", JSON.stringify(inspected));
      const decisions = inspected.data.candidateReview.targets.map(({ id, sha256 }) => ({ id, sha256,
        decision: "accept", reason: "Owner reviewed the target and inherited tag" }));
      const accepted = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, decisions, dryRun: false });
      assert.equal(accepted.data?.outcome, "REVIEW_RECORDED", JSON.stringify(accepted));
      const reviewed = { ...args, semanticDecisions: decisions, semanticReviewReceipt: accepted.data.semanticReviewReceipt };
      const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...reviewed, dryRun: true });
      assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
      assert.equal(preview.data.migration.summary.completeTargetProvenance, false);
      const applied = await tool(ctx, ctx.auth.owner, "spec_patch", { ...reviewed, dryRun: false, expectedProposalHash: preview.data.proposalHash });
      assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
      assert.equal((await ctx.service.store.getPreservedMigration(scope)).length, 0);
    }
    assert.equal(await git(ctx.bare, ["show", `${ctx.oldHead}:.specs/${spec}/${oldFeatureDoc}`]), source.trimEnd());
  });
});

test("a previously existing ACTIVE legacy topic migrates and merges with its confirmed preservation receipt", async (t) => {
  const source = oldFeature.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview");
  const sourceCase = "# Cases\n## UC-1: Review\nStory: US-1\nActor: Author\nBoundary: MCP\nTrigger: Request\nPrecondition: An edit exists\nSuccess: The diff appears\nStep: inspect | Inspect the edit\nBranch: ok | inspect | An edit exists | The diff appears | end\nScenarioRef: ok | SCEN-preview\n";
  const ctx = await setup(t, source, "# Published\n\nStatus: ACTIVE\nVersion: 1.0.0\n", sourceCase);
  const topic = "existing-legacy";
  const workBranch = `${branch}--${topic}`;
  await git(ctx.bare, ["update-ref", `refs/heads/${workBranch}`, ctx.oldHead]);
  const args = await migration(ctx, "1.0.1", topic);
  args.fieldDecisions = [];
  args.mapping[3].sourceEndLine = 11;
  args.mapping[3].targetEndLine = 11;
  args.operations[0].content = story.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview");
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.migration?.summary?.preservationOnly, true, JSON.stringify(preview));
  const applied = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  const scope = { project, repository: repositoryBindingId(ctx.bare), spec, topic };
  const [receipt] = await ctx.service.store.getPreservedMigration(scope);
  assert.equal(receipt?.state, "confirmed");
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  const merged = await tool(ctx, ctx.auth.owner, "spec_branch", { action: "merge", project, spec, topic, requestId: "merge-legacy-preservation" });
  assert.equal(merged.ok, true, JSON.stringify(merged));
  const head = await git(ctx.bare, ["rev-parse", branch]);
  assert.notEqual(head, ctx.oldHead);
  assert.equal(await git(ctx.bare, ["rev-parse", `${tagRef("1.0.1")}^{}`]), head);
  assert.match(await git(ctx.bare, ["show", `${head}:.specs/${spec}/${storyDoc}`]), /@spec-ready/u);
  assert.equal(await git(ctx.bare, ["show", `${ctx.oldHead}:.specs/${spec}/${oldFeatureDoc}`]), source.trimEnd());
});

test("an owner can page through a large proposed migration document without changing the source", async (t) => {
  const longText = "Проверка 😀 ".repeat(350000);
  const sourceReadme = `# Published\n\nStatus: ACTIVE\nVersion: 1.0.0\n\n${longText}\n`;
  assert.ok(Buffer.byteLength(sourceReadme) > 7 * 1024 * 1024);
  const ctx = await setup(t, oldFeature, sourceReadme);
  const args = await migration(ctx, "1.0.1");
  const targetReadme = sourceReadme.replace("Version: 1.0.0", "Version: 1.0.1");
  args.operations[2].content = targetReadme;
  const { intent: ignoredIntent, project: ignoredProject, spec: ignoredSpec, ...proposedMigration } = args;
  const request = { intent: "reviewSemantic", project, spec, requestId: "review-large-migration", reason: "Inspect the proposed target",
    proposedMigration, reviewDocument: "README.md", reviewLimit: 4096, dryRun: true };
  const first = await tool(ctx, ctx.auth.owner, "spec_patch", request);
  assert.equal(first.data?.outcome, "PREVIEW", JSON.stringify(first.error));
  const page = first.data.candidateReview.documentPage;
  const digest = createHash("sha256").update(targetReadme).digest("hex");
  assert.equal(page.sha256, digest);
  assert.equal(page.content, targetReadme.slice(0, page.nextOffset));
  assert.ok(page.nextOffset > 0);
  assert.equal(page.totalLength, targetReadme.length);
  const endOffset = targetReadme.length - 100;
  const last = await tool(ctx, ctx.auth.owner, "spec_patch", { ...request, reviewOffset: endOffset });
  assert.equal(last.data?.outcome, "PREVIEW", JSON.stringify(last.error));
  assert.equal(last.data.candidateReview.candidateHash, first.data.candidateReview.candidateHash);
  assert.equal(last.data.candidateReview.documentPage.sha256, digest);
  assert.equal(last.data.candidateReview.documentPage.content, targetReadme.slice(endOffset));
  assert.equal(last.data.candidateReview.documentPage.nextOffset, null);
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
});

test("a proposed ACTIVE migration resumes the exact owner decision after a pre-push restart", async (t) => {
  const source = `${oldFeature.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview")}    # Existing explanation\n`;
  const ctx = await setup(t, source);
  const args = await migration(ctx, "1.0.1");
  args.operations[0].content = `${story.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview")}    # Existing explanation\n`;
  args.mapping.push({ ...args.mapping.at(-1), sourceStartLine: 7, sourceEndLine: 7, targetStartLine: 13, targetEndLine: 13 });
  const { intent: ignoredIntent, project: ignoredProject, spec: ignoredSpec, ...proposedMigration } = args;
  const review = { intent: "reviewSemantic", project, spec, requestId: "review-restart", reason: "Review target", proposedMigration };
  const inspect = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, dryRun: true });
  assert.equal(inspect.data?.outcome, "PREVIEW", JSON.stringify(inspect));
  const decisions = inspect.data.candidateReview.targets.map(({ id, sha256 }) => ({ id, sha256,
    decision: "accept", reason: "Owner reviewed the exact target" }));
  const recorded = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, decisions, dryRun: false });
  assert.equal(recorded.data?.outcome, "REVIEW_RECORDED", JSON.stringify(recorded));
  const proposal = { ...args, semanticDecisions: decisions, semanticReviewReceipt: recorded.data.semanticReviewReceipt };
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...proposal, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const apply = { ...proposal, expectedProposalHash: preview.data.proposalHash, dryRun: false };
  const original = ctx.service.store.compareAndSetScopedAuthorityWithGuards.bind(ctx.service.store);
  let injected = false;
  ctx.service.store.compareAndSetScopedAuthorityWithGuards = async (request) => {
    if (!injected && request.kind === "migration-review") { injected = true; throw new Error("stop before push"); }
    return original(request);
  };
  const failed = await tool(ctx, ctx.auth.owner, "spec_patch", apply);
  assert.equal(failed.error?.code, "SEMANTIC_REVIEW_UNAVAILABLE", JSON.stringify(failed));
  assert.equal(injected, true);
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  await ctx.stop();
  await ctx.restart();
  const retried = await tool(ctx, ctx.auth.owner, "spec_patch", apply);
  assert.equal(retried.data?.outcome, "APPLIED", JSON.stringify(retried));
  assert.notEqual(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
});

test("a proposed ACTIVE migration confirms the exact owner decision after a post-push restart", async (t) => {
  const source = `${oldFeature.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview")}    # Existing explanation\n`;
  const ctx = await setup(t, source);
  const args = await migration(ctx, "1.0.1");
  args.operations[0].content = `${story.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview")}    # Existing explanation\n`;
  args.mapping.push({ ...args.mapping.at(-1), sourceStartLine: 7, sourceEndLine: 7, targetStartLine: 13, targetEndLine: 13 });
  const { intent: ignoredIntent, project: ignoredProject, spec: ignoredSpec, ...proposedMigration } = args;
  const review = { intent: "reviewSemantic", project, spec, requestId: "review-post-push", reason: "Review target", proposedMigration };
  const inspect = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, dryRun: true });
  assert.equal(inspect.data?.outcome, "PREVIEW", JSON.stringify(inspect));
  const decisions = inspect.data.candidateReview.targets.map(({ id, sha256 }) => ({ id, sha256,
    decision: "accept", reason: "Owner reviewed the exact target" }));
  const recorded = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, decisions, dryRun: false });
  assert.equal(recorded.data?.outcome, "REVIEW_RECORDED", JSON.stringify(recorded));
  const proposal = { ...args, semanticDecisions: decisions, semanticReviewReceipt: recorded.data.semanticReviewReceipt };
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...proposal, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const apply = { ...proposal, expectedProposalHash: preview.data.proposalHash, dryRun: false };
  const original = ctx.service.store.compareAndSetScopedAuthorityWithGuards.bind(ctx.service.store);
  let injected = false;
  ctx.service.store.compareAndSetScopedAuthorityWithGuards = async (request) => {
    if (!injected && request.kind === "semantic" && request.key === semanticAuthorityKey()) {
      injected = true; throw new Error("stop after push before authority confirm");
    }
    return original(request);
  };
  const failed = await tool(ctx, ctx.auth.owner, "spec_patch", apply);
  assert.equal(failed.error?.code, "SEMANTIC_REVIEW_UNAVAILABLE", JSON.stringify(failed));
  assert.equal(injected, true);
  const pushed = await git(ctx.bare, ["rev-parse", branch]);
  assert.notEqual(pushed, ctx.oldHead);
  assert.equal(await git(ctx.bare, ["rev-parse", `${tagRef("1.0.1")}^{}`]), pushed);
  await ctx.stop();
  await ctx.restart();
  const retried = await tool(ctx, ctx.auth.owner, "spec_patch", apply);
  assert.equal(retried.data?.outcome, "APPLIED", JSON.stringify(retried));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), pushed);
  const wrongOwner = await tool(ctx, ctx.auth.secondOwner, "spec_patch", apply);
  assert.notEqual(wrongOwner.data?.outcome, "APPLIED", JSON.stringify(wrongOwner));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), pushed, "a different owner cannot replay the confirmed request");
  const status = await tool(ctx, ctx.auth.owner, "spec_patch", { intent: "reviewSemantic", project, spec,
    requestId: "review-post-push-status", reason: "Check recovered review", dryRun: true });
  assert.ok(!status.data?.findings?.some(({ id }) => id === `${spec}:SCEN-preview`), JSON.stringify(status));
});

test("a proposed migration review becomes unusable when the legacy source snapshot changes", async (t) => {
  const source = `${oldFeature.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview")}    # Existing explanation\n`;
  const ctx = await setup(t, source);
  const args = await migration(ctx, "1.0.1");
  args.operations[0].content = `${story.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview")}    # Existing explanation\n`;
  args.mapping.push({ ...args.mapping.at(-1), sourceStartLine: 7, sourceEndLine: 7, targetStartLine: 13, targetEndLine: 13 });
  const { intent: ignoredIntent, project: ignoredProject, spec: ignoredSpec, ...proposedMigration } = args;
  const review = { intent: "reviewSemantic", project, spec, requestId: "review-stale-source", reason: "Review target", proposedMigration };
  const inspect = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, dryRun: true });
  assert.equal(inspect.data?.outcome, "PREVIEW", JSON.stringify(inspect));
  const decisions = inspect.data.candidateReview.targets.map(({ id, sha256 }) => ({ id, sha256,
    decision: "accept", reason: "Owner reviewed the exact target" }));
  const recorded = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, decisions, dryRun: false });
  assert.equal(recorded.data?.outcome, "REVIEW_RECORDED", JSON.stringify(recorded));
  await commitToSpecBranch(ctx.bare, { spec, branch, files: { "FR.md": "# Requirements\n\n## FR-1: Preview\n\nA concurrent edit.\n" } });
  const changedHead = await git(ctx.bare, ["rev-parse", branch]);
  const result = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, semanticDecisions: decisions,
    semanticReviewReceipt: recorded.data.semanticReviewReceipt, dryRun: true });
  assert.equal(result.error?.causeCode, "SPEC_SNAPSHOT_MISMATCH", JSON.stringify(result));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), changedHead);
  assert.equal(await git(ctx.bare, ["show", `${changedHead}:.specs/${spec}/${oldFeatureDoc}`]), source.trimEnd());
  await assert.rejects(git(ctx.bare, ["rev-parse", "--verify", tagRef("1.0.1")]));
});
