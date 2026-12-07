import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { deriveProjectFromGitRemote, projectIdentityFromRemote, projectRequiredMessage } from "../../../src/enforcement/project-binding.js";
import { registerSetupWarning, setupWarning } from "../../../src/enforcement/setup-warning.js";

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeRecord(root, project = "stgmt/alpha") {
  mkdirSync(path.join(root, ".omp-spec-kit"), { recursive: true });
  writeFileSync(
    path.join(root, ".omp-spec-kit", "project.json"),
    JSON.stringify({ schema: "omp-spec-kit/project-binding@1", project }),
  );
}

describe("setup warning", () => {
  it("warns for a workspace with neither endpoint nor project record", () => {
    const warning = setupWarning({ root: tempDir("spec-setup-empty-"), env: {} });
    assert.match(warning, /SPEC_SETUP_REQUIRED/u);
    assert.match(warning, /no project selection record/u);
    assert.doesNotMatch(warning, /Bearer|token-value/u);
  });

  it("still warns when the endpoint is configured but the workspace has no project record", () => {
    const root = tempDir("spec-setup-endpoint-only-");
    const warning = setupWarning({
      root,
      env: { OMP_SPEC_REGISTRY_URL: "http://127.0.0.1:8650/mcp", OMP_SPEC_REGISTRY_TOKEN: "t" },
    });
    assert.match(warning, /SPEC_SETUP_REQUIRED/u);
    assert.match(warning, /no project selection record/u);
    assert.ok(warning.includes('spec_repo {"action":"bindings"}'));
  });

  it("warns when only the .mcp.json entry exists and no project record does", () => {
    const root = tempDir("spec-setup-hosted-");
    writeFileSync(
      path.join(root, ".mcp.json"),
      JSON.stringify({ mcpServers: { "omp-spec-kit": { type: "http", url: "http://127.0.0.1:8650/mcp" } } }),
    );
    const warning = setupWarning({ root, env: {} });
    assert.match(warning, /SPEC_SETUP_REQUIRED/u);
    assert.match(warning, /no project selection record/u);
  });

  it("stays silent only when the endpoint and the project record are both present", () => {
    const root = tempDir("spec-setup-bound-");
    writeFileSync(
      path.join(root, ".mcp.json"),
      JSON.stringify({ mcpServers: { "omp-spec-kit": { type: "http", url: "http://127.0.0.1:8650/mcp" } } }),
    );
    writeRecord(root);
    assert.equal(setupWarning({ root, env: {} }), "");

    const envRoot = tempDir("spec-setup-bound-env-");
    writeRecord(envRoot);
    assert.equal(
      setupWarning({ root: envRoot, env: { OMP_SPEC_REGISTRY_URL: "http://127.0.0.1:8650/mcp", OMP_SPEC_REGISTRY_TOKEN: "t" } }),
      "",
    );
  });

  it("does not treat an unrelated MCP server as the registry endpoint", () => {
    const root = tempDir("spec-setup-unrelated-");
    writeFileSync(
      path.join(root, ".mcp.json"),
      JSON.stringify({ mcpServers: { github: { type: "http", url: "https://api.github.com/mcp" } } }),
    );
    const warning = setupWarning({ root, env: {} });
    assert.match(warning, /SPEC_SETUP_REQUIRED/u);
    assert.match(warning, /OMP_SPEC_REGISTRY_URL is not set/u);
  });

  it("warns for a local corpus with no endpoint and no record", () => {
    const root = tempDir("spec-setup-local-");
    mkdirSync(path.join(root, ".specs", "demo"), { recursive: true });
    const warning = setupWarning({ root, env: {} });
    assert.match(warning, /OMP_SPEC_REGISTRY_URL is not set/u);
  });

  it("honors a host-specific endpoint verdict but still needs the record", () => {
    const unbound = tempDir("spec-setup-host-");
    const warning = setupWarning({ root: unbound, env: {}, configured: true });
    assert.match(warning, /SPEC_SETUP_REQUIRED/u);
    assert.match(warning, /no project selection record/u);

    const bound = tempDir("spec-setup-host-bound-");
    writeRecord(bound);
    assert.equal(setupWarning({ root: bound, env: {}, configured: true }), "");
    assert.match(setupWarning({ root: unbound, env: {}, configured: false }), /not configured for this host/u);
  });

  it("never tells the user to restart a session to change project", () => {
    const warning = setupWarning({ root: tempDir("spec-setup-restart-"), env: {} });
    assert.doesNotMatch(warning, /restart the session/iu);
    assert.match(warning, /no restart is needed/u);
  });

  it("registers one session_start message on the OMP extension API", () => {
    const handlers = new Map();
    const sent = [];
    const pi = {
      on(name, handler) {
        handlers.set(name, handler);
      },
      sendMessage(message, options) {
        sent.push({ message, options });
      },
    };
    assert.equal(registerSetupWarning(pi, { root: tempDir("spec-setup-omp-"), env: {}, configured: false }), true);
    handlers.get("session_start")();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].message.customType, "spec-setup");
    assert.match(sent[0].message.content, /SPEC_SETUP_REQUIRED/u);
    assert.equal(sent[0].options.deliverAs, "nextTurn");
  });

  it("evaluates the message against the session workspace from ctx", () => {
    const handlers = new Map();
    const sent = [];
    const bound = tempDir("spec-setup-omp-ctx-");
    writeRecord(bound);
    const pi = {
      on(name, handler) {
        handlers.set(name, handler);
      },
      sendMessage(message) {
        sent.push(message);
      },
    };
    registerSetupWarning(pi, { root: tempDir("spec-setup-omp-other-"), env: {}, configured: true });
    handlers.get("session_start")({}, { cwd: bound });
    assert.equal(sent.length, 0);
  });

  it("never throws when the host has no sendMessage", () => {
    const handlers = new Map();
    const pi = { on: (name, handler) => handlers.set(name, handler) };
    registerSetupWarning(pi, { root: tempDir("spec-setup-omp2-"), env: {}, configured: false });
    assert.doesNotThrow(() => handlers.get("session_start")());
  });
});

