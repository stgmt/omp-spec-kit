import assert from "node:assert/strict";
import { migrationMap } from "../helpers/migration-fixture.mjs";
import { execFile, execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { chmod, lstat, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { startService } from "../../src/service/index.js";
import { GitClient } from "../../src/service/git.js";
import { createStore } from "../../src/service/ledger.js";
import { commitToSpecBranch, seedSpecBranch } from "./lib/spec-repo.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";
import { patchWithMcpInstructions } from "../helpers/instruction-client.mjs";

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
  return patchWithMcpInstructions(`${ctx.base}\0${token}`,
    (toolName, toolArgs) => rawTool(ctx, token, toolName, toolArgs), args);
}

async function reviewTopic(ctx, topic, requestId) {
  const review = { intent: "reviewSemantic", project, spec, topic, requestId,
    reason: "The fixture owner reviews the migrated topic" };
  const listing = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, dryRun: true });
  assert.equal(listing.data?.outcome, "REVIEW_TARGETS", JSON.stringify(listing));
  const decisions = listing.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Fixture owner reviewed the migrated content" }));
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, decisions, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const reviewed = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, decisions, dryRun: false });
  assert.equal(reviewed.data?.outcome, "APPLIED", JSON.stringify(reviewed));
}

async function bounded(promise, label, timeoutMs = 45000) {
  let timeout;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error(`Timed out while ${label}`)), timeoutMs);
    })]);
  } finally {
    clearTimeout(timeout);
  }
}

async function setup(t, { checkoutFaultInjector = null, draft = false, canonical = false } = {}) {
  isolateGitEnvironment();
  const tempRoot = await realpath(tmpdir());
  const base = await mkdtemp(path.join(tempRoot, "active-migration-"));
  const auth = await startMigrationAuthMock();
  let service;
  const children = new Set();
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await bounded(exited, "stopping fixture child", 10_000);
    }
    service?.sync?.stop();
    service?.store?.close?.();
    if (service?.server) { service.server.closeAllConnections?.(); await new Promise((resolve) => service.server.close(resolve)); }
    await auth.close();
    const stat = await lstat(base);
    assert.ok(stat.isDirectory() && !stat.isSymbolicLink());
    const target = await realpath(base);
    assert.equal(path.dirname(target), tempRoot);
    assert.ok(path.basename(target).startsWith("active-migration-"));
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const bare = path.join(base, "specs.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  await seedSpecBranch(bare, { project, spec, files: {
    "README.md": `# Published\n\nStatus: ${draft ? "DRAFT" : "ACTIVE"}\nVersion: 1.0.0\n`,
    ...(canonical ? { [storyDoc]: story, [caseDoc]: cases, "assets/example.bin": Buffer.from([0, 255, 13, 10]) } : { "USER_STORIES.md": oldStory, "USE_CASES.md": oldCase, [oldFeatureDoc]: oldFeature }),
    "FR.md": "# Requirements\n",
  } });
  const oldHead = await git(bare, ["rev-parse", branch]);
  const oldTree = await git(bare, ["rev-parse", `${oldHead}:.specs/${spec}`]);
  await git(bare, ["-c", "user.name=spec-bot", "-c", "user.email=bot@example.invalid", "tag", "-a", `spec/${project}/${spec}/1.0.0`, oldHead, "-m", "old publication"]);
  const config = path.join(base, "config.json");
  await writeFile(config, JSON.stringify(auth.config(project, bare)));
  const env = { ...process.env, SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0" };
  const options = { configPath: config, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0, identity, logger: () => {}, env, checkoutFaultInjector };
  service = await startService(options);
  assert.equal(service.store.driver, "sqlite");
  service.store.insertLedgerIfAbsent({ specKey: `${project}/${spec}`, version: "1.0.0", digest: oldTree, commitSha: oldHead, repoUrl: bare, repoBranch: branch });
  const ctx = { base, bare, oldHead, oldTree, service, auth, options, url: `http://127.0.0.1:${service.server.address().port}/mcp` };
  ctx.trackChild = (child) => { children.add(child); return child; };
  ctx.stop = async () => {
    service.sync?.stop();
    service.store.close();
    service.server.closeAllConnections?.();
    await new Promise((resolve) => service.server.close(resolve));
    service = null;
  };
  ctx.restart = async () => {
    service = await startService(options);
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

async function reviewMigration(ctx, args) {
  const { intent: ignoredIntent, project: ignoredProject, spec: ignoredSpec, ...proposedMigration } = args;
  const review = { intent: "reviewSemantic", project, spec, requestId: `review-${args.requestId}`, reason: "The fixture owner reviews the exact proposed target", proposedMigration };
  const inspect = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, dryRun: true });
  assert.equal(inspect.data?.outcome, "PREVIEW", JSON.stringify(inspect));
  const decisions = inspect.data.candidateReview.targets.map(({ id, sha256 }) => ({ id, sha256,
    decision: "accept", reason: "The fixture owner reviewed this exact target" }));
  const recorded = await tool(ctx, ctx.auth.owner, "spec_patch", { ...review, decisions, dryRun: false });
  assert.equal(recorded.data?.outcome, "REVIEW_RECORDED", JSON.stringify(recorded));
  return { ...args, semanticDecisions: decisions, semanticReviewReceipt: recorded.data.semanticReviewReceipt };
}

test("published ACTIVE migration requires owner and a free Version, atomically tags and records the new commit, and preserves old snapshot", async (t) => {
  const ctx = await setup(t);
  const missing = await tool(ctx, ctx.auth.owner, "spec_patch", { ...(await migration(ctx)), dryRun: true });
  assert.equal(missing.error?.causeCode, "MIGRATION_VERSION_REQUIRED", JSON.stringify(missing));
  const same = await tool(ctx, ctx.auth.owner, "spec_patch", { ...(await migration(ctx, "1.0.0")), dryRun: true });
  assert.equal(same.error?.causeCode, "MIGRATION_VERSION_REQUIRED", JSON.stringify(same));
  const args = await migration(ctx, "1.0.1");
  const denied = await tool(ctx, ctx.auth.writer, "spec_patch", { ...args, dryRun: true });
  assert.equal(denied.error?.causeCode, "PUBLICATION_OWNER_REQUIRED", JSON.stringify(denied));
  const unreviewed = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(unreviewed.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(unreviewed));
  const reviewed = await reviewMigration(ctx, args);
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...reviewed, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  assert.equal(preview.data.migration.publication.nextVersion, "1.0.1");
  const applied = await tool(ctx, ctx.auth.owner, "spec_patch", { ...reviewed, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  const mount = await ctx.service.mounts.ensureRepo(project, { fetch: false });
  assert.deepEqual(await readdir(path.join(mount.cwd, "write-scratch")), [], "confirmed private checkout is cleaned");
  const head = await git(ctx.bare, ["rev-parse", branch]);
  assert.notEqual(head, ctx.oldHead);
  assert.equal(await git(ctx.bare, ["cat-file", "-t", tagRef("1.0.1")]), "tag");
  assert.equal(await git(ctx.bare, ["rev-parse", `${tagRef("1.0.1")}^{}`]), head);
  assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).find((row) => row.version === "1.0.1").commitSha, head);
  const prior = await tool(ctx, ctx.auth.owner, "spec_documents", { action: "read", project, spec, doc: "USER_STORIES.md", version: "1.0.0" });
  assert.equal(prior.ok, true, JSON.stringify(prior.error));
  assert.equal(prior.data.content, oldStory);
  const replay = await tool(ctx, ctx.auth.owner, "spec_patch", { ...reviewed, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(replay.data?.outcome, "APPLIED", JSON.stringify(replay));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), head);
  assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).filter((row) => row.version === "1.0.1").length, 1);
});

