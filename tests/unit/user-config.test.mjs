import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readUserConfig, userConfigPath, writeUserConfig } from "../../src/enforcement/user-config.js";
import { workspaceGitContext } from "../../src/enforcement/project-binding.js";

test("uses the operating system user configuration directory", () => {
  const home = path.resolve("home");
  const appdata = path.resolve("roaming");
  const xdg = path.resolve("xdg");
  assert.equal(userConfigPath({ env: { APPDATA: appdata }, platform: "win32", home }), path.join(appdata, "omp-spec-kit", "config.json"));
  assert.equal(userConfigPath({ env: {}, platform: "win32", home }), path.join(home, "AppData", "Roaming", "omp-spec-kit", "config.json"));
  assert.equal(userConfigPath({ env: {}, platform: "darwin", home }), path.join(home, "Library", "Application Support", "omp-spec-kit", "config.json"));
  assert.equal(userConfigPath({ env: { XDG_CONFIG_HOME: xdg }, platform: "linux", home }), path.join(xdg, "omp-spec-kit", "config.json"));
  assert.equal(userConfigPath({ env: {}, platform: "linux", home }), path.join(home, ".config", "omp-spec-kit", "config.json"));
});

test("configuration is atomic, validated and rejects credentials without exposing them", () => {
  const home = mkdtempSync(path.join(tmpdir(), "spec-user-config-"));
  const options = { env: {}, platform: "linux", home };
  try {
    assert.deepEqual(readUserConfig(options), {});
    const config = { registryUrl: "https://registry.example/api", repositories: { "github.com/owner/repo": { project: "owner/spec" } } };
    writeUserConfig(config, options);
    assert.deepEqual(readUserConfig(options), config);
    if (process.platform !== "win32") assert.equal(statSync(userConfigPath(options)).mode & 0o777, 0o600);
    for (const invalid of [
      { registryUrl: "https://user:secret@registry.example" },
      { registryUrl: "https://registry.example/?token=secret" },
      { repositories: { "github.com/Owner/repo": { project: "owner/spec" } } },
      { repositories: { "github.com/owner/repo": { project: "invalid" } } },
      { repositories: { "github.com/owner/repo": { project: "owner/project." } } },
      { repositories: { "github.com/owner/repo": { project: ".owner/project" } } },
      { token: "secret" },
    ]) {
      assert.throws(() => writeUserConfig(invalid, options), (error) => !error.message.includes("secret"));
      assert.deepEqual(readUserConfig(options), config);
    }
    writeFileSync(userConfigPath(options), '{"token":"secret"');
    assert.throws(() => readUserConfig(options), (error) => /Invalid JSON/u.test(error.message) && !error.message.includes("secret"));
    writeFileSync(userConfigPath(options), JSON.stringify({ repositories: { "github.com/owner/repo": { project: null } } }));
    assert.throws(() => readUserConfig(options), /Invalid omp-spec-kit user configuration/u);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("refuses user configuration redirected through a symbolic link", () => {
  const root = mkdtempSync(path.join(tmpdir(), "spec-user-config-link-"));
  const base = path.join(root, "config");
  const outside = path.join(root, "outside");
  const options = { env: { XDG_CONFIG_HOME: base }, platform: "linux", home: root };
  try {
    mkdirSync(base);
    mkdirSync(outside);
    symlinkSync(outside, path.join(base, "omp-spec-kit"), process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => writeUserConfig({ registryUrl: "https://registry.example/mcp" }, options), /symbolic link/u);
    assert.throws(() => readUserConfig(options), /symbolic link/u);
    assert.equal(existsSync(path.join(outside, "config.json")), false);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("workspace uses repository preference only for implicit project selection", () => {
  const root = mkdtempSync(path.join(tmpdir(), "spec-user-workspace-"));
  const previous = { APPDATA: process.env.APPDATA, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, HOME: process.env.HOME };
  try {
    process.env.APPDATA = root;
    process.env.XDG_CONFIG_HOME = root;
    process.env.HOME = root;
    execFileSync("git", ["init", "-q", root]);
    execFileSync("git", ["-C", root, "remote", "add", "origin", "https://github.com/Owner/Repo.git"]);
    const identity = "github.com/owner/repo";
    assert.deepEqual(workspaceGitContext({}, root, "spec_catalog").input, { gitRepository: identity });
    assert.deepEqual(workspaceGitContext({}, root, "mcp_preflight").input, { gitRepository: identity });
    assert.deepEqual(workspaceGitContext({ action: "bindings" }, root, "spec_repo"), {});
    assert.deepEqual(workspaceGitContext({ action: "status" }, root, "spec_repo").input, { action: "status", gitRepository: identity });
    writeUserConfig({ repositories: { [identity]: { project: "owner/spec" } } });
    assert.deepEqual(workspaceGitContext({}, root, "spec_catalog").input, { gitRepository: identity, project: "owner/spec" });
    assert.deepEqual(workspaceGitContext({ project: "other/spec" }, root, "spec_catalog"), {});
    writeFileSync(userConfigPath(), "not json");
    assert.deepEqual(workspaceGitContext({ project: "other/spec" }, root, "spec_catalog"), {});
    assert.match(workspaceGitContext({}, root, "spec_catalog").reason, /Invalid JSON/u);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});
