import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  deriveProjectFromGitRemote,
  projectIdentityFromRemote,
  projectRequiredMessage,
} from "../../../src/enforcement/project-binding.js";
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

function userEnv(base, extra = {}) {
  return { APPDATA: path.join(base, "appdata"), XDG_CONFIG_HOME: path.join(base, "config"), USERPROFILE: base, HOME: base, ...extra };
}

function bind(base, repository, project) {
  writeUserConfig({ repositories: { [repository]: { project } } }, {
    env: userEnv(base), platform: process.platform, home: base,
  });
}

function gitRepo(prefix, project = "stgmt/tokenplan") {
  const root = tempDir(prefix);
  execFileSync("git", ["-C", root, "init", "-q"], { stdio: "ignore" });
  execFileSync("git", ["-C", root, "remote", "add", "origin", `https://github.com/${project}.git`], { stdio: "ignore" });
  return root;
}

describe("setup warning", () => {
  it("warns for a workspace with neither endpoint nor user binding", () => {
    const base = tempDir("spec-setup-empty-");
    const warning = setupWarning({ root: tempDir("spec-setup-workspace-"), env: userEnv(base) });
    assert.match(warning, /SPEC_SETUP_REQUIRED/u);
    assert.match(warning, /user configuration/u);
    assert.match(warning, /registry owner/u);
    assert.match(warning, /docs\/registry-access\.md#owner-administration-api/u);
    assert.doesNotMatch(warning, /Bearer|token-value/u);
  });

  it("warns when the endpoint is configured but the Git origin is not bound", () => {
    const base = tempDir("spec-setup-endpoint-");
    const root = gitRepo("spec-setup-git-");
    const warning = setupWarning({
      root,
      env: userEnv(base, { OMP_SPEC_REGISTRY_URL: "http://127.0.0.1:8650/mcp", OMP_SPEC_REGISTRY_TOKEN: "t" }),
    });
    assert.match(warning, /no project binding for github\.com\/stgmt\/tokenplan/u);
    assert.match(warning, /--project stgmt\/tokenplan/u);
  });

  it("is silent only when both the endpoint and the user binding exist", () => {
    const base = tempDir("spec-setup-bound-");
    const root = gitRepo("spec-setup-bound-git-");
    bind(base, "github.com/stgmt/tokenplan", "stgmt/tokenplan");
    assert.equal(setupWarning({
      root,
      env: userEnv(base, { OMP_SPEC_REGISTRY_URL: "http://127.0.0.1:8650/mcp", OMP_SPEC_REGISTRY_TOKEN: "t" }),
    }), "");
  });

  it("does not treat an unrelated MCP server as the registry endpoint", () => {
    const base = tempDir("spec-setup-unrelated-");
    const root = tempDir("spec-setup-unrelated-ws-");
    writeFileSync(path.join(root, ".mcp.json"), JSON.stringify({
      mcpServers: { github: { type: "http", url: "https://api.github.com/mcp" } },
    }));
    const warning = setupWarning({ root, env: userEnv(base) });
    assert.match(warning, /OMP_SPEC_REGISTRY_URL is not set/u);
  });

  it("honours a host-specific endpoint verdict but still needs the user binding", () => {
    const base = tempDir("spec-setup-host-");
    const root = gitRepo("spec-setup-host-git-");
    assert.match(setupWarning({ root, env: userEnv(base), configured: false }), /SPEC_SETUP_REQUIRED/u);
  });

  it("still asks for a token when the endpoint is configured", () => {
    const base = tempDir("spec-setup-token-");
    const root = gitRepo("spec-setup-token-git-");
    const missingToken = setupWarning({
      root,
      env: userEnv(base, { OMP_SPEC_REGISTRY_URL: "http://127.0.0.1:8650/mcp" }),
      configured: true,
    });
    assert.match(missingToken, /OMP_SPEC_REGISTRY_TOKEN is not set/u);
    assert.match(missingToken, /registry owner/u);
    assert.match(missingToken, /docs\/registry-access\.md#owner-administration-api/u);
    const env = userEnv(base, { OMP_SPEC_REGISTRY_URL: "http://127.0.0.1:8650/mcp", OMP_SPEC_REGISTRY_TOKEN: "t" });
    assert.match(setupWarning({ root, env, configured: true }), /SPEC_SETUP_REQUIRED/u);
    bind(base, "github.com/stgmt/tokenplan", "stgmt/tokenplan");
    assert.equal(setupWarning({ root, env, configured: true }), "");
    assert.match(setupWarning({ root, env: userEnv(base), configured: false }), /not configured for this host/u);
  });

  it("registers one session_start message on the OMP extension API", () => {
    const handlers = new Map();
    const sent = [];
    const pi = {
      on(name, handler) { handlers.set(name, handler); },
      sendMessage(message, options) { sent.push({ message, options }); },
    };
    assert.equal(registerSetupWarning(pi, { root: tempDir("spec-setup-omp-"), env: {}, configured: false }), true);
    handlers.get("session_start")();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].message.customType, "spec-setup");
    assert.match(sent[0].message.content, /SPEC_SETUP_REQUIRED/u);
    assert.equal(sent[0].options.deliverAs, "nextTurn");
  });

  it("never throws when the host has no sendMessage", () => {
    const handlers = new Map();
    const pi = { on: (name, handler) => handlers.set(name, handler) };
    registerSetupWarning(pi, { root: tempDir("spec-setup-omp2-"), env: {}, configured: false });
    assert.doesNotThrow(() => handlers.get("session_start")());
  });
});