function gitRepo(prefix) {
  const root = tempDir(prefix);
  execFileSync("git", ["-C", root, "init", "-q"], { stdio: "ignore" });
  return root;
}

describe("binding record advice", () => {
  it("names the identity implied by the origin remote instead of prescribing a bind call", () => {
    const root = gitRepo("spec-setup-remote-");
    execFileSync("git", ["-C", root, "remote", "add", "origin", "https://github.com/stgmt/tokenplan.git"], { stdio: "ignore" });
    const warning = setupWarning({
      root,
      env: { OMP_SPEC_REGISTRY_URL: "http://127.0.0.1:8650/mcp", OMP_SPEC_REGISTRY_TOKEN: "t" },
    });
    assert.match(warning, /"project":"stgmt\/tokenplan"/u);
    assert.match(warning, /already listed as active/u);
    assert.match(warning, /spec_repo \{"action":"bindings"\}/u);
  });

  it("keeps the tokenless first step when no remote can be read", () => {
    const warning = setupWarning({ root: tempDir("spec-setup-noremote-"), env: {}, configured: true });
    assert.match(warning, /Check spec_repo \{"action":"bindings"\} first/u);
    assert.match(warning, /bind with a fine-grained PAT only when the project is absent/u);
  });

  it("parses https, ssh and scp-style remotes", () => {
    assert.equal(projectIdentityFromRemote("https://github.com/stgmt/tokenplan.git"), "stgmt/tokenplan");
    assert.equal(projectIdentityFromRemote("https://github.com/stgmt/tokenplan"), "stgmt/tokenplan");
    assert.equal(projectIdentityFromRemote("git@github.com:stgmt/tokenplan.git"), "stgmt/tokenplan");
    assert.equal(projectIdentityFromRemote("ssh://git@github.com/stgmt/tokenplan"), "stgmt/tokenplan");
    assert.equal(projectIdentityFromRemote("C:\\repos\\tokenplan"), null);
    assert.equal(projectIdentityFromRemote("https://github.com/onlyowner"), null);
    assert.equal(projectIdentityFromRemote(""), null);
  });

  it("returns null for scheme-shaped remotes the URL parser rejects", () => {
    assert.equal(projectIdentityFromRemote("http://"), null);
    assert.equal(projectIdentityFromRemote("https://"), null);
  });

  it("refuses local and mirror schemes that name no registry project", () => {
    assert.equal(projectIdentityFromRemote("file:///srv/git/tokenplan.git"), null);
    assert.equal(projectIdentityFromRemote("file:///E:/repos/team/tokenplan.git"), null);
    assert.equal(projectIdentityFromRemote("git://github.com/stgmt/tokenplan.git"), null);
    assert.equal(projectIdentityFromRemote("http://github.com/stgmt/tokenplan.git"), null);
  });

  it("skips git entirely for an empty workspace root", () => {
    assert.equal(deriveProjectFromGitRemote(""), null);
    assert.equal(deriveProjectFromGitRemote(undefined), null);
  });

  it("omits the record advice when the record exists but the endpoint does not", () => {
    const root = tempDir("spec-setup-record-only-");
    writeRecord(root);
    const warning = setupWarning({ root, env: {}, configured: false });
    assert.match(warning, /not configured for this host/u);
    assert.ok(!warning.includes('spec_repo {"action":"bindings"}'), "no record advice for a bound workspace");
  });

  it("keeps the refusal intact when the origin remote is unparsable", () => {
    const root = gitRepo("spec-setup-badremote-");
    execFileSync("git", ["-C", root, "remote", "add", "origin", "http://"], { stdio: "ignore" });
    const message = projectRequiredMessage(root);
    assert.match(message, /^PROJECT_REQUIRED: /u);
    assert.match(message, /owner\/project/u);
  });

  it("carries the same tokenless first step into the PROJECT_REQUIRED refusal", () => {
    const root = gitRepo("spec-setup-refusal-");
    execFileSync("git", ["-C", root, "remote", "add", "origin", "git@github.com:stgmt/tokenplan.git"], { stdio: "ignore" });
    const message = projectRequiredMessage(root);
    assert.match(message, /^PROJECT_REQUIRED: /u);
    assert.match(message, /"project":"stgmt\/tokenplan"/u);
    assert.match(message, /no token or bind call is needed/u);
  });
});
