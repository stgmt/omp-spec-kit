import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { mergeClaudeMcpConfig, mergeOmpMcpConfig, parseHostArgs } from "../../../scripts/install-host.mjs";
import { readUserConfig, userConfigPath } from "../../../src/enforcement/user-config.js";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "spec-install-host-"));
  tempDirs.push(dir);
  return dir;
}

function gitWorkspace(project = "acme/gamma") {
  const root = tempDir();
  const remote = `https://github.com/${project}.git`;
  const git = (args) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(git(["init", "-q"]).status, 0);
  assert.equal(git(["remote", "add", "origin", remote]).status, 0);
  return { root, remote: remote.replace(/^https:\/\//u, "").replace(/\.git$/u, "") };
}

function installerEnv(base) {
  return {
    ...process.env,
    APPDATA: path.join(base, "appdata"),
    XDG_CONFIG_HOME: path.join(base, "config"),
    USERPROFILE: base,
    HOME: base,
  };
}

function configAt(base) {
  return userConfigPath({ env: installerEnv(base), home: base, platform: process.platform });
}

describe("install-host CLI", () => {
  it("parses the Claude host and validates the endpoint", () => {
    const parsed = parseHostArgs(
      ["--host", "claude", "--url", "http://127.0.0.1:8650/mcp", "--project", "stgmt/alpha"],
      {},
    );
    assert.equal(parsed.host, "claude");
    assert.equal(parsed.url, "http://127.0.0.1:8650/mcp");
    assert.equal(parsed.token, null);
    assert.equal(parsed.project, "stgmt/alpha");
    assert.throws(
      () => parseHostArgs(["--host", "claude", "--url", "http://x", "--project", "stgmt/alpha"], {}),
      /ending in \/mcp/u,
    );
    assert.throws(
      () => parseHostArgs(["--host", "claude", "--url", "http://127.0.0.1:8650/mcp", "--token", "t", "--project", "stgmt/alpha"], {}),
      /not written to Claude config/u,
    );
    assert.throws(() => parseHostArgs(["--host", "nope", "--project", "stgmt/alpha"], {}), /--host must be/u);
  });

  it("requires an explicit project and never falls back to an environment variable", () => {
    const argv = ["--host", "claude", "--url", "http://127.0.0.1:8650/mcp"];
    assert.equal(parseHostArgs(argv, {}).project, null, "the config applies only after resolution");
    assert.throws(
      () => parseHostArgs([...argv, "--project", "E:/repos/omp-spec-kit"], {}),
      /owner\/project registry identity/u,
    );
  });

  it("merges one server into an existing .mcp.json without a token or a project header", () => {
    const dir = tempDir();
    const configPath = path.join(dir, ".mcp.json");
    writeFileSync(configPath, JSON.stringify({ mcpServers: { other: { type: "stdio", command: "x" } } }));
    mergeClaudeMcpConfig({ configPath, url: "http://127.0.0.1:8650/mcp" });
    const text = readFileSync(configPath, "utf8");
    const config = JSON.parse(text);
    assert.deepEqual(Object.keys(config.mcpServers).sort(), ["omp-spec-kit", "other"]);
    assert.equal(config.mcpServers["omp-spec-kit"].type, "http");
    assert.deepEqual(Object.keys(config.mcpServers["omp-spec-kit"].headers), ["Authorization"]);
    assert.equal(config.mcpServers["omp-spec-kit"].headers.Authorization, "Bearer ${OMP_SPEC_REGISTRY_TOKEN}");
    assert.equal(config.mcpServers.other.command, "x");
    assert.doesNotMatch(text, /X-Spec-Project/u);
    if (process.platform !== "win32") {
      assert.equal(statSync(configPath).mode & 0o777, 0o600);
      assert.equal(statSync(`${configPath}.bak`).mode & 0o777, 0o600);
    }
  });

  it("writes the project into the canonical user config, not the workspace", () => {
    const base = tempDir();
    const workspace = gitWorkspace("acme/gamma");
    const configPath = path.join(base, "mcp.json");
    const installer = spawnSync(
      process.execPath,
      [
        path.join(repositoryRoot, "scripts", "install-host.mjs"),
        "--host", "omp",
        "--url", "http://127.0.0.1:8650/mcp",
        "--project", "acme/gamma",
        "--workspace", workspace.root,
        "--config", configPath,
      ],
      { cwd: repositoryRoot, encoding: "utf8", timeout: 120_000, env: installerEnv(base) },
    );
    assert.equal(installer.status, 0, installer.stderr || installer.stdout);
    const config = JSON.parse(readFileSync(configAt(base), "utf8"));
    assert.deepEqual(config.repositories[workspace.remote], { project: "acme/gamma" });
    assert.equal(existsSync(path.join(workspace.root, ".omp-spec-kit", "project.json")), false);

    const written = JSON.parse(readFileSync(configPath, "utf8"));
    assert.equal(written.mcpServers["omp-spec-kit"].type, "http");
    assert.equal(written.mcpServers["omp-spec-kit"].url, "http://127.0.0.1:8650/mcp");
    assert.deepEqual(written.mcpServers["omp-spec-kit"].headers, {
      Authorization: "Bearer ${OMP_SPEC_REGISTRY_TOKEN}",
    });
  });

  it("migrates an existing repo-local record during installation", () => {
    const base = tempDir();
    const workspace = gitWorkspace("acme/legacy");
    const legacyDir = path.join(workspace.root, ".omp-spec-kit");
    // Create the repo-local legacy record that the previous release wrote.
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(path.join(legacyDir, "project.json"), JSON.stringify({ schema: "omp-spec-kit/project-binding@1", project: "acme/legacy" }));
    const installer = spawnSync(
      process.execPath,
      [
        path.join(repositoryRoot, "scripts", "install-host.mjs"),
        "--host", "omp",
        "--url", "http://127.0.0.1:8650/mcp",
        "--project", "acme/legacy",
        "--workspace", workspace.root,
        "--config", path.join(base, "mcp.json"),
      ],
      { cwd: repositoryRoot, encoding: "utf8", timeout: 120_000, env: installerEnv(base) },
    );
    assert.equal(installer.status, 0, installer.stderr || installer.stdout);
    assert.equal(existsSync(path.join(legacyDir, "project.json")), false);
    const config = JSON.parse(readFileSync(configAt(base), "utf8"));
    assert.deepEqual(config.repositories[workspace.remote], { project: "acme/legacy" });
  });

  it("merges the OMP native server without dropping the servers already configured", () => {
    const configPath = path.join(tempDir(), "agent", "mcp.json");
    mergeOmpMcpConfig({ configPath, url: "http://127.0.0.1:8650/mcp" });
    const first = JSON.parse(readFileSync(configPath, "utf8"));
    first.mcpServers.other = { command: "npx", args: ["-y", "other"] };
    writeFileSync(configPath, JSON.stringify(first, null, 2));
    mergeOmpMcpConfig({ configPath, url: "http://127.0.0.1:8650/mcp" });
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    assert.deepEqual(Object.keys(config.mcpServers).sort(), ["omp-spec-kit", "other"]);
    assert.equal(config.mcpServers.other.command, "npx");
  });

  it("refuses to install without an explicit project", () => {
    const workspace = gitWorkspace();
    const installer = spawnSync(
      process.execPath,
      [
        path.join(repositoryRoot, "scripts", "install-host.mjs"),
        "--host", "omp",
        "--url", "http://127.0.0.1:8650/mcp",
        "--workspace", workspace.root,
      ],
      {
        cwd: repositoryRoot,
        encoding: "utf8",
        timeout: 120_000,
        env: {
          ...process.env,
          APPDATA: path.join(workspace.root, "appdata"),
          XDG_CONFIG_HOME: path.join(workspace.root, "config"),
        },
      },
    );
    assert.equal(installer.status, 1);
    assert.match(installer.stderr, /--project owner\/project is required/u);
  });
});