test("a competing version tag during atomic push leaves the published branch and original tag unchanged", async (t) => {
  const ctx = await setup(t);
  const args = await reviewMigration(ctx, await migration(ctx, "1.0.1"));
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const oldTagObject = await git(ctx.bare, ["rev-parse", tagRef("1.0.0")]);
  const hook = path.join(ctx.bare, "hooks", "pre-receive");
  await writeFile(hook, `#!/bin/sh\nunset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES\ngit update-ref '${tagRef("1.0.1")}' '${oldTagObject}' || exit 1\n`, { mode: 0o755 });
  await chmod(hook, 0o755);
  const result = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.notEqual(result.data?.outcome, "APPLIED", JSON.stringify(result));
  assert.equal(result.error?.causeCode, "VERSION_EXISTS", JSON.stringify(result));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.0")]), oldTagObject);
  assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), oldTagObject);
  assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).some((row) => row.version === "1.0.1"), false);
  assert.equal(ctx.service.store.getPublicationReservation(`${project}/${spec}`, "1.0.1"), null);
  const mirror = await ctx.service.mounts.ensureRepo(project, { fetch: false });
  const local = await mirror.git.revParse(tagRef("1.0.1"), { cwd: mirror.mirrorDir }).catch(() => null);
  assert.ok(local === null || local === oldTagObject, `owned temporary tag leaked locally: ${local}`);
  // The rejected operation released only its own pending review barrier. The
  // owner's new proposal can choose a free version without deleting the
  // competing tag or weakening the exact reviewed snapshot.
  const retry = await reviewMigration(ctx, { ...(await migration(ctx, "1.0.2")), requestId: "retry-after-version-conflict" });
  const retriedPreview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...retry, dryRun: true });
  assert.equal(retriedPreview.data?.outcome, "PREVIEW", JSON.stringify(retriedPreview));
  const retried = await tool(ctx, ctx.auth.owner, "spec_patch", { ...retry, dryRun: false, expectedProposalHash: retriedPreview.data.proposalHash });
  assert.equal(retried.data?.outcome, "APPLIED", JSON.stringify(retried));
  assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), oldTagObject);
  assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).find((row) => row.version === "1.0.2").commitSha,
    await git(ctx.bare, ["rev-parse", branch]));
});

test("the exact owner-reviewed migration can retry after the competing tag owner removes its tag", async (t) => {
  const ctx = await setup(t);
  const args = await reviewMigration(ctx, await migration(ctx, "1.0.1"));
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const oldTagObject = await git(ctx.bare, ["rev-parse", tagRef("1.0.0")]);
  const hook = path.join(ctx.bare, "hooks", "pre-receive");
  await writeFile(hook, `#!/bin/sh\nunset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES\ngit update-ref '${tagRef("1.0.1")}' '${oldTagObject}' || exit 1\n`, { mode: 0o755 });
  await chmod(hook, 0o755);
  const exact = { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash };
  const rejected = await tool(ctx, ctx.auth.owner, "spec_patch", exact);
  assert.equal(rejected.error?.causeCode, "VERSION_EXISTS", JSON.stringify(rejected));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), oldTagObject);
  const mirror = await ctx.service.mounts.ensureRepo(project, { fetch: false });
  const protectedRef = await git(mirror.mirrorDir, ["for-each-ref", "--format=%(refname)", "refs/omp-spec-kit/pending/"]);
  const reservedTag = await git(mirror.mirrorDir, ["rev-parse", protectedRef]);
  const reservedCommit = await git(mirror.mirrorDir, ["rev-parse", `${reservedTag}^{}`]);
  const stillBlocked = await tool(ctx, ctx.auth.owner, "spec_patch", exact);
  assert.notEqual(stillBlocked.data?.outcome, "APPLIED", JSON.stringify(stillBlocked));
  assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), oldTagObject);
  // The competing owner removes only its own test tag in this isolated bare
  // repository; the server never deletes or overwrites that tag.
  await git(ctx.bare, ["update-ref", "-d", tagRef("1.0.1"), oldTagObject]);
  await writeFile(hook, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const retried = await tool(ctx, ctx.auth.owner, "spec_patch", exact);
  assert.equal(retried.data?.outcome, "APPLIED", JSON.stringify(retried));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), reservedCommit);
  assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), reservedTag);
  await assert.rejects(git(mirror.mirrorDir, ["rev-parse", "--verify", protectedRef]));
});

