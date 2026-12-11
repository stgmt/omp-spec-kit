import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { registerSetupWarning, setupWarning } from "../../../src/enforcement/setup-warning.js";
import { writeUserConfig } from "../../../src/enforcement/user-config.js";

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const envKeys = ["HOME", "USERPROFILE", "APPDATA", "XDG_CONFIG_HOME", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_TERMINAL_PROMPT", "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"];
const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
const gitHome = tempDir("spec-setup-git-home-");
process.env.HOME = gitHome;
process.env.USERPROFILE = gitHome;
process.env.APPDATA = gitHome;
process.env.XDG_CONFIG_HOME = gitHome;
process.env.GIT_CONFIG_GLOBAL = path.join(gitHome, "config");
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_TERMINAL_PROMPT = "0";
for (const key of envKeys.slice(7)) delete process.env[key];
after(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function git(root, ...args) {
  execFileSync("git", ["-C", root, ...args], { stdio: "ignore" });
}

function gitRepo(prefix, remote = "https://github.com/stgmt/alpha.git") {
  const root = tempDir(prefix);
  git(root, "init", "-q");
  if (remote) git(root, "remote", "add", "origin", remote);
  return root;
}

describe("setup warning", () => {
  it("reports both a missing connection and a missing Git origin", () => {
    const warning = setupWarning({ root: tempDir("spec-setup-empty-"), env: {} });
    assert.match(warning, /SPEC_SETUP_REQUIRED/u);
    assert.match(warning, /Git origin/u);
    assert.match(warning, /OMP_SPEC_REGISTRY_URL/u);
    assert.doesNotMatch(warning, /Bearer|token-value/u);
  });

  it("reports a missing origin despite a configured connection, in and outside Git", () => {
    for (const root of [tempDir("spec-setup-nongit-"), gitRepo("spec-setup-no-origin-", null)]) {
      const warning = setupWarning({ root, env: {}, configured: true });
      assert.match(warning, /SPEC_SETUP_REQUIRED/u);
      assert.match(warning, /Git origin/u);
      assert.equal(existsSync(path.join(root, ".omp-spec-kit", "project.json")), false);
    }
  });

  it("stays silent with a configured endpoint and a valid origin, including nested workspaces", () => {
    const root = gitRepo("spec-setup-bound-");
    const nested = path.join(root, "nested");
    mkdirSync(nested);
    const env = { OMP_SPEC_REGISTRY_URL: "http://127.0.0.1:8650/mcp", OMP_SPEC_REGISTRY_TOKEN: "token-value" };
    assert.equal(setupWarning({ root, env }), "");
    assert.equal(setupWarning({ root: nested, env }), "");
    assert.equal(existsSync(path.join(root, ".omp-spec-kit", "project.json")), false);
  });

  it("recognizes an origin in an additional worktree", () => {
    const root = gitRepo("spec-setup-worktree-");
    git(root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-qm", "initial");
    const worktree = path.join(tempDir("spec-setup-worktree-parent-"), "checkout");
    git(root, "worktree", "add", "-q", "--detach", worktree);
    assert.equal(setupWarning({ root: worktree, env: {}, configured: true }), "");
    assert.equal(existsSync(path.join(worktree, ".omp-spec-kit", "project.json")), false);
  });

  it("does not treat a repository-local MCP file as user configuration", () => {
    const root = gitRepo("spec-setup-hosted-");
    writeFileSync(path.join(root, ".mcp.json"), JSON.stringify({
      mcpServers: { "omp-spec-kit": { type: "http", url: "http://127.0.0.1:8650/mcp" } },
    }));
    assert.match(setupWarning({ root, env: {} }), /SPEC_SETUP_REQUIRED/u);
  });

  it("recognizes the user-level endpoint and still requires a usable origin", () => {
    const root = gitRepo("spec-setup-user-config-");
    writeUserConfig({ registryUrl: "http://127.0.0.1:8650/mcp" });
    const env = { APPDATA: gitHome, XDG_CONFIG_HOME: gitHome, OMP_SPEC_REGISTRY_TOKEN: "token-value" };
    assert.equal(setupWarning({ root, env }), "");
    git(root, "remote", "remove", "origin");
    assert.match(setupWarning({ root, env }), /Git origin/u);
  });

  it("does not mistake an unrelated MCP server for the registry", () => {
    const root = gitRepo("spec-setup-unrelated-");
    writeFileSync(path.join(root, ".mcp.json"), JSON.stringify({
      mcpServers: { github: { type: "http", url: "https://api.github.com/mcp" } },
    }));
    const warning = setupWarning({ root, env: {} });
    assert.match(warning, /SPEC_SETUP_REQUIRED/u);
    assert.match(warning, /OMP_SPEC_REGISTRY_URL/u);
    assert.doesNotMatch(warning, /no usable Git origin/u);
  });

  it("honors the host-specific connection verdict", () => {
    const root = gitRepo("spec-setup-host-");
    assert.equal(setupWarning({ root, env: {}, configured: true }), "");
    assert.match(setupWarning({ root, env: {}, configured: false }), /not configured for this host/u);
  });

  it("does not expose the token when the endpoint is missing", () => {
    const warning = setupWarning({ root: gitRepo("spec-setup-secret-"), env: { OMP_SPEC_REGISTRY_TOKEN: "token-value" } });
    assert.match(warning, /SPEC_SETUP_REQUIRED/u);
    assert.doesNotMatch(warning, /token-value/u);
  });

  it("emits one session_start warning and uses the session workspace", () => {
    const handlers = new Map();
    const sent = [];
    const pi = {
      on(name, handler) { handlers.set(name, handler); },
      sendMessage(message, options) { sent.push({ message, options }); },
    };
    const root = gitRepo("spec-setup-omp-");
    assert.equal(registerSetupWarning(pi, { root, env: {}, configured: true }), true);
    handlers.get("session_start")({}, { cwd: root });
    assert.equal(sent.length, 0);
    handlers.get("session_start")({}, { cwd: tempDir("spec-setup-omp-other-") });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].message.customType, "spec-setup");
    assert.match(sent[0].message.content, /SPEC_SETUP_REQUIRED/u);
    assert.equal(sent[0].options.deliverAs, "nextTurn");
  });

  it("does not throw when the host has no sendMessage", () => {
    const handlers = new Map();
    const pi = { on: (name, handler) => handlers.set(name, handler) };
    registerSetupWarning(pi, { root: tempDir("spec-setup-omp2-"), env: {}, configured: false });
    assert.doesNotThrow(() => handlers.get("session_start")());
  });
});
