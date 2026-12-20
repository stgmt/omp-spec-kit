import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, it } from "node:test";
import { createStore, JsonlStore } from "../../../src/service/ledger.js";
import { createRegistryAccess, AccessConfigError } from "../../../src/service/access.js";
import { AuthError, parseAuthConfig } from "../../../src/service/auth.js";
import { createServiceApp } from "../../../src/service/http.js";

const PROJECTS = ["stgmt/omp-spec-kit", "acme/demo"];
const TOKEN = "bootstrap-token-1234567890";
const request = (token) => ({ headers: token ? { authorization: `Bearer ${token}` } : {} });
const cleanups = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()();
});

async function freshStore(prefix = "omp-registry-access-") {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  const store = await createStore({ file: path.join(dir, "registry.db") });
  cleanups.push(async () => { store.close?.(); await rm(dir, { recursive: true, force: true }); });
  return store;
}

function bootstrapEnv(env = {}) {
  return {
    SPEC_REGISTRY_BOOTSTRAP_TOKEN: TOKEN,
    SPEC_REGISTRY_BOOTSTRAP_LOGIN: "operator",
    SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "stgmt/omp-spec-kit",
    ...env,
  };
}

async function fixture({ env = {}, store: provided = null } = {}) {
  const store = provided ?? await freshStore();
  const access = createRegistryAccess({ store, projects: PROJECTS, env: bootstrapEnv(env) });
  return { store, access };
}