test("migration isolates a dirty managed worktree without erasing the local edits", async (t) => {
  const ctx = await setup(t);
  const args = await reviewMigration(ctx, await migration(ctx, "1.0.1"));
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const worktree = await ctx.service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const readme = path.join(worktree.cwd, ".specs", spec, "README.md");
  const localText = "# Local unsaved work\n";
  await writeFile(readme, localText);
  const result = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(result.data?.outcome, "APPLIED", JSON.stringify(result));
  assert.equal(await readFile(readme, "utf8"), localText);
  assert.notEqual(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
});

test("MCP readiness and registry read the committed snapshot without resetting local tracked or ignored files", async (t) => {
  const ctx = await setup(t);
  const before = await tool(ctx, ctx.auth.owner, "spec_registry", { project });
  assert.equal(before.ok, true, JSON.stringify(before));
  const committed = before.data.projects.find((item) => item.id === project).specs.find((item) => item.slug === spec);
  assert.equal(committed.status, "ACTIVE");
  assert.equal(committed.version, "1.0.0");
  const worktree = await ctx.service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const readme = path.join(worktree.cwd, ".specs", spec, "README.md");
  const binding = path.join(worktree.cwd, ".spec-kit.json");
  const ignored = path.join(worktree.cwd, ".specs", spec, "private.ignored");
  const excludes = path.join(ctx.base, "fixture-excludes");
  await writeFile(excludes, "*.ignored\n");
  await git(worktree.cwd, ["config", "core.excludesFile", excludes]);
  const dirtyReadme = "# Local content\r\n\r\nStatus: BACKLOG\r\nVersion: 9.9.9\r\n";
  const dirtyBinding = "user-local-binding\r\n";
  await writeFile(readme, dirtyReadme);
  await writeFile(binding, dirtyBinding);
  await writeFile(ignored, "private ignored data\n");
  const inspected = await tool(ctx, ctx.auth.owner, "spec_inspect", { project, spec, check: "readiness" });
  assert.equal(inspected.ok, true, JSON.stringify(inspected));
  const after = await tool(ctx, ctx.auth.owner, "spec_registry", { project });
  assert.equal(after.ok, true, JSON.stringify(after));
  const indexed = after.data.projects.find((item) => item.id === project).specs.find((item) => item.slug === spec);
  assert.deepEqual({ status: indexed.status, version: indexed.version, digest: indexed.digest },
    { status: committed.status, version: committed.version, digest: committed.digest });
  assert.equal(await readFile(readme, "utf8"), dirtyReadme);
  assert.equal(await readFile(binding, "utf8"), dirtyBinding);
  assert.equal(await readFile(ignored, "utf8"), "private ignored data\n");
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
});

test("an ignored file inside a managed spec survives migration in private scratch", async (t) => {
  const ctx = await setup(t);
  const args = await reviewMigration(ctx, await migration(ctx, "1.0.1"));
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const worktree = await ctx.service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const excludes = path.join(ctx.base, "fixture-excludes");
  await writeFile(excludes, "*.ignored\n");
  await git(worktree.cwd, ["config", "core.excludesFile", excludes]);
  const ignored = path.join(worktree.cwd, ".specs", spec, "private.ignored");
  await writeFile(ignored, "keep these private bytes\n");
  assert.equal(await git(worktree.cwd, ["status", "--porcelain=v1", "--untracked-files=all"]), "");
  const result = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(result.data?.outcome, "APPLIED", JSON.stringify(result));
  assert.equal(await readFile(ignored, "utf8"), "keep these private bytes\n");
  assert.notEqual(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
});

test("an ignored file inserted after the checkout check survives hosted migration", async (t) => {
  let armed = false;
  let inserted = null;
  let userCheckout = null;
  const ctx = await setup(t, { checkoutFaultInjector(point, scope) {
    if (!armed || point !== "before-swap") return;
    armed = false;
    assert.notEqual(scope.cwd, userCheckout);
    inserted = path.join(userCheckout, ".specs", spec, "late.ignored");
    writeFileSync(inserted, "concurrent private bytes\n");
  } });
  const args = await reviewMigration(ctx, await migration(ctx, "1.0.1"));
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const worktree = await ctx.service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  userCheckout = worktree.cwd;
  await writeFile(path.join(worktree.mirrorDir, "info", "exclude"), "late.ignored\n");
  armed = true;
  const result = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(result.data?.outcome, "APPLIED", JSON.stringify(result));
  assert.notEqual(inserted, null, "the controlled insertion must occur during the transaction");
  assert.equal(await readFile(inserted, "utf8"), "concurrent private bytes\n");
  assert.notEqual(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
});

test("hosted archive commits its binding while preserving a concurrently inserted ignored file", async (t) => {
  let armed = false;
  let inserted = null;
  let userCheckout = null;
  const ctx = await setup(t, { draft: true, canonical: true, checkoutFaultInjector(point, scope) {
    if (!armed || point !== "before-swap") return;
    armed = false;
    assert.notEqual(scope.cwd, userCheckout);
    inserted = path.join(userCheckout, ".specs", spec, "late.ignored");
    writeFileSync(inserted, "private archive data\n");
  } });
  const worktree = await ctx.service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  userCheckout = worktree.cwd;
  await writeFile(path.join(worktree.mirrorDir, "info", "exclude"), "late.ignored\n");
  const args = { intent: "archiveSpec", project, spec, requestId: "archive-concurrent", reason: "Archive the fixture" };
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  armed = true;
  const result = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false });
  assert.equal(result.data?.outcome, "APPLIED", JSON.stringify(result));
  assert.notEqual(inserted, null);
  assert.equal(await readFile(inserted, "utf8"), "private archive data\n");
  const head = await git(ctx.bare, ["rev-parse", branch]);
  const binding = JSON.parse(await git(ctx.bare, ["show", `${head}:.spec-kit.json`]));
  assert.equal(binding.archive.path, `.specs/archive/${spec}`);
  assert.match(await git(ctx.bare, ["show", `${head}:.specs/archive/${spec}/README.md`]), /Status: DRAFT/u);
  assert.deepEqual((await exec("git", ["show", `${head}:.specs/archive/${spec}/assets/example.bin`], { cwd: ctx.bare, encoding: "buffer" })).stdout,
    Buffer.from([0, 255, 13, 10]));
  await assert.rejects(git(ctx.bare, ["cat-file", "-e", `${head}:.specs/${spec}/README.md`]));
});

for (const point of ["during-swap", "after-install"]) {
  test(`hosted migration recovers its checkout journal after a crash at ${point}`, async (t) => {
    let inspectRecovery = false;
    let checked = false;
    let initial = null;
    const ctx = await setup(t, { checkoutFaultInjector(stage, scope) {
      if (!inspectRecovery || stage !== "before-swap") return;
      inspectRecovery = false;
      for (const [name, bytes] of initial) assert.deepEqual(readFileSync(path.join(scope.cwd, ".specs", spec, name)), bytes);
      checked = true;
    } });
    const args = await reviewMigration(ctx, await migration(ctx, "1.0.1"));
    const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
    assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
    const worktree = await ctx.service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
    initial = ["README.md", "USER_STORIES.md", "USE_CASES.md", oldFeatureDoc].map((name) =>
      [name, readFileSync(path.join(worktree.cwd, ".specs", spec, name))]);
    await ctx.stop();
    const serviceUrl = pathToFileURL(path.resolve("src/service/index.js")).href;
    const script = `const {startService}=await import(${JSON.stringify(serviceUrl)}); const service=await startService({configPath:process.argv[1],cloneDir:process.argv[2],storeFile:process.argv[3],port:0,identity:${JSON.stringify(identity)},logger:()=>{},env:process.env,checkoutFaultInjector(p){if(p===${JSON.stringify(point)})process.exit(48)}}); process.stdout.write('READY:'+service.server.address().port+'\\n');`;
    const child = spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", script, ctx.options.configPath, ctx.options.cloneDir, ctx.options.storeFile],
      { env: ctx.options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    ctx.trackChild(child);
    let childError = "";
    child.stderr.on("data", (chunk) => { childError += String(chunk); });
    const exited = once(child, "exit");
    const ready = await bounded(Promise.race([once(child.stdout, "data").then(([chunk]) => String(chunk)),
      exited.then(() => { throw new Error(`child exited before readiness: ${childError}`); })]), "waiting for crash fixture");
    const port = Number(/READY:(\d+)/u.exec(ready)?.[1]);
    assert.ok(port, ready);
    ctx.url = `http://127.0.0.1:${port}/mcp`;
    await assert.rejects(tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash }));
    assert.equal((await bounded(exited, "waiting for crash"))[0], 48, childError);
    assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
    inspectRecovery = true;
    await ctx.restart();
    const retried = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
    assert.equal(retried.data?.outcome, "APPLIED", JSON.stringify(retried));
    assert.equal(checked, true, "the original checkout bytes must be restored before retrying");
  });
}

for (const point of ["after-tree-protection", "after-scratch-tree", "after-commit-protection", "after-scratch-commit"]) {
  test(`hosted migration resumes its private write after ${point}`, async (t) => {
    const ctx = await setup(t);
    const args = await reviewMigration(ctx, await migration(ctx, "1.0.1"));
    const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
    assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
    const worktree = await ctx.service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
    const original = await readFile(path.join(worktree.cwd, ".specs", spec, "README.md"));
    const mirror = worktree.mirrorDir;
    await ctx.stop();
    const serviceUrl = pathToFileURL(path.resolve("src/service/index.js")).href;
    const script = `const {startService}=await import(${JSON.stringify(serviceUrl)}); const service=await startService({configPath:process.argv[1],cloneDir:process.argv[2],storeFile:process.argv[3],port:0,identity:${JSON.stringify(identity)},logger:()=>{},env:process.env,checkoutFaultInjector(p){if(p===${JSON.stringify(point)})process.exit(49)}}); process.stdout.write('READY:'+service.server.address().port+'\\n');`;
    const child = spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", script, ctx.options.configPath, ctx.options.cloneDir, ctx.options.storeFile],
      { env: ctx.options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    ctx.trackChild(child);
    let childError = "";
    child.stderr.on("data", (chunk) => { childError += String(chunk); });
    const exited = once(child, "exit");
    const ready = await bounded(Promise.race([once(child.stdout, "data").then(([chunk]) => String(chunk)),
      exited.then(() => { throw new Error(`child exited before readiness: ${childError}`); })]), "waiting for private-write fixture");
    const port = Number(/READY:(\d+)/u.exec(ready)?.[1]);
    assert.ok(port, ready);
    ctx.url = `http://127.0.0.1:${port}/mcp`;
    await assert.rejects(tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash }));
    assert.equal((await bounded(exited, "waiting for private-write crash"))[0], 49, childError);
    assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
    assert.deepEqual(await readFile(path.join(worktree.cwd, ".specs", spec, "README.md")), original);
    const protectedRefs = await git(mirror, ["for-each-ref", "--format=%(refname)", "refs/omp-spec-kit/prepared-write/"]);
    const commitRef = protectedRefs.split(/\r?\n/u).find((ref) => ref.endsWith("/commit"));
    const protectedCommit = commitRef ? await git(mirror, ["rev-parse", commitRef]) : null;
    assert.equal(Boolean(protectedCommit), point.includes("commit"));
    await ctx.restart();
    const replay = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
    assert.equal(replay.data?.outcome, "APPLIED", JSON.stringify(replay));
    const head = await git(ctx.bare, ["rev-parse", branch]);
    if (protectedCommit) assert.equal(head, protectedCommit);
    assert.deepEqual(await readFile(path.join(worktree.cwd, ".specs", spec, "README.md")), original);
  });
}

