import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { startService } from "../../src/service/index.js";
import { startMigrationAuthMock } from "../service/lib/migration-http-auth.mjs";
import { serviceKernelFixture } from "../service/lib/service-kernel-fixture.mjs";
import { seedSpecBranch } from "../service/lib/spec-repo.mjs";

const alpha = "stgmt/alpha";
const beta = "stgmt/beta";
const originA = "https://github.com/example/alpha.git";
const originB = "git@github.com:example/beta.git";
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore", windowsHide: true });

test("HTTP MCP selects only the authorized Git repository", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "spec-git-host-e2e-"));
  const envKeys = ["HOME", "USERPROFILE", "APPDATA", "XDG_CONFIG_HOME", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_TERMINAL_PROMPT", "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"];
  const saved = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  for (const key of envKeys) delete process.env[key];
  Object.assign(process.env, { HOME: base, USERPROFILE: base, APPDATA: base, XDG_CONFIG_HOME: base,
    GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" });
  let auth;
  let service;
  t.after(async () => {
    service?.sync?.stop();
    service?.store?.close?.();
    if (service?.server) {
      service.server.closeAllConnections?.();
      await new Promise((resolve) => service.server.close(resolve));
    }
    await auth?.close();
    for (const key of envKeys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });

  auth = await startMigrationAuthMock();
  const repos = {};
  for (const [project, spec, origin] of [[alpha, "alpha-spec", originA], [beta, "beta-spec", originB]]) {
    const bare = path.join(base, `${spec}.git`);
    git(base, "init", "--bare", "--initial-branch=main", bare);
    await seedSpecBranch(bare, { project, spec, repoUrl: origin, files: await serviceKernelFixture(spec) });
    git(base, "config", "--file", path.join(base, "service-gitconfig"), `url.${pathToFileURL(bare).href}.insteadOf`, origin);
    repos[project] = origin;
  }
  process.env.GIT_CONFIG_GLOBAL = path.join(base, "service-gitconfig");
  const config = auth.config(alpha, repos[alpha]);
  config.projects = [{ id: alpha }, { id: beta }];
  config.bindings = [alpha, beta].map((project) => ({ project, repoUrl: repos[project] }));
  config.tenants = [
    { tenant: "alpha", projects: [alpha], hubGroups: ["team"], defaultProject: alpha },
    { tenant: "beta", projects: [beta], hubGroups: ["owners"], defaultProject: beta },
  ];
  config.repoPolicy = { allowedHosts: ["github.com"] };
  const configPath = path.join(base, "service-config.json");
  await writeFile(configPath, JSON.stringify(config));
  const serviceEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("SPEC_REGISTRY_")));
  service = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0,
    host: "127.0.0.1", syncIntervalMs: 0, identity: { name: "spec-bot", email: "bot@example.invalid" }, logger: () => {},
    env: { ...serviceEnv, GIT_CONFIG_GLOBAL: path.join(base, "service-gitconfig"), SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0" } });
  const endpoint = `http://127.0.0.1:${service.server.address().port}/mcp`;
  const rpc = async (method, params) => {
    const response = await fetch(endpoint, { method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${auth.owner}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const initialized = await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "git-host-e2e", version: "1" } });
  assert.ok(initialized.result?.protocolVersion);
  const listed = await rpc("tools/list", {});
  for (const name of ["mcp_preflight", "spec_catalog", "spec_entities", "spec_graph", "spec_documents", "spec_inspect",
    "spec_tasks", "spec_markdown", "spec_patch", "spec_claim", "spec_release", "spec_registry", "spec_drift", "spec_branch", "spec_repo"]) {
    const tool = listed.result?.tools.find((entry) => entry.name === name);
    assert.equal(tool?.inputSchema?.properties?.gitRepository?.type, "string", `${name} advertises repository identity`);
  }
  const call = async (args) => (await rpc("tools/call", { name: "spec_catalog", arguments: { view: "specs", ...args } })).result.structuredContent;
  const a = await call({ gitRepository: "github.com/example/alpha" });
  const b = await call({ gitRepository: "github.com/example/beta" });
  assert.equal(a.ok, true, JSON.stringify(a.error));
  assert.deepEqual(a.data.specs, ["alpha-spec"]);
  assert.equal(b.ok, true, JSON.stringify(b.error));
  assert.deepEqual(b.data.specs, ["beta-spec"]);
  const mismatch = await call({ project: alpha, gitRepository: "github.com/example/beta" });
  assert.equal(mismatch.error.code, "GIT_REPOSITORY_NOT_FOUND");
  const missing = await call({ gitRepository: "github.com/example/missing" });
  assert.equal(missing.error.code, "GIT_REPOSITORY_NOT_FOUND");
});
