import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { startService } from "../../src/service/index.js";
import { seedSpecBranch } from "./lib/spec-repo.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";

const exec = promisify(execFile);
const project = "stgmt/alpha";
const spec = "phantom";

async function fixture(t) {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "instructions-create-isolation-"));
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
    assert.ok(path.resolve(base).startsWith(`${path.resolve(tmpdir())}${path.sep}`));
    await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });

  const bare = path.join(base, "specs.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  await seedSpecBranch(bare, { project, spec: "existing", files: {
    "README.md": "# Existing\n\nStatus: DRAFT\n",
    "existing-user-stories.feature": "Feature: Existing stories\n",
    "existing-use-cases.feature": "Feature: Existing cases\n",
  } });
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  const env = { ...process.env, SPEC_REGISTRY_YT_URL: auth.url,
    SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0" };
  service = await startService({ configPath, cloneDir: path.join(base, "clone"),
    storeFile: path.join(base, "registry.db"), port: 0,
    identity: { name: "spec-bot", email: "bot@example.invalid" }, logger: () => {}, env });
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
  const url = `http://127.0.0.1:${service.server.address().port}/mcp`;
  const tool = async (name, args, token = auth.owner) => {
    const response = await fetch(url, { method: "POST", headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const body = await response.json();
    return body.result?.structuredContent ?? { rpcError: body.error };
  };
  const request = { intent: "createSpec", project, spec, requestId: "create-isolation",
    reason: "Test isolated scaffold creation", clientContext: "first-agent" };
  const required = await tool("spec_patch", { ...request, dryRun: true });
  assert.equal(required.error?.code, "INSTRUCTION_REQUIRED");
  const receipts = [];
  for (const selector of required.error.requiredSelectors) {
    const guide = await tool("spec_catalog", { view: "instruction", ...selector,
      project, spec, snapshot: required.error.instructionSnapshot, clientContext: request.clientContext });
    assert.equal(guide.ok, true, JSON.stringify(guide.error));
    receipts.push(guide.data.receipt);
  }
  const preview = await tool("spec_patch", { ...request, instructionReceipts: receipts, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW");
  const apply = { ...request, instructionReceipts: receipts,
    instructionPreview: preview.data.instructionPreview, dryRun: false };
  const elicitation = await tool("spec_patch", apply);
  assert.equal(elicitation.error?.code ?? elicitation.data?.error?.code, "ELICITATION_REQUIRED");

  const remote = async () => exec("git", ["--git-dir", bare, "rev-parse", `refs/heads/spec-${spec}`])
    .then(({ stdout }) => stdout.trim(), () => null);
  return { service, tool, request, apply, remote, writer: auth.writer };
}

test("createSpec keeps a candidate invisible during push and after a refused push", { timeout: 60000 }, async (t) => {
  const { service, tool, request, apply, remote } = await fixture(t);
  const mount = service.mounts.for(project);
  const run = mount.git.run.bind(mount.git);
  let reachedPush;
  let releasePush;
  const reached = new Promise((resolve) => { reachedPush = resolve; });
  const gate = new Promise((resolve) => { releasePush = resolve; });
  mount.git.run = async (args, options) => {
    if (args.includes("push") && args.includes(`HEAD:refs/heads/spec-${spec}`)) {
      reachedPush();
      await gate;
      throw new Error("injected remote push failure");
    }
    return run(args, options);
  };

  const pending = tool("spec_patch", apply);
  let before;
  let read;
  let second;
  let remoteBefore;
  let failure;
  try {
    await Promise.race([reached, new Promise((_, reject) => setTimeout(() => reject(new Error("push not reached")), 15000))]);
    remoteBefore = await remote();
    before = await tool("spec_catalog", { project, view: "specs" });
    read = await tool("spec_documents", { project, spec, action: "read", doc: "README.md" });
    second = await tool("spec_patch", { ...request, requestId: "second-agent", clientContext: "second-agent", dryRun: true });
  } finally {
    releasePush();
    failure = await pending;
  }
  const after = await tool("spec_catalog", { project, view: "specs" });
  assert.equal(remoteBefore, null);
  assert.equal(before.data?.specs?.includes(spec), false, "an unpushed scaffold is not a readable specification");
  assert.notEqual(read.ok, true, "another caller cannot read a scaffold that has not landed");
  assert.equal(second.error?.code, "INSTRUCTION_REQUIRED", "a concurrent preview still sees an absent spec");
  assert.equal(failure.rpcError, undefined, "push failure must use the MCP structured error contract");
  assert.equal(failure.ok, false);
  assert.equal(await remote(), null);
  assert.equal(after.data?.specs?.includes(spec), false);
});

test("createSpec recovers exact request after push succeeds but subsequent fetch fails", { timeout: 60000 }, async (t) => {
  const { service, tool, apply, remote, writer } = await fixture(t);
  const mount = service.mounts.for(project);
  const run = mount.git.run.bind(mount.git);
  const ensureRepo = service.mounts.ensureRepo.bind(service.mounts);
  let pushed = false;
  let injected = false;
  mount.git.run = async (args, options) => {
    const result = await run(args, options);
    if (args.includes("push") && args.includes(`HEAD:refs/heads/spec-${spec}`)) pushed = true;
    return result;
  };
  service.mounts.ensureRepo = async (...args) => {
    if (pushed && !injected) {
      injected = true;
      throw new Error("injected fetch failure after successful push");
    }
    return ensureRepo(...args);
  };

  const first = await tool("spec_patch", apply);
  const landed = await remote();
  assert.equal(pushed, true);
  assert.equal(injected, true);
  assert.ok(landed, "the remote branch was created before the injected fault");
  const retry = await tool("spec_patch", apply);
  assert.equal(first.rpcError, undefined, "post-push failure must use the MCP structured error contract");
  assert.equal(retry.data?.outcome, "APPLIED", "the identical request must confirm the already landed commit");
  assert.equal(await remote(), landed, "recovery must not create a second commit");
  const differentPayload = await tool("spec_patch", { ...apply, reason: "A different request" });
  assert.equal(differentPayload.error?.code ?? differentPayload.data?.error?.code, "CONFLICT");
  const differentPrincipal = await tool("spec_patch", apply, writer);
  assert.equal(differentPrincipal.error?.code ?? differentPrincipal.data?.error?.code, "CONFLICT");
  assert.equal(await remote(), landed);
});