test("a draft write after a completed push replays the exact commit after a crash", async (t) => {
  const ctx = await setup(t, { draft: true, canonical: true });
  const content = "# Published\n\nStatus: DRAFT\nVersion: 1.0.0\n\nAn explicit draft edit.\n";
  const args = { intent: "patch", project, spec, requestId: "draft-crash-replay", reason: "Edit the draft fixture",
    operations: [{ kind: "replace_document", document: "README.md", content }] };
  const preview = await bounded(tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true }), "previewing draft", 20_000);
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const worktree = await ctx.service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const readme = path.join(worktree.cwd, ".specs", spec, "README.md");
  const before = await readFile(readme);
  await bounded(ctx.stop(), "stopping draft fixture", 20_000);
  const gitUrl = pathToFileURL(path.resolve("src/service/git.js")).href;
  const serviceUrl = pathToFileURL(path.resolve("src/service/index.js")).href;
  const script = `import {GitClient} from ${JSON.stringify(gitUrl)}; const original=GitClient.prototype.runBounded; GitClient.prototype.runBounded=async function(args,options){const result=await original.call(this,args,options); if(args[0]==='push'&&!args.includes('--atomic')) process.exit(50); return result}; const {startService}=await import(${JSON.stringify(serviceUrl)}); const service=await startService({configPath:process.argv[1],cloneDir:process.argv[2],storeFile:process.argv[3],port:0,identity:${JSON.stringify(identity)},logger:()=>{},env:process.env}); process.stdout.write('READY:'+service.server.address().port+'\\n');`;
  const child = spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", script, ctx.options.configPath, ctx.options.cloneDir, ctx.options.storeFile],
    { env: ctx.options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  ctx.trackChild(child);
  let childError = "";
  child.stderr.on("data", (chunk) => { childError += String(chunk); });
  const exited = once(child, "exit");
  const ready = await bounded(Promise.race([once(child.stdout, "data").then(([chunk]) => String(chunk)),
    exited.then(() => { throw new Error(`child exited before readiness: ${childError}`); })]), "waiting for draft crash fixture");
  const port = Number(/READY:(\d+)/u.exec(ready)?.[1]);
  assert.ok(port, ready);
  ctx.url = `http://127.0.0.1:${port}/mcp`;
  let returned;
  try {
    returned = await bounded(tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false }),
      "waiting for interrupted draft write", 20_000);
  } catch (error) { if (String(error?.message).startsWith("Timed out")) throw error; }
  assert.equal(returned, undefined, JSON.stringify(returned));
  assert.equal((await bounded(exited, "waiting for draft push crash", 20_000))[0], 50, childError);
  const committed = await git(ctx.bare, ["rev-parse", branch]);
  assert.notEqual(committed, ctx.oldHead);
  assert.deepEqual(await readFile(readme), before);
  await bounded(ctx.restart(), "restarting draft fixture", 20_000);
  const replay = await bounded(tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false }), "replaying draft", 20_000);
  assert.equal(replay.data?.outcome, "APPLIED", JSON.stringify(replay));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), committed);
  assert.equal(await git(ctx.bare, ["show", `${committed}:.specs/${spec}/README.md`]), content.trim());
  assert.deepEqual(await readFile(readme), before);
});

test("a previously confirmed draft request is not reported as applied after a remote rewind", async (t) => {
  const ctx = await setup(t, { draft: true, canonical: true });
  const args = { intent: "patch", project, spec, requestId: "draft-rewind-replay", reason: "Edit the draft fixture",
    operations: [{ kind: "replace_document", document: "README.md", content: "# Published\n\nStatus: DRAFT\nVersion: 1.0.0\n\nDraft change.\n" }] };
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const applied = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  const written = await git(ctx.bare, ["rev-parse", branch]);
  assert.notEqual(written, ctx.oldHead);
  await git(ctx.bare, ["update-ref", `refs/heads/${branch}`, ctx.oldHead, written]);
  const replay = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false });
  assert.notEqual(replay.data?.outcome, "APPLIED", JSON.stringify(replay));
  assert.equal(replay.error?.causeCode, "WRITE_INTENT_CONFLICT", JSON.stringify(replay));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
});

for (const failure of ["read", "write"]) {
  test(`a draft write fails closed when its intent store cannot ${failure}`, async (t) => {
    const ctx = await setup(t, { draft: true, canonical: true });
    const args = { intent: "patch", project, spec, requestId: `intent-${failure}-failure`, reason: "Edit the draft fixture",
      operations: [{ kind: "replace_document", document: "README.md", content: "# Changed\n\nStatus: DRAFT\nVersion: 1.0.0\n" }] };
    const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
    assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
    const worktree = await ctx.service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
    const readme = path.join(worktree.cwd, ".specs", spec, "README.md");
    const before = await readFile(readme);
    const originalRead = ctx.service.store.getScopedAuthority.bind(ctx.service.store);
    const originalWrite = ctx.service.store.compareAndSetScopedAuthority.bind(ctx.service.store);
    if (failure === "read") ctx.service.store.getScopedAuthority = async (...input) => input[0] === "write-intent" ? { status: "unavailable" } : originalRead(...input);
    else ctx.service.store.compareAndSetScopedAuthority = async (...input) => input[0] === "write-intent" ? { ok: false, code: "AUTHORITY_UNAVAILABLE" } : originalWrite(...input);
    try {
      const result = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false });
      assert.notEqual(result.data?.outcome, "APPLIED", JSON.stringify(result));
      assert.equal(result.error?.causeCode, "WRITE_INTENT_UNAVAILABLE", JSON.stringify(result));
      assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
      assert.deepEqual(await readFile(readme), before);
    } finally {
      ctx.service.store.getScopedAuthority = originalRead;
      ctx.service.store.compareAndSetScopedAuthority = originalWrite;
    }
    const document = await tool(ctx, ctx.auth.owner, "spec_documents", { action: "read", project, spec, doc: "README.md" });
    assert.equal(document.ok, true, JSON.stringify(document.error));
    const committed = (await exec("git", ["show", `${ctx.oldHead}:.specs/${spec}/README.md`], { cwd: ctx.bare })).stdout;
    assert.equal(document.data.content, committed);
  });
}

