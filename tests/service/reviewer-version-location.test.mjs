import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { startService } from "../../src/service/index.js";
import { repositoryBindingId } from "../../src/service/migration-snapshot.js";
import { semanticAuthorityKey } from "../../src/service/semantic-authority.js";
import { seedSpecBranch } from "./lib/spec-repo.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";
import { patchWithMcpInstructions } from "../helpers/instruction-client.mjs";
import * as fixture from "../helpers/migration-fixture.mjs";

const exec = promisify(execFile);
const project = "stgmt/alpha", spec = fixture.spec, branch = `spec-${spec}`;
const identity = { name: "spec-bot", email: "bot@example.invalid" };
const oldCase = "# Cases\n## UC-1: Review\nStory: US-1\nActor: Author\nBoundary: MCP\nTrigger: Request\nPrecondition: An edit exists\nSuccess: The diff appears\nStep: inspect | Inspect the edit\nBranch: ok | inspect | An edit exists | The diff appears | end\nScenarioRef: ok | SCEN-preview\n";
const oldFeature = fixture.oldFeature.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview");
const story = fixture.story.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview");
const git = async (cwd, args) => (await exec("git", args, { cwd })).stdout.trim();

async function setup(t, readme, { modern = false } = {}) {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "reviewer-version-location-"));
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
  await seedSpecBranch(bare, { project, spec, files: {
    "README.md": readme, "FR.md": "# Requirements\n\n## FR-1: Preview\n\nShow the diff.\n",
    ...(modern ? { [fixture.storyDoc]: fixture.story, [fixture.caseDoc]: fixture.useCase }
      : { "USER_STORIES.md": fixture.oldStory, "USE_CASES.md": oldCase, [`${spec}.feature`]: oldFeature }),
  } });
  const oldHead = await git(bare, ["rev-parse", branch]);
  const oldTree = await git(bare, ["rev-parse", `${oldHead}:.specs/${spec}`]);
  await git(bare, ["-c", "user.name=spec-bot", "-c", "user.email=bot@example.invalid", "tag", "-a",
    `spec/${project}/${spec}/1.0.0`, oldHead, "-m", "old publication"]);
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  service = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0,
    identity, logger: () => {}, env: { ...process.env, SPEC_REGISTRY_YT_URL: auth.url,
      SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0" } });
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
  service.store.insertLedgerIfAbsent({ specKey: `${project}/${spec}`, version: "1.0.0", digest: oldTree,
    commitSha: oldHead, repoUrl: bare, repoBranch: branch });
  const url = `http://127.0.0.1:${service.server.address().port}/mcp`;
  const raw = async (name, args) => {
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json",
      accept: "application/json, text/event-stream", authorization: `Bearer ${auth.owner}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const body = await response.json();
    assert.ok(body.result?.structuredContent, JSON.stringify(body));
    return body.result.structuredContent;
  };
  const call = (name, args) => name === "spec_patch" ? patchWithMcpInstructions(`${base}-owner`, raw, args) : raw(name, args);
  return { base, bare, service, oldHead, call, scope: { project, repository: repositoryBindingId(bare), spec, topic: null } };
}

async function migration(ctx, readme) {
  const inventory = await ctx.call("spec_documents", { action: "list", project, spec, includeSnapshot: true });
  assert.equal(inventory.ok, true, JSON.stringify(inventory));
  const args = fixture.migrationInput(inventory.data);
  args.project = project;
  args.fieldDecisions = [];
  args.mapping[3].sourceEndLine = 11;
  args.mapping[3].targetEndLine = 11;
  args.operations[0].content = story;
  args.operations.push({ kind: "replace_document", document: "README.md", content: readme });
  return args;
}

test("published Version-only exemption requires root metadata immediately after title and status", async (t) => {
  const examples = [
    { name: "root", before: "# Published\n\nStatus: ACTIVE\nVersion: 1.0.0\n", allowed: true },
    { name: "fenced", before: "# Published\n\nStatus: ACTIVE\n```\nVersion: 1.0.0\n```\n" },
    { name: "after-section", before: "# Published\n\nStatus: ACTIVE\n\n## Details\nVersion: 1.0.0\n" },
    { name: "extra-line", before: "# Published\n\nStatus: ACTIVE\nOwner note\nVersion: 1.0.0\n" },
  ];
  for (const entry of examples) await t.test(entry.name, async (st) => {
    const ctx = await setup(st, entry.before);
    const args = await migration(ctx, entry.before.replace("Version: 1.0.0", "Version: 1.0.1"));
    args.requestId = `version-location-${entry.name}`;
    const preview = await ctx.call("spec_patch", { ...args, dryRun: true });
    if (entry.allowed) {
      assert.equal(preview.data?.migration?.summary?.preservationOnly, true, JSON.stringify(preview));
      const applied = await ctx.call("spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
      assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
      assert.equal((await ctx.service.store.getPreservedMigration(ctx.scope))[0]?.state, "confirmed");
      const head = await git(ctx.bare, ["rev-parse", branch]);
      const after = await exec("git", ["show", `${head}:.specs/${spec}/README.md`], { cwd: ctx.bare, encoding: "buffer" });
      assert.deepEqual(after.stdout, Buffer.from(entry.before.replace("Version: 1.0.0", "Version: 1.0.1")));
    } else {
      assert.equal(preview.error?.code, entry.name === "extra-line" ? "SEMANTIC_REVIEW_REQUIRED" : "VALIDATION_FAILED",
        JSON.stringify(preview));
      if (entry.name !== "extra-line") assert.equal(preview.error?.causeCode, "MIGRATION_VERSION_REQUIRED");
      const applied = await ctx.call("spec_patch", { ...args, dryRun: false, expectedProposalHash: "0".repeat(64) });
      assert.equal(applied.ok, false, JSON.stringify(applied));
      assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
      assert.equal((await ctx.service.store.getPreservedMigration(ctx.scope)).length, 0);
    }
    const before = await exec("git", ["show", `${ctx.oldHead}:.specs/${spec}/README.md`], { cwd: ctx.bare, encoding: "buffer" });
    assert.deepEqual(before.stdout, Buffer.from(entry.before));
  });
});

test("hosted MCP refuses an extra semantic decision field without creating a proposal or authority", async (t) => {
  const ctx = await setup(t, "# Published\n\nStatus: ACTIVE\nVersion: 1.0.0\n", { modern: true });
  const base = { intent: "reviewSemantic", project, spec, requestId: "semantic-invalid-field", reason: "Review a target" };
  const inspection = await ctx.call("spec_patch", { ...base, dryRun: true });
  assert.equal(inspection.data?.outcome, "REVIEW_TARGETS", JSON.stringify(inspection));
  const target = inspection.data.targets.find(({ entityKind }) => entityKind === "FUNCTIONAL_REQUIREMENT");
  assert.ok(target, JSON.stringify(inspection.data.targets));
  const validDecision = { id: target.id, sha256: target.sha256, decision: "accept", reason: "Reviewed target" };
  const invalid = { ...base, decisions: [{ ...validDecision, unsupported: "extra" }] };
  for (const dryRun of [true, false]) {
    const answer = await ctx.call("spec_patch", { ...invalid, dryRun });
    assert.equal(answer.ok, false, JSON.stringify(answer));
    assert.equal(answer.data?.proposalHash, undefined, JSON.stringify(answer));
    assert.match(JSON.stringify(answer.error), /decision|unsupported/iu);
  }
  assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
  assert.equal((await ctx.service.store.getScopedAuthority("semantic", ctx.scope, semanticAuthorityKey())).status, "missing");
  const valid = await ctx.call("spec_patch", { ...base, requestId: "semantic-valid-field", decisions: [validDecision], dryRun: true });
  assert.equal(valid.data?.outcome, "PREVIEW", JSON.stringify(valid));
});
