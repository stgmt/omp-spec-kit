import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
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

async function setup({ projectAccess, secondProject = false } = {}) {
  const base = await mkdtemp(path.join(tmpdir(), "omp-registry-access-e2e-"));
  const bare = path.join(base, "specs.git");
  await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
  await seedSpecBranch(bare, { project: PROJECT, spec: "spec-kernel", files: await serviceKernelFixture() });
  const projects = [{ id: PROJECT }];
  const bindings = [{ project: PROJECT, repoUrl: bare }];
  if (secondProject) {
    const beta = path.join(base, "beta.git");
    await execFileAsync("git", ["init", "--bare", "--initial-branch=main", beta]);
    await seedSpecBranch(beta, { project: "stgmt/beta", spec: "spec-beta", files: await serviceKernelFixture() });
    projects.push({ id: "stgmt/beta" });
    bindings.push({ project: "stgmt/beta", repoUrl: beta });
  }
  const configPath = path.join(base, "projects.json");
  await writeFile(configPath, JSON.stringify({
    projects,
    bindings,
    auth: { mode: "registry", ...(projectAccess === undefined ? {} : { projectAccess }) },
  }, null, 2));
  const storePath = path.join(base, "registry.db");
  const service = await startService({
    configPath,
    storePath,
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
  const origin = `http://127.0.0.1:${service.server.address().port}`;
  return { url: `${origin}/mcp`, base: origin, storePath, service };
}

function adminHeaders(token = BOOTSTRAP) {
  return { "content-type": "application/json", authorization: `Bearer ${token}` };
}

async function createPrincipal(base, body, token = BOOTSTRAP) {
  const response = await fetch(`${base}/access/principals`, { method: "POST", headers: adminHeaders(token), body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}

async function issueToken(base, login, extra = {}, token = BOOTSTRAP) {
  const response = await fetch(`${base}/access/tokens`, {
    method: "POST", headers: adminHeaders(token), body: JSON.stringify({ login, ...extra }),
  });
  return { status: response.status, body: await response.json() };
}

describe("registry-issued access over HTTP", () => {
  it("auth.projectAccess all lets a limited writer use beta without rewriting its grants but keeps token and admin boundaries", async () => {
    const { url, base } = await setup({ projectAccess: "all", secondProject: true });
    const created = await createPrincipal(base, { login: "scoped-writer", role: "writer", projects: [PROJECT] });
    assert.equal(created.status, 201);
    assert.deepEqual(created.body.projects, [PROJECT]);
    const issued = await issueToken(base, "scoped-writer");
    assert.equal(issued.status, 201);
    assert.deepEqual(issued.body.projects, [PROJECT], "stored grant remains narrow");

    const catalog = await callTool(url, issued.body.token, "spec_catalog", { project: "stgmt/beta", view: "specs" });
    assert.equal(catalog.isError, false, JSON.stringify(catalog.structuredContent?.error ?? {}));
    assert.deepEqual(catalog.structuredContent.data.specs, ["spec-beta"]);
    const preflight = await callTool(url, issued.body.token, "mcp_preflight", { project: "stgmt/beta" });
    assert.equal(preflight.structuredContent.ok, true, JSON.stringify(preflight.structuredContent.error ?? {}));
    assert.equal(preflight.structuredContent.data.setup.required, false);
    assert.equal(preflight.structuredContent.data.mutationReady, true);

    const adminAttempt = await createPrincipal(base, { login: "other", role: "reader", projects: [PROJECT] }, issued.body.token);
    assert.equal(adminAttempt.status, 403, "writer still cannot administer grants");
    const revoked = await fetch(`${base}/access/tokens/${issued.body.id}`, { method: "DELETE", headers: adminHeaders() });
    assert.equal(revoked.status, 200);
    const after = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, issued.body.token);
    assert.equal(after.status, 401, "revocation still applies in all-projects mode");
    assert.equal((await rpc(url, { jsonrpc: "2.0", id: 2, method: "tools/list" })).status, 401);
  });

  it("omitting projectAccess keeps per-project grants enforced", async () => {
    const { url, base } = await setup({ secondProject: true });
    const created = await createPrincipal(base, { login: "scoped-writer", role: "writer", projects: [PROJECT] });
    assert.equal(created.status, 201);
    const issued = await issueToken(base, "scoped-writer");
    const refused = await callTool(url, issued.body.token, "spec_catalog", { project: "stgmt/beta", view: "specs" });
    assert.equal(refused.isError, true);
    assert.equal(refused.structuredContent.error.code, "PROJECT_NOT_ALLOWED");
  });

  it("serves MCP with a registry token and no YouTrack", async () => {
    const { url, base, service } = await setup();
    assert.equal("projection" in service, false, "startService must not expose a projection object");
    const listed = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, BOOTSTRAP);
    assert.equal(listed.status, 200, listed.text.slice(0, 300));
    assert.ok(listed.json.result.tools.some((tool) => tool.name === "spec_catalog"));
    const catalog = await callTool(url, BOOTSTRAP, "spec_catalog", { view: "specs", requestId: "registry-access-1" });
    assert.equal(catalog.isError, false, JSON.stringify(catalog.structuredContent?.error ?? {}));
    assert.deepEqual(catalog.structuredContent.data.specs, ["spec-kernel"]);
    const anonymous = await rpc(url, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.equal(anonymous.status, 401);
    assert.match(anonymous.json.error, /MISSING_TOKEN/u);
    assert.match(anonymous.json.nextAction, /registry owner/u);
    assert.match(anonymous.json.nextAction, /\/access\/tokens/u);
    const headers = { "content-type": "application/json", authorization: `Bearer ${BOOTSTRAP}` };
    for (const [method, route, body] of [
      ["GET", "/idp/bindings", undefined],
      ["POST", "/onboarding/token", JSON.stringify({ project: PROJECT })],
      ["POST", "/local/token", "{}"],
      ["GET", "/projection/status", undefined],
      ["POST", "/projection/sync", "{}"],
    ]) {
      const removed = await fetch(`${base}${route}`, { method, headers, ...(body === undefined ? {} : { body }) });
      if (removed.status !== 404) throw new Error(`registry mode must not expose ${route}: got ${removed.status}`);
    }
    const me = await fetch(`${base}/me`, { headers: { authorization: `Bearer ${BOOTSTRAP}` } }).then((response) => response.json());
    assert.equal(Object.hasOwn(me, "tenant"), false);
    assert.equal(Object.hasOwn(me, "idp"), false);
  });

  it("manages principals, grants, token issuance, rotation and cascade revocation", async () => {
    const { url, base } = await setup();
    for (const invalid of [
      { login: "", role: "reader", projects: [PROJECT] },
      { login: "x".repeat(257), role: "reader", projects: [PROJECT] },
      { login: "reader", role: "admin", projects: [PROJECT] },
      { login: "reader", role: "reader", projects: ["unknown/project"] },
    ]) {
      assert.equal((await createPrincipal(base, invalid)).status, 400);
    }
    const created = await createPrincipal(base, { login: "reader", role: "reader", projects: [PROJECT] });
    assert.equal(created.status, 201);
    assert.equal(created.body.role, "reader");
    const principals = await fetch(`${base}/access/principals`, { headers: adminHeaders() }).then((response) => response.json());
    assert.ok(principals.principals.some((principal) => principal.login === "reader" && principal.role === "reader"));
    assert.equal((await issueToken(base, "missing")).status, 400);
    assert.equal((await issueToken(base, "reader", { ttlMinutes: 0 })).status, 400);
    const issued = await issueToken(base, "reader");
    assert.equal(issued.status, 201);
    assert.match(issued.body.token, /^rst_/u);
    assert.equal((await rpc(url, { jsonrpc: "2.0", id: 3, method: "tools/list" }, issued.body.token)).status, 200);
    const metadata = await fetch(`${base}/access/tokens`, { headers: adminHeaders() }).then((response) => response.json());
    assert.equal(metadata.tokens.find((token) => token.id === issued.body.id).role, "reader");
    assert.deepEqual(metadata.tokens.find((token) => token.id === issued.body.id).projects, [PROJECT]);
    assert.equal(metadata.tokens.find((token) => token.id === issued.body.id).tokenHash, undefined, "token hashes are never listed");
    const rotatedResponse = await fetch(`${base}/access/tokens/${issued.body.id}/rotate`, { method: "POST", headers: adminHeaders(), body: JSON.stringify({ ttlMinutes: 10 }) });
    assert.equal(rotatedResponse.status, 201);
    const rotated = await rotatedResponse.json();
    assert.equal(rotated.rotatedFrom, issued.body.id);
    assert.equal((await rpc(url, { jsonrpc: "2.0", id: 4, method: "tools/list" }, issued.body.token)).status, 401);
    assert.equal((await rpc(url, { jsonrpc: "2.0", id: 5, method: "tools/list" }, rotated.token)).status, 200);
    const second = await issueToken(base, "reader");
    const revokedPrincipal = await fetch(`${base}/access/principals/reader`, { method: "DELETE", headers: adminHeaders() });
    assert.equal(revokedPrincipal.status, 200);
    const revoked = await revokedPrincipal.json();
    assert.equal(revoked.revoked, true);
    assert.equal(revoked.tokensRevoked, 2);
    for (const token of [rotated.token, second.body.token]) {
      assert.equal((await rpc(url, { jsonrpc: "2.0", id: 6, method: "tools/list" }, token)).status, 401);
    }
    assert.equal((await issueToken(base, "reader")).status, 400);
  });

  it("refuses admin routes to a non-owner token", async () => {
    const { base, url } = await setup();
    assert.equal((await createPrincipal(base, { login: "writer", role: "writer", projects: [PROJECT] })).status, 201);
    const issued = await issueToken(base, "writer");
    assert.equal(issued.status, 201);
    assert.equal((await createPrincipal(base, { login: "target", role: "reader", projects: [PROJECT] })).status, 201);
    const targetToken = (await issueToken(base, "target")).body.token;
    for (const [method, url, body] of [
      ["POST", "/access/principals", { login: "other", role: "reader", projects: [PROJECT] }],
      ["GET", "/access/principals", null],
      ["DELETE", "/access/principals/target", null],
      ["POST", "/access/tokens", { login: "writer" }],
      ["GET", "/access/tokens", null],
      ["DELETE", "/access/tokens/bootstrap", null],
      ["POST", `/access/tokens/${issued.body.id}/rotate`, {}],
    ]) {
      const response = await fetch(`${base}${url}`, {
        method,
        headers: adminHeaders(issued.body.token),
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert.equal(response.status, 403);
    }
    const stillAuthenticated = await rpc(url, { jsonrpc: "2.0", id: 7, method: "tools/list" }, targetToken);
    assert.equal(stillAuthenticated.status, 200, "a refused principal delete must not revoke the target");
  });

  it("attaches owner nextAction to unknown, revoked, expired and orphaned tokens", async () => {
    const { url, base, service } = await setup();
    const expectOwnerAction = (response) => {
      assert.equal(response.status, 401);
      assert.match(response.json.nextAction, /registry owner/u);
      assert.match(response.json.nextAction, /\/access\/tokens/u);
    };
    expectOwnerAction(await rpc(url, { jsonrpc: "2.0", id: 9, method: "tools/list" }, "rst_unknown_token"));
    assert.equal((await createPrincipal(base, { login: "branch-reader", role: "reader", projects: [PROJECT] })).status, 201);
    const issued = await issueToken(base, "branch-reader");
    await fetch(`${base}/access/tokens/${issued.body.id}`, { method: "DELETE", headers: adminHeaders() });
    expectOwnerAction(await rpc(url, { jsonrpc: "2.0", id: 10, method: "tools/list" }, issued.body.token));
    const seed = (id, login, token, fields = {}) => service.store.putAccessToken({
      id, login, role: "reader", projects: [PROJECT],
      tokenHash: createHash("sha256").update(token).digest("hex"),
      issuedAt: new Date().toISOString(), expiresAt: null, revokedAt: null, createdBy: "test",
      ...fields,
    });
    const expired = "rst_expired_token";
    seed("expired-token", "branch-reader", expired, {
      issuedAt: new Date(Date.now() - 120_000).toISOString(),
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    expectOwnerAction(await rpc(url, { jsonrpc: "2.0", id: 11, method: "tools/list" }, expired));
    const orphan = "rst_orphan_token";
    seed("orphan-token", "missing-principal", orphan);
    expectOwnerAction(await rpc(url, { jsonrpc: "2.0", id: 12, method: "tools/list" }, orphan));
  });

  it("attaches grant nextAction to unrecognized roles and empty project scopes", async () => {
    const { url, service } = await setup();
    const seed = (login, role, projects, token) => {
      const now = new Date().toISOString();
      service.store.putAccessPrincipal({ login, role, projects, createdAt: now, updatedAt: now, revokedAt: null });
      service.store.putAccessToken({
        id: `token-${login}`, login, role, projects,
        tokenHash: createHash("sha256").update(token).digest("hex"),
        issuedAt: now, expiresAt: null, revokedAt: null, createdBy: "test",
      });
    };
    seed("bad-role", "admin", [PROJECT], "rst_bad_role");
    seed("no-projects", "reader", [], "rst_no_projects");
    for (const token of ["rst_bad_role", "rst_no_projects"]) {
      const response = await rpc(url, { jsonrpc: "2.0", id: 13, method: "tools/list" }, token);
      assert.equal(response.status, 403);
      assert.equal(response.json.error, "FORBIDDEN");
      assert.match(response.json.nextAction, /role and project scopes/u);
      assert.match(response.json.nextAction, /\/access\/principals/u);
    }
  });

  it("allows grants for a self-registered project", async () => {
    const { base, url, service } = await setup();
    service.store.putRegistration({
      project: "stgmt/registered",
      repoUrl: "https://example.invalid/stgmt/registered.git",
      branch: "main",
      status: "active",
      registeredBy: "operator",
    });
    const principal = await createPrincipal(base, { login: "registered-reader", role: "reader", projects: ["stgmt/registered"] });
    assert.equal(principal.status, 201);
    const issued = await issueToken(base, "registered-reader");
    assert.equal(issued.status, 201);
    assert.equal((await rpc(url, { jsonrpc: "2.0", id: 8, method: "tools/list" }, issued.body.token)).status, 200);
  });

  it("audits owner-only token administration without recording token values", async () => {
    const { base, storePath } = await setup();
    assert.equal((await createPrincipal(base, { login: "audit-user", role: "writer", projects: [PROJECT] })).status, 201);
    const issued = await issueToken(base, "audit-user");
    const rotatedResponse = await fetch(`${base}/access/tokens/${issued.body.id}/rotate`, { method: "POST", headers: adminHeaders(), body: "{}" });
    const rotated = await rotatedResponse.json();
    await fetch(`${base}/access/tokens/${rotated.id}`, { method: "DELETE", headers: adminHeaders() });
    await createPrincipal(base, { login: "audit-user", role: "writer", projects: [PROJECT] });
    const second = await issueToken(base, "audit-user");
    await fetch(`${base}/access/principals/audit-user`, { method: "DELETE", headers: adminHeaders() });
    const db = new DatabaseSync(storePath);
    try {
      const rows = db.prepare("SELECT login, role, op, project, result FROM access_log WHERE op LIKE 'access-%' ORDER BY id").all();
      const ops = new Set(rows.map((row) => row.op));
      for (const op of ["access-principal-upsert", "access-token-issue", "access-token-rotate", "access-token-revoke", "access-principal-revoke"]) {
        assert.ok(ops.has(op), `missing audit op ${op}`);
      }
      assert.ok(rows.every((row) => row.login === "operator" && row.role === "owner"));
      const serialized = JSON.stringify(rows);
      for (const token of [issued.body.token, rotated.token, second.body.token]) {
        assert.equal(serialized.includes(token), false, "audit rows must not contain clear token values");
      }
      assert.ok(rows.some((row) => row.op === "access-principal-revoke" && /tokens=\d+/u.test(row.result)));
    } finally {
      db.close();
    }
  });
});