for (const archivePoint of ["after-scratch-tree", "after-commit-protection", "after-scratch-commit"]) {
test(`an archive resumes the exact recorded tree after ${archivePoint}`, async (t) => {
  const ctx = await setup(t, { draft: true, canonical: true });
  const args = { intent: "archiveSpec", project, spec, requestId: "archive-tree-crash", reason: "Archive the fixture" };
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const worktree = await ctx.service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const binding = path.join(worktree.cwd, ".spec-kit.json");
  const before = await readFile(binding);
  await ctx.stop();
  const serviceUrl = pathToFileURL(path.resolve("src/service/index.js")).href;
  const script = `const {startService}=await import(${JSON.stringify(serviceUrl)}); const service=await startService({configPath:process.argv[1],cloneDir:process.argv[2],storeFile:process.argv[3],port:0,identity:${JSON.stringify(identity)},logger:()=>{},env:process.env,checkoutFaultInjector(p){if(p===${JSON.stringify(archivePoint)})process.exit(51)}}); process.stdout.write('READY:'+service.server.address().port+'\\n');`;
  const child = ctx.trackChild(spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", script, ctx.options.configPath, ctx.options.cloneDir, ctx.options.storeFile],
    { env: ctx.options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }));
  let childError = "";
  child.stderr.on("data", (chunk) => { childError += String(chunk); });
  const exited = once(child, "exit");
  const ready = await bounded(Promise.race([once(child.stdout, "data").then(([chunk]) => String(chunk)),
    exited.then(() => { throw new Error(`child exited before readiness: ${childError}`); })]), "waiting for archive fixture");
  const port = Number(/READY:(\d+)/u.exec(ready)?.[1]);
  assert.ok(port, ready);
  ctx.url = `http://127.0.0.1:${port}/mcp`;
  let returned;
  try { returned = await bounded(tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false }), "waiting for archive crash", 20_000); }
  catch (error) { if (String(error?.message).startsWith("Timed out")) throw error; }
  assert.equal(returned, undefined, JSON.stringify(returned));
  assert.equal((await bounded(exited, "waiting for archive child", 20_000))[0], 51, childError);
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  const refs = await git(worktree.mirrorDir, ["for-each-ref", "--format=%(refname)", "refs/omp-spec-kit/prepared-write/"]);
  const treeRef = refs.split(/\r?\n/u).find((ref) => ref.endsWith("/tree"));
  assert.ok(treeRef, "the exact archive tree must be protected before commit");
  const stagedTree = await git(worktree.mirrorDir, ["rev-parse", treeRef]);
  const commitRef = refs.split(/\r?\n/u).find((ref) => ref.endsWith("/commit"));
  const protectedCommit = commitRef ? await git(worktree.mirrorDir, ["rev-parse", commitRef]) : null;
  assert.equal(Boolean(protectedCommit), archivePoint.includes("commit"));
  await ctx.restart();
  const replay = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false });
  assert.equal(replay.data?.outcome, "APPLIED", JSON.stringify(replay));
  const head = await git(ctx.bare, ["rev-parse", branch]);
  assert.equal(await git(ctx.bare, ["rev-parse", `${head}^{tree}`]), stagedTree);
  if (protectedCommit) assert.equal(head, protectedCommit);
  assert.deepEqual((await exec("git", ["show", `${head}:.specs/archive/${spec}/assets/example.bin`], { cwd: ctx.bare, encoding: "buffer" })).stdout,
    Buffer.from([0, 255, 13, 10]));
  assert.deepEqual(await readFile(binding), before);
});
}

test("an archive replays the same remote commit after a crash following push", async (t) => {
  const ctx = await setup(t, { draft: true, canonical: true });
  const args = { intent: "archiveSpec", project, spec, requestId: "archive-push-crash", reason: "Archive the fixture" };
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const worktree = await ctx.service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const before = await readFile(path.join(worktree.cwd, ".spec-kit.json"));
  await ctx.stop();
  const gitUrl = pathToFileURL(path.resolve("src/service/git.js")).href;
  const serviceUrl = pathToFileURL(path.resolve("src/service/index.js")).href;
  const script = `import {GitClient} from ${JSON.stringify(gitUrl)}; const original=GitClient.prototype.runBounded; GitClient.prototype.runBounded=async function(args,options){const result=await original.call(this,args,options); if(args[0]==='push'&&!args.includes('--atomic')) process.exit(52); return result}; const {startService}=await import(${JSON.stringify(serviceUrl)}); const service=await startService({configPath:process.argv[1],cloneDir:process.argv[2],storeFile:process.argv[3],port:0,identity:${JSON.stringify(identity)},logger:()=>{},env:process.env}); process.stdout.write('READY:'+service.server.address().port+'\\n');`;
  const child = ctx.trackChild(spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", script, ctx.options.configPath, ctx.options.cloneDir, ctx.options.storeFile],
    { env: ctx.options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }));
  let childError = "";
  child.stderr.on("data", (chunk) => { childError += String(chunk); });
  const exited = once(child, "exit");
  const ready = await bounded(Promise.race([once(child.stdout, "data").then(([chunk]) => String(chunk)),
    exited.then(() => { throw new Error(`child exited before readiness: ${childError}`); })]), "waiting for archive push fixture");
  const port = Number(/READY:(\d+)/u.exec(ready)?.[1]);
  assert.ok(port, ready);
  ctx.url = `http://127.0.0.1:${port}/mcp`;
  let returned;
  try { returned = await bounded(tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false }), "waiting for archive push crash", 20_000); }
  catch (error) { if (String(error?.message).startsWith("Timed out")) throw error; }
  assert.equal(returned, undefined, JSON.stringify(returned));
  assert.equal((await bounded(exited, "waiting for archive push child", 20_000))[0], 52, childError);
  const committed = await git(ctx.bare, ["rev-parse", branch]);
  assert.notEqual(committed, ctx.oldHead);
  await ctx.restart();
  const replay = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false });
  assert.equal(replay.data?.outcome, "APPLIED", JSON.stringify(replay));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), committed);
  assert.deepEqual((await exec("git", ["show", `${committed}:.specs/archive/${spec}/assets/example.bin`], { cwd: ctx.bare, encoding: "buffer" })).stdout,
    Buffer.from([0, 255, 13, 10]));
  assert.deepEqual(await readFile(path.join(worktree.cwd, ".spec-kit.json")), before);
});

