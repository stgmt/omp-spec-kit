/**
 * Per-session Git repository injection at the real host surfaces.
 * The workspace origin, not a local project record or filesystem path, identifies
 * the repository; explicit project selection remains authoritative.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import { createSpecEnforcementHandler } from "../../src/enforcement/adapter.js";
import { classifyToolCall } from "../../src/enforcement/classifier.js";
import { createGuard } from "../../src/hosts/opencode/plugin.mjs";

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

function tempDir(prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const gitEnvKeys = ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_TERMINAL_PROMPT", "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"];
const savedGitEnv = Object.fromEntries(gitEnvKeys.map((key) => [key, process.env[key]]));
const gitHome = tempDir("omp-spec-kit-git-config-");
process.env.HOME = gitHome;
process.env.USERPROFILE = gitHome;
process.env.XDG_CONFIG_HOME = gitHome;
process.env.GIT_CONFIG_GLOBAL = path.join(gitHome, "config");
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_TERMINAL_PROMPT = "0";
for (const key of gitEnvKeys.slice(6)) delete process.env[key];
after(() => {
  for (const [key, value] of Object.entries(savedGitEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function git(root, ...args) {
  execFileSync("git", ["-C", root, ...args], { stdio: "ignore" });
}

function bindWorkspace(remote = "https://github.com/stgmt/alpha.git") {
  const root = tempDir("omp-spec-kit-bound-");
  git(root, "init", "-q");
  if (remote) git(root, "remote", "add", "origin", remote);
  return root;
}

const handler = createSpecEnforcementHandler({});
const SPEC_CALL = { toolName: "mcp__omp_spec_kit_spec_catalog", input: { view: "inventory" } };

describe("OMP tool_call handler carries the session repository", () => {
  it("injects the origin into a spec call without creating a project record", () => {
    const root = bindWorkspace();
    const result = handler({ ...SPEC_CALL, input: { view: "inventory" } }, { cwd: root });
    assert.equal(result.block, undefined);
    assert.deepEqual(result.input, { view: "inventory", gitRepository: "github.com/stgmt/alpha" });
    assert.equal(existsSync(path.join(root, ".omp-spec-kit", "project.json")), false);
  });

  it("uses each session workspace's own origin", () => {
    const alpha = bindWorkspace();
    const beta = bindWorkspace("git@github.com:acme/gamma.git");
    assert.equal(handler({ ...SPEC_CALL, input: {} }, { cwd: alpha }).input.gitRepository, "github.com/stgmt/alpha");
    assert.equal(handler({ ...SPEC_CALL, input: {} }, { cwd: beta }).input.gitRepository, "github.com/acme/gamma");
  });

  it("discovers the origin from a nested directory and an additional worktree", () => {
    const root = bindWorkspace();
    const nested = path.join(root, "nested");
    mkdirSync(nested);
    assert.equal(handler({ ...SPEC_CALL, input: {} }, { cwd: nested }).input.gitRepository, "github.com/stgmt/alpha");
    git(root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-qm", "initial");
    const worktreeParent = tempDir("omp-spec-kit-worktree-");
    const worktree = path.join(worktreeParent, "checkout");
    git(root, "worktree", "add", "-q", "--detach", worktree);
    assert.equal(handler({ ...SPEC_CALL, input: {} }, { cwd: worktree }).input.gitRepository, "github.com/stgmt/alpha");
    assert.equal(existsSync(path.join(worktree, ".omp-spec-kit", "project.json")), false);
  });

  for (const [name, workspace] of [
    ["outside Git", () => tempDir("omp-spec-kit-nongit-")],
    ["without an origin", () => bindWorkspace(null)],
  ]) {
    it(`refuses a spec call ${name}`, () => {
      const root = workspace();
      const result = handler({ ...SPEC_CALL, input: {} }, { cwd: root });
      assert.equal(result.block, true);
      assert.match(result.reason, /^PROJECT_REQUIRED: /u);
      assert.equal(existsSync(path.join(root, ".omp-spec-kit", "project.json")), false);
    });
  }

  it("leaves unrelated calls and an explicit project untouched", () => {
    const root = tempDir("omp-spec-kit-unbound-");
    assert.equal(handler({ toolName: "bash", input: { command: "node --version" } }, { cwd: root }), undefined);
    assert.equal(handler({ ...SPEC_CALL, input: { project: "acme/gamma" } }, { cwd: root }), undefined);
  });
});

describe("OpenCode guard carries the session project", () => {
  function guardFor(directory) {
    const configDir = tempDir("omp-spec-kit-opencode-config-");
    const configPath = path.join(configDir, "opencode.json");
    writeFileSync(
      configPath,
      JSON.stringify({ mcp: { "spec-registry": { type: "remote", url: "http://127.0.0.1:8650/mcp" } } }),
    );
    return createGuard({
      directory,
      classifier: classifyToolCall,
      config: { registryServer: "spec-registry", opencodeConfigPath: configPath },
    });
  }

  it("attaches the workspace origin to a registry spec call", async () => {
    const root = bindWorkspace();
    const hooks = guardFor(root);
    const output = { args: { view: "inventory" } };
    await hooks["tool.execute.before"]({ tool: "spec-registry_spec_catalog" }, output);
    assert.deepEqual(output.args, { view: "inventory", gitRepository: "github.com/stgmt/alpha" });
  });

  it("keeps an explicit project and leaves unrelated tools alone", async () => {
    const root = bindWorkspace();
    const hooks = guardFor(root);
    const explicit = { args: { view: "inventory", project: "acme/gamma" } };
    await hooks["tool.execute.before"]({ tool: "spec-registry_spec_catalog" }, explicit);
    assert.deepEqual(explicit.args, { view: "inventory", project: "acme/gamma" });

    const untouched = { args: { command: "node --version" } };
    await hooks["tool.execute.before"]({ tool: "bash" }, untouched);
    assert.deepEqual(untouched.args, { command: "node --version" });
  });

  it("refuses a spec call outside Git", async () => {
    const root = tempDir("omp-spec-kit-opencode-unbound-");
    const hooks = guardFor(root);
    await assert.rejects(
      () => hooks["tool.execute.before"]({ tool: "spec-registry_spec_catalog" }, { args: {} }),
      /^Error: PROJECT_REQUIRED: /u,
    );
  });
});

