import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { startService } from "../../src/service/index.js";
import { specWorkBranchName } from "../../src/service/spec-binding.js";
import { seedSpecBranch } from "./lib/spec-repo.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";
import { patchWithMcpInstructions, previewWithInstructions } from "../helpers/instruction-client.mjs";
import { AstBuilder, compile, GherkinClassicTokenMatcher, Parser } from "@cucumber/gherkin";
import { IdGenerator } from "@cucumber/messages";
import { parseGherkinDocument } from "../../src/kernel/parsers/gherkin.js";
import { canonicalJson } from "../../src/kernel/normalize.js";
import { spec, oldStory, oldCase, oldFeature, migrationInput } from "../helpers/migration-fixture.mjs";

const exec = promisify(execFile);
const project = "stgmt/alpha";
const identity = { name: "spec-bot", email: "bot@example.invalid" };
const git = async (cwd, args) => (await exec("git", args, { cwd })).stdout.trim();

test("legacy lifecycle fields remain readable but cannot be published or merged as implicitly confirmed", async (t) => {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "spec-metadata-http-"));
  const tempRoot = await realpath(tmpdir());
  const realBase = await realpath(base);
  const relativeBase = path.relative(tempRoot, realBase);
  assert.ok(path.isAbsolute(realBase) && relativeBase.startsWith("spec-metadata-http-") &&
    !relativeBase.includes(path.sep) && !(await lstat(base)).isSymbolicLink(), "test cleanup target must be a direct task-owned temp directory");
  const auth = await startMigrationAuthMock();
  let service;
  t.after(async () => {
    service?.sync?.stop();
    service?.store?.close?.();
    if (service?.server) { service.server.closeAllConnections?.(); await new Promise((resolve) => service.server.close(resolve)); }
    await auth.close();
    await rm(realBase, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const bare = path.join(base, "specs.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  const fields = { "decorated-active": "**Status:** active", "lower-active": "Status: active", "decorated-backlog": "- **Status:** backlog",
    "plus-active": "+ **Status:** active", "ordered-dot": "1. **Status:** active", "ordered-paren": "1) **Status:** active" };
  for (const [slug, status] of Object.entries(fields)) await seedSpecBranch(bare, { project, spec: slug, files: {
    "README.md": `# Legacy\n\n${status}\n${slug === "decorated-active" ? "Version: 1.0.0\n" : ""}\nActual content.\n`,
    [`${slug}-user-stories.feature`]: "Feature: Stories\n", [`${slug}-use-cases.feature`]: "Feature: Cases\n",
  } });
  for (const [slug, content] of [["lazy-meta", "# Demo\n> quote\nStatus: ACTIVE\n\nNormal\n"],
    ["duplicate-meta", "# Demo\n\nStatus: DRAFT\n\nNormal\n"],
    ["legacy-duplicate", "# Demo\n\nStatus: DRAFT\nStatus: BACKLOG\n\nNormal\n"],
    ["legacy-unknown", "# Demo\n\nStatus: payment pending\n\nNormal\n"],
    ["legacy-business-edit", "# Demo\n\nStatus: payment pending\n\nNormal\n"],
    ["legacy-business-move", "# Demo\n\nStatus: payment pending\n\nNormal\n"]]) await seedSpecBranch(bare, { project, spec: slug, files: {
    "README.md": content, [`${slug}-user-stories.feature`]: "Feature: Stories\n", [`${slug}-use-cases.feature`]: "Feature: Cases\n",
  } });
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  const env = { ...process.env, SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0" };
  service = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0, identity, logger: () => {}, env });
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
  const url = `http://127.0.0.1:${service.server.address().port}/mcp`;
  const tool = async (name, args, token = auth.owner) => {
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const body = await response.json();
    assert.ok(body.result?.structuredContent, `HTTP ${response.status}`);
    return body.result.structuredContent;
  };
  const registry = await tool("spec_registry", { project });
  assert.equal(registry.ok, true, JSON.stringify(registry.error));
  const entries = registry.data.projects.find(({ id }) => id === project).specs;
  for (const [slug, originalStatus] of Object.entries(fields)) {
    const entry = entries.find(({ slug: id }) => id === slug);
    assert.equal(entry.status, null, JSON.stringify(entry));
    assert.equal(entry.metadataDiagnostics[0].state, "unconfirmed");
    const document = await tool("spec_documents", { action: "read", project, spec: slug, doc: "README.md" });
    assert.equal(document.ok, true, JSON.stringify(document.error));
    assert.match(document.data.content, new RegExp(originalStatus.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
    const before = await git(bare, ["rev-parse", `spec-${slug}`]);
    const published = await service.publisher.publishSpec(project, slug);
    assert.equal(published.code, "SPEC_METADATA_INVALID", JSON.stringify(published));
    assert.equal(await git(bare, ["rev-parse", `spec-${slug}`]), before);
    const normalized = originalStatus.toLowerCase().includes("backlog") ? "backlog" : "active";
    const replacements = [
      { intent: "setSpecStatus", status: normalized },
      { intent: "patch", operations: [{ kind: "replace_document", document: "README.md",
        content: `# Legacy\n\nStatus: ${normalized.toUpperCase()}\n\nActual content.\n` }] },
    ];
    for (const [who, token] of [["writer", auth.writer], ["reader", auth.reader]]) {
      const call = (name, args) => tool(name, args, token);
      for (const replacement of replacements) for (const dryRun of [true, false]) {
        const rejected = await patchWithMcpInstructions(`${url}\0${who}`, call, { ...replacement, project, spec: slug,
          requestId: `${who}-${slug}-${replacement.intent}-${dryRun}`, reason: "Try legacy normalization", dryRun });
        assert.equal(rejected.ok, false, JSON.stringify(rejected));
        if (who === "writer") assert.equal(rejected.error?.causeCode, "SPEC_METADATA_OWNER_REQUIRED", JSON.stringify(rejected));
        assert.equal(await git(bare, ["rev-parse", `spec-${slug}`]), before);
      }
    }
  }
  for (const activeSlug of ["decorated-active", "plus-active", "ordered-dot", "ordered-paren"]) {
    const activation = { intent: "setSpecStatus", project, spec: activeSlug, status: "active", requestId: `normalize-${activeSlug}`,
      reason: "Explicitly confirm the lifecycle", clientContext: "metadata-owner" };
    const beforeActivation = await git(bare, ["rev-parse", `spec-${activeSlug}`]);
    const unreviewed = await patchWithMcpInstructions(url, tool, { ...activation, dryRun: true });
    assert.equal(unreviewed.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(unreviewed));
    assert.equal(await git(bare, ["rev-parse", `spec-${activeSlug}`]), beforeActivation);
    const review = { intent: "reviewSemantic", project, spec: activeSlug, requestId: `review-${activeSlug}`, reason: "Review current content", clientContext: "metadata-owner" };
    const targets = await tool("spec_patch", { ...review, dryRun: true });
    const decisions = targets.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Owner reviewed the content" }));
    const accepted = await patchWithMcpInstructions(url, tool, { ...review, decisions, dryRun: false });
    assert.equal(accepted.data?.outcome, "APPLIED", JSON.stringify(accepted.error));
    const activated = await patchWithMcpInstructions(url, tool, { ...activation, dryRun: false });
    assert.equal(activated.data?.outcome, "APPLIED", JSON.stringify(activated.error));
    assert.match(await git(bare, ["show", `spec-${activeSlug}:.specs/${activeSlug}/README.md`]), /^Status: ACTIVE$/mu);
    if (activeSlug === "decorated-active") {
      const readmeBytes = () => exec("git", ["show", `spec-${activeSlug}:.specs/${activeSlug}/README.md`], { cwd: bare, encoding: "buffer" }).then(({ stdout }) => stdout);
      const active = (await readmeBytes()).toString("utf8");
      const technical = { intent: "patch", project, spec: activeSlug, requestId: "active-crlf-only", reason: "Preserve reviewed meaning",
        operations: [{ kind: "replace_document", document: "README.md", content: active.replace("Actual content.\n", "Actual content.\r\n") }], dryRun: false };
      const lineEndingOnly = await patchWithMcpInstructions(url, tool, technical);
      assert.equal(lineEndingOnly.data?.outcome, "APPLIED", JSON.stringify(lineEndingOnly.error));
      const beforeChange = await git(bare, ["rev-parse", `spec-${activeSlug}`]);
      const unchanged = await readmeBytes();
      const edit = { intent: "patch", project, spec: activeSlug, requestId: "active-content-change", reason: "Attempt an unreviewed change",
        operations: [{ kind: "replace_document", document: "README.md", content: unchanged.toString("utf8").replace("Actual content.", "Changed topic content.") }] };
      for (const dryRun of [true, false]) {
        const refused = await patchWithMcpInstructions(url, tool, { ...edit, dryRun });
        assert.equal(refused.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(refused));
        assert.equal(await git(bare, ["rev-parse", `spec-${activeSlug}`]), beforeChange);
        assert.deepEqual(await readmeBytes(), unchanged);
      }
      const topic = "active-content-draft";
      const created = await tool("spec_branch", { action: "create", project, spec: activeSlug, topic });
      assert.equal(created.ok, true, JSON.stringify(created.error));
      const topicContent = unchanged.toString("utf8").replace("Actual content.", "Changed topic content.").replace("Version: 1.0.0", "Version: 1.0.1");
      const draft = await patchWithMcpInstructions(url, tool, { ...edit, topic, requestId: "active-topic-content",
        operations: [{ kind: "replace_document", document: "README.md", content: topicContent }], dryRun: false });
      assert.equal(draft.data?.outcome, "APPLIED", JSON.stringify(draft.error));
      assert.equal(await git(bare, ["rev-parse", `spec-${activeSlug}`]), beforeChange);
      const topicReview = { intent: "reviewSemantic", project, spec: activeSlug, topic, requestId: "active-topic-review",
        reason: "Review the exact topic content", clientContext: "metadata-owner" };
      const topicTargets = await tool("spec_patch", { ...topicReview, dryRun: true });
      const topicDecisions = topicTargets.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Owner reviewed the topic" }));
      const reviewedTopic = await patchWithMcpInstructions(url, tool, { ...topicReview, decisions: topicDecisions, dryRun: false });
      assert.equal(reviewedTopic.data?.outcome, "APPLIED", JSON.stringify(reviewedTopic.error));
      const mergedTopic = await tool("spec_branch", { action: "merge", project, spec: activeSlug, topic, transferReviews: true,
        requestId: "active-topic-merge" });
      assert.equal(mergedTopic.ok, true, JSON.stringify(mergedTopic.error));
      assert.match((await readmeBytes()).toString("utf8"), /Changed topic content\./u);
      assert.match((await readmeBytes()).toString("utf8"), /^Status: ACTIVE$/mu);
      assert.ok((await git(bare, ["tag", "--list"])).includes(`spec/${project}/${activeSlug}/1.0.1`));
    }
  }
  const backlog = await patchWithMcpInstructions(url, tool, { intent: "setSpecStatus", project, spec: "decorated-backlog", status: "backlog",
    requestId: "normalize-backlog", reason: "Explicitly confirm the lifecycle", clientContext: "metadata-owner", dryRun: false });
  assert.equal(backlog.data?.outcome, "APPLIED", JSON.stringify(backlog.error));
  assert.match(await git(bare, ["show", "spec-decorated-backlog:.specs/decorated-backlog/README.md"]), /^Status: BACKLOG$/mu);
  for (const slug of ["legacy-duplicate", "legacy-unknown"]) {
    const before = await git(bare, ["rev-parse", `spec-${slug}`]);
    const correction = { intent: "patch", project, spec: slug, requestId: `correct-${slug}`, reason: "Explicit owner correction",
      operations: [{ kind: "replace_document", document: "README.md", content: "# Demo\n\nStatus: BACKLOG\n\nNormal\n" }] };
    for (const [who, token] of [["writer", auth.writer], ["reader", auth.reader]]) for (const dryRun of [true, false]) {
      const rejected = await patchWithMcpInstructions(`${url}\0${who}`, (name, args) => tool(name, args, token), { ...correction, dryRun });
      assert.equal(rejected.ok, false, JSON.stringify(rejected));
      if (who === "writer") assert.equal(rejected.error?.causeCode, "SPEC_METADATA_OWNER_REQUIRED", JSON.stringify(rejected));
      assert.equal(await git(bare, ["rev-parse", `spec-${slug}`]), before);
    }
    const accepted = await patchWithMcpInstructions(url, tool, { ...correction, dryRun: false });
    assert.equal(accepted.data?.outcome, "APPLIED", JSON.stringify(accepted.error));
  }
  for (const [slug, content] of [["legacy-business-edit", "# Demo\n\nStatus: payment approved\n\nNormal\n"],
    ["legacy-business-move", "# Demo\n\nNormal\n\n## Payments\nStatus: payment pending\n"]]) {
    const result = await patchWithMcpInstructions(`${url}\0writer`, (name, args) => tool(name, args, auth.writer), {
      intent: "patch", project, spec: slug, requestId: `writer-${slug}`, reason: "Edit draft business content", dryRun: false,
      operations: [{ kind: "replace_document", document: "README.md", content }],
    });
    assert.equal(result.data?.outcome, "APPLIED", JSON.stringify(result.error));
    assert.equal(await git(bare, ["show", `spec-${slug}:.specs/${slug}/README.md`]), content.trimEnd());
  }
  for (const [slug, content, expectedCode] of [
    ["lazy-meta", "# Demo\n\nStatus: ACTIVE\n\n> quote\n> Status: ACTIVE\n\nNormal\n", "SEMANTIC_REVIEW_REQUIRED"],
    ["duplicate-meta", "# Demo\n\nStatus: DRAFT\nStatus: ACTIVE\n\nNormal\n", "VALIDATION_FAILED"],
  ]) {
    const before = await git(bare, ["rev-parse", `spec-${slug}`]);
    const bytes = () => exec("git", ["show", `spec-${slug}:.specs/${slug}/README.md`], { cwd: bare, encoding: "buffer" }).then(({ stdout }) => stdout);
    const initial = await bytes();
    for (const dryRun of [true, false]) {
      const attempted = await patchWithMcpInstructions(url, tool, { intent: "patch", project, spec: slug, requestId: `metadata-bypass-${slug}`,
        reason: "Reject metadata bypass", operations: [{ kind: "replace_document", document: "README.md", content }], dryRun });
      assert.equal(attempted.error?.code, expectedCode, JSON.stringify(attempted));
      assert.equal(await git(bare, ["rev-parse", `spec-${slug}`]), before);
      assert.deepEqual(await bytes(), initial);
    }
  }
  const slug = "lower-active", topic = "metadata-branch";
  const branch = await tool("spec_branch", { action: "create", project, spec: slug, topic });
  assert.equal(branch.ok, true, JSON.stringify(branch.error));
  const patch = { intent: "patch", project, spec: slug, topic, requestId: "legacy-draft", reason: "Save a draft while metadata needs review",
    operations: [{ kind: "insert_at_eof", document: "README.md", text: "\nDraft change.\n" }], dryRun: false };
  const saved = await patchWithMcpInstructions(url, tool, patch);
  assert.equal(saved.data?.outcome, "APPLIED", JSON.stringify(saved.error));
  const canonical = await git(bare, ["rev-parse", `spec-${slug}`]);
  const merged = await tool("spec_branch", { action: "merge", project, spec: slug, topic, requestId: "legacy-unconfirmed-merge" });
  assert.equal(merged.error?.causeCode, "SPEC_METADATA_INVALID", JSON.stringify(merged));
  assert.equal(await git(bare, ["rev-parse", `spec-${slug}`]), canonical);
  assert.ok(!(await git(bare, ["tag", "--list"])).includes(`spec/${project}/lower-active/`));
});

test("stateless hosted MCP delivers branch-bound guides and migrates only that branch", async (t) => {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "spec-instructions-http-"));
  const auth = await startMigrationAuthMock();
  let service;
  t.after(async () => {
    service?.sync?.stop();
    service?.store?.close?.();
    if (service?.server) {
      service.server.closeAllConnections?.();
      await new Promise((resolve) => service.server.close(resolve));
    }
    await auth.close();
    const realBase = await realpath(base);
    const relativeBase = path.relative(await realpath(tmpdir()), realBase);
    assert.ok(path.isAbsolute(realBase) && relativeBase.startsWith("spec-instructions-http-") && !relativeBase.includes(path.sep) &&
      !(await lstat(base)).isSymbolicLink(), "test cleanup target must be its direct task-owned temp directory");
    await rm(realBase, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const bare = path.join(base, "specs.git");
  const otherBare = path.join(base, "other-specs.git");
  const otherProject = "stgmt/beta";
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  await exec("git", ["init", "--bare", "--initial-branch=main", otherBare]);
  await seedSpecBranch(bare, { project, spec, files: {
    "README.md": "# Legacy\n\nStatus: DRAFT\n", "USER_STORIES.md": oldStory,
    "USE_CASES.md": oldCase, [`${spec}.feature`]: oldFeature,
    "FR.md": "# Requirements\n\n## FR-1: Preview\n\nShow a preview.\n",
    "ACCEPTANCE_CRITERIA.md": "# Criteria\n\n## AC-1.1: Preview works\n\n**Covers:** FR-1\n",
  } });
  await seedSpecBranch(bare, { project, spec: "neighbor", files: {
    ".gitattributes": "README.md -text\n",
    "README.md": "\uFEFF# Neighbor\r\n\nA reviewed paragraph.\r\n\n## Payment example\r\nStatus: payment pending\n\n```yaml\r\nStatus: DRAFT\n```\n\nAdjacent content survives.  \t\r\n \t\r\n",
    "neighbor-user-stories.feature": "Feature: Neighbor stories\n",
    "neighbor-use-cases.feature": "Feature: Neighbor cases\n",
  } });
  await seedSpecBranch(bare, { project, spec: "business-status", files: {
    "README.md": "# Business\n\nStatus: payment pending\n\n## Detail\nRetain the business state.\n",
    "business-status-user-stories.feature": "Feature: Stories\n",
    "business-status-use-cases.feature": "Feature: Cases\n",
  } });
  for (const [slug, body] of [
    ["nested-meta", "## Example\r\nStatus: ACTIVE\nVersion: 9.1.0\r\n"],
    ["fenced-meta", "```yaml\r\nStatus: ACTIVE\nVersion: 9.1.0\r\n```\n"],
  ]) await seedSpecBranch(bare, { project, spec: slug, files: {
    ".gitattributes": "README.md -text\n",
    "README.md": `\uFEFF# Metadata fixture\r\n\n${body}`,
    [`${slug}-user-stories.feature`]: "Feature: Stories\n",
    [`${slug}-use-cases.feature`]: "Feature: Cases\n",
  } });
  await seedSpecBranch(otherBare, { project: otherProject, spec, files: {
    "README.md": "# Legacy\n\nStatus: DRAFT\n", "USER_STORIES.md": oldStory,
    "USE_CASES.md": oldCase, [`${spec}.feature`]: oldFeature,
  } });
  const configPath = path.join(base, "config.json");
  const config = auth.config(project, bare);
  config.projects.push({ id: otherProject });
  config.bindings.push({ project: otherProject, repoUrl: otherBare });
  config.tenants[0].projects.push(otherProject);
  await writeFile(configPath, JSON.stringify(config));
  const env = { ...process.env, SPEC_REGISTRY_YT_URL: auth.url,
    SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0" };
  service = await startService({ configPath, cloneDir: path.join(base, "clone"),
    storeFile: path.join(base, "registry.db"), port: 0, identity, logger: () => {}, env });
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
  const url = `http://127.0.0.1:${service.server.address().port}/mcp`;
  const tool = async (name, args, token = auth.owner) => {
    const response = await fetch(url, { method: "POST", headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`,
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const body = await response.json();
    assert.ok(body.result?.structuredContent, `HTTP ${response.status}`);
    return body.result.structuredContent;
  };
  for (const slug of ["nested-meta", "fenced-meta"]) {
    const branch = `spec-${slug}`;
    const readme = async () => (await exec("git", ["show", `${branch}:.specs/${slug}/README.md`], { cwd: bare, encoding: "buffer" })).stdout;
    const original = await readme();
    const before = await git(bare, ["rev-parse", branch]);
    const transition = { intent: "setSpecStatus", project, spec: slug, status: "active", requestId: `activate-${slug}`,
      reason: "Require owner review before activation", clientContext: "metadata-owner" };
    for (const dryRun of [true, false]) {
      const denied = await patchWithMcpInstructions(url, tool, { ...transition, dryRun });
      assert.equal(denied.error?.code, "SEMANTIC_REVIEW_REQUIRED", `${slug}: ${JSON.stringify(denied.error)}`);
      assert.equal(await git(bare, ["rev-parse", branch]), before);
      assert.deepEqual(await readme(), original);
    }
    const inspect = { intent: "reviewSemantic", project, spec: slug, requestId: `review-${slug}`,
      reason: "Review the exact metadata fixture", clientContext: "metadata-owner" };
    const listing = await tool("spec_patch", { ...inspect, dryRun: true });
    assert.equal(listing.data?.outcome, "REVIEW_TARGETS", JSON.stringify(listing.error));
    const decisions = listing.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Owner reviewed this content" }));
    const accepted = await patchWithMcpInstructions(url, tool, { ...inspect, decisions, dryRun: false });
    assert.equal(accepted.data?.outcome, "APPLIED", JSON.stringify(accepted.error));
    const reviewed = await readme();
    const active = await patchWithMcpInstructions(url, tool, { ...transition, requestId: `activate-reviewed-${slug}`, dryRun: false });
    assert.equal(active.data?.outcome, "APPLIED", JSON.stringify(active.error));
    assert.deepEqual(await readme(), Buffer.from(reviewed.toString("utf8").replace("# Metadata fixture\r\n", "# Metadata fixture\r\nStatus: ACTIVE\r\n")));
  }
  const businessHead = await git(bare, ["rev-parse", "spec-business-status"]);
  const businessBefore = await exec("git", ["show", "spec-business-status:.specs/business-status/README.md"], { cwd: bare, encoding: "buffer" });
  const businessStatusArgs = { intent: "setSpecStatus", project, spec: "business-status",
    requestId: "business-status-refusal", status: "active", reason: "Avoid overwriting a business field", clientContext: "http-agent" };
  for (const dryRun of [true, false]) {
    const businessStatus = await tool("spec_patch", { ...businessStatusArgs, dryRun });
    assert.equal(businessStatus.error?.code, "VALIDATION_FAILED", JSON.stringify(businessStatus.error));
    assert.match(businessStatus.error.message, /root Status.*lifecycle/iu);
  }
  assert.equal(await git(bare, ["rev-parse", "spec-business-status"]), businessHead);
  assert.deepEqual((await exec("git", ["show", "spec-business-status:.specs/business-status/README.md"],
    { cwd: bare, encoding: "buffer" })).stdout, businessBefore.stdout);
  const createArgs = { intent: "createSpec", project, spec: "fresh-demo", requestId: "hosted-create",
    reason: "Create a scaffold", title: "Fresh demo", clientContext: "http-agent" };
  const noBranch = () => assert.rejects(git(bare, ["show-ref", "--verify", "--quiet", "refs/heads/spec-fresh-demo"]));
  const createRequired = await tool("spec_patch", { ...createArgs, dryRun: true });
  assert.equal(createRequired.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(createRequired.error));
  await noBranch();
  const createGuide = await tool("spec_catalog", { view: "instruction", ...createRequired.error.requiredSelectors[0],
    project, spec: createArgs.spec, snapshot: createRequired.error.instructionSnapshot, clientContext: createArgs.clientContext });
  assert.equal(createGuide.ok, true, JSON.stringify(createGuide.error));
  const createPreview = await tool("spec_patch", { ...createArgs, instructionReceipts: [createGuide.data.receipt], dryRun: true });
  assert.equal(createPreview.data?.outcome, "PREVIEW", JSON.stringify(createPreview.error));
  await noBranch();
  const createApply = { ...createArgs, instructionReceipts: [createGuide.data.receipt],
    instructionPreview: createPreview.data.instructionPreview, dryRun: false };
  const wrongCreate = await tool("spec_patch", { ...createApply, clientContext: "another-agent" });
  assert.equal(wrongCreate.error?.code, "CONFLICT", JSON.stringify(wrongCreate.error));
  await noBranch();
  const elicitation = await tool("spec_patch", createApply);
  assert.equal(elicitation.data?.error?.code, "ELICITATION_REQUIRED", JSON.stringify(elicitation.error ?? elicitation.data));
  await noBranch();
  const created = await tool("spec_patch", createApply);
  assert.equal(created.data?.outcome, "APPLIED", JSON.stringify(created.error ?? created.data));
  assert.ok(await git(bare, ["rev-parse", "spec-fresh-demo"]));

  // A new scaffold has an explicitly reviewable README. Activating it must
  // neither fabricate the owner's decision nor make that decision stale just
  // because the lifecycle field changes.
  const freshSpec = "fresh-demo";
  const freshHead = await git(bare, ["rev-parse", `spec-${freshSpec}`]);
  const statusArgs = { intent: "setSpecStatus", project, spec: freshSpec, status: "active",
    requestId: "fresh-unreviewed-active", reason: "Activate the reviewed scaffold", clientContext: "fresh-owner", dryRun: false };
  const unreviewed = await patchWithMcpInstructions(url, tool, statusArgs);
  assert.equal(unreviewed.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(unreviewed.error));
  assert.ok(unreviewed.error.findings.some(({ id }) => id === `${freshSpec}:DOC:README.md`));
  assert.equal(await git(bare, ["rev-parse", `spec-${freshSpec}`]), freshHead);
  const reviewArgs = { intent: "reviewSemantic", project, spec: freshSpec, requestId: "fresh-owner-review",
    reason: "Inspect the scaffold before activation", clientContext: "fresh-owner" };
  const targets = await tool("spec_patch", { ...reviewArgs, dryRun: true });
  assert.equal(targets.data?.outcome, "REVIEW_TARGETS", JSON.stringify(targets.error));
  assert.deepEqual(targets.data.targets.map(({ id }) => id), [
    `${freshSpec}:DOC:${freshSpec}-process.bpmn`,
    `${freshSpec}:DOC:README.md`,
    `${freshSpec}:End_1`,
    `${freshSpec}:Flow_1`,
    `${freshSpec}:Flow_2`,
    `${freshSpec}:Start_1`,
    `${freshSpec}:Task_1`,
  ]);
  const decisions = targets.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept",
    reason: "The owner inspected this scaffold" }));
  const review = await patchWithMcpInstructions(url, tool, { ...reviewArgs, decisions, dryRun: false });
  assert.equal(review.data?.outcome, "APPLIED", JSON.stringify(review.error));
  const reviewedReadme = await git(bare, ["show", `spec-${freshSpec}:.specs/${freshSpec}/README.md`]);
  const active = await patchWithMcpInstructions(url, tool, { ...statusArgs, requestId: "fresh-reviewed-active" });
  assert.equal(active.data?.outcome, "APPLIED", JSON.stringify(active.error));
  const activeReadme = await git(bare, ["show", `spec-${freshSpec}:.specs/${freshSpec}/README.md`]);
  assert.equal(activeReadme, reviewedReadme.replace("Status: DRAFT", "Status: ACTIVE"));
  const current = await tool("spec_patch", { ...reviewArgs, requestId: "fresh-review-status", dryRun: true });
  assert.equal(current.data?.outcome, "REVIEW_TARGETS", JSON.stringify(current.error));
  assert.equal(current.data.findings.length, 0, JSON.stringify(current.data.findings));

  // A document without lifecycle metadata can contain a business Status in
  // a section and a literal Status in a fenced example. Review it exactly.
  const exampleSpec = "neighbor";
  const exampleReviewArgs = { ...reviewArgs, spec: exampleSpec, requestId: "example-owner-review" };
  const exampleTargets = await tool("spec_patch", { ...exampleReviewArgs, dryRun: true });
  assert.equal(exampleTargets.data?.outcome, "REVIEW_TARGETS", JSON.stringify(exampleTargets.error));
  const exampleDecisions = exampleTargets.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept",
    reason: "The owner inspected this content" }));
  const readExampleBytes = async () => (await exec("git", ["show", `spec-${exampleSpec}:.specs/${exampleSpec}/README.md`],
    { cwd: bare, encoding: "buffer" })).stdout;
  const exampleOriginal = await readExampleBytes();
  const exampleReview = await patchWithMcpInstructions(url, tool, { ...exampleReviewArgs, decisions: exampleDecisions, dryRun: false });
  assert.equal(exampleReview.data?.outcome, "APPLIED", JSON.stringify(exampleReview.error));
  const exampleBefore = await readExampleBytes();
  assert.deepEqual(exampleBefore.subarray(0, exampleOriginal.length), exampleOriginal, "owner review must preserve the authored bytes");
  assert.ok(exampleBefore.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), "the fixture must retain its UTF-8 BOM");
  assert.match(exampleBefore.toString("utf8"), /Neighbor\r\n\nA reviewed paragraph/u);
  const beforePreview = await git(bare, ["rev-parse", `spec-${exampleSpec}`]);
  const exampleStatusArgs = { ...statusArgs, spec: exampleSpec, requestId: "example-active" };
  const examplePreview = await previewWithInstructions((args) => tool("spec_patch", args), (args) => tool("spec_catalog", args), exampleStatusArgs);
  assert.equal(examplePreview.result.data?.outcome, "PREVIEW", JSON.stringify(examplePreview.result.error));
  assert.equal(await git(bare, ["rev-parse", `spec-${exampleSpec}`]), beforePreview);
  assert.deepEqual(await readExampleBytes(), exampleBefore);
  const expectedExampleAfter = Buffer.from(exampleBefore.toString("utf8").replace("# Neighbor\r\n", "# Neighbor\r\nStatus: ACTIVE\r\n"));
  const previewReadme = examplePreview.result.data.operations.find(({ path }) => path === `.specs/${exampleSpec}/README.md`);
  assert.equal(previewReadme?.beforeSha256, createHash("sha256").update(exampleBefore).digest("hex"));
  assert.equal(previewReadme?.afterSha256, createHash("sha256").update(expectedExampleAfter).digest("hex"));
  const exampleActive = await tool("spec_patch", { ...examplePreview.args, instructionPreview: examplePreview.result.data.instructionPreview, dryRun: false });
  assert.equal(exampleActive.data?.outcome, "APPLIED", JSON.stringify(exampleActive.error));
  const exampleAfter = await readExampleBytes();
  assert.deepEqual(exampleAfter, expectedExampleAfter);
  const exampleStatus = await tool("spec_patch", { ...exampleReviewArgs, requestId: "example-review-status", dryRun: true });
  assert.equal(exampleStatus.data?.outcome, "REVIEW_TARGETS", JSON.stringify(exampleStatus.error));
  assert.equal(exampleStatus.data.findings.length, 0, JSON.stringify(exampleStatus.data.findings));
  const exampleBacklog = await patchWithMcpInstructions(url, tool, { ...statusArgs, spec: exampleSpec, status: "backlog", requestId: "example-backlog" });
  assert.equal(exampleBacklog.data?.outcome, "APPLIED", JSON.stringify(exampleBacklog.error));
  const beforeEdit = await readExampleBytes();
  const editedContent = beforeEdit.toString("utf8").replace("A reviewed paragraph.", "A revised paragraph.");
  const editArgs = { intent: "patch", project, spec: exampleSpec, requestId: "example-ordinary-edit",
    reason: "Revise the draft context", clientContext: "fresh-owner", dryRun: false,
    operations: [{ kind: "replace_document", document: "README.md", content: editedContent }] };
  const editPreview = await previewWithInstructions((args) => tool("spec_patch", args), (args) => tool("spec_catalog", args), editArgs);
  assert.equal(editPreview.result.data?.outcome, "PREVIEW", JSON.stringify(editPreview.result.error));
  const edit = await tool("spec_patch", { ...editPreview.args, instructionPreview: editPreview.result.data.instructionPreview, dryRun: false });
  assert.equal(edit.data?.outcome, "APPLIED", JSON.stringify(edit.error));
  assert.deepEqual(await readExampleBytes(), Buffer.from(editedContent));
  const staleReview = await tool("spec_patch", { ...exampleReviewArgs, requestId: "example-review-stale", dryRun: true });
  assert.ok(staleReview.data.findings.some(({ id, reason }) => id === `${exampleSpec}:DOC:README.md` && reason === "stale"));
  const forgedContent = editedContent.replace('"decision": "accept"', '"decision": "reject"');
  assert.notEqual(forgedContent, editedContent);
  const forgedReview = await tool("spec_patch", { ...editArgs, requestId: "example-forged-review", dryRun: true,
    operations: [{ kind: "replace_document", document: "README.md", content: forgedContent }] });
  assert.equal(forgedReview.error?.code, "SEMANTIC_REVIEW_PROTECTED", JSON.stringify(forgedReview.error));
  assert.deepEqual(await readExampleBytes(), Buffer.from(editedContent));

  // Exercise the other declared public text operations against the same
  // mixed-EOL reviewed README. Every unrelated byte must remain unchanged.
  let currentText = editedContent;
  const textEdits = [
    [{ kind: "replace_in_section", heading: "Payment example", oldText: "payment pending", newText: "payment approved" },
      (text) => text.replace("payment pending", "payment approved")],
    [{ kind: "insert_after_heading", heading: "Payment example", text: "Inserted note.\n" },
      (text) => text.replace("## Payment example\r\n", "## Payment example\r\nInserted note.\n")],
    [{ kind: "replace_section", heading: "Payment example", content: "Replacement.\r\n<!-- begin -->\r\nold\r\n<!-- end -->\n" },
      (text) => {
        const start = text.indexOf("## Payment example\r\n") + "## Payment example\r\n".length;
        const end = text.indexOf("## Semantic reviews", start);
        assert.ok(start >= 0 && end > start);
        return text.slice(0, start) + "Replacement.\r\n<!-- begin -->\r\nold\r\n<!-- end -->\n" + text.slice(end);
      }],
    [{ kind: "insert_at_eof", text: "\n## Additional context\nDraft appendix.\n" },
      (text) => text + "\n## Additional context\nDraft appendix.\n"],
  ];
  for (const [operation, expected] of textEdits) {
    const input = { ...editArgs, requestId: `example-${operation.kind}`, operations: [{ ...operation, document: "README.md" }] };
    const draft = await previewWithInstructions((args) => tool("spec_patch", args), (args) => tool("spec_catalog", args), input);
    assert.equal(draft.result.data?.outcome, "PREVIEW", `${operation.kind}: ${JSON.stringify(draft.result.error)}`);
    const wanted = Buffer.from(expected(currentText));
    const change = draft.result.data.operations.find(({ path }) => path === `.specs/${exampleSpec}/README.md`);
    assert.equal(change?.beforeSha256, createHash("sha256").update(Buffer.from(currentText)).digest("hex"), operation.kind);
    assert.equal(change?.afterSha256, createHash("sha256").update(wanted).digest("hex"), operation.kind);
    const applied = await tool("spec_patch", { ...draft.args, instructionPreview: draft.result.data.instructionPreview, dryRun: false });
    assert.equal(applied.data?.outcome, "APPLIED", `${operation.kind}: ${JSON.stringify(applied.error)}`);
    assert.deepEqual(await readExampleBytes(), wanted, operation.kind);
    currentText = wanted.toString("utf8");
  }
  const forgedSection = await tool("spec_patch", { ...editArgs, requestId: "example-forged-section", dryRun: true,
    operations: [{ kind: "replace_in_section", document: "README.md", heading: "Semantic reviews",
      oldText: '"decision": "accept"', newText: '"decision": "reject"' }] });
  assert.equal(forgedSection.error?.code, "SEMANTIC_REVIEW_PROTECTED", JSON.stringify(forgedSection.error));
  assert.deepEqual(await readExampleBytes(), Buffer.from(currentText));
  // These internal operation names are not part of the public MCP contract;
  // callers can use the declared text operations or replace_document instead.
  for (const operation of [
    { kind: "append_to_section", heading: "Payment example", text: "Text" },
    { kind: "rename_heading", heading: "Payment example", newHeading: "New" },
    { kind: "replace_marked_region", startMarker: "<!-- begin -->", endMarker: "<!-- end -->", content: "Text" },
  ]) {
    const unsupported = await tool("spec_patch", { ...editArgs, requestId: `unsupported-${operation.kind}`, dryRun: true,
      operations: [{ ...operation, document: "README.md" }] });
    assert.equal(unsupported.error?.code, "INVALID_REQUEST", operation.kind);
    assert.deepEqual(await readExampleBytes(), Buffer.from(currentText));
  }

  const raceArgs = { ...createArgs, spec: "create-race", requestId: "hosted-create-race" };
  const raceRequired = await tool("spec_patch", { ...raceArgs, dryRun: true });
  assert.equal(raceRequired.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(raceRequired.error));
  const raceGuide = await tool("spec_catalog", { view: "instruction", ...raceRequired.error.requiredSelectors[0],
    project, spec: raceArgs.spec, snapshot: raceRequired.error.instructionSnapshot, clientContext: raceArgs.clientContext });
  const racePreview = await tool("spec_patch", { ...raceArgs, instructionReceipts: [raceGuide.data.receipt], dryRun: true });
  assert.equal(racePreview.data?.outcome, "PREVIEW", JSON.stringify(racePreview.error));
  await seedSpecBranch(bare, { project, spec: raceArgs.spec, files: {
    "README.md": "# Another owner\n\nStatus: DRAFT\n",
    "create-race-user-stories.feature": "Feature: Existing stories\n",
    "create-race-use-cases.feature": "Feature: Existing cases\n",
  } });
  const raceHead = await git(bare, ["rev-parse", "spec-create-race"]);
  const raceApply = { ...raceArgs, instructionReceipts: [raceGuide.data.receipt],
    instructionPreview: racePreview.data.instructionPreview, dryRun: false };
  const race = await tool("spec_patch", raceApply);
  assert.equal(race.error?.code ?? race.data?.error?.code, "CONFLICT", JSON.stringify(race.error ?? race.data));
  assert.equal(await git(bare, ["rev-parse", "spec-create-race"]), raceHead);
  assert.equal(await git(bare, ["show", "spec-create-race:.specs/create-race/README.md"]), "# Another owner\n\nStatus: DRAFT");
  const retry = await tool("spec_patch", raceApply);
  assert.equal(retry.error?.code ?? retry.data?.error?.code, "CONFLICT", JSON.stringify(retry.error ?? retry.data));
  assert.equal(await git(bare, ["rev-parse", "spec-create-race"]), raceHead);
  const topic = "try-migration";
  const mainBranch = `spec-${spec}`;
  const workBranch = specWorkBranchName(spec, topic);
  const initial = await git(bare, ["rev-parse", mainBranch]);
  const neighbor = await git(bare, ["rev-parse", "spec-neighbor"]);
  await git(bare, ["update-ref", `refs/heads/${workBranch}`, initial]);
  const listed = await tool("spec_documents", { action: "list", project, spec, topic, includeSnapshot: true });
  assert.equal(listed.ok, true, JSON.stringify(listed.error));
  const args = { ...migrationInput(listed.data), project, topic, clientContext: "http-agent" };
  const preliminary = await tool("spec_catalog", { view: "instruction", documentKind: "MIGRATION", action: "migrate",
    project, spec, topic, clientContext: "http-agent" });
  assert.equal(preliminary.ok, true, JSON.stringify(preliminary.error));
  assert.ok(preliminary.data.guide.text.length > 500);
  assert.equal(preliminary.data.snapshot, null);
  assert.equal(preliminary.data.receipt, null);
  const required = await tool("spec_patch", { ...args, dryRun: true });
  assert.equal(required.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(required.error));
  const receipts = [];
  for (const selector of required.error.requiredSelectors) {
    const delivered = await tool("spec_catalog", { view: "instruction", ...selector, project, spec, topic,
      snapshot: required.error.instructionSnapshot, clientContext: "http-agent" });
    assert.equal(delivered.ok, true, JSON.stringify(delivered.error));
    assert.ok(delivered.data.guide.text.length > 500);
    receipts.push(delivered.data.receipt);
  }
  for (const foreign of [{ project: otherProject, topic }, { project, topic: "another-topic" }]) {
    const delivered = await tool("spec_catalog", { view: "instruction", ...required.error.requiredSelectors[0],
      ...foreign, spec, snapshot: required.error.instructionSnapshot, clientContext: "http-agent" });
    assert.equal(delivered.ok, true, JSON.stringify(delivered.error));
    const mismatched = await tool("spec_patch", { ...args, instructionReceipts: [delivered.data.receipt, ...receipts.slice(1)], dryRun: true });
    assert.equal(mismatched.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(mismatched.error));
  }
  const otherUser = await tool("spec_catalog", { view: "instruction", ...required.error.requiredSelectors[0],
    project, spec, topic, snapshot: required.error.instructionSnapshot, clientContext: "http-agent" }, auth.writer);
  assert.equal(otherUser.ok, true, JSON.stringify(otherUser.error));
  const differentIdentity = await tool("spec_patch", { ...args, instructionReceipts: [otherUser.data.receipt, ...receipts.slice(1)], dryRun: true });
  assert.equal(differentIdentity.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(differentIdentity.error));
  const preview = await tool("spec_patch", { ...args, instructionReceipts: receipts, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview.error));
  const wrongContext = await tool("spec_patch", { ...args, clientContext: "another-agent", instructionReceipts: receipts,
    instructionPreview: preview.data.instructionPreview, expectedProposalHash: preview.data.proposalHash, dryRun: false });
  assert.equal(wrongContext.error?.code, "CONFLICT", JSON.stringify(wrongContext.error));
  const applied = await tool("spec_patch", { ...args, instructionReceipts: receipts,
    instructionPreview: preview.data.instructionPreview, expectedProposalHash: preview.data.proposalHash, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
  assert.notEqual(await git(bare, ["rev-parse", workBranch]), initial);
  assert.equal(await git(bare, ["rev-parse", mainBranch]), initial);
  assert.equal(await git(bare, ["rev-parse", "spec-neighbor"]), neighbor);

  let activeTopic = topic;
  async function guided(args) {
    if (args.intent === "reviewSemantic" && Array.isArray(args.decisions) && args.decisions.length > 0 && !Array.isArray(args.reviewBrief)) {
      args = { ...args, reviewBrief: args.decisions.map((decision) => ({ id: decision.id,
        line: decision.decision === "reject"
          ? `Reject ${decision.id}: content reviewed in this flow is not accepted as written`
          : `Accept ${decision.id}: content reviewed in this flow is accepted as written` })) };
    }
    const common = { ...args, project, spec, ...(activeTopic ? { topic: activeTopic } : {}), clientContext: "http-agent" };
    const first = await tool("spec_patch", { ...common, dryRun: true });
    assert.equal(first.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(first.error));
    const current = [];
    for (const selector of first.error.requiredSelectors) {
      const guide = await tool("spec_catalog", { view: "instruction", ...selector, project, spec, ...(activeTopic ? { topic: activeTopic } : {}),
        snapshot: first.error.instructionSnapshot, clientContext: "http-agent" });
      assert.equal(guide.ok, true, JSON.stringify(guide.error));
      current.push(guide.data.receipt);
    }
    const supplied = { ...common, instructionReceipts: current };
    const draft = await tool("spec_patch", { ...supplied, dryRun: true });
    assert.equal(draft.data?.outcome, "PREVIEW", JSON.stringify(draft.error));
    return { supplied, draft };
  }
  const operations = [
    { kind: "create_user_story", document: `${spec}-user-stories.feature`,
      featureBackground: { steps: [{ keyword: "Given", text: "the board is available" }] },
      entity: { id: "US-2", title: "Просмотр", actor: "Автор", goal: "Видеть пример", benefit: "Понять результат",
        background: { steps: [{ keyword: "Given", text: "a prepared request" }] },
        outcomes: [{ id: "ok", text: "The result is visible", scenarioRef: "SCEN-view#one" }],
        scenarios: [{ id: "SCEN-view", title: "Show result", kind: "outline", tags: ["@feature1"], steps: [
          { keyword: "Given", text: "the input <input>", dataTable: { rows: [["key", "value"], ["x", "y"]] } },
          { keyword: "When", text: "the request is submitted", docString: { content: "{\"value\":1}", mediaType: "json" } },
          { keyword: "Then", text: "the result is <result>" },
        ], examples: [{ headers: ["example_id", "input", "result"], rows: [["one", "1", "ok"], ["two", "2", "no"]] }] }],
      } },
    { kind: "create_use_case", document: `${spec}-use-cases.feature`,
      entity: { id: "UC-2", title: "Preview", actor: "Author", storyId: "US-2", boundary: "MCP",
        trigger: "request", precondition: "data exist", success: "view", steps: [{ id: "send", text: "Send request" }],
        branches: [{ id: "valid", decision: "send", condition: "Valid request", outcome: "Diff", exit: "end", scenarioRef: "SCEN-view#one" }] } },
  ];
  const typed = await guided({ intent: "patch", requestId: "hosted-typed-pair", reason: "Create BDD pair", operations });
  const typedApplied = await tool("spec_patch", { ...typed.supplied, instructionPreview: typed.draft.data.instructionPreview, dryRun: false });
  assert.equal(typedApplied.data?.outcome, "APPLIED", JSON.stringify(typedApplied.error ?? typedApplied.data));
  const read = async (doc) => {
    const result = await tool("spec_documents", { action: "read", project, spec, ...(activeTopic ? { topic: activeTopic } : {}), doc });
    assert.equal(result.ok, true, JSON.stringify(result.error));
    return result.data.content;
  };
  const stories = await read(`${spec}-user-stories.feature`);
  const parsed = parseGherkinDocument({ path: `${spec}-user-stories.feature`, specSlug: spec, text: stories });
  const rowHash = parsed.scenarios.find((entry) => entry.localId === "SCEN-view")?.pickles.find((row) => row.rowId === "one")?.sha256;
  const ids = IdGenerator.incrementing();
  const ast = new Parser(new AstBuilder(ids), new GherkinClassicTokenMatcher()).parse(stories);
  const pickle = compile(ast, `${spec}-user-stories.feature`, ids).find((entry) => entry.name === "Show result" && entry.steps.some((step) => step.text === "the result is ok"));
  assert.ok(pickle);
  assert.deepEqual(pickle.steps.map((step) => step.text), [
    "the board is available", "a prepared request", "the input 1", "the request is submitted", "the result is ok",
  ]);
  assert.deepEqual(pickle.steps[2].argument.dataTable.rows.map((row) => row.cells.map((cell) => cell.value)), [["key", "value"], ["x", "y"]]);
  assert.equal(pickle.steps[3].argument.docString.content, "{\"value\":1}");
  const independentHash = createHash("sha256").update(canonicalJson(
    pickle.steps.map(({ text, type, argument }) => ({ text, type, argument: argument ?? null })),
  ), "utf8").digest("hex");
  assert.equal(rowHash, independentHash);

  // BDD approvals are intentionally restricted to the canonical branch.
  const migratedHead = await git(bare, ["rev-parse", workBranch]);
  await git(bare, ["update-ref", `refs/heads/${mainBranch}`, migratedHead]);
  activeTopic = null;
  const map = { schema: "omp-spec-kit/bdd-coverage@1", outcomes: {
    valid: { requirements: ["FR-1"], criteria: ["AC-1.1"], rule: "UC-2", outcome: "valid" },
  }, scopes: { preview: { requirements: ["FR-1"], outcomes: ["valid"] } } };
  const approval = await guided({ intent: "approveBddCoverage", requestId: "hosted-approve", reason: "Approve reviewed example", map });
  const approved = await tool("spec_patch", { ...approval.supplied, instructionPreview: approval.draft.data.instructionPreview,
    repositoryRootFingerprint: approval.draft.data.baseGenerationSha256, dryRun: false });
  assert.equal(approved.data?.outcome, "APPLIED", JSON.stringify(approved.error ?? approved.data));
  const criteriaBefore = await read("ACCEPTANCE_CRITERIA.md");
  const casesBefore = await read(`${spec}-use-cases.feature`);
  assert.ok(criteriaBefore.includes(independentHash));
  const extra = await guided({ intent: "patch", requestId: "hosted-extra-story", reason: "Add an independent story",
    operations: [{ kind: "create_user_story", document: `${spec}-user-stories.feature`, entity: {
      id: "US-3", title: "Another story", actor: "Author", goal: "Review", benefit: "Confidence",
      scenarios: [{ id: "SCEN-extra", title: "Another example", kind: "scenario", steps: [
        { keyword: "Given", text: "an example" }, { keyword: "When", text: "it is reviewed" }, { keyword: "Then", text: "it is visible" },
      ] }],
    } }] });
  const added = await tool("spec_patch", { ...extra.supplied, instructionPreview: extra.draft.data.instructionPreview, dryRun: false });
  assert.equal(added.data?.outcome, "APPLIED", JSON.stringify(added.error ?? added.data));
  assert.equal(await read("ACCEPTANCE_CRITERIA.md"), criteriaBefore);
  assert.equal(await read(`${spec}-use-cases.feature`), casesBefore);
  assert.ok((await read(`${spec}-user-stories.feature`)).startsWith(stories));
});