test("a pre-existing assume-unchanged outside edit survives isolated migration", async (t) => {
  const ctx = await setup(t);
  const args = await reviewMigration(ctx, await migration(ctx, "1.0.1"));
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const worktree = await ctx.service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const outside = path.join(worktree.cwd, ".spec-kit.json");
  await git(worktree.cwd, ["update-index", "--assume-unchanged", ".spec-kit.json"]);
  await writeFile(outside, "local unsaved bytes\r\n");
  assert.equal(await git(worktree.cwd, ["status", "--porcelain=v1", "--untracked-files=all"]), "");
  const result = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(result.data?.outcome, "APPLIED", JSON.stringify(result));
  assert.equal(await readFile(outside, "utf8"), "local unsaved bytes\r\n");
  assert.notEqual(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
});

test("an assume-unchanged edit arriving during migration survives in the managed checkout", async (t) => {
  let armed = false;
  let userCheckout = null;
  let injected = false;
  const ctx = await setup(t, { checkoutFaultInjector(point, scope) {
    if (!armed || point !== "before-swap") return;
    armed = false;
    assert.notEqual(scope.cwd, userCheckout);
    execFileSync("git", ["update-index", "--assume-unchanged", ".spec-kit.json"], { cwd: userCheckout, windowsHide: true });
    writeFileSync(path.join(userCheckout, ".spec-kit.json"), "concurrent local bytes\r\n");
    injected = true;
  } });
  const args = await reviewMigration(ctx, await migration(ctx, "1.0.1"));
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const worktree = await ctx.service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  userCheckout = worktree.cwd;
  armed = true;
  const result = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(result.data?.outcome, "APPLIED", JSON.stringify(result));
  assert.equal(injected, true);
  assert.equal(await readFile(path.join(userCheckout, ".spec-kit.json"), "utf8"), "concurrent local bytes\r\n");
  assert.match(await git(userCheckout, ["ls-files", "-v", ".spec-kit.json"]), /^[a-z] /u);
  const committed = await git(ctx.bare, ["rev-parse", branch]);
  assert.notEqual(committed, ctx.oldHead);
  assert.equal(JSON.parse(await git(ctx.bare, ["show", `${committed}:.spec-kit.json`])).spec, spec);
});

test("a CRLF-only edit after an atomic tag rejection is preserved instead of reset", async (t) => {
  const ctx = await setup(t);
  const args = await reviewMigration(ctx, await migration(ctx, "1.0.1"));
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const worktree = await ctx.service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const readme = path.join(worktree.cwd, ".specs", spec, "README.md");
  const oldTagObject = await git(ctx.bare, ["rev-parse", tagRef("1.0.0")]);
  const hook = path.join(ctx.bare, "hooks", "pre-receive");
  await writeFile(hook, `#!/bin/sh\nunset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES\ngit update-ref '${tagRef("1.0.1")}' '${oldTagObject}' || exit 1\n`, { mode: 0o755 });
  await chmod(hook, 0o755);
  let injected = null;
  const original = GitClient.prototype.runBounded;
  GitClient.prototype.runBounded = async function (command, options) {
    try { return await original.call(this, command, options); }
    catch (error) {
      if (command[0] === "push" && command.includes("--atomic")) {
        const content = await readFile(readme, "utf8");
        injected = content.includes("\r\n") ? content.replace(/\r\n/gu, "\n") : content.replace(/\n/gu, "\r\n");
        assert.notEqual(injected, content);
        await writeFile(readme, injected);
      }
      throw error;
    }
  };
  try {
    const result = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
    // Scratch-isolated writes never reset the main worktree, so the injected
    // CRLF edit survives byte-for-byte; the hook-created foreign tag makes
    // the truthful classification VERSION_EXISTS.
    assert.equal(result.error?.causeCode, "VERSION_EXISTS", JSON.stringify(result));
    assert.notEqual(injected, null);
    assert.equal(await readFile(readme, "utf8"), injected);
    assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
    assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), oldTagObject);
  } finally {
    GitClient.prototype.runBounded = original;
  }
});

test("a published ACTIVE migration cannot be downgraded to DRAFT through a work-branch merge", async (t) => {
  const ctx = await setup(t);
  const topic = "downgrade";
  const workBranch = `${branch}--${topic}`;
  await git(ctx.bare, ["update-ref", `refs/heads/${workBranch}`, ctx.oldHead]);
  const args = await migration(ctx, "1.0.1", topic);
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const applied = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  await commitToSpecBranch(ctx.bare, { spec, branch: workBranch, files: { "README.md": "# Published\n\nStatus: DRAFT\nVersion: 1.0.1\n" } });
  const beforeTopic = await git(ctx.bare, ["rev-parse", workBranch]);
  const result = await tool(ctx, ctx.auth.owner, "spec_branch", { action: "merge", project, spec, topic, requestId: "downgrade-merge" });
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.error?.causeCode, "MIGRATION_STATUS_CHANGED", JSON.stringify(result));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  assert.equal(await git(ctx.bare, ["rev-parse", workBranch]), beforeTopic);
});

test("merging a migrated ACTIVE work branch publishes the merge commit atomically", async (t) => {
  const ctx = await setup(t);
  const topic = "published-work";
  const workBranch = `${branch}--${topic}`;
  await git(ctx.bare, ["update-ref", `refs/heads/${workBranch}`, ctx.oldHead]);
  const args = await migration(ctx, "1.0.1", topic);
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const applied = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  await assert.rejects(git(ctx.bare, ["rev-parse", "--verify", tagRef("1.0.1")]));
  await reviewTopic(ctx, topic, "review-migrated-topic");
  const merged = await tool(ctx, ctx.auth.owner, "spec_branch", { action: "merge", project, spec, topic,
    transferReviews: true, requestId: "published-merge" });
  assert.equal(merged.ok, true, JSON.stringify(merged.error));
  const head = await git(ctx.bare, ["rev-parse", branch]);
  assert.equal(await git(ctx.bare, ["rev-parse", `${tagRef("1.0.1")}^{}`]), head);
  assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).find((row) => row.version === "1.0.1").commitSha, head);
});

test("crash after durable reservation and before Git push resumes the same commit and tag", async (t) => {
  const ctx = await setup(t);
  const args = await reviewMigration(ctx, await migration(ctx, "1.0.1"));
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const mirrorDir = (await ctx.service.mounts.ensureRepo(project, { fetch: false })).mirrorDir;
  await ctx.stop();
  const gitUrl = pathToFileURL(path.resolve("src/service/git.js")).href;
  const serviceUrl = pathToFileURL(path.resolve("src/service/index.js")).href;
  const script = `import {GitClient} from ${JSON.stringify(gitUrl)}; const original=GitClient.prototype.runBounded; GitClient.prototype.runBounded=function(args,options){if(args[0]==='push'&&args.includes('--atomic')) process.exit(42); return original.call(this,args,options)}; const {startService}=await import(${JSON.stringify(serviceUrl)}); const service=await startService({configPath:process.argv[1],cloneDir:process.argv[2],storeFile:process.argv[3],port:0,identity:${JSON.stringify(identity)},logger:()=>{},env:process.env}); process.stdout.write('READY:'+service.server.address().port+'\\n');`;
  const child = spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", script, ctx.options.configPath, ctx.options.cloneDir, ctx.options.storeFile], { env: ctx.options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  ctx.trackChild(child);
  let childError = "";
  child.stderr.on("data", (chunk) => { childError += String(chunk); });
  const exited = once(child, "exit");
  const ready = await Promise.race([once(child.stdout, "data").then(([chunk]) => String(chunk)), exited.then(() => { throw new Error(`child exited before readiness: ${childError}`); })]);
  const port = Number(/READY:(\d+)/u.exec(ready)?.[1]);
  assert.ok(port, ready);
  ctx.url = `http://127.0.0.1:${port}/mcp`;
  const childPreview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(childPreview.data?.proposalHash, preview.data.proposalHash, JSON.stringify(childPreview));
  await assert.rejects(tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash }));
  const [exitCode] = await exited;
  assert.equal(exitCode, 42, childError);
  const store = await createStore({ file: ctx.options.storeFile });
  const pending = store.getPublicationReservation(`${project}/${spec}`, "1.0.1");
  assert.ok(pending, "reservation must survive process death");
  assert.equal(store.insertLedgerIfAbsent({ specKey: `${project}/${spec}`, version: "1.0.1", digest: "a".repeat(40), commitSha: "b".repeat(40), repoUrl: ctx.bare, repoBranch: branch }), false);
  store.putClaim({ specKey: `${project}/other`, holder: "writer", expiresAtMs: Date.now() + 60_000 });
  store.close();
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  const protectedRef = `refs/omp-spec-kit/pending/${pending.requestHash}`;
  assert.equal(await git(mirrorDir, ["rev-parse", protectedRef]), pending.tagObject);
  await git(mirrorDir, ["gc", "--prune=now"]);
  assert.equal(await git(mirrorDir, ["rev-parse", `${pending.tagObject}^{}`]), pending.commitSha);
  await ctx.restart();
  const replay = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(replay.data?.outcome, "APPLIED", JSON.stringify(replay));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), pending.commitSha);
  assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), pending.tagObject);
  assert.equal(ctx.service.store.getPublicationReservation(`${project}/${spec}`, "1.0.1"), null);
  assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).find((row) => row.version === "1.0.1").commitSha, pending.commitSha);
  await assert.rejects(git(mirrorDir, ["rev-parse", "--verify", protectedRef]));
});