describe("binding advice", () => {
  it("names the project implied by the origin remote without a record", () => {
    const base = tempDir("spec-setup-remote-base-");
    const root = gitRepo("spec-setup-remote-");
    const warning = setupWarning({
      root,
      env: userEnv(base, { OMP_SPEC_REGISTRY_URL: "http://127.0.0.1:8650/mcp", OMP_SPEC_REGISTRY_TOKEN: "t" }),
    });
    assert.match(warning, /--project stgmt\/tokenplan/u);
    assert.doesNotMatch(warning, /"project":"stgmt\/tokenplan"/u);
  });

  it("tells the user to configure a Git origin when none can be read", () => {
    const warning = setupWarning({ root: tempDir("spec-setup-noremote-"), env: {}, configured: true });
    assert.match(warning, /configure a Git origin/iu);
  });

  it("parses https, ssh and scp-style remotes and refuses local paths", () => {
    assert.equal(projectIdentityFromRemote("https://github.com/stgmt/tokenplan.git"), "stgmt/tokenplan");
    assert.equal(projectIdentityFromRemote("https://github.com/stgmt/tokenplan"), "stgmt/tokenplan");
    assert.equal(projectIdentityFromRemote("git@github.com:stgmt/tokenplan.git"), "stgmt/tokenplan");
    assert.equal(projectIdentityFromRemote("ssh://git@github.com/stgmt/tokenplan"), "stgmt/tokenplan");
    assert.equal(projectIdentityFromRemote("C:\\repos\\tokenplan"), null);
    assert.equal(projectIdentityFromRemote("https://github.com/onlyowner"), null);
    assert.equal(projectIdentityFromRemote(""), null);
    assert.equal(projectIdentityFromRemote("file:///srv/git/tokenplan.git"), null);
  });

  it("keeps the PROJECT_REQUIRED refusal pointed at the user config", () => {
    const root = gitRepo("spec-setup-refusal-", "stgmt/tokenplan");
    const message = projectRequiredMessage(root);
    assert.match(message, /^PROJECT_REQUIRED: /u);
    assert.match(message, /--project stgmt\/tokenplan/u);
    assert.match(message, /user configuration/u);
    assert.doesNotMatch(message, /"schema":"omp-spec-kit\/project-binding@1"/u);
  });

  it("skips git entirely for an empty workspace root", () => {
    assert.equal(deriveProjectFromGitRemote(""), null);
    assert.equal(deriveProjectFromGitRemote(undefined), null);
  });
});
