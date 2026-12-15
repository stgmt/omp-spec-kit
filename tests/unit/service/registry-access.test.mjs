import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { createStore, JsonlStore } from "../../../src/service/ledger.js";
import { createRegistryAccess } from "../../../src/service/access.js";
import { AuthError, parseAuthConfig } from "../../../src/service/auth.js";
import { createServiceApp } from "../../../src/service/http.js";

const request = (token) => ({ headers: token ? { authorization: `Bearer ${token}` } : {} });
const cleanups = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()();
});

async function fixture({ bootstrap = "bootstrap-token-1234567890", env = {} } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "omp-registry-access-"));
  const store = await createStore({ file: path.join(dir, "registry.db") });
  cleanups.push(async () => { store.close?.(); await rm(dir, { recursive: true, force: true }); });
  const access = createRegistryAccess({
    store,
    projects: ["stgmt/omp-spec-kit", "acme/demo"],
    env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: bootstrap, SPEC_REGISTRY_BOOTSTRAP_LOGIN: "operator", SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "stgmt/omp-spec-kit", ...env },
  });
  return { store, access, dir };
}

describe("registry-issued access", () => {
  it("parses a registry auth mode without YouTrack fields", () => {
    assert.deepEqual(parseAuthConfig({ mode: "registry" }), { mode: "registry" });
    assert.equal(parseAuthConfig({ youtrack: { baseUrl: "http://youtrack:8080", serviceToken: "service-token-1234567890" }, appBridge: { token: "bridge-token-1234567890" }, roleGroups: { reader: ["r"] } }).mode, "youtrack");
    assert.throws(() => parseAuthConfig({ mode: "registry", youtrack: {} }), /does not accept YouTrack fields/u);
    assert.throws(() => parseAuthConfig({ mode: "registry", appBridge: { token: "x" } }), /does not accept YouTrack fields/u);
    assert.throws(() => parseAuthConfig({ mode: "registry", roleGroups: { reader: ["r"] } }), /does not accept YouTrack fields/u);
    assert.throws(() => parseAuthConfig({}), /auth.mode is required/u);
    assert.throws(() => parseAuthConfig({ mode: "none" }), /auth.mode must be/u);
  });

  it("authenticates the bootstrap principal locally and reports its scope", async () => {
    const { access } = await fixture();
    const ctx = access.authenticate(request("bootstrap-token-1234567890"));
    assert.equal(ctx.identity.login, "operator");
    assert.equal(ctx.role, "owner");
    assert.deepEqual(ctx.scopes, ["stgmt/omp-spec-kit"]);
    assert.equal(ctx.defaultScope, "stgmt/omp-spec-kit");
    assert.equal(ctx.idp, null);
    const narrow = await fixture({ env: { SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "acme/demo,stgmt/omp-spec-kit" } });
    assert.equal(narrow.access.authenticate(request("bootstrap-token-1234567890")).scopes.join(","), "acme/demo,stgmt/omp-spec-kit");
    const defaultDir = await mkdtemp(path.join(tmpdir(), "omp-registry-access-default-"));
    const defaultStore = await createStore({ file: path.join(defaultDir, "registry.db") });
    cleanups.push(async () => { defaultStore.close?.(); await rm(defaultDir, { recursive: true, force: true }); });
    const defaults = createRegistryAccess({
      store: defaultStore,
      projects: ["stgmt/omp-spec-kit", "acme/demo"],
      env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: "bootstrap-token-1234567890" },
    });
    const defaultCtx = defaults.authenticate(request("bootstrap-token-1234567890"));
    assert.equal(defaultCtx.identity.login, "owner");
    assert.equal(defaultCtx.role, "owner");
    assert.equal(defaultCtx.scopes.join(","), "stgmt/omp-spec-kit,acme/demo");
  });

  it("refuses missing, unknown, expired and revoked tokens", async () => {
    const { access, store } = await fixture();
    for (const token of [null, "not-a-token"]) {
      assert.throws(() => access.authenticate(request(token)), (error) => error instanceof AuthError && error.status === 401);
    }
    const issued = access.issueToken({ login: "writer", role: "writer", projects: ["acme/demo"] });
    assert.equal(access.authenticate(request(issued.token)).role, "writer");
    assert.equal(access.authenticate(request(issued.token)).tokenId, issued.id);
    const tokenHash = createHash("sha256").update(issued.token).digest("hex");
    const record = store.getAccessTokenByHash(tokenHash);
    assert.equal(record.id, issued.id);
    store.putAccessToken({ ...record, expiresAt: new Date(Date.now() - 1_000).toISOString() });
    assert.throws(() => access.authenticate(request(issued.token)), (error) => error instanceof AuthError && error.status === 401);
    store.putAccessToken({ ...record, expiresAt: null });
    assert.equal(access.authenticate(request(issued.token)).role, "writer");
    access.revokeToken(issued.id);
    assert.throws(() => access.authenticate(request(issued.token)), (error) => error instanceof AuthError && error.status === 401);
  });

  it("issues owner/writer/reader tokens only for configured projects", async () => {
    const { access } = await fixture();
    const issued = access.issueToken({ login: "reader", role: "reader", projects: ["acme/demo"], ttlMinutes: 5 });
    assert.match(issued.token, /^rst_/u);
    assert.equal(access.authenticate(request(issued.token)).role, "reader");
    assert.throws(() => access.issueToken({ login: "x", role: "writer", projects: ["unknown/project"] }), (error) => error instanceof AuthError && error.status === 400);
    assert.throws(() => access.issueToken({ login: "x", role: "admin", projects: ["acme/demo"] }), (error) => error instanceof AuthError && error.status === 400);
    for (const login of ["", "x".repeat(257)]) {
      assert.throws(() => access.issueToken({ login, role: "reader", projects: ["acme/demo"] }), (error) => error instanceof AuthError && error.status === 400);
    }
    for (const ttlMinutes of [0, -1, 1.5, 525601, "5", true]) {
      assert.throws(() => access.issueToken({ login: "ttl", role: "reader", projects: ["acme/demo"], ttlMinutes }), (error) => error instanceof AuthError && error.status === 400);
    }
    const boundary = access.issueToken({ login: "x".repeat(256), role: "reader", projects: ["acme/demo"], ttlMinutes: 525600 });
    assert.equal(boundary.login.length, 256);
    assert.equal(boundary.expiresAt !== null, true);
    const oneMinute = access.issueToken({ login: "one", role: "reader", projects: ["acme/demo"], ttlMinutes: 1 });
    assert.equal(access.authenticate(request(oneMinute.token)).role, "reader");
    assert.equal(access.revokeToken(issued.id).revoked, true);
    assert.equal(access.revokeToken(issued.id).revoked, false);
  });

  it("keeps existing access tokens when the bootstrap environment is absent", async () => {
    const { access, store, dir } = await fixture();
    const issued = access.issueToken({ login: "issued", role: "owner", projects: ["stgmt/omp-spec-kit", "acme/demo"] });
    const second = createRegistryAccess({ store, projects: ["stgmt/omp-spec-kit", "acme/demo"], env: {} });
    assert.equal(second.authenticate(request(issued.token)).role, "owner");
    assert.throws(() => second.authenticate(request("bootstrap-token-1234567890")), (error) => error instanceof AuthError && error.status === 401);
    const bootstrapHash = createHash("sha256").update("bootstrap-token-1234567890").digest("hex");
    assert.equal(store.getAccessTokenByHash(bootstrapHash).revokedAt !== null, true);
  });

  it("does not revive a revoked or expired bootstrap record and accepts a rotated token", async () => {
    const { access, store } = await fixture();
    const token = "bootstrap-token-1234567890";
    const projects = ["stgmt/omp-spec-kit", "acme/demo"];
    access.revokeToken("bootstrap");
    assert.throws(() => createRegistryAccess({
      store, projects,
      env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: token, SPEC_REGISTRY_BOOTSTRAP_LOGIN: "operator", SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "stgmt/omp-spec-kit" },
    }), /no usable token/u);
    const rotatedToken = "rotated-bootstrap-token-123456";
    const rotated = createRegistryAccess({
      store, projects,
      env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: rotatedToken, SPEC_REGISTRY_BOOTSTRAP_LOGIN: "operator", SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "stgmt/omp-spec-kit" },
    });
    assert.equal(rotated.authenticate(request(rotatedToken)).role, "owner");
    assert.throws(() => rotated.authenticate(request(token)), (error) => error instanceof AuthError && error.status === 401);
    const rotatedHash = createHash("sha256").update(rotatedToken).digest("hex");
    store.putAccessToken({ ...store.getAccessTokenByHash(rotatedHash), expiresAt: new Date(Date.now() - 1_000).toISOString() });
    assert.throws(() => createRegistryAccess({
      store, projects,
      env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: rotatedToken, SPEC_REGISTRY_BOOTSTRAP_LOGIN: "operator", SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "stgmt/omp-spec-kit" },
    }), /no usable token/u);
    const thirdToken = "third-bootstrap-token-123456";
    const rotatedAgain = createRegistryAccess({
      store, projects,
      env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: thirdToken, SPEC_REGISTRY_BOOTSTRAP_LOGIN: "operator", SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "stgmt/omp-spec-kit" },
    });
    assert.equal(rotatedAgain.authenticate(request(thirdToken)).role, "owner");
  });

  it("refuses to start a token registry without any usable token", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omp-registry-access-empty-"));
    const store = await createStore({ file: path.join(dir, "registry.db") });
    cleanups.push(async () => { store.close?.(); await rm(dir, { recursive: true, force: true }); });
    assert.throws(() => createRegistryAccess({ store, projects: ["acme/demo"], env: {} }), /no usable token/u);
    store.putAccessToken({
      id: "expired-only", login: "owner", role: "owner", projects: ["acme/demo"], tokenHash: "a".repeat(64),
      issuedAt: new Date(Date.now() - 5_000).toISOString(), expiresAt: new Date(Date.now() - 1_000).toISOString(), revokedAt: null,
    });
    assert.throws(() => createRegistryAccess({ store, projects: ["acme/demo"], env: {} }), /no usable token/u);
    store.putAccessToken({
      id: "revoked-only", login: "owner", role: "owner", projects: ["acme/demo"], tokenHash: "b".repeat(64),
      issuedAt: new Date(Date.now() - 5_000).toISOString(), expiresAt: null, revokedAt: new Date().toISOString(),
    });
    assert.throws(() => createRegistryAccess({ store, projects: ["acme/demo"], env: {} }), /no usable token/u);
  });

  it("validates bootstrap credentials before storing a principal", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omp-registry-access-bootstrap-"));
    const store = await createStore({ file: path.join(dir, "registry.db") });
    cleanups.push(async () => { store.close?.(); await rm(dir, { recursive: true, force: true }); });
    const projects = ["acme/demo"];
    assert.throws(() => createRegistryAccess({ store, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: "a".repeat(15) } }), /at least 16 characters/u);
    const minimum = createRegistryAccess({ store, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: "a".repeat(16) } });
    assert.equal(minimum.authenticate(request("a".repeat(16))).role, "owner");
    assert.throws(() => createRegistryAccess({ store, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: "bootstrap-token-1234567890", SPEC_REGISTRY_BOOTSTRAP_ROLE: "admin" } }), /owner, writer or reader/u);
    assert.throws(() => createRegistryAccess({ store, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: "bootstrap-token-1234567890", SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "unknown/project" } }), /unconfigured project/u);
  });

  it("normalizes legacy JSONL stores without token arrays", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omp-registry-access-jsonl-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const legacy = path.join(dir, "legacy.json");
    await writeFile(legacy, JSON.stringify({ claims: [] }));
    const missing = await JsonlStore.open(legacy);
    assert.deepEqual(missing.listAccessTokens(), []);
    const nulled = path.join(dir, "null.json");
    await writeFile(nulled, JSON.stringify({ access_tokens: null }));
    const normalized = await JsonlStore.open(nulled);
    assert.deepEqual(normalized.listAccessTokens(), []);
  });

  it("stores, lists and revokes access tokens in the JSONL driver", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omp-registry-access-jsonl-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, "store.json");
    const store = await JsonlStore.open(file);
    const hash = "a".repeat(64);
    await store.putAccessToken({ id: "t1", login: "alice", role: "reader", projects: ["acme/demo"], tokenHash: hash, issuedAt: "2026-01-01T00:00:00.000Z", expiresAt: null, revokedAt: null, createdBy: "owner" });
    await store.putAccessToken({ id: "t1", login: "alice", role: "writer", projects: ["acme/demo"], tokenHash: hash, issuedAt: "2026-01-01T00:00:00.000Z", expiresAt: null, revokedAt: null, createdBy: "owner" });
    assert.equal(store.getAccessTokenByHash(hash).role, "writer");
    assert.equal(store.getAccessTokenByHash("b".repeat(64)), null);
    assert.equal(store.listAccessTokens().length, 1);
    assert.equal(store.listAccessTokens()[0].tokenHash, undefined);
    const reopened = await JsonlStore.open(file);
    assert.equal(reopened.getAccessTokenByHash(hash)?.role, "writer");
    assert.equal(reopened.listAccessTokens().length, 1);
    assert.equal(reopened.listAccessTokens()[0].tokenHash, undefined);
    assert.equal(await store.revokeAccessToken("t1"), true);
    assert.equal(await store.revokeAccessToken("t1"), false);
    assert.equal(await store.revokeAccessToken("missing"), false);
    const reopenedRevoked = await JsonlStore.open(file);
    assert.equal(Boolean(reopenedRevoked.getAccessTokenByHash(hash)?.revokedAt), true);
    void store.logAccess({ login: "alice", result: "ok" });
    await store.putAccessToken({ id: "t2", login: "bob", role: "reader", projects: ["acme/demo"], tokenHash: "c".repeat(64), issuedAt: "2026-01-01T00:00:00.000Z", expiresAt: null, revokedAt: null, createdBy: "owner" });
    const reopenedAfterLog = await JsonlStore.open(file);
    assert.equal(reopenedAfterLog.getAccessTokenByHash("c".repeat(64))?.id, "t2");
    assert.equal(reopenedAfterLog.listAccessTokens().length, 2);
  });

  it("returns 501 when access endpoints are not wired", async () => {
    const app = createServiceApp({
      mounts: {},
      authenticate: async (req) => {
        if (!req.headers.authorization) throw Object.assign(new Error("MISSING_TOKEN"), { status: 401 });
        return { role: req.headers["x-role"] ?? "owner", scopes: ["demo/stack"], identity: { login: "t" } };
      },
      endpoints: {},
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      for (const [method, path] of [["POST", "/access/tokens"], ["GET", "/access/tokens"], ["DELETE", "/access/tokens/t1"]]) {
        const response = await fetch(`${base}${path}`, {
          method,
          headers: { authorization: "Bearer tok", "content-type": "application/json" },
          ...(method === "POST" ? { body: "{}" } : {}),
        });
        assert.equal(response.status, 501);
        assert.equal((await response.json()).error, "ACCESS_NOT_CONFIGURED");
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("refuses stored tokens with unknown role or empty scope", async () => {
    const { access, store } = await fixture();
    for (const [id, role, projects, token] of [
      ["bad-role", "admin", ["acme/demo"], "token-bad-role"],
      ["empty-scope", "reader", [], "token-empty-scope"],
    ]) {
      store.putAccessToken({
        id, login: "x", role, projects, tokenHash: createHash("sha256").update(token).digest("hex"),
        issuedAt: new Date().toISOString(), expiresAt: null, revokedAt: null,
      });
      assert.throws(() => access.authenticate(request(token)), (error) => error instanceof AuthError && error.status === 403);
    }
  });

  it("requires the owner role for access admin routes", async () => {
    const lists = [];
    const revocations = [];
    const app = createServiceApp({
      mounts: {},
      authenticate: async () => ({ role: "reader", scopes: ["demo/stack"], identity: { login: "t" } }),
      endpoints: {
        accessList: () => { lists.push(1); return []; },
        accessRevoke: (input) => { revocations.push(input.id); return { id: input.id, revoked: true }; },
      },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const listed = await fetch(`${base}/access/tokens`, { headers: { authorization: "Bearer tok" } });
      assert.equal(listed.status, 403);
      const revoked = await fetch(`${base}/access/tokens/bootstrap`, { method: "DELETE", headers: { authorization: "Bearer tok" } });
      assert.equal(revoked.status, 403);
      assert.equal(lists.length, 0);
      assert.equal(revocations.length, 0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
