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
import { withDefaultReviewBrief } from "../helpers/review-brief.mjs";

const exec = promisify(execFile);
const git = async (cwd, ...args) => (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();
const project = "stgmt/alpha", spec = "review-reservation";

test("hosted review never pushes if its supposed reservation is absent", { timeout: 60000 }, async (t) => {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "semantic-reservation-http-"));
  const auth = await startMigrationAuthMock();
  let service;
  t.after(async () => {
    service?.sync?.stop(); service?.store?.close?.();
    if (service?.server) { service.server.closeAllConnections?.(); await new Promise((resolve) => service.server.close(resolve)); }
    await auth.close();
    await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const bare = path.join(base, "specs.git");
  await git(base, "init", "--bare", "--initial-branch=main", bare);
  await seedSpecBranch(bare, { project, spec, files: {
    "README.md": "# Example\n\nStatus: DRAFT\n", "FR.md": "# Requirements\n\n## FR-1: Preview\n\nShow a preview.\n",
    [`${spec}-user-stories.feature`]: "Feature: Stories\n", [`${spec}-use-cases.feature`]: "Feature: Cases\n",
  } });
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  service = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0,
    identity: { name: "spec-bot", email: "bot@example.invalid" }, logger: () => {}, env: { ...process.env,
      SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789",
      SPEC_REGISTRY_PROJECTION: "0", SPEC_REGISTRY_FETCH_TTL_MS: "0" } });
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
  const tool = async (name, args) => {
    args = withDefaultReviewBrief(args);
    const response = await fetch(`http://127.0.0.1:${service.server.address().port}/mcp`, { method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${auth.owner}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    return (await response.json()).result.structuredContent;
  };
  const request = { intent: "reviewSemantic", project, spec, requestId: "owner-review-missing-reservation",
    reason: "Review the draft", clientContext: "reviewer" };
  const targets = await tool("spec_patch", { ...request, dryRun: true });
  assert.equal(targets.data?.outcome, "REVIEW_TARGETS", JSON.stringify(targets));
  const decisions = targets.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Owner reviewed" }));
  const proposed = { ...request, decisions };
  const required = await tool("spec_patch", { ...proposed, dryRun: true });
  assert.equal(required.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(required));
  const receipts = [];
  for (const selector of required.error.requiredSelectors) {
    const guide = await tool("spec_catalog", { view: "instruction", ...selector, project, spec,
      snapshot: required.error.instructionSnapshot, clientContext: request.clientContext });
    assert.equal(guide.ok, true, JSON.stringify(guide));
    receipts.push(guide.data.receipt);
  }
  const supplied = { ...proposed, instructionReceipts: receipts };
  const preview = await tool("spec_patch", { ...supplied, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const before = await git(bare, "rev-parse", `refs/heads/spec-${spec}`);
  const compare = service.store.compareAndSetScopedAuthorityWithGuards.bind(service.store);
  let withheld;
  service.store.compareAndSetScopedAuthorityWithGuards = async (entry) => {
    if (!withheld && entry.kind === "semantic-transfer" && entry.value?.state === "pending") {
      withheld = entry;
      // Simulate an acknowledgement whose reservation cannot be read back.
      return { ok: true, digest: "f".repeat(64) };
    }
    return compare(entry);
  };
  let result;
  try { result = await tool("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false }); }
  finally { service.store.compareAndSetScopedAuthorityWithGuards = compare; }
  assert.ok(withheld, "the test must reach the reservation write before checking the push");
  assert.equal(result.error?.code, "SEMANTIC_REVIEW_UNAVAILABLE", JSON.stringify(result));
  assert.equal((await service.store.getScopedAuthority("semantic-transfer", withheld.scope, withheld.key)).status, "missing");
  assert.equal(await git(bare, "rev-parse", `refs/heads/spec-${spec}`), before);
});