test("crash after protecting the tag but before reservation safely resumes the same request", async (t) => {
  const ctx = await setup(t);
  const args = await reviewMigration(ctx, await migration(ctx, "1.0.1"));
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const mirrorDir = (await ctx.service.mounts.ensureRepo(project, { fetch: false })).mirrorDir;
  await ctx.stop();
  const gitUrl = pathToFileURL(path.resolve("src/service/git.js")).href;
  const serviceUrl = pathToFileURL(path.resolve("src/service/index.js")).href;
  const script = `import {GitClient} from ${JSON.stringify(gitUrl)}; const original=GitClient.prototype.run; GitClient.prototype.run=async function(args,options){const value=await original.call(this,args,options); const i=args.indexOf('update-ref'); if(i>=0&&args[i+1]?.startsWith('refs/omp-spec-kit/pending/')) process.exit(46); return value}; const {startService}=await import(${JSON.stringify(serviceUrl)}); const service=await startService({configPath:process.argv[1],cloneDir:process.argv[2],storeFile:process.argv[3],port:0,identity:${JSON.stringify(identity)},logger:()=>{},env:process.env}); process.stdout.write('READY:'+service.server.address().port+'\\n');`;
  const child = spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", script, ctx.options.configPath, ctx.options.cloneDir, ctx.options.storeFile], { env: ctx.options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  ctx.trackChild(child);
  let childError = "";
  child.stderr.on("data", (chunk) => { childError += String(chunk); });
  const exited = once(child, "exit");
  const ready = await Promise.race([once(child.stdout, "data").then(([chunk]) => String(chunk)), exited.then(() => { throw new Error(`child exited before readiness: ${childError}`); })]);
  const port = Number(/READY:(\d+)/u.exec(ready)?.[1]);
  assert.ok(port, ready);
  ctx.url = `http://127.0.0.1:${port}/mcp`;
  const childPreview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(childPreview.data?.proposalHash, preview.data.proposalHash, JSON.stringify(childPreview));
  await assert.rejects(tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash }));
  assert.equal((await bounded(exited, "waiting for tag-protection crash"))[0], 46, childError);
  const store = await createStore({ file: ctx.options.storeFile });
  assert.equal(store.getPublicationReservation(`${project}/${spec}`, "1.0.1"), null);
  store.close();
  const protectedRef = await git(mirrorDir, ["for-each-ref", "--format=%(refname)", "refs/omp-spec-kit/pending/"]);
  assert.match(protectedRef, /^refs\/omp-spec-kit\/pending\/[0-9a-f]{64}$/u);
  const tagObject = await git(mirrorDir, ["rev-parse", protectedRef]);
  const commit = await git(mirrorDir, ["rev-parse", `${tagObject}^{}`]);
  await git(mirrorDir, ["gc", "--prune=now"]);
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  await ctx.restart();
  const replay = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(replay.data?.outcome, "APPLIED", JSON.stringify(replay));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), commit);
  assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), tagObject);
  assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).find((row) => row.version === "1.0.1").commitSha, commit);
  await assert.rejects(git(mirrorDir, ["rev-parse", "--verify", protectedRef]));
});

test("crash after atomic Git push recovers the ledger without a second commit or tag", async (t) => {
  const ctx = await setup(t);
  const args = await reviewMigration(ctx, await migration(ctx, "1.0.1"));
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  await ctx.stop();
  const gitUrl = pathToFileURL(path.resolve("src/service/git.js")).href;
  const serviceUrl = pathToFileURL(path.resolve("src/service/index.js")).href;
  const script = `import {GitClient} from ${JSON.stringify(gitUrl)}; const original=GitClient.prototype.runBounded; GitClient.prototype.runBounded=async function(args,options){const result=await original.call(this,args,options); if(args[0]==='push'&&args.includes('--atomic')) process.exit(43); return result}; const {startService}=await import(${JSON.stringify(serviceUrl)}); const service=await startService({configPath:process.argv[1],cloneDir:process.argv[2],storeFile:process.argv[3],port:0,identity:${JSON.stringify(identity)},logger:()=>{},env:process.env}); process.stdout.write('READY:'+service.server.address().port+'\\n');`;
  const child = spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", script, ctx.options.configPath, ctx.options.cloneDir, ctx.options.storeFile], { env: ctx.options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  ctx.trackChild(child);
  let childError = "";
  child.stderr.on("data", (chunk) => { childError += String(chunk); });
  const exited = once(child, "exit");
  const ready = await Promise.race([once(child.stdout, "data").then(([chunk]) => String(chunk)), exited.then(() => { throw new Error(`child exited before readiness: ${childError}`); })]);
  const port = Number(/READY:(\d+)/u.exec(ready)?.[1]);
  assert.ok(port, ready);
  ctx.url = `http://127.0.0.1:${port}/mcp`;
  const childPreview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(childPreview.data?.proposalHash, preview.data.proposalHash, JSON.stringify(childPreview));
  await assert.rejects(tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash }));
  assert.equal((await exited)[0], 43, childError);
  const store = await createStore({ file: ctx.options.storeFile });
  const pending = store.getPublicationReservation(`${project}/${spec}`, "1.0.1");
  assert.ok(pending);
  assert.equal(store.getLedger(`${project}/${spec}`).some((row) => row.version === "1.0.1"), false);
  store.close();
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), pending.commitSha);
  assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), pending.tagObject);
  await ctx.restart();
  const replay = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(replay.data?.outcome, "APPLIED", JSON.stringify(replay));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), pending.commitSha);
  assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), pending.tagObject);
  assert.equal(ctx.service.store.getPublicationReservation(`${project}/${spec}`, "1.0.1"), null);
  assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).find((row) => row.version === "1.0.1").commitSha, pending.commitSha);
});

