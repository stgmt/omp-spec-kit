import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { mergeClaudeMcpConfig, mergeOmpMcpConfig, parseHostArgs } from "../../../scripts/install-host.mjs";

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
const userRoot = tempDir();
const userEnv = { APPDATA: userRoot, XDG_CONFIG_HOME: userRoot, HOME: userRoot, USERPROFILE: userRoot };

describe("install-host CLI", () => {
  it("parses the Claude host and validates the endpoint", () => {
    const parsed = parseHostArgs(
      ["--host", "claude", "--url", "http://127.0.0.1:8650/mcp", "--project", "stgmt/alpha"],
      userEnv,
    );
    assert.equal(parsed.host, "claude");
    assert.equal(parsed.url, "http://127.0.0.1:8650/mcp");
    assert.equal(parsed.token, null);
    assert.equal(parsed.project, "stgmt/alpha");
    assert.throws(
      () => parseHostArgs(["--host", "claude", "--url", "http://x", "--project", "stgmt/alpha"], userEnv),
      /ending in \/mcp/u,
    );
    assert.throws(
      () => parseHostArgs(["--host", "claude", "--url", "http://127.0.0.1:8650/mcp", "--token", "t", "--project", "stgmt/alpha"], userEnv),
      /not written to Claude config/u,
    );
    assert.throws(() => parseHostArgs(["--host", "nope", "--project", "stgmt/alpha"], userEnv), /--host must be/u);
  });

  it("accepts no project and ignores a leftover global project variable", () => {
    const argv = ["--host", "claude", "--url", "http://127.0.0.1:8650/mcp"];
    assert.equal(parseHostArgs(argv, userEnv).project, null);
    assert.equal(parseHostArgs(argv, { ...userEnv, OMP_SPEC_PROJECT: "stgmt/omp-spec-kit" }).project, null);
    // A filesystem path is not a registry identity.
    assert.throws(
      () => parseHostArgs([...argv, "--project", "E:/repos/omp-spec-kit"], userEnv),
      /owner\/project registry identity/u,
    );
  });
  it("uses the user registry before the environment and preserves repository preferences", () => {
    const root = tempDir();
    const env = { APPDATA: root, XDG_CONFIG_HOME: root, HOME: root, USERPROFILE: root, OMP_SPEC_REGISTRY_URL: "https://env.example/mcp" };
    const configPath = path.join(root, "omp-spec-kit", "config.json");
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify({ registryUrl: "https://user.example/mcp", repositories: { "github.com/acme/repo": { project: "acme/repo" } } }));
    assert.equal(parseHostArgs(["--host", "claude"], env).url, "https://user.example/mcp");
    const target = path.join(root, "claude.json");
    const result = spawnSync(process.execPath, [path.join(repositoryRoot, "scripts", "install-host.mjs"), "--host", "claude", "--url", "HTTPS://OTHER.EXAMPLE:443/mcp", "--config", target],
      { cwd: repositoryRoot, encoding: "utf8", env: { ...process.env, ...env } });
    assert.equal(result.status, 0, result.stderr);
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    assert.equal(config.registryUrl, "https://other.example/mcp");
    assert.deepEqual(config.repositories, { "github.com/acme/repo": { project: "acme/repo" } });
  });

  it("installs Claude into its configured user directory", () => {
    const root = tempDir();
    const configDir = path.join(root, "claude-user");
    mkdirSync(configDir, { recursive: true });
    const target = path.join(configDir, ".claude.json");
    writeFileSync(target, JSON.stringify({ mcpServers: { other: { type: "http", url: "https://other.example/mcp" } } }));
    const env = { ...process.env, APPDATA: root, XDG_CONFIG_HOME: root, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: configDir };
    const result = spawnSync(process.execPath, [path.join(repositoryRoot, "scripts", "install-host.mjs"), "--host", "claude", "--url", "https://example.com/mcp"],
      { cwd: root, encoding: "utf8", env });
    assert.equal(result.status, 0, result.stderr);
    const config = JSON.parse(readFileSync(target, "utf8"));
    assert.equal(config.mcpServers["omp-spec-kit"].url, "https://example.com/mcp");
    assert.equal(config.mcpServers.other.url, "https://other.example/mcp");
    assert.equal(existsSync(path.join(root, ".claude.json")), false);
  });

  it("rejects a repository-local host target before changing user settings", () => {
    const root = tempDir();
    const env = { ...process.env, APPDATA: root, XDG_CONFIG_HOME: root, HOME: root, USERPROFILE: root };
    const result = spawnSync(process.execPath, [path.join(repositoryRoot, "scripts", "install-host.mjs"), "--host", "claude", "--url", "https://example.com/mcp", "--config", path.join(repositoryRoot, "forbidden-user-config.json")],
      { cwd: repositoryRoot, encoding: "utf8", env });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /inside a Git repository/u);
    assert.equal(existsSync(path.join(root, "omp-spec-kit", "config.json")), false);
  });
  it("rejects a linked path into a repository without creating host or user settings", (t) => {
    const root = tempDir();
    const link = path.join(root, "linked-repository");
    try { symlinkSync(repositoryRoot, link, process.platform === "win32" ? "junction" : "dir"); }
    catch (error) {
      if (["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) return t.skip("directory links unavailable");
      throw error;
    }
    const env = { ...process.env, APPDATA: root, XDG_CONFIG_HOME: root, HOME: root, USERPROFILE: root };
    const result = spawnSync(process.execPath, [path.join(repositoryRoot, "scripts", "install-host.mjs"), "--host", "claude", "--url", "https://example.com/mcp", "--config", path.join(link, "forbidden-user-config.json")],
      { cwd: root, encoding: "utf8", env });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /link or reparse point/u);
    assert.equal(existsSync(path.join(root, "omp-spec-kit", "config.json")), false);
  });

  it("does not touch a host config when the global settings are invalid", () => {
    const root = tempDir();
    const configPath = path.join(root, "omp-spec-kit", "config.json");
    const hostPath = path.join(root, "claude.json");
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, "{invalid");
    writeFileSync(hostPath, '{"other":true}\n');
    const env = { ...process.env, APPDATA: root, XDG_CONFIG_HOME: root, HOME: root, USERPROFILE: root };
    const result = spawnSync(process.execPath, [path.join(repositoryRoot, "scripts", "install-host.mjs"), "--host", "claude", "--url", "https://example.com/mcp", "--config", hostPath],
      { cwd: root, encoding: "utf8", env });
    assert.notEqual(result.status, 0);
    assert.equal(readFileSync(configPath, "utf8"), "{invalid");
    assert.equal(readFileSync(hostPath, "utf8"), '{"other":true}\n');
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
    assert.doesNotMatch(text, /secret-value/u);
    if (process.platform !== "win32") {
      assert.equal(statSync(configPath).mode & 0o777, 0o600);
      assert.equal(statSync(`${configPath}.bak`).mode & 0o777, 0o600);
    }
  });

  it("accepts the Claude host without a token because the config uses an env reference", () => {
    const parsed = parseHostArgs(
      ["--host", "claude", "--url", "http://127.0.0.1:8650/mcp", "--project", "stgmt/alpha"],
      userEnv,
    );
    assert.equal(parsed.host, "claude");
    assert.equal(parsed.token, null);
  });

  it("installs without writing a workspace project record", () => {
    const workspace = tempDir();
    const configPath = path.join(tempDir(), "mcp.json");
    const parsed = parseHostArgs(
      ["--host", "omp", "--url", "http://127.0.0.1:8650/mcp", "--project", "acme/gamma", "--workspace", workspace],
      userEnv,
    );
    assert.equal(parsed.workspace, path.resolve(workspace));
    const installer = spawnSync(
      process.execPath,
      [
        path.join(repositoryRoot, "scripts", "install-host.mjs"),
        "--host", "omp",
        "--url", "http://127.0.0.1:8650/mcp",
        "--workspace", workspace,
        "--config", configPath,
      ],
      { cwd: repositoryRoot, encoding: "utf8", timeout: 120_000,
        env: { ...process.env, ...userEnv, PI_CODING_AGENT_DIR: path.join(tempDir(), "agent"), OMP_PROFILE: "", PI_PROFILE: "" } },
    );
    assert.equal(installer.status, 0, installer.stderr || installer.stdout);
    assert.equal(existsSync(path.join(workspace, ".omp-spec-kit", "project.json")), false);
    // OMP reads its native config, not the plugin `.mcp.json`: the entry must
    // be written there, with an env reference and no removed header.
    const written = JSON.parse(readFileSync(configPath, "utf8"));
    assert.equal(written.mcpServers["omp-spec-kit"].type, "http");
    assert.equal(written.mcpServers["omp-spec-kit"].url, "http://127.0.0.1:8650/mcp");
    assert.deepEqual(written.mcpServers["omp-spec-kit"].headers, {
      Authorization: "Bearer ${OMP_SPEC_REGISTRY_TOKEN}",
    });
    const userConfig = JSON.parse(readFileSync(path.join(userRoot, "omp-spec-kit", "config.json"), "utf8"));
    assert.equal(userConfig.registryUrl, "http://127.0.0.1:8650/mcp");
    assert.equal(Object.hasOwn(userConfig, "token"), false);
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
    const text = readFileSync(configPath, "utf8");
    assert.doesNotMatch(text, /X-Spec-Project/u);
    assert.doesNotMatch(text, /perm-/u);
  });

});
