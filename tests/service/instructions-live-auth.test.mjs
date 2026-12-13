import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { getInstructionGuide } from "../../src/authoring/instruction-guides.js";
import { startService } from "../../src/service/index.js";
import { loadLiveFixture, readLiveConfig } from "../e2e/lib/live-fixture.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";
import { seedSpecBranch } from "./lib/spec-repo.mjs";

const exec = promisify(execFile);

test("hosted instructions reach the caller through the live YouTrack test identity", { timeout: 120_000 }, async (t) => {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "omp-delivery-live-check-"));
  let service;
  t.after(async () => {
    service?.sync?.stop();
    service?.store?.close?.();
    if (service?.server) {
      service.server.closeAllConnections?.();
      await new Promise((resolve) => service.server.close(resolve));
    }
    const resolved = await realpath(base);
    const tempRoot = await realpath(tmpdir());
    assert.equal(path.dirname(resolved), tempRoot, "temporary root moved outside its expected parent");
    assert.ok(path.basename(resolved).startsWith("omp-delivery-live-check-"));
    await rm(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });

  // The existing bridge authenticates a fixture user against real YouTrack.
  // This test never mints or revokes a token, changes tracker data, or touches
  // the test contour's repository: the server and Git remote below are local.
  const fixture = await loadLiveFixture();
  const auth = await readLiveConfig();
  const bare = path.join(base, "specs.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  await seedSpecBranch(bare, { project: "stgmt/alpha", spec: "delivery-check", files: {
    "README.md": "# Delivery check\n\nStatus: DRAFT\n",
    "delivery-check-user-stories.feature": "Feature: Stories\n",
    "delivery-check-use-cases.feature": "Feature: Cases\n",
  } });
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(fixture.serviceConfigFor(bare)), { mode: 0o600 });
  service = await startService({
    configPath, cloneDir: path.join(base, "clones"), storeFile: path.join(base, "registry.db"),
    syncIntervalMs: 0, port: 0, identity: { name: "test-bot", email: "test@example.invalid" },
    logger: () => {}, env: { ...process.env, SPEC_REGISTRY_SECRETS_KEY: randomBytes(32).toString("hex"), SPEC_REGISTRY_PROJECTION: "0" },
  });
  const url = `http://127.0.0.1:${service.server.address().port}/mcp`;
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream",
    authorization: `Bearer ${auth.auth.appBridge.token}`, "x-spec-user": "alice" };
  let id = 0;
  async function call(name, args) {
    const response = await fetch(url, { method: "POST", headers, signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }) });
    assert.equal(response.status, 200, `MCP HTTP status for ${name}`);
    const json = await response.json();
    assert.ok(json.result?.structuredContent, `MCP returned no envelope for ${name}`);
    return json.result.structuredContent;
  }

  const preflight = await call("mcp_preflight", { project: "stgmt/alpha" });
  assert.equal(preflight.ok, true, JSON.stringify(preflight.error));
  for (const selector of [
    { documentKind: "USER_STORIES", entityKind: "USER_STORY", action: "create" },
    { documentKind: "DESIGN", entityKind: "DOCUMENT", action: "update" },
  ]) {
    const result = await call("spec_catalog", { view: "instruction", project: "stgmt/alpha", spec: "delivery-check",
      clientContext: "isolated-host-test", ...selector });
    assert.equal(result.ok, true, JSON.stringify(result.error));
    const guide = result.data.guide;
    const expected = getInstructionGuide(selector);
    assert.equal(expected.ok, true);
    assert.deepEqual(guide, expected.guide, "the caller must receive the complete selected guide");
    assert.equal(createHash("sha256").update(guide.text, "utf8").digest("hex"), guide.sha256);
    assert.ok(result.data.receipt, "the authenticated caller must receive a receipt");
    if (selector.documentKind === "DESIGN") {
      for (const principle of ["SRP", "OCP", "LSP", "ISP", "DIP", "DRY", "KISS"]) assert.match(guide.text, new RegExp(`\\b${principle}\\b`, "u"));
      assert.match(guide.text, /библиотек/u);
    }
  }

  const args = { intent: "createSpec", project: "stgmt/alpha", spec: "delivery-scaffold", title: "Delivery scaffold",
    reason: "Verify actual instruction delivery", requestId: "source-delivery-preview", clientContext: "isolated-host-test", dryRun: true };
  const required = await call("spec_patch", args);
  assert.equal(required.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(required.error));
  assert.ok(required.error.requiredSelectors.length > 0);
  const receipts = [];
  for (const selector of required.error.requiredSelectors) {
    const delivered = await call("spec_catalog", { view: "instruction", project: args.project, spec: args.spec,
      clientContext: args.clientContext, snapshot: required.error.instructionSnapshot, ...selector });
    assert.equal(delivered.ok, true, JSON.stringify(delivered.error));
    receipts.push(delivered.data.receipt);
  }
  const preview = await call("spec_patch", { ...args, instructionReceipts: receipts });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview.error ?? preview.data));
  assert.ok(preview.data.instructionPreview);
  await assert.rejects(exec("git", ["--git-dir", bare, "show-ref", "--verify", "--quiet", "refs/heads/spec-delivery-scaffold"]));
});
