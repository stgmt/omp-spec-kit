import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { mergeClaudeMcpConfig, mergeOmpMcpConfig, preflightOmpWorkspaceConfig, resolveOmpUserPaths } from "../../../scripts/install-host.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const roots = [];
const url = "http://127.0.0.1:8650/mcp";
function tempRoot() {
  const root = mkdtempSync(path.join(tmpdir(), "omp-host-install-safety-"));
  roots.push(root);
  return root;
}
function put(file, contents) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, contents);
}
function inventory(root) {
  if (!lstatSync(root, { throwIfNoEntry: false })) return null;
  const info = lstatSync(root);
  assert.equal(info.isSymbolicLink(), false);
  if (info.isFile()) return readFileSync(root, "utf8");
  return Object.fromEntries(readdirSync(root).sort().map((name) => [name, inventory(path.join(root, name))]));
}
function run(script, args, { ompAgentDir } = {}) {
  const workspace = args[args.indexOf("--workspace") + 1];
  const userRoot = tempRoot();
  return spawnSync(process.execPath, [path.join(repositoryRoot, "scripts", script), ...args],
    { cwd: repositoryRoot, encoding: "utf8", timeout: 120_000,
      env: { ...process.env, APPDATA: userRoot, XDG_CONFIG_HOME: userRoot, HOME: userRoot, USERPROFILE: userRoot, PI_CODING_AGENT_DIR: ompAgentDir ?? path.join(path.dirname(workspace), "isolated-omp-agent"), OMP_PROFILE: "", PI_PROFILE: "" } });
}
after(() => {
  const expectedParent = realpathSync(tmpdir());
  for (const root of roots) {
    const info = lstatSync(root, { throwIfNoEntry: false });
    if (!info) continue;
    assert.equal(info.isSymbolicLink(), false);
    const real = realpathSync(root);
    assert.equal(path.dirname(real), expectedParent);
    assert.match(path.basename(real), /^omp-host-install-safety-/u);
    inventory(real); // fail rather than recursively remove a reparse point
    rmSync(real, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

test("Codex config conflict leaves guard, skills, config and workspace byte-identical", () => {
  const root = tempRoot(), home = path.join(root, "codex"), workspace = path.join(root, "workspace");
  put(path.join(home, "config.toml"), '[mcp_servers.spec_registry]\nurl = "http://other/mcp"\n');
  put(path.join(home, "hooks.json"), '{"hooks":{"PreToolUse":[]}}\n');
  put(path.join(home, "spec-kit-guard", "user-file.txt"), "preserve guard\n");
  put(path.join(home, "skills", "spec-inventory", "SKILL.md"), "preserve skill\n");
  put(path.join(workspace, ".omp-spec-kit", "project.json"), '{"schema":"omp-spec-kit/project-binding@1","project":"old/project"}\n');
  const before = inventory(root);
  const result = run("install-codex-guard.mjs", ["--url", url, "--project", "new/project", "--workspace", workspace,
    "--codex-home", home, "--token", "fixture-token", "--no-persist-env"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /points at/u);
  assert.deepEqual(inventory(root), before);
  const delegated = run("install-host.mjs", ["--host", "codex", "--url", url, "--project", "new/project", "--workspace", workspace,
    "--codex-home", home, "--token", "fixture-token", "--no-persist-env"]);
  assert.equal(delegated.status, 1);
  assert.match(delegated.stderr, /points at/u);
  assert.deepEqual(inventory(root), before, "failed delegate must not write the project binding first");
});

test("OpenCode config conflict leaves guard, skills, config and workspace byte-identical", () => {
  const root = tempRoot(), home = path.join(root, "opencode"), workspace = path.join(root, "workspace");
  const config = path.join(home, "opencode.json"), plugins = path.join(home, "plugins"), skills = path.join(home, "skills");
  put(config, '{"mcp":{"spec-registry":{"type":"local","command":"user-server"}}}\n');
  put(path.join(plugins, "omp-spec-kit", "user-file.txt"), "preserve guard\n");
  put(path.join(skills, "spec-inventory", "SKILL.md"), "preserve skill\n");
  put(path.join(workspace, ".omp-spec-kit", "project.json"), '{"schema":"omp-spec-kit/project-binding@1","project":"old/project"}\n');
  const before = inventory(root);
  const result = run("install-opencode-guard.mjs", ["--url", url, "--project", "new/project", "--workspace", workspace,
    "--config", config, "--plugins-dir", plugins, "--guard-config", path.join(home, "guard.json"), "--skills-dir", skills,
    "--token", "fixture-token"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /type local/u);
  assert.deepEqual(inventory(root), before);
});

test("Codex refuses an alternate TOML server spelling before changing host files", () => {
  const root = tempRoot(), home = path.join(root, "codex"), workspace = path.join(root, "workspace");
  put(path.join(home, "config.toml"), '[mcp_servers."spec_registry"]\nurl = "http://other/mcp"\n');
  put(path.join(home, "spec-kit-guard", "user-file.txt"), "preserve\n");
  mkdirSync(workspace, { recursive: true });
  const before = inventory(root);
  const result = run("install-codex-guard.mjs", ["--url", url, "--project", "new/project", "--workspace", workspace,
    "--codex-home", home, "--token", "fixture-token", "--no-persist-env"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /cannot safely edit/u);
  assert.deepEqual(inventory(root), before);
});

test("successful isolated host installations preserve all replaced content in distinct verified backups", () => {
  for (const host of ["codex", "opencode"]) {
    const root = tempRoot(), home = path.join(root, host), workspace = path.join(root, "workspace");
    const plugin = path.join(home, ...(host === "codex" ? ["spec-kit-guard"] : ["plugins", "omp-spec-kit"]));
    const config = path.join(home, host === "codex" ? "config.toml" : "opencode.json");
    const skills = path.join(home, "skills");
    put(config, host === "codex" ? `[mcp_servers.spec_registry]\nurl = "${url}"\nbearer_token_env_var = "OMP_SPEC_REGISTRY_TOKEN"\n` : JSON.stringify({ mcp: { "spec-registry": { type: "remote", url, timeout: 123, headers: { "X-Custom": "keep" } } } }));
    put(path.join(plugin, "unrecognised-user-content.txt"), `previous ${host} content\n`);
    put(path.join(skills, "spec-inventory", "SKILL.md"), `previous ${host} skill\n`);
    put(path.join(workspace, ".omp-spec-kit", "project.json"), '{"schema":"omp-spec-kit/project-binding@1","project":"old/project"}\n');
    const args = ["--url", url, "--project", "new/project", "--workspace", workspace, "--token", "fixture-token"];
    if (host === "codex") args.push("--codex-home", home, "--no-persist-env");
    else args.push("--config", config, "--plugins-dir", path.join(home, "plugins"), "--guard-config", path.join(home, "guard.json"), "--skills-dir", skills);
    const result = run(`install-${host}-guard.mjs`, args);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(readFileSync(path.join(workspace, ".omp-spec-kit", "project.json"), "utf8"), '{"schema":"omp-spec-kit/project-binding@1","project":"old/project"}\n');
    const backups = readdirSync(path.join(home, "spec-kit-backups"));
    assert.equal(backups.length, 1);
    const backup = path.join(home, "spec-kit-backups", backups[0]);
    const manifest = JSON.parse(readFileSync(path.join(backup, "manifest.json"), "utf8"));
    const entry = (target) => {
      const index = manifest.targets.findIndex((item) => item.target === target);
      assert.ok(index >= 0, `backup missing ${target}`);
      return path.join(backup, String(index));
    };
    assert.equal(readFileSync(path.join(entry(plugin), "unrecognised-user-content.txt"), "utf8"), `previous ${host} content\n`);
    assert.equal(readFileSync(path.join(entry(path.join(skills, "spec-inventory")), "SKILL.md"), "utf8"), `previous ${host} skill\n`);
    if (host === "opencode") {
      const updated = JSON.parse(readFileSync(config, "utf8")).mcp["spec-registry"];
      assert.equal(updated.timeout, 123);
      assert.equal(updated.headers["X-Custom"], "keep");
    }
    const firstBackup = inventory(backup);
    const repeat = run(`install-${host}-guard.mjs`, args);
    assert.equal(repeat.status, 0, repeat.stderr || repeat.stdout);
    assert.equal(readdirSync(path.join(home, "spec-kit-backups")).length, 2);
    assert.deepEqual(inventory(backup), firstBackup, "reinstall must not overwrite the prior backup");
  }
});

test("OMP and Claude never overwrite an existing .bak", () => {
  for (const merge of [mergeOmpMcpConfig, mergeClaudeMcpConfig]) {
    const root = tempRoot(), config = path.join(root, "mcp.json");
    put(config, JSON.stringify({ mcpServers: { other: { command: "user" }, "omp-spec-kit": {
      type: "http", url, timeout: 123, headers: { "X-Custom": "keep" },
    } } }));
    put(`${config}.bak`, "earlier backup must survive\n");
    const original = readFileSync(config, "utf8");
    merge({ configPath: config, url });
    assert.equal(readFileSync(`${config}.bak`, "utf8"), "earlier backup must survive\n");
    const extra = readdirSync(root).filter((name) => name.startsWith("mcp.json.bak-"));
    assert.equal(extra.length, 1);
    assert.equal(readFileSync(path.join(root, extra[0]), "utf8"), original);
    const updated = JSON.parse(readFileSync(config, "utf8")).mcpServers["omp-spec-kit"];
    assert.equal(updated.timeout, 123);
    assert.equal(updated.headers["X-Custom"], "keep");
  }
});

test("OMP and Claude refuse a conflicting existing URL before writing config or workspace", () => {
  for (const host of ["omp", "claude"]) {
    const root = tempRoot(), config = path.join(root, "host", "mcp.json"), workspace = path.join(root, "workspace");
    put(config, JSON.stringify({ mcpServers: { "omp-spec-kit": { type: "http", url: "http://other.example/mcp" } } }));
    put(`${config}.bak`, "original backup\n");
    put(path.join(workspace, ".omp-spec-kit", "project.json"), '{"schema":"omp-spec-kit/project-binding@1","project":"old/project"}\n');
    const before = inventory(root);
    const merge = host === "omp" ? mergeOmpMcpConfig : mergeClaudeMcpConfig;
    assert.throws(() => merge({ configPath: config, url }), /different or unspecified URL/u);
    assert.deepEqual(inventory(root), before);
    const result = run("install-host.mjs", ["--host", host, "--url", url, "--project", "new/project", "--workspace", workspace, "--config", config]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /different or unspecified URL/u);
    assert.deepEqual(inventory(root), before, `${host} must leave config, backups and binding unchanged`);
  }
});

test("OMP installer refuses project overrides, invalid config and user denylist without writes", () => {
  for (const scenario of ["project-disabled", "project-conflict", "project-alternate", "project-invalid", "user-denied"]) {
    const root = tempRoot(), config = path.join(root, "user", "mcp.json"), workspace = path.join(root, "workspace");
    const entry = { type: "http", url, headers: { Authorization: "Bearer ${OMP_SPEC_REGISTRY_TOKEN}" } };
    put(config, JSON.stringify({ ...(scenario === "user-denied" ? { disabledServers: ["omp-spec-kit"] } : {}), mcpServers: { "omp-spec-kit": entry } }));
    put(path.join(workspace, ".omp-spec-kit", "project.json"), '{"schema":"omp-spec-kit/project-binding@1","project":"old/project"}\n');
    if (scenario !== "user-denied") {
      const projectFile = path.join(workspace, ".omp", scenario === "project-alternate" ? ".mcp.json" : "mcp.json");
      const value = scenario === "project-invalid" ? "{ invalid JSON" : JSON.stringify({ mcpServers: { "omp-spec-kit": {
        ...entry, ...(scenario === "project-disabled" ? { enabled: false } : { url: "http://other.example/mcp" }),
      } } });
      put(projectFile, value);
    }
    const before = inventory(root);
    const result = run("install-host.mjs", ["--host", "omp", "--url", url, "--project", "new/project", "--workspace", workspace, "--config", config]);
    assert.equal(result.status, 1, scenario);
    assert.deepEqual(inventory(root), before, `${scenario} must not write anything`);
  }
});

test("OMP project installation checks the independently resolved user config before writes", () => {
  for (const scenario of ["disabled", "competing", "alternate"]) {
    const root = tempRoot(), workspace = path.join(root, "workspace"), userAgent = path.join(root, "separate-user-agent");
    const config = path.join(workspace, ".omp", "mcp.json"), user = path.join(userAgent, scenario === "alternate" ? ".mcp.json" : "mcp.json");
    put(config, JSON.stringify({ mcpServers: { other: { command: "user" } } }));
    put(`${config}.bak`, "keep earlier backup\n");
    put(path.join(workspace, ".omp-spec-kit", "project.json"), '{"schema":"omp-spec-kit/project-binding@1","project":"old/project"}\n');
    put(user, scenario === "disabled" ? JSON.stringify({ disabledServers: ["omp-spec-kit"] }) :
      JSON.stringify({ mcpServers: { "omp-spec-kit": { type: "http", url: "http://other.example/mcp" } } }));
    const before = inventory(root);
    const result = run("install-host.mjs", ["--host", "omp", "--url", url, "--project", "new/project", "--workspace", workspace, "--config", config], { ompAgentDir: userAgent });
    assert.equal(result.status, 1, scenario);
    assert.match(result.stderr, scenario === "disabled" ? /disabledServers/u : /another OMP config/u);
    assert.deepEqual(inventory(root), before, `${scenario} must preserve config, backup and binding`);
  }
});

test("OMP user path resolution follows agent overrides and named profile precedence", () => {
  const root = tempRoot(), isolatedUserDir = path.join(root, "user"), cwd = path.join(root, "workspace");
  const base = { userHome: isolatedUserDir, cwd };
  assert.equal(resolveOmpUserPaths({ ...base, env: {} }).config, path.join(isolatedUserDir, ".omp", "agent", "mcp.json"));
  assert.equal(resolveOmpUserPaths({ ...base, env: { PI_CONFIG_DIR: ".custom" } }).config,
    path.join(isolatedUserDir, ".custom", "agent", "mcp.json"));
  assert.equal(resolveOmpUserPaths({ ...base, env: { PI_CONFIG_DIR: ".custom", PI_CODING_AGENT_DIR: "agent-override" } }).config,
    path.join(cwd, "agent-override", "mcp.json"));
  assert.equal(resolveOmpUserPaths({ ...base, env: { PI_CONFIG_DIR: ".custom", PI_CODING_AGENT_DIR: "ignored", OMP_PROFILE: "work" } }).config,
    path.join(isolatedUserDir, ".custom", "profiles", "work", "agent", "mcp.json"));
  const inherited = path.join(isolatedUserDir, ".omp", "profiles", "old", "agent");
  assert.equal(resolveOmpUserPaths({ ...base, env: { OMP_PROFILE: "", PI_PROFILE: "old", PI_CODING_AGENT_DIR: inherited } }).config,
    path.join(isolatedUserDir, ".omp", "agent", "mcp.json"));
  assert.throws(() => resolveOmpUserPaths({ ...base, env: { OMP_PROFILE: "../escape" } }), /invalid OMP profile/u);
});

test("OMP project preflight checks the PI_CONFIG_DIR user denylist", () => {
  const root = tempRoot(), workspace = path.join(root, "workspace"), isolatedUserDir = path.join(root, "user");
  const target = path.join(workspace, ".omp", "mcp.json");
  const userPaths = resolveOmpUserPaths({ userHome: isolatedUserDir, cwd: workspace, env: { PI_CONFIG_DIR: ".custom" } });
  put(userPaths.config, JSON.stringify({ disabledServers: ["omp-spec-kit"] }));
  put(target, JSON.stringify({ mcpServers: {} }));
  const before = inventory(root);
  assert.throws(() => preflightOmpWorkspaceConfig(workspace, target, { userPaths }), /disabledServers/u);
  assert.deepEqual(inventory(root), before);
});
