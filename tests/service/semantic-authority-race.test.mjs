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
import { semanticAuthorityKey } from "../../src/service/semantic-authority.js";
import { repositoryBindingId } from "../../src/service/migration-snapshot.js";
import { withDefaultReviewBrief } from "../helpers/review-brief.mjs";

const exec = promisify(execFile);
const project = "stgmt/alpha";
const spec = "review-race";

test("a delayed semantic authority record cannot resurrect a later rejected review", async (t) => {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "semantic-authority-race-"));
  const auth = await startMigrationAuthMock();
  const services = [];
  let releaseResolve = () => {};
  t.after(async () => {
    releaseResolve();
    for (const service of services) {
      service.sync?.stop(); service.store?.close?.();
      if (service.server) { service.server.closeAllConnections?.(); await new Promise((resolve) => service.server.close(resolve)); }
    }
    await auth.close();
    await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const bare = path.join(base, "specs.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  await seedSpecBranch(bare, { project, spec, files: {
    "README.md": "# Review race\n\nStatus: DRAFT\n",
    "FR.md": "# Requirements\n\n## FR-1: Preview\n\nShow a preview.\n",
    [`${spec}-user-stories.feature`]: "Feature: Stories\n",
    [`${spec}-use-cases.feature`]: "Feature: Cases\n",
  } });
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  const env = { ...process.env, SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0", SPEC_REGISTRY_FETCH_TTL_MS: "0" };
  const start = async (name) => {
    const service = await startService({ configPath, cloneDir: path.join(base, name, "clone"), storeFile: path.join(base, "registry.db"), port: 0,
      identity: { name: "spec-bot", email: "bot@example.invalid" }, logger: () => {}, env });
    await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
    services.push(service); return service;
  };
  const first = await start("clone-a");
  const second = await start("clone-b");
  const call = async (service, name, args) => {
    args = withDefaultReviewBrief(args);
    const response = await fetch(`http://127.0.0.1:${service.server.address().port}/mcp`, { method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${auth.owner}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const body = await response.json();
    assert.ok(body.result?.structuredContent, JSON.stringify(body.error));
    return body.result.structuredContent;
  };
  const prepare = async (service, requestId, decision) => {
    const input = { intent: "reviewSemantic", project, spec, requestId, reason: "Owner reviews a draft", clientContext: requestId };
    const listing = await call(service, "spec_patch", { ...input, dryRun: true });
    assert.equal(listing.data?.outcome, "REVIEW_TARGETS", JSON.stringify(listing.error));
    const targets = decision === "reject" ? listing.data.targets.filter(({ id }) => id === `${spec}:FR-1`) : listing.data.targets;
    const args = { ...input, decisions: targets.map(({ id, sha256 }) => ({ id, sha256, decision, reason: `Owner ${decision}` })) };
    const required = await call(service, "spec_patch", { ...args, dryRun: true });
    assert.equal(required.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(required.error));
    const receipts = [];
    for (const selector of required.error.requiredSelectors) {
      const guide = await call(service, "spec_catalog", { view: "instruction", ...selector, project, spec,
        snapshot: required.error.instructionSnapshot, clientContext: input.clientContext });
      assert.equal(guide.ok, true, JSON.stringify(guide.error));
      receipts.push(guide.data.receipt);
    }
    const supplied = { ...args, instructionReceipts: receipts };
    const preview = await call(service, "spec_patch", { ...supplied, dryRun: true });
    assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview.error));
    return { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false };
  };
  const firstApply = await prepare(first, "owner-accept", "accept");
  let enteredResolve;
  const entered = new Promise((resolve) => { enteredResolve = resolve; });
  const release = new Promise((resolve) => { releaseResolve = resolve; });
  const realCompare = first.store.compareAndSetScopedAuthorityWithGuards.bind(first.store);
  first.store.compareAndSetScopedAuthorityWithGuards = async (entry) => {
    if (entry.kind === "semantic" && entry.key === semanticAuthorityKey()) { enteredResolve(); await release; }
    return realCompare(entry);
  };
  const delayed = call(first, "spec_patch", firstApply);
  await entered;
  const acceptedCommit = (await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim();
  const acceptedReadme = (await exec("git", ["show", `${acceptedCommit}:.specs/${spec}/README.md`], { cwd: bare })).stdout;
  const journalScope = { project, repository: repositoryBindingId(bare), spec, topic: null };
  const journalBefore = await second.store.getScopedAuthority("semantic", journalScope, semanticAuthorityKey());
  await second.mounts.ensureRepo(project, { fetch: true, strict: true });
  const rejectApply = await prepare(second, "owner-reject-pending", "reject");
  const rejectedWhilePending = await call(second, "spec_patch", rejectApply);
  assert.equal(rejectedWhilePending.error?.code, "SEMANTIC_REVIEW_UNAVAILABLE", JSON.stringify(rejectedWhilePending.error));
  assert.equal(rejectedWhilePending.error?.causeCode, "SEMANTIC_REVIEW_BUSY", JSON.stringify(rejectedWhilePending.error));
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), acceptedCommit,
    "the refused concurrent decision must not change Git");
  assert.deepEqual(await second.store.getScopedAuthority("semantic", journalScope, semanticAuthorityKey()), journalBefore,
    "the refused concurrent decision must not change the authority journal");
  releaseResolve();
  const late = await delayed;
  assert.equal(late.data?.outcome, "APPLIED", JSON.stringify(late.error ?? late.data));
  await second.mounts.ensureRepo(project, { fetch: true, strict: true });
  const nextReject = await prepare(second, "owner-reject-after-confirm", "reject");
  const rejected = await call(second, "spec_patch", nextReject);
  assert.equal(rejected.data?.outcome, "APPLIED", JSON.stringify(rejected.error ?? rejected.data));
  // An exact late replay must not overwrite the newer reject, whether it is
  // reported as a conflict or an idempotent replay of the original response.
  await call(first, "spec_patch", firstApply);
  const clone = path.join(base, "external");
  await exec("git", ["clone", "--branch", `spec-${spec}`, bare, clone]);
  await writeFile(path.join(clone, ".specs", spec, "README.md"), acceptedReadme);
  await exec("git", ["-C", clone, "add", "."]);
  await exec("git", ["-C", clone, "-c", "user.name=external", "-c", "user.email=external@example.invalid", "commit", "-m", "restore superseded review block"]);
  await exec("git", ["-C", clone, "push", "origin", `HEAD:refs/heads/spec-${spec}`]);
  await second.mounts.ensureRepo(project, { fetch: true, strict: true });
  const current = await call(second, "spec_patch", { intent: "reviewSemantic", project, spec, requestId: "inspect-after-race",
    reason: "Inspect current review", clientContext: "inspection", dryRun: true });
  assert.equal(current.data?.outcome, "REVIEW_TARGETS", JSON.stringify(current.error));
  assert.ok(current.data.findings.length > 0, "a restored older Git block must not resurrect a superseded acceptance");
});