describe("registry-issued access", () => {
  it("parses a registry auth mode without YouTrack fields", () => {
    assert.deepEqual(parseAuthConfig({ mode: "registry" }), { mode: "registry" });
    assert.deepEqual(parseAuthConfig({ mode: "registry", projectAccess: "grants" }), { mode: "registry" });
    assert.deepEqual(parseAuthConfig({ mode: "registry", projectAccess: "all" }), { mode: "registry", projectAccess: "all" });
    assert.throws(() => parseAuthConfig({ mode: "registry", projectAccess: "none" }), /auth\.projectAccess must be "grants" or "all"/u);
    assert.throws(() => parseAuthConfig({ mode: "registry", youtrack: {} }), /does not accept YouTrack fields/u);
    assert.throws(() => parseAuthConfig({ mode: "registry", appBridge: { token: "x" } }), /does not accept YouTrack fields/u);
    assert.throws(() => parseAuthConfig({ mode: "registry", roleGroups: { reader: ["r"] } }), /does not accept YouTrack fields/u);
    assert.throws(() => parseAuthConfig({}), /auth.mode must be "registry"/u);
    assert.throws(() => parseAuthConfig({ mode: "none" }), /auth.mode must be/u);
  });

  it("projectAccess all gives every valid principal every known project without weakening token or admin checks", async () => {
    const known = ["stgmt/omp-spec-kit", "acme/demo"];
    const store = await freshStore();
    const access = createRegistryAccess({
      store, projects: () => known, projectAccess: "all",
      env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: TOKEN },
    });
    access.createPrincipal({ login: "alice", role: "writer", projects: ["acme/demo"] });
    const issued = access.issueToken({ login: "alice" });
    assert.deepEqual(access.authenticate(request(issued.token)).scopes, ["stgmt/omp-spec-kit", "acme/demo"]);
    assert.equal(access.authenticate(request(issued.token)).role, "writer");
    known.push("acme/new");
    assert.deepEqual(access.authenticate(request(issued.token)).scopes, ["stgmt/omp-spec-kit", "acme/demo", "acme/new"]);
    assert.equal(access.listPrincipals().find((row) => row.login === "alice").projects.includes("acme/new"), false,
      "the principal's stored grants are not rewritten by the deployment mode");
    access.revokeToken(issued.id);
    assert.throws(() => access.authenticate(request(issued.token)), (error) => error instanceof AuthError && error.status === 401);
    const grantsOnly = await fixture();
    grantsOnly.access.createPrincipal({ login: "alice", role: "writer", projects: ["acme/demo"] });
    const restricted = grantsOnly.access.issueToken({ login: "alice" });
    assert.deepEqual(grantsOnly.access.authenticate(request(restricted.token)).scopes, ["acme/demo"]);
    const store2 = await freshStore();
    assert.throws(() => createRegistryAccess({ store: store2, projects: known, projectAccess: "none", env: {} }), AccessConfigError);
  });

  it("authenticates the bootstrap principal locally and reports its scope", async () => {
    const { access } = await fixture();
    const ctx = access.authenticate(request(TOKEN));
    assert.equal(ctx.identity.login, "operator");
    assert.equal(ctx.role, "owner");
    assert.deepEqual(ctx.scopes, ["stgmt/omp-spec-kit"]);
    assert.equal(ctx.defaultScope, "stgmt/omp-spec-kit");
    const narrow = await fixture({ env: { SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "acme/demo,stgmt/omp-spec-kit" } });
    assert.deepEqual(narrow.access.authenticate(request(TOKEN)).scopes, ["acme/demo", "stgmt/omp-spec-kit"]);
    const defaults = createRegistryAccess({ store: await freshStore(), projects: PROJECTS, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: TOKEN } });
    const defaultCtx = defaults.authenticate(request(TOKEN));
    assert.equal(defaultCtx.identity.login, "owner");
    assert.equal(defaultCtx.role, "owner");
    assert.deepEqual(defaultCtx.scopes, PROJECTS);
  });

  it("refuses missing, unknown, expired and revoked tokens", async () => {
    const { access, store } = await fixture();
    for (const token of [null, "not-a-token"]) {
      assert.throws(() => access.authenticate(request(token)), (error) => error instanceof AuthError && error.status === 401);
    }
    access.createPrincipal({ login: "alice", role: "writer", projects: ["acme/demo"] });
    const issued = access.issueToken({ login: "alice" });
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

  it("binds tokens to principals so grant changes apply and revoking a principal revokes its tokens", async () => {
    const { access, store } = await fixture();
    const principal = access.createPrincipal({ login: "alice", role: "reader", projects: ["acme/demo"] });
    assert.deepEqual(principal.projects, ["acme/demo"]);
    const first = access.issueToken({ login: "alice" });
    const second = access.issueToken({ login: "alice", ttlMinutes: 5 });
    assert.equal(access.authenticate(request(first.token)).role, "reader");
    access.createPrincipal({ login: "alice", role: "writer", projects: ["stgmt/omp-spec-kit"] });
    const updated = access.authenticate(request(first.token));
    assert.equal(updated.role, "writer");
    assert.deepEqual(updated.scopes, ["stgmt/omp-spec-kit"]);
    assert.equal(access.listTokens().find((token) => token.id === first.id).role, "writer");
    const revoked = access.revokePrincipal("alice");
    assert.equal(revoked.revoked, true);
    assert.equal(revoked.tokensRevoked, 2);
    for (const token of [first.token, second.token]) {
      assert.throws(() => access.authenticate(request(token)), (error) => error instanceof AuthError && error.status === 401);
    }
    assert.equal(store.getAccessPrincipal("alice").revokedAt !== null, true);
    assert.throws(() => access.issueToken({ login: "alice" }), (error) => error instanceof AuthError && error.status === 400);
  });

  it("validates principal grants, logins, TTL boundaries and token issuance", async () => {
    const { access } = await fixture();
    assert.throws(() => access.issueToken({ login: "missing" }), (error) => error instanceof AuthError && error.status === 400);
    assert.throws(() => access.createPrincipal({ login: "", role: "reader", projects: ["acme/demo"] }), (error) => error instanceof AuthError && error.status === 400);
    assert.throws(() => access.createPrincipal({ login: "x".repeat(257), role: "reader", projects: ["acme/demo"] }), (error) => error instanceof AuthError && error.status === 400);
    assert.throws(() => access.createPrincipal({ login: "x", role: "admin", projects: ["acme/demo"] }), (error) => error instanceof AuthError && error.status === 400);
    assert.throws(() => access.createPrincipal({ login: "x", role: "writer", projects: ["unknown/project"] }), (error) => error instanceof AuthError && error.status === 400);
    assert.throws(() => access.createPrincipal({ login: "x", role: "writer", projects: [] }), (error) => error instanceof AuthError && error.status === 400);
    access.createPrincipal({ login: "x".repeat(256), role: "reader", projects: ["acme/demo"] });
    for (const ttlMinutes of [0, -1, 1.5, 525601, "5", true]) {
      assert.throws(() => access.issueToken({ login: "x".repeat(256), ttlMinutes }), (error) => error instanceof AuthError && error.status === 400);
    }
    const max = access.issueToken({ login: "x".repeat(256), ttlMinutes: 525600 });
    assert.equal(max.login.length, 256);
    assert.equal(max.expiresAt !== null, true);
    const oneMinute = access.issueToken({ login: "x".repeat(256), ttlMinutes: 1 });
    assert.equal(access.authenticate(request(oneMinute.token)).role, "reader");
  });

  it("rotates a token by issuing a replacement and revoking the previous one", async () => {
    const { access } = await fixture();
    access.createPrincipal({ login: "bob", role: "writer", projects: ["acme/demo"] });
    const original = access.issueToken({ login: "bob" });
    const rotated = access.rotateToken(original.id, { ttlMinutes: 10 });
    assert.equal(rotated.rotatedFrom, original.id);
    assert.equal(rotated.login, "bob");
    assert.equal(access.authenticate(request(rotated.token)).role, "writer");
    assert.throws(() => access.authenticate(request(original.token)), (error) => error instanceof AuthError && error.status === 401);
    assert.throws(() => access.rotateToken("missing"), (error) => error instanceof AuthError && error.status === 400);
  });

  it("keeps normal tokens when the bootstrap environment is absent and revokes the bootstrap token", async () => {
    const { access, store } = await fixture();
    const issued = access.issueToken({ login: "operator" });
    const second = createRegistryAccess({ store, projects: PROJECTS, env: {} });
    assert.equal(second.authenticate(request(issued.token)).role, "owner");
    assert.throws(() => second.authenticate(request(TOKEN)), (error) => error instanceof AuthError && error.status === 401);
    const bootstrapHash = createHash("sha256").update(TOKEN).digest("hex");
    assert.equal(store.getAccessTokenByHash(bootstrapHash).revokedAt !== null, true);
  });

  it("does not revive a revoked bootstrap token and rotates only with a new token value", async () => {
    const { access, store } = await fixture();
    access.revokeToken("bootstrap");
    assert.throws(() => createRegistryAccess({ store, projects: PROJECTS, env: bootstrapEnv() }), /no usable token/u);
    const rotatedToken = "rotated-bootstrap-token-123456";
    const rotated = createRegistryAccess({ store, projects: PROJECTS, env: bootstrapEnv({ SPEC_REGISTRY_BOOTSTRAP_TOKEN: rotatedToken }) });
    assert.equal(rotated.authenticate(request(rotatedToken)).role, "owner");
    assert.throws(() => rotated.authenticate(request(TOKEN)), (error) => error instanceof AuthError && error.status === 401);
  });

  it("fails closed on corrupt principal rows, missing principals and a revoked or expired bootstrap principal", async () => {
    const { access, store } = await fixture();
    const timestamp = new Date().toISOString();
    const seedToken = (id, login, role, projects) => {
      store.putAccessToken({
        id, login, role, projects, tokenHash: createHash("sha256").update(id).digest("hex"),
        issuedAt: timestamp, expiresAt: null, revokedAt: null,
      });
    };
    store.putAccessPrincipal({ login: "bad-role", role: "admin", projects: ["acme/demo"], createdAt: timestamp, updatedAt: timestamp, revokedAt: null });
    seedToken("bad-role-token", "bad-role", "admin", ["acme/demo"]);
    assert.throws(() => access.authenticate(request("bad-role-token")), (error) => error instanceof AuthError && error.status === 403);
    store.putAccessPrincipal({ login: "bad-projects", role: "reader", projects: [], createdAt: timestamp, updatedAt: timestamp, revokedAt: null });
    seedToken("bad-projects-token", "bad-projects", "reader", []);
    assert.throws(() => access.authenticate(request("bad-projects-token")), (error) => error instanceof AuthError && error.status === 403);
    seedToken("missing-principal-token", "ghost", "reader", ["acme/demo"]);
    assert.throws(() => access.authenticate(request("missing-principal-token")), (error) => error instanceof AuthError && error.status === 401);

    access.revokePrincipal("operator");
    assert.throws(() => createRegistryAccess({ store, projects: PROJECTS, env: bootstrapEnv() }), /no usable token/u);

    const expired = await fixture();
    const record = expired.store.getAccessTokenByHash(createHash("sha256").update(TOKEN).digest("hex"));
    expired.store.putAccessToken({ ...record, expiresAt: new Date(Date.now() - 1_000).toISOString() });
    assert.throws(() => createRegistryAccess({ store: expired.store, projects: PROJECTS, env: bootstrapEnv() }), /no usable token/u);
  });

  it("migrates a pre-principal SQLite store and keeps the old access_log insert path working", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "omp-registry-legacy-"));
    const file = path.join(dir, "registry.db");
    const old = new DatabaseSync(file);
    try {
      old.exec(`
        CREATE TABLE access_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, login TEXT, role TEXT, tenant TEXT, project TEXT, op TEXT, spec TEXT, request_id TEXT, result TEXT);
        CREATE TABLE access_tokens (id TEXT PRIMARY KEY, login TEXT NOT NULL, role TEXT NOT NULL, projects TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, issued_at TEXT NOT NULL, expires_at TEXT, revoked_at TEXT, created_by TEXT);
      `);
      const hash = (value) => createHash("sha256").update(value).digest("hex");
      const insert = old.prepare("INSERT INTO access_tokens (id, login, role, projects, token_hash, issued_at, expires_at, revoked_at, created_by) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL)");
      insert.run("old", "legacy", "reader", JSON.stringify(["acme/demo"]), hash("legacy-old-token"), "2025-01-01T00:00:00.000Z");
      insert.run("new", "legacy", "writer", JSON.stringify(["acme/demo", "stgmt/omp-spec-kit"]), hash("legacy-new-token"), "2026-01-01T00:00:00.000Z");
      old.prepare("INSERT INTO access_log (ts, login, role, tenant, project, op, result) VALUES (?, ?, ?, ?, ?, ?, ?)").run("2025-01-01T00:00:00.000Z", "legacy", "reader", "alpha", "acme/demo", "legacy-read", "ok");
    } finally {
      old.close();
    }
    const store = await createStore({ file });
    cleanups.push(async () => { store.close?.(); await rm(dir, { recursive: true, force: true }); });
    const principal = store.getAccessPrincipal("legacy");
    assert.equal(principal.role, "writer");
    assert.deepEqual(principal.projects, ["acme/demo", "stgmt/omp-spec-kit"]);
    assert.equal(principal.revokedAt, null);
    const access = createRegistryAccess({ store, projects: PROJECTS, env: bootstrapEnv() });
    assert.equal(access.authenticate(request("legacy-new-token")).role, "writer");
    assert.equal(access.authenticate(request("legacy-old-token")).role, "writer");
    assert.deepEqual(access.authenticate(request("legacy-new-token")).scopes, ["acme/demo", "stgmt/omp-spec-kit"]);
    store.logAccess({ login: "legacy", role: "writer", project: "acme/demo", op: "legacy-write", result: "ok:legacy" });
    assert.equal(store.listAccess({ resultPrefix: "ok:" }).some((entry) => entry.op === "legacy-write"), true);
  });

  it("creates the fresh principal-only schema without tenant or IdP tables", async () => {
    const store = await freshStore();
    const columns = store.db.prepare("PRAGMA table_info(access_log)").all().map((row) => row.name);
    assert.equal(columns.includes("tenant"), false);
    const principalColumns = store.db.prepare("PRAGMA table_info(access_principals)").all().map((row) => row.name);
    assert.deepEqual(principalColumns, ["login", "role", "projects", "created_at", "updated_at", "revoked_at"]);
    assert.deepEqual(store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('idp_bindings', 'idp_credentials')").all(), []);
  });

  it("allows grants for projects that become configured after startup", async () => {
    const store = await freshStore();
    const projects = ["acme/demo"];
    const access = createRegistryAccess({ store, projects: () => projects, env: bootstrapEnv({ SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "acme/demo" }) });
    assert.throws(() => access.createPrincipal({ login: "dynamic", role: "reader", projects: ["acme/new"] }), (error) => error instanceof AuthError && error.status === 400);
    projects.push("acme/new");
    const principal = access.createPrincipal({ login: "dynamic", role: "reader", projects: ["acme/new"] });
    assert.deepEqual(principal.projects, ["acme/new"]);
    const issued = access.issueToken({ login: "dynamic" });
    assert.deepEqual(access.authenticate(request(issued.token)).scopes, ["acme/new"]);
  });

  it("refuses to start without a usable token and rejects the JSONL fallback for auth", async () => {
    const store = await freshStore("omp-registry-access-empty-");
    assert.throws(() => createRegistryAccess({ store, projects: PROJECTS, env: {} }), /no usable token/u);
    store.putAccessPrincipal({ login: "owner", role: "owner", projects: ["acme/demo"], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), revokedAt: null });
    store.putAccessToken({
      id: "expired-only", login: "owner", role: "owner", projects: ["acme/demo"], tokenHash: "a".repeat(64),
      issuedAt: new Date(Date.now() - 5_000).toISOString(), expiresAt: new Date(Date.now() - 1_000).toISOString(), revokedAt: null,
    });
    assert.throws(() => createRegistryAccess({ store, projects: PROJECTS, env: {} }), /no usable token/u);
    store.putAccessToken({
      id: "revoked-only", login: "owner", role: "owner", projects: ["acme/demo"], tokenHash: "b".repeat(64),
      issuedAt: new Date(Date.now() - 5_000).toISOString(), expiresAt: null, revokedAt: new Date().toISOString(),
    });
    assert.throws(() => createRegistryAccess({ store, projects: PROJECTS, env: {} }), /no usable token/u);
    const dir = await mkdtemp(path.join(tmpdir(), "omp-registry-access-jsonl-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const jsonl = await JsonlStore.open(path.join(dir, "store.json"));
    assert.throws(() => createRegistryAccess({ store: jsonl, projects: PROJECTS, env: bootstrapEnv() }), AccessConfigError);
  });

  it("validates bootstrap credentials before storing a principal", async () => {
    const store = await freshStore("omp-registry-access-bootstrap-");
    const projects = ["acme/demo"];
    assert.throws(() => createRegistryAccess({ store, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: "a".repeat(15) } }), /at least 16 characters/u);
    const minimum = createRegistryAccess({ store, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: "a".repeat(16) } });
    assert.equal(minimum.authenticate(request("a".repeat(16))).role, "owner");
    const second = await freshStore("omp-registry-access-bootstrap-");
    assert.throws(() => createRegistryAccess({ store: second, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: TOKEN, SPEC_REGISTRY_BOOTSTRAP_ROLE: "admin" } }), /must be owner/u);
    assert.throws(() => createRegistryAccess({ store: second, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: TOKEN, SPEC_REGISTRY_BOOTSTRAP_ROLE: "writer" } }), /must be owner/u);
    assert.throws(() => createRegistryAccess({ store: second, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: TOKEN, SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "unknown/project" } }), /unconfigured project/u);
  });

  it("returns 501 when access endpoints are not wired and requires owner for admin routes", async () => {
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
      for (const [method, url] of [["POST", "/access/tokens"], ["GET", "/access/tokens"], ["DELETE", "/access/tokens/t1"], ["POST", "/access/principals"], ["GET", "/access/principals"], ["DELETE", "/access/principals/alice"], ["POST", "/access/tokens/t1/rotate"]]) {
        const response = await fetch(`${base}${url}`, {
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
    const readerApp = createServiceApp({
      mounts: {},
      authenticate: async () => ({ role: "reader", scopes: ["demo/stack"], identity: { login: "t" } }),
      endpoints: { accessList: () => [], accessRevoke: (input) => ({ id: input.id, revoked: true }), accessPrincipalList: () => [] },
    });
    const readerServer = readerApp.listen(0, "127.0.0.1");
    await new Promise((resolve) => readerServer.once("listening", resolve));
    const readerBase = `http://127.0.0.1:${readerServer.address().port}`;
    try {
      for (const [method, url] of [["GET", "/access/tokens"], ["DELETE", "/access/tokens/bootstrap"], ["GET", "/access/principals"], ["DELETE", "/access/principals/alice"]]) {
        const response = await fetch(`${readerBase}${url}`, { method, headers: { authorization: "Bearer tok" } });
        assert.equal(response.status, 403);
      }
    } finally {
      await new Promise((resolve) => readerServer.close(resolve));
    }
  });
});
