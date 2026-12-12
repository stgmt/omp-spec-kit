import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

import { writeUserConfig } from "../../src/enforcement/user-config.js";
import { startService } from "../../src/service/index.js";
import { startMigrationAuthMock } from "../service/lib/migration-http-auth.mjs";
import { serviceKernelFixture } from "../service/lib/service-kernel-fixture.mjs";
import { seedSpecBranch } from "../service/lib/spec-repo.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const alpha = "stgmt/alpha";
const beta = "stgmt/beta";
const originA = "https://github.com/example/alpha.git";
const originB = "git@github.com:example/beta.git";
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore", windowsHide: true });

test("OMP workspace selection reaches the matching hosted registry project", async (t) => {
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
  const setBinding = (project, repoUrl, status = "active") => service.store.putBinding({ ...service.store.getBinding(project), repoUrl, status });
  const endpoint = `http://127.0.0.1:${service.server.address().port}/mcp`;
  writeUserConfig({ registryUrl: endpoint });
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
  const serviceUrl = `http://127.0.0.1:${service.server.address().port}`;
  const onboarding = await fetch(`${serviceUrl}/onboarding/token`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${auth.owner}` },
    body: JSON.stringify({ serviceUrl, project: alpha, token: auth.owner }),
  });
  const issued = await onboarding.json();
  assert.equal(onboarding.status, 200, JSON.stringify(issued));
  const snippet = JSON.parse(issued.mcpJson);
  assert.equal(snippet.mcpServers["omp-spec-kit"].headers["X-Spec-Project"], undefined);
  assert.deepEqual(snippet.projectSelection, { mode: "git-repository", explicitArgument: "project", project: alpha });

  const workspace = async (name, origin) => {
    const root = path.join(base, name);
    await mkdir(root);
    git(root, "init", "-q");
    if (origin) git(root, "remote", "add", "origin", origin);
    return root;
  };
  const a = await workspace("workspace-a", originA);
  const b = await workspace("workspace-b", originB);
  const noOrigin = await workspace("workspace-without-origin", null);
  const nested = path.join(a, "nested");
  await mkdir(nested);
  git(a, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-qm", "initial");
  const worktree = path.join(base, "worktree-a");
  git(a, "worktree", "add", "-q", "--detach", worktree);

  const buildRoot = path.join(base, "plugin-build");
  await mkdir(path.join(buildRoot, "scripts"), { recursive: true });
  for (const tree of ["kernel", "adapters", "mcp", "authoring", "enforcement", "gate", "v0.1"]) {
    await cp(path.join(repositoryRoot, "src", tree), path.join(buildRoot, "src", tree), { recursive: true });
  }
  await mkdir(path.join(buildRoot, "src", "service"), { recursive: true });
  await cp(path.join(repositoryRoot, "src", "service", "proposal-review.js"), path.join(buildRoot, "src", "service", "proposal-review.js"));
  await cp(path.join(repositoryRoot, "scripts", "build-plugin.mjs"), path.join(buildRoot, "scripts", "build-plugin.mjs"));
  await writeFile(path.join(buildRoot, "package.json"), '{"type":"module"}\n');
  execFileSync(process.execPath, [path.join(buildRoot, "scripts", "build-plugin.mjs")], { cwd: buildRoot, stdio: "pipe", windowsHide: true });

  const installed = path.join(base, "installed", "node_modules", "omp-spec-kit");
  await mkdir(installed, { recursive: true });
  await cp(path.join(repositoryRoot, "plugins", "omp-spec-kit", "package.json"), path.join(installed, "package.json"));
  await cp(path.join(buildRoot, "plugins", "omp-spec-kit", "dist"), path.join(installed, "dist"), { recursive: true });
  const extension = await import(pathToFileURL(path.join(installed, "dist", "extension.js")).href);
  const registered = new Map();
  const allTools = listed.result.tools.map(({ name }) => {
    const hostName = `mcp__omp_spec_kit_${name}`;
    return { name: hostName, sourceInfo: { source: "mcp", path: `<mcp:${hostName}>` } };
  });
  extension.default({ setLabel() {}, on(name, callback) { registered.set(name, callback); }, getAllTools() { return allTools; } });
  const handler = registered.get("tool_call");
  assert.equal(typeof handler, "function", "installed extension registered the OMP tool handler");
  const event = (input) => ({ toolName: "mcp__omp_spec_kit_spec_catalog", input });
  const missingOrigin = handler(event({ view: "specs" }), { cwd: noOrigin });
  assert.equal(missingOrigin?.block, true);
  assert.match(missingOrigin.reason, /PROJECT_REQUIRED/u);
  git(noOrigin, "remote", "add", "origin", pathToFileURL(path.join(base, "alpha-spec.git")).href);
  const localOrigin = handler(event({ view: "specs" }), { cwd: noOrigin });
  assert.equal(localOrigin?.block, true);
  assert.equal(JSON.stringify(localOrigin).includes(base), false);
  const invoke = async (cwd, input = {}, token = auth.owner) => {
    const args = { view: "specs", ...input };
    const decision = handler(event(args), { cwd });
    assert.notEqual(decision?.block, true, decision?.reason);
    const response = await fetch(endpoint, { method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "spec_catalog", arguments: decision?.input ?? args } }) });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body.result?.structuredContent, "hosted MCP returned a structured result");
    return body.result.structuredContent;
  };
  const expectProject = async (cwd, project, spec, input) => {
    const result = await invoke(cwd, input);
    assert.equal(result.ok, true, JSON.stringify(result.error));
    assert.equal(result.provenance.project, project);
    assert.deepEqual(result.data.specs, [spec]);
  };
  await expectProject(a, alpha, "alpha-spec");
  await expectProject(b, beta, "beta-spec");
  await expectProject(a, alpha, "alpha-spec");
  await expectProject(nested, alpha, "alpha-spec");
  await expectProject(worktree, alpha, "alpha-spec");
  for (const root of [a, b, nested, worktree]) {
    assert.equal(existsSync(path.join(root, ".omp-spec-kit", "project.json")), false);
    assert.equal(existsSync(path.join(root, ".mcp.json")), false);
  }

  await expectProject(b, alpha, "alpha-spec", { project: alpha });
  const unauthorized = await invoke(b, {}, auth.writer);
  assert.equal(unauthorized.error.code, "GIT_REPOSITORY_NOT_FOUND");
  const unauthorizedExplicit = await invoke(a, { project: beta }, auth.writer);
  assert.equal(unauthorizedExplicit.error.code, "PROJECT_NOT_ALLOWED");
  const mismatched = await invoke(b, { project: alpha, gitRepository: "github.com/example/beta" });
  assert.equal(mismatched.error.code, "GIT_REPOSITORY_NOT_FOUND");
  const invalid = await invoke(a, { gitRepository: "user:must-not-leak-test-secret@github.com/example/repo" });
  assert.equal(invalid.error.code, "INVALID_REQUEST");
  assert.doesNotMatch(JSON.stringify(invalid), /must-not-leak-test-secret/u);
  assert.equal((await invoke(a, { project: "" })).error.code, "INVALID_REQUEST");
  assert.equal((await invoke(a, { project: "", gitRepository: "github.com/example/alpha" })).error.code, "INVALID_REQUEST");
  git(a, "remote", "set-url", "origin", "https://github.com/example/unknown.git");
  assert.equal((await invoke(a)).error.code, "GIT_REPOSITORY_NOT_FOUND");
  git(a, "remote", "set-url", "origin", originB);
  await expectProject(a, beta, "beta-spec");
  setBinding(alpha, originB);
  assert.equal((await invoke(a)).error.code, "GIT_REPOSITORY_AMBIGUOUS");
  writeUserConfig({ registryUrl: endpoint, repositories: { "github.com/example/beta": { project: alpha } } });
  const preferred = await invoke(a);
  assert.equal(preferred.ok, true);
  assert.equal(preferred.provenance.project, alpha);
  setBinding(alpha, originB, "inactive");
  assert.equal((await invoke(a)).error.code, "GIT_REPOSITORY_NOT_FOUND");
  writeUserConfig({ registryUrl: endpoint });
  await expectProject(a, beta, "beta-spec");
  setBinding(beta, "https://git.example/example/beta.git");
  assert.equal((await invoke(a)).error.code, "GIT_REPOSITORY_NOT_FOUND");
  setBinding(beta, originB);
  setBinding(alpha, originA);
  await expectProject(a, alpha, "alpha-spec", { project: alpha });
  const secret = "must-not-leak-test-secret";
  git(a, "remote", "set-url", "origin", `https://user:${secret}@github.com/example/beta.git`);
  const decision = handler(event({ view: "specs" }), { cwd: a });
  assert.notEqual(decision?.block, true);
  assert.doesNotMatch(JSON.stringify(decision), new RegExp(secret, "u"));
  assert.equal(JSON.stringify(decision).includes(a), false);
  const result = await invoke(a);
  assert.equal(result.provenance.project, beta);
  assert.deepEqual(result.data.specs, ["beta-spec"]);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(secret, "u"));
});
