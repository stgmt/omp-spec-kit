import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { after, describe, it } from "node:test";
import { startService } from "../../src/service/index.js";
import { initBare, seedSpecBranch } from "./lib/spec-repo.mjs";
import { serviceKernelFixture } from "./lib/service-kernel-fixture.mjs";

const execFileAsync = promisify(execFile);
const BOOTSTRAP = "bootstrap-token-registry-mode-123456";
const PROJECT = "stgmt/alpha";
const IDENTITY = { name: "spec-bot", email: "bot@example.invalid" };
const cleanups = [];

after(async () => {
  while (cleanups.length) await cleanups.pop()();
});

async function rpc(url, body, token) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: response.status, json, text };
}

async function callTool(url, token, name, args) {
  const response = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, token);
  assert.equal(response.status, 200, response.text.slice(0, 500));
  return response.json.result;
}

async function setup() {
  const base = await mkdtemp(path.join(tmpdir(), "omp-registry-access-e2e-"));
  const bare = path.join(base, "specs.git");
  await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
  await seedSpecBranch(bare, { project: PROJECT, spec: "spec-kernel", files: await serviceKernelFixture() });
  const configPath = path.join(base, "projects.json");
  await writeFile(configPath, JSON.stringify({
    projects: [{ id: PROJECT }],
    bindings: [{ project: PROJECT, repoUrl: bare }],
    auth: { mode: "registry" },
  }, null, 2));
  const service = await startService({
    configPath,
    storePath: path.join(base, "registry.db"),
    cloneDir: path.join(base, "clone"),
    port: 0,
    identity: IDENTITY,
    logger: () => {},
    env: {
      SPEC_REGISTRY_PROJECTION: "1",
      SPEC_REGISTRY_LOCAL_BOOTSTRAP_LOGIN: "operator",
      SPEC_REGISTRY_BOOTSTRAP_TOKEN: BOOTSTRAP,
      SPEC_REGISTRY_BOOTSTRAP_LOGIN: "operator",
      SPEC_REGISTRY_BOOTSTRAP_PROJECTS: PROJECT,
    },
  });
  cleanups.push(async () => {
    service.sync?.stop();
    service.store?.close?.();
    await new Promise((resolve) => {
      service.server.close(resolve);
      service.server.closeAllConnections?.();
    });
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  });
  return { url: `http://127.0.0.1:${service.server.address().port}/mcp`, base: `http://127.0.0.1:${service.server.address().port}` };
}

describe("registry-issued access over HTTP", () => {
  it("serves MCP with a registry token and no YouTrack", async () => {
    const { url, base } = await setup();
    const listed = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, BOOTSTRAP);
    assert.equal(listed.status, 200, listed.text.slice(0, 300));
    assert.ok(listed.json.result.tools.some((tool) => tool.name === "spec_catalog"));
    const catalog = await callTool(url, BOOTSTRAP, "spec_catalog", { view: "specs", requestId: "registry-access-1" });
    assert.equal(catalog.isError, false, JSON.stringify(catalog.structuredContent?.error ?? {}));
    assert.deepEqual(catalog.structuredContent.data.specs, ["spec-kernel"]);
    const anonymous = await rpc(url, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.equal(anonymous.status, 401);
    assert.match(anonymous.json.error, /MISSING_TOKEN/u);
    const headers = { "content-type": "application/json", authorization: `Bearer ${BOOTSTRAP}` };
    const idp = await fetch(`${base}/idp/bindings`, { headers });
    if (idp.status !== 501 || (await idp.json()).error !== "IDP_NOT_CONFIGURED") throw new Error("registry mode must refuse /idp with 501");
    const probe = await fetch(`${base}/idp/probe`, { method: "POST", headers, body: "{}" });
    if (probe.status !== 501) throw new Error("registry mode must refuse /idp/probe with 501");
    const onboarding = await fetch(`${base}/onboarding/token`, { method: "POST", headers, body: JSON.stringify({ project: PROJECT }) });
    if (onboarding.status !== 501) throw new Error("registry mode must refuse /onboarding/token with 501");
    const local = await fetch(`${base}/local/token`, { method: "POST", headers, body: JSON.stringify({ login: "operator" }) });
    if (local.status !== 501) throw new Error("registry mode must refuse /local/token with 501");
  });

  it("issues and revokes a token through the owner-only admin route", async () => {
    const { url, base } = await setup();
    for (const invalid of [
      { login: "", role: "reader", projects: [PROJECT] },
      { login: "x".repeat(257), role: "reader", projects: [PROJECT] },
      { login: "ok", role: "reader", projects: [PROJECT], ttlMinutes: 0 },
    ]) {
      const response = await fetch(`${base}/access/tokens`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${BOOTSTRAP}` },
        body: JSON.stringify(invalid),
      });
      assert.equal(response.status, 400);
    }
    const issuedResponse = await fetch(`${base}/access/tokens`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${BOOTSTRAP}` },
      body: JSON.stringify({ login: "reader", role: "reader", projects: [PROJECT] }),
    });
    assert.equal(issuedResponse.status, 201);
    const issued = await issuedResponse.json();
    assert.match(issued.token, /^rst_/u);
    const listed = await rpc(url, { jsonrpc: "2.0", id: 3, method: "tools/list" }, issued.token);
    assert.equal(listed.status, 200, listed.text.slice(0, 300));
    const listedTokens = await fetch(`${base}/access/tokens`, { headers: { authorization: `Bearer ${BOOTSTRAP}` } });
    const metadata = await listedTokens.json();
    assert.equal(metadata.tokens.find((token) => token.id === issued.id).role, "reader");
    assert.equal(metadata.tokens.find((token) => token.id === issued.id).tokenHash, undefined, "token hashes are never listed");
    const revoked = await fetch(`${base}/access/tokens/${issued.id}`, { method: "DELETE", headers: { authorization: `Bearer ${BOOTSTRAP}` } });
    assert.equal(revoked.status, 200);
    const afterRevoke = await rpc(url, { jsonrpc: "2.0", id: 4, method: "tools/list" }, issued.token);
    assert.equal(afterRevoke.status, 401);
  });

  it("refuses admin routes to a non-owner token", async () => {
    const { base } = await setup();
    const issued = await fetch(`${base}/access/tokens`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${BOOTSTRAP}` },
      body: JSON.stringify({ login: "writer", role: "writer", projects: [PROJECT] }),
    }).then((response) => response.json());
    const denied = await fetch(`${base}/access/tokens`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${issued.token}` },
      body: JSON.stringify({ login: "other", role: "reader", projects: [PROJECT] }),
    });
    assert.equal(denied.status, 403);
  });
});
