import assert from "node:assert/strict";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { auditClaude, auditOmp, resolveOmpPlugin, run as runHostDelivery } from "../../../scripts/host-delivery.mjs";
import { PLUGIN_VERSION } from "../../../src/adapters/plugin-version.js";

const roots = [];
function root() { const value = mkdtempSync(path.join(tmpdir(), "omp-host-audit-safety-")); roots.push(value); return value; }
function json(file, value) { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value)); }
function assertNoLinks(target) {
  const info = lstatSync(target);
  assert.equal(info.isSymbolicLink(), false);
  if (info.isDirectory()) for (const item of readdirSync(target)) assertNoLinks(path.join(target, item));
}
after(() => {
  const parent = realpathSync(tmpdir());
  for (const item of roots) {
    assertNoLinks(item);
    const actual = realpathSync(item);
    assert.equal(path.dirname(actual), parent);
    assert.match(path.basename(actual), /^omp-host-audit-safety-/u);
    rmSync(actual, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

test("OMP audit uses the requested workspace and active project runtime before user npm", () => {
  const base = root(), workspace = path.join(base, "project"), userPlugins = path.join(base, "user", "plugins", "node_modules");
  mkdirSync(workspace, { recursive: true });
  const pluginRoot = path.join(workspace, ".omp", "plugins");
  json(path.join(pluginRoot, "omp-plugins.lock.json"), { plugins: { "omp-spec-kit": { version: PLUGIN_VERSION, enabled: true } } });
  json(path.join(pluginRoot, "node_modules", "omp-spec-kit", "package.json"), { name: "omp-spec-kit", version: PLUGIN_VERSION, omp: {} });
  const config = path.join(base, "mcp.json");
  json(config, { mcpServers: { "omp-spec-kit": { type: "http", url: "http://127.0.0.1:8650/mcp", headers: { Authorization: "Bearer ${OMP_SPEC_REGISTRY_TOKEN}" } } } });
  const listed = { npm: [{ name: "omp-spec-kit", version: "0.0.1", enabled: true, path: path.join(userPlugins, "omp-spec-kit") }],
    marketplace: [{ id: "omp-spec-kit@omp-spec-kit", scope: "project", entries: [{ scope: "project", version: PLUGIN_VERSION }] }] };
  let checkedCwd;
  const row = auditOmp({ paths: { omp: { config, plugins: path.join(userPlugins, "omp-spec-kit") } }, url: "http://127.0.0.1:8650/mcp", workspace },
    (command, args, cwd) => { assert.equal(command, "omp"); assert.deepEqual(args, ["plugin", "list", "--json"]); checkedCwd = cwd; return listed; });
  assert.equal(checkedCwd, workspace);
  assert.equal(row.version, PLUGIN_VERSION);
  assert.equal(row.versionOk, true);
  assert.deepEqual(row.problems, []);
  const projectPackage = path.join(pluginRoot, "node_modules", "omp-spec-kit", "package.json");
  writeFileSync(projectPackage, "{ invalid JSON");
  assert.equal(resolveOmpPlugin(listed, { workspace, userPlugins }).enabled, false, "a broken project package must not look like a healthy user fallback");
  json(projectPackage, { name: "omp-spec-kit", version: PLUGIN_VERSION, omp: {} });
  json(path.join(pluginRoot, "omp-plugins.lock.json"), { plugins: { "omp-spec-kit": { version: PLUGIN_VERSION, enabled: false } } });
  const fallback = resolveOmpPlugin(listed, { workspace, userPlugins });
  assert.equal(fallback.version, "0.0.1");
  assert.equal(fallback.scope, "user");
  json(path.join(workspace, ".omp", "plugin-overrides.json"), { disabled: ["omp-spec-kit"] });
  assert.equal(resolveOmpPlugin(listed, { workspace, userPlugins }).enabled, false);
});

test("OMP marketplace entry requires an enabled registered runtime link", () => {
  const base = root(), workspace = path.join(base, "workspace"), userRoot = path.join(base, "user", "plugins");
  const userPlugins = path.join(userRoot, "node_modules"), pkg = path.join(userPlugins, "omp-spec-kit", "package.json");
  mkdirSync(workspace, { recursive: true });
  const listed = { npm: [], marketplace: [{ id: "omp-spec-kit@omp-spec-kit", scope: "user", entries: [{ version: PLUGIN_VERSION, scope: "user" }] }] };
  assert.equal(resolveOmpPlugin(listed, { workspace, userPlugins }).enabled, false, "cache listing alone is not runtime proof");
  json(pkg, { name: "omp-spec-kit", version: PLUGIN_VERSION, omp: {} });
  json(path.join(userRoot, "omp-plugins.lock.json"), { plugins: { "omp-spec-kit": { enabled: true, version: PLUGIN_VERSION } } });
  assert.equal(resolveOmpPlugin(listed, { workspace, userPlugins }).enabled, true);
  json(path.join(userRoot, "omp-plugins.lock.json"), { plugins: { "omp-spec-kit": { enabled: false, version: PLUGIN_VERSION } } });
  assert.equal(resolveOmpPlugin(listed, { workspace, userPlugins }).enabled, false);
  assert.equal(resolveOmpPlugin(null, { workspace, userPlugins }).enabled, false);
});

test("OMP audit honours project MCP priority, disabled lists and invalid configs", () => {
  const base = root(), workspace = path.join(base, "workspace"), userConfig = path.join(base, "user", "mcp.json");
  const userPlugins = path.join(base, "user", "plugins", "node_modules");
  mkdirSync(workspace, { recursive: true });
  const endpoint = "http://127.0.0.1:8650/mcp";
  const good = { type: "http", url: endpoint, headers: { Authorization: "Bearer ${OMP_SPEC_REGISTRY_TOKEN}" } };
  const options = { paths: { omp: { config: userConfig, plugins: path.join(userPlugins, "omp-spec-kit") } }, url: endpoint, workspace };
  const list = () => ({ npm: [{ name: "omp-spec-kit", version: PLUGIN_VERSION, enabled: true, path: path.join(userPlugins, "omp-spec-kit") }], marketplace: [] });
  json(userConfig, { mcpServers: { "omp-spec-kit": good } });
  const audit = () => auditOmp(options, list);
  assert.deepEqual(audit().problems, [], "no project entry uses the valid user entry");
  const primary = path.join(workspace, ".omp", "mcp.json"), alternate = path.join(workspace, ".omp", ".mcp.json");
  json(primary, { mcpServers: { "omp-spec-kit": { ...good, enabled: false, url: "http://other.example/mcp" } } });
  const disabled = audit();
  assert.equal(disabled.configPath, primary);
  assert.ok(disabled.problems.some((problem) => /disabled/u.test(problem)));
  assert.ok(disabled.problems.some((problem) => /url is/u.test(problem)));
  json(primary, { mcpServers: { "omp-spec-kit": { ...good, enabled: "false" } } });
  assert.ok(audit().problems.some((problem) => /disabled/u.test(problem)), "OMP coerces string false");
  json(userConfig, { enabledServers: ["omp-spec-kit"], mcpServers: { "omp-spec-kit": good } });
  assert.deepEqual(audit().problems, [], "user enable list forces on the selected project entry");
  json(userConfig, { enabledServers: ["omp-spec-kit"], disabledServers: ["omp-spec-kit"], mcpServers: { "omp-spec-kit": good } });
  assert.ok(audit().problems.some((problem) => /disabledServers/u.test(problem)), "user deny list wins");
  json(userConfig, { mcpServers: { "omp-spec-kit": good } });
  writeFileSync(primary, "{ invalid JSON");
  assert.ok(audit().problems.some((problem) => /MCP config is invalid/u.test(problem)));
  assert.equal(readFileSync(primary, "utf8"), "{ invalid JSON", "audit is read-only");
  json(primary, { mcpServers: { another: good } });
  json(alternate, { mcpServers: { "omp-spec-kit": { ...good, url: "http://other.example/mcp" } } });
  assert.equal(audit().configPath, alternate);
  assert.ok(audit().problems.some((problem) => /url is/u.test(problem)));
  json(primary, { mcpServers: { "omp-spec-kit": good } });
  assert.equal(audit().configPath, primary, "native primary precedes alternate");
  assert.deepEqual(audit().problems, []);
  json(primary, { mcpServers: { "omp-spec-kit": { ...good, headers: null } } });
  assert.ok(audit().problems.some((problem) => /headers is not an object/u.test(problem)));
  json(primary, { mcpServers: { "omp-spec-kit": { ...good, headers: {} } } });
  assert.ok(audit().problems.some((problem) => /Authorization/u.test(problem)));
});

test("OMP project-root MCP fallback is reported UNKNOWN until provider and precedence are verified", async () => {
  const base = root(), workspace = path.join(base, "workspace"), userConfig = path.join(base, "agent", "mcp.json");
  const userPlugins = path.join(base, "user", "plugins", "node_modules");
  mkdirSync(workspace, { recursive: true });
  const endpoint = "http://127.0.0.1:8650/mcp";
  const good = { type: "http", url: endpoint, headers: { Authorization: "Bearer ${OMP_SPEC_REGISTRY_TOKEN}" } };
  const paths = { omp: { config: userConfig, plugins: path.join(userPlugins, "omp-spec-kit") } };
  const options = { paths, url: endpoint, workspace };
  const list = () => ({ npm: [{ name: "omp-spec-kit", version: PLUGIN_VERSION, enabled: true, path: path.join(userPlugins, "omp-spec-kit") }], marketplace: [] });
  const projectConfig = path.join(workspace, "mcp.json");
  json(projectConfig, { mcpServers: { "omp-spec-kit": good } });
  let row = auditOmp(options, list);
  assert.equal(row.configPath, projectConfig);
  assert.equal(row.versionOk, true);
  assert.equal(row.unknown, true);
  assert.ok(row.problems.some((problem) => problem.startsWith("UNKNOWN:")));
  assert.ok(!row.problems.includes("no entry"));
  const lines = [];
  await runHostDelivery(["--host", "omp", "--url", endpoint, "--workspace", workspace], {}, (line) => lines.push(line),
    { paths, list, resolveTokens: () => [], persistedTokenDiffers: () => null });
  assert.ok(lines.some((line) => /^omp\s+.*\sUNKNOWN$/u.test(line)), lines.join("\n"));

  json(path.join(workspace, ".omp", "config.yml"), { disabledProviders: ["mcp-json"] });
  assert.equal(auditOmp(options, list).unknown, true, "a project setting alone does not prove effective session providers");
  json(userConfig, { disabledServers: ["omp-spec-kit"] });
  row = auditOmp(options, list);
  assert.ok(row.problems.some((problem) => /disabledServers/u.test(problem)));
  json(userConfig, { mcpServers: { "omp-spec-kit": good } });
  row = auditOmp(options, list);
  assert.equal(row.configPath, userConfig, "native user configuration has higher provider priority");
  assert.equal(row.unknown, false);
  assert.deepEqual(row.problems, []);
  rmSync(projectConfig);
  json(userConfig, {});
  const alternate = path.join(workspace, ".mcp.json");
  json(alternate, { mcpServers: { "omp-spec-kit": good } });
  row = auditOmp(options, list);
  assert.equal(row.configPath, alternate);
  assert.equal(row.unknown, true);
});

test("disabled Claude plugin is not reported as delivered", () => {
  const base = root(), workspace = path.join(base, "workspace"), homeConfig = path.join(base, ".claude.json");
  mkdirSync(workspace, { recursive: true });
  json(homeConfig, { mcpServers: { "omp-spec-kit": { type: "http", url: "http://127.0.0.1:8650/mcp", headers: { Authorization: "Bearer ${OMP_SPEC_REGISTRY_TOKEN}" } } } });
  let checkedCwd;
  const row = auditClaude({ paths: { claude: { homeConfig } }, url: "http://127.0.0.1:8650/mcp", workspace },
    (_command, _args, cwd) => { checkedCwd = cwd; return [{ id: "omp-spec-kit@omp-spec-kit", version: PLUGIN_VERSION, enabled: false }]; });
  assert.equal(checkedCwd, workspace);
  assert.equal(row.versionOk, false);
  assert.match(row.note, /disabled/u);
  assert.deepEqual(JSON.parse(readFileSync(homeConfig, "utf8")).mcpServers["omp-spec-kit"].url, "http://127.0.0.1:8650/mcp");
  const ambiguous = auditClaude({ paths: { claude: { homeConfig } }, url: "http://127.0.0.1:8650/mcp", workspace },
    () => [{ id: "omp-spec-kit@omp-spec-kit", version: PLUGIN_VERSION, enabled: true, scope: "user" },
      { id: "omp-spec-kit@omp-spec-kit", version: "0.0.1", enabled: true, scope: "project" }]);
  assert.equal(ambiguous.versionOk, false);
  assert.match(ambiguous.note, /active scope could not be verified/u);
});

test("Claude audit rejects missing, invalid or unreadable MCP configs even for a current enabled plugin", () => {
  const base = root(), workspace = path.join(base, "workspace"), homeConfig = path.join(base, ".claude.json");
  mkdirSync(workspace, { recursive: true });
  const options = { paths: { claude: { homeConfig } }, url: "http://127.0.0.1:8650/mcp", workspace };
  const list = () => [{ id: "omp-spec-kit@omp-spec-kit", version: PLUGIN_VERSION, enabled: true }];
  const missing = auditClaude(options, list);
  assert.equal(missing.configPath, null);
  assert.ok(missing.problems.some((problem) => /could not be verified/u.test(problem)));

  json(homeConfig, { mcpServers: { "omp-spec-kit": { type: "http", url: options.url, headers: { Authorization: "Bearer ${OMP_SPEC_REGISTRY_TOKEN}" } } } });
  const workspaceConfig = path.join(workspace, ".mcp.json");
  writeFileSync(workspaceConfig, "{ invalid JSON");
  const invalid = auditClaude(options, list);
  assert.equal(invalid.configPath, homeConfig);
  assert.ok(invalid.problems.some((problem) => /\.mcp\.json: MCP config is invalid/u.test(problem)));
  assert.equal(readFileSync(workspaceConfig, "utf8"), "{ invalid JSON");

  writeFileSync(workspaceConfig, JSON.stringify({ mcpServers: null }));
  assert.ok(auditClaude(options, list).problems.some((problem) => /MCP config is invalid/u.test(problem)));
  writeFileSync(homeConfig, "{ invalid user JSON");
  json(workspaceConfig, { mcpServers: { "omp-spec-kit": { type: "http", url: options.url, headers: { Authorization: "Bearer ${OMP_SPEC_REGISTRY_TOKEN}" } } } });
  assert.ok(auditClaude(options, list).problems.some((problem) => /\.claude\.json: MCP config is invalid/u.test(problem)));
  assert.equal(readFileSync(homeConfig, "utf8"), "{ invalid user JSON");

  const badConfig = path.join(base, "directory-instead-of-config");
  mkdirSync(badConfig);
  const unreadable = auditClaude({ ...options, paths: { claude: { homeConfig: badConfig } } }, list);
  assert.ok(unreadable.problems.some((problem) => /MCP config is unreadable/u.test(problem)));
});
