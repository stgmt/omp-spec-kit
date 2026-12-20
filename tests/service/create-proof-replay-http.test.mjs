import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { startService } from "../../src/service/index.js";
import { seedSpecBranch } from "./lib/spec-repo.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";

const exec = promisify(execFile);
const git = async (cwd, ...args) => (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();
const project = "stgmt/alpha", spec = "create-proof";

test("hosted create replay rejects forged, missing and stale scaffold proofs", { timeout: 60000 }, async (t) => {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "create-proof-http-"));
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
  await seedSpecBranch(bare, { project, spec: "existing", files: {
    "README.md": "# Existing\n\nStatus: DRAFT\n", "existing-user-stories.feature": "Feature: Stories\n",
    "existing-use-cases.feature": "Feature: Cases\n",
  } });
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  service = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0,
    identity: { name: "spec-bot", email: "bot@example.invalid" }, logger: () => {}, env: { ...process.env,
      SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789",
      SPEC_REGISTRY_PROJECTION: "0", SPEC_REGISTRY_FETCH_TTL_MS: "0" } });
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
  const tool = async (name, args) => {
    const response = await fetch(`http://127.0.0.1:${service.server.address().port}/mcp`, { method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${auth.owner}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    return (await response.json()).result.structuredContent;
  };
  const request = { intent: "createSpec", project, spec, requestId: "create-proof-request",
    reason: "Create an isolated scaffold", clientContext: "create-agent" };
  const required = await tool("spec_patch", { ...request, dryRun: true });
  assert.equal(required.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(required));
  const guide = await tool("spec_catalog", { view: "instruction", ...required.error.requiredSelectors[0],
    project, spec, snapshot: required.error.instructionSnapshot, clientContext: request.clientContext });
  assert.equal(guide.ok, true, JSON.stringify(guide.error));
  const preview = await tool("spec_patch", { ...request, instructionReceipts: [guide.data.receipt], dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const apply = { ...request, instructionReceipts: [guide.data.receipt], instructionPreview: preview.data.instructionPreview, dryRun: false };
  const elicitation = await tool("spec_patch", apply);
  assert.equal(elicitation.error?.code ?? elicitation.data?.error?.code, "ELICITATION_REQUIRED");
  const created = await tool("spec_patch", apply);
  assert.equal(created.data?.outcome, "APPLIED", JSON.stringify(created));
  const validReplay = await tool("spec_patch", apply);
  assert.equal(validReplay.data?.outcome, "APPLIED", JSON.stringify(validReplay));

  const external = path.join(base, "external");
  await git(base, "clone", "--branch", `spec-${spec}`, bare, external);
  const originalMessage = await git(external, "show", "-s", "--format=%B", "HEAD");
  assert.match(originalMessage, /^Spec-Create-Signature: [a-f0-9]{64}$/mu);
  const pushAttempt = async (message, changeFile = false) => {
    if (changeFile) {
      const readme = path.join(external, ".specs", spec, "README.md");
      await writeFile(readme, `${await readFile(readme, "utf8")}\nChanged without a matching proof.\n`);
      await git(external, "add", ".");
    }
    await git(external, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", message);
    await git(external, "push", "origin", `HEAD:refs/heads/spec-${spec}`);
    const expectedHead = await git(external, "rev-parse", "HEAD");
    await service.mounts.ensureRepo(project, { fetch: true, strict: true });
    const result = await tool("spec_patch", apply);
    assert.equal(result.error?.code ?? result.data?.error?.code, "CONFLICT", JSON.stringify(result));
    assert.equal(await git(bare, "rev-parse", `refs/heads/spec-${spec}`), expectedHead);
  };
  await pushAttempt(originalMessage.replace(/^Spec-Create-Signature: [a-f0-9]{64}$/mu, `Spec-Create-Signature: ${"0".repeat(64)}`));
  await pushAttempt(originalMessage.replace(/^Spec-Create-Signature: [a-f0-9]{64}\n?/mu, ""));
  await pushAttempt(originalMessage, true);
});