for (const beforeReservation of [false, true]) {
test(beforeReservation ? "crash before ACTIVE merge reservation resumes the protected merge commit" : "crash before ACTIVE merge push resumes the reserved merge commit without losing the work branch", async (t) => {
  const ctx = await setup(t);
  const topic = "recover-merge";
  const workBranch = `${branch}--${topic}`;
  await git(ctx.bare, ["update-ref", `refs/heads/${workBranch}`, ctx.oldHead]);
  const args = await migration(ctx, "1.0.1", topic);
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const applied = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  await reviewTopic(ctx, topic, "review-before-merge-crash");
  const topicHead = await git(ctx.bare, ["rev-parse", workBranch]);
  const mirrorDir = (await ctx.service.mounts.ensureRepo(project, { fetch: false })).mirrorDir;
  await ctx.stop();
  const gitUrl = pathToFileURL(path.resolve("src/service/git.js")).href;
  const serviceUrl = pathToFileURL(path.resolve("src/service/index.js")).href;
  const injection = beforeReservation
    ? "const original=GitClient.prototype.run; GitClient.prototype.run=async function(args,options){const result=await original.call(this,args,options); if(args.includes('update-ref')&&args.some(a=>typeof a==='string'&&a.startsWith('refs/omp-spec-kit/pending/'))) process.exit(47); return result}"
    // Stop after the durable reservations but before the runner marks a push
    // as started. Once marked pushing, child execution is uncertain and the
    // supported behavior is fail-closed reconciliation, not an automatic retry.
    // Crash at the push-time ancestry check inside the authority runner
    // (after durable reservations and the protected pending ref, before
    // the runner marks a push as started).
    : `const original=GitClient.prototype.run; GitClient.prototype.run=function(args,options){if(args[0]==='merge-base'&&args[1]==='--is-ancestor'&&args[2]===${JSON.stringify(ctx.oldHead)}&&String(options?.cwd??'').includes('merge-scratch')) process.exit(44); return original.call(this,args,options)}`;
  const script = `import {GitClient} from ${JSON.stringify(gitUrl)}; ${injection}; const {startService}=await import(${JSON.stringify(serviceUrl)}); const service=await startService({configPath:process.argv[1],cloneDir:process.argv[2],storeFile:process.argv[3],port:0,identity:${JSON.stringify(identity)},logger:()=>{},env:process.env}); process.stdout.write('READY:'+service.server.address().port+'\\n');`;
  const child = spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", script, ctx.options.configPath, ctx.options.cloneDir, ctx.options.storeFile], { env: ctx.options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  ctx.trackChild(child);
  let childError = "";
  child.stderr.on("data", (chunk) => { childError += String(chunk); });
  const exited = once(child, "exit");
  const ready = await Promise.race([once(child.stdout, "data").then(([chunk]) => String(chunk)), exited.then(() => { throw new Error(`child exited before readiness: ${childError}`); })]);
  const port = Number(/READY:(\d+)/u.exec(ready)?.[1]);
  assert.ok(port, ready);
  ctx.url = `http://127.0.0.1:${port}/mcp`;
  const mergeArgs = { action: "merge", project, spec, topic, transferReviews: true, requestId: "recover-merge-request" };
  await bounded(assert.rejects(tool(ctx, ctx.auth.owner, "spec_branch", mergeArgs)), "waiting for the injected merge crash");
  assert.equal((await bounded(exited, "waiting for the child exit"))[0], beforeReservation ? 47 : 44, childError);
  const store = await createStore({ file: ctx.options.storeFile });
  let pending = store.getPublicationReservation(`${project}/${spec}`, "1.0.1");
  const protectedRef = await git(mirrorDir, ["for-each-ref", "--format=%(refname)", "refs/omp-spec-kit/pending/"]);
  assert.match(protectedRef, /^refs\/omp-spec-kit\/pending\/[0-9a-f]{64}$/u);
  if (beforeReservation) {
    assert.equal(pending, null);
    const tagObject = await git(mirrorDir, ["rev-parse", protectedRef]);
    pending = { requestHash: protectedRef.split("/").at(-1), tagObject, commitSha: await git(mirrorDir, ["rev-parse", `${tagObject}^{}`]) };
  } else {
    assert.ok(pending);
    assert.equal(protectedRef, `refs/omp-spec-kit/pending/${pending.requestHash}`);
  }
  store.close();
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  assert.equal(await git(ctx.bare, ["rev-parse", workBranch]), topicHead);
  assert.equal(await git(mirrorDir, ["rev-parse", protectedRef]), pending.tagObject);
  await git(mirrorDir, ["gc", "--prune=now"]);
  assert.equal(await git(mirrorDir, ["rev-parse", `${pending.tagObject}^{}`]), pending.commitSha);
  await ctx.restart();
  const recovered = await tool(ctx, ctx.auth.owner, "spec_branch", mergeArgs);
  assert.equal(recovered.ok, true, JSON.stringify(recovered.error));
  assert.equal(recovered.data.commit, pending.commitSha);
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), pending.commitSha);
  assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), pending.tagObject);
  assert.equal(ctx.service.store.getPublicationReservation(`${project}/${spec}`, "1.0.1"), null);
  assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).find((row) => row.version === "1.0.1").commitSha, pending.commitSha);
  await assert.rejects(git(mirrorDir, ["rev-parse", "--verify", protectedRef]));
});
}

test("crash after ACTIVE merge push recovers its ledger and safely removes the merged work branch", async (t) => {
  const ctx = await setup(t);
  const topic = "recover-landed-merge";
  const workBranch = `${branch}--${topic}`;
  await git(ctx.bare, ["update-ref", `refs/heads/${workBranch}`, ctx.oldHead]);
  const args = await migration(ctx, "1.0.1", topic);
  const preview = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const applied = await tool(ctx, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  await reviewTopic(ctx, topic, "review-before-landed-merge-crash");
  await ctx.stop();
  const gitUrl = pathToFileURL(path.resolve("src/service/git.js")).href;
  const serviceUrl = pathToFileURL(path.resolve("src/service/index.js")).href;
  const script = `import {GitClient} from ${JSON.stringify(gitUrl)}; const original=GitClient.prototype.runBounded; GitClient.prototype.runBounded=async function(args,options){const result=await original.call(this,args,options); if(args[0]==='push'&&args.includes('--atomic')) process.exit(45); return result}; const {startService}=await import(${JSON.stringify(serviceUrl)}); const service=await startService({configPath:process.argv[1],cloneDir:process.argv[2],storeFile:process.argv[3],port:0,identity:${JSON.stringify(identity)},logger:()=>{},env:process.env}); process.stdout.write('READY:'+service.server.address().port+'\\n');`;
  const child = spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", script, ctx.options.configPath, ctx.options.cloneDir, ctx.options.storeFile], { env: ctx.options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  ctx.trackChild(child);
  let childError = "";
  child.stderr.on("data", (chunk) => { childError += String(chunk); });
  const exited = once(child, "exit");
  const ready = await Promise.race([once(child.stdout, "data").then(([chunk]) => String(chunk)), exited.then(() => { throw new Error(`child exited before readiness: ${childError}`); })]);
  const port = Number(/READY:(\d+)/u.exec(ready)?.[1]);
  assert.ok(port, ready);
  ctx.url = `http://127.0.0.1:${port}/mcp`;
  const mergeArgs = { action: "merge", project, spec, topic, transferReviews: true, requestId: "recover-landed-merge-request" };
  await bounded(assert.rejects(tool(ctx, ctx.auth.owner, "spec_branch", mergeArgs)), "waiting for the injected merge crash");
  assert.equal((await bounded(exited, "waiting for the child exit"))[0], 45, childError);
  const store = await createStore({ file: ctx.options.storeFile });
  const pending = store.getPublicationReservation(`${project}/${spec}`, "1.0.1");
  assert.ok(pending);
  store.close();
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), pending.commitSha);
  await ctx.restart();
  const recovered = await tool(ctx, ctx.auth.owner, "spec_branch", mergeArgs);
  assert.equal(recovered.ok, true, JSON.stringify(recovered.error));
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), pending.commitSha);
  assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), pending.tagObject);
  assert.equal(ctx.service.store.getPublicationReservation(`${project}/${spec}`, "1.0.1"), null);
  assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).find((row) => row.version === "1.0.1").commitSha, pending.commitSha);
  await assert.rejects(git(ctx.bare, ["rev-parse", "--verify", `refs/heads/${workBranch}`]));
});
