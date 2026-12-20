import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const pluginUrl = pathToFileURL(path.join(repositoryRoot, "src", "hosts", "opencode", "plugin.mjs")).href;
const setupUrl = pathToFileURL(path.join(repositoryRoot, "src", "hosts", "opencode", "setup.mjs")).href;
const classifierUrl = pathToFileURL(path.join(repositoryRoot, "src", "enforcement", "classifier.js")).href;
const { createGuard } = await import(pluginUrl);
const { OmpSpecKitSetup, opencodeConfigured } = await import(setupUrl);
const { classifyToolCall } = await import(classifierUrl);
const { writeUserConfig } = await import(pathToFileURL(path.join(repositoryRoot, "src", "enforcement", "user-config.js")).href);

const SCENARIO_FEATURE = "Feature: Foo\n  @story:US-1\n  Rule: Foo\n    Actor: Reader\n    Goal: Read Foo\n    Benefit: See the result\n    @spec-ready @feature1 @id:SCEN-foo\n    Scenario: Foo works\n      Given a foo\n      When it is opened\n      Then the result is visible\n";

let projectDir;
let opencodeConfig;
let configRoot;
let previousEnv;

before(() => {
  configRoot = mkdtempSync(path.join(tmpdir(), "omp-spec-kit-opencode-config-"));
  previousEnv = { APPDATA: process.env.APPDATA, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  process.env.APPDATA = configRoot;
  process.env.XDG_CONFIG_HOME = configRoot;
  projectDir = mkdtempSync(path.join(tmpdir(), "omp-spec-kit-opencode-"));
  execFileSync("git", ["-C", projectDir, "init", "-q"], { stdio: "ignore" });
  execFileSync("git", ["-C", projectDir, "remote", "add", "origin", "https://github.com/demo/foo.git"], { stdio: "ignore" });
  writeUserConfig({ repositories: { "github.com/demo/foo": { project: "demo/foo" } } }, {
    env: process.env, platform: process.platform, home: configRoot,
  });
  mkdirSync(path.join(projectDir, ".specs", "foo"), { recursive: true });
  mkdirSync(path.join(projectDir, "src"), { recursive: true });
  writeFileSync(path.join(projectDir, ".specs", "foo", "foo.md"), "# Foo\n");
  writeFileSync(path.join(projectDir, ".specs", "foo", "foo-user-stories.feature"), SCENARIO_FEATURE);
  writeFileSync(path.join(projectDir, "src", "app.js"), "export const x = 1;\n");
  opencodeConfig = path.join(projectDir, "opencode.json");
  writeFileSync(
    opencodeConfig,
    JSON.stringify({ mcp: { "spec-registry": { type: "remote", url: "http://127.0.0.1:8650/mcp" } } }),
  );
});

after(() => {
  rmSync(projectDir, { recursive: true, force: true });
  rmSync(configRoot, { recursive: true, force: true });
  if (previousEnv.APPDATA === undefined) delete process.env.APPDATA;
  else process.env.APPDATA = previousEnv.APPDATA;
  if (previousEnv.XDG_CONFIG_HOME === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = previousEnv.XDG_CONFIG_HOME;
});

function guard(config = { registryServer: "spec-registry", opencodeConfigPath: opencodeConfig }) {
  return createGuard({ directory: projectDir, config, classifier: classifyToolCall });
}

async function call(hook, tool, args) {
  await hook["tool.execute.before"]({ tool, sessionID: "s", callID: "c" }, { args });
}

describe("OpenCode spec guard", () => {
  it("blocks a direct write inside .specs", async () => {
    await assert.rejects(call(guard(), "write", { filePath: ".specs/foo/foo.md", content: "x" }), /RAW_SPEC_WRITE/u);
  });

  it("blocks an edit through an absolute .specs path", async () => {
    const target = path.join(projectDir, ".specs", "foo", "foo.md");
    await assert.rejects(call(guard(), "edit", { filePath: target, oldString: "a", newString: "b" }), /RAW_SPEC_WRITE/u);
  });

  it("redirects a direct read of .specs to the MCP surface", async () => {
    await assert.rejects(call(guard(), "read", { filePath: ".specs/foo/foo.md" }), /SPEC_READ_REDIRECT/u);
  });

  it("blocks a shell command that mentions .specs", async () => {
    await assert.rejects(call(guard(), "bash", { command: "cat .specs/foo/foo.md" }), /RAW_SPEC_WRITE/u);
  });

  it("blocks a patch that targets .specs", async () => {
    const patchText = "*** Begin Patch\n*** Update File: .specs/foo/foo.md\n@@\n-a\n+b\n*** End Patch";
    await assert.rejects(call(guard(), "patch", { patchText }), /RAW_SPEC_WRITE/u);
  });

  it("blocks a mutating call with no target", async () => {
    await assert.rejects(call(guard(), "write", { content: "x" }), /TARGET_INDETERMINATE/u);
  });

  it("allows an ordinary write outside .specs", async () => {
    await call(guard(), "write", { filePath: "src/app.js", content: "export const x = 2;\n" });
  });

  it("allows spec_patch from the registry server and attaches this workspace's project", async () => {
    const output = { args: { spec: "foo", intent: "patch", operations: [] } };
    await guard()["tool.execute.before"]({ tool: "spec-registry_spec_patch", sessionID: "s", callID: "c" }, output);
    assert.equal(output.args.project, "demo/foo", "the session workspace record is the per-call project");
    assert.equal(output.args.spec, "foo", "the call's own arguments survive the rewrite");
  });

  it("keeps an explicit project argument instead of the workspace record", async () => {
    const output = { args: { spec: "foo", intent: "patch", operations: [], project: "other/project" } };
    await guard()["tool.execute.before"]({ tool: "spec-registry_spec_patch", sessionID: "s", callID: "c" }, output);
    assert.equal(output.args.project, "other/project");
  });

  it("refuses a spec call when the workspace has no project record", async () => {
    const unboundDir = mkdtempSync(path.join(tmpdir(), "omp-spec-kit-opencode-unbound-"));
    const unbound = guard({ registryServer: "spec-registry", opencodeConfigPath: opencodeConfig });
    const withoutRecord = createGuard({
      directory: unboundDir,
      config: { registryServer: "spec-registry", opencodeConfigPath: opencodeConfig },
      classifier: classifyToolCall,
    });
    assert.ok(unbound, "the bound guard still constructs");
    await assert.rejects(
      withoutRecord["tool.execute.before"](
        { tool: "spec-registry_spec_patch", sessionID: "s", callID: "c" },
        { args: { spec: "foo", intent: "patch", operations: [] } },
      ),
      /PROJECT_REQUIRED/u,
    );
  });

  it("leaves a non-spec tool call untouched", async () => {
    const output = { args: { command: "echo hi" } };
    await guard()["tool.execute.before"]({ tool: "bash", sessionID: "s", callID: "c" }, output);
    assert.deepEqual(output.args, { command: "echo hi" }, "no project is attached outside the spec surface");
  });

  it("blocks spec_patch from the retired local stdio server", async () => {
    await assert.rejects(
      call(guard(), "omp-spec-kit_spec_patch", { spec: "foo" }),
      /UNREGISTERED_AUTHORING_CALL/u,
    );
  });

  it("blocks the bare short name", async () => {
    await assert.rejects(call(guard(), "spec_patch", { spec: "foo" }), /UNREGISTERED_AUTHORING_CALL/u);
  });

  it("allows a scenario-authoring patch", async () => {
    const operations = [
      { kind: "replace_document", document: "foo-user-stories.feature", content: SCENARIO_FEATURE.replace("the result is visible", "the updated result is visible") },
    ];
    await call(guard(), "spec-registry_spec_patch", { spec: "foo", intent: "patch", operations });
  });

  it("refuses to start when the registry transport is local", () => {
    const localConfig = path.join(projectDir, "local.json");
    writeFileSync(localConfig, JSON.stringify({ mcp: { "spec-registry": { type: "local", command: ["node", "server.js"] } } }));
    assert.throws(
      () => createGuard({ directory: projectDir, config: { registryServer: "spec-registry", opencodeConfigPath: localConfig }, classifier: classifyToolCall }),
      /type remote/u,
    );
  });

  it("refuses to start without a guard config", () => {
    assert.throws(() => createGuard({ directory: projectDir, config: {}, classifier: classifyToolCall }), /registryServer/u);
  });

  it("refuses to start without a classifier", () => {
    assert.throws(() => createGuard({ directory: projectDir, config: { registryServer: "spec-registry" } }), /classifier is required/u);
  });
});

describe("OpenCode setup reporter", () => {
  it("injects the warning into the first chat message when the host is not configured", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "omp-spec-kit-opencode-home-"));
    const directory = mkdtempSync(path.join(tmpdir(), "omp-spec-kit-opencode-project-"));
    try {
      assert.equal(opencodeConfigured({ home }), false);
      const plugin = await OmpSpecKitSetup({ directory, home });
      const first = { parts: [] };
      await plugin["chat.message"]({ sessionID: "s" }, first);
      assert.equal(first.parts.length, 1);
      assert.match(first.parts[0].text, /SPEC_SETUP_REQUIRED/u);
      assert.match(first.parts[0].text, /registry owner/u);
      const second = { parts: [] };
      await plugin["chat.message"]({ sessionID: "s" }, second);
      assert.equal(second.parts.length, 0, "the warning is emitted once per session");
      await plugin.event({ event: { type: "session.created" } });
      const third = { parts: [] };
      await plugin["chat.message"]({ sessionID: "s" }, third);
      assert.equal(third.parts.length, 1, "a new session re-arms the warning");
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("stays silent only when opencode.json declares the remote registry and the workspace is bound", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "omp-spec-kit-opencode-home2-"));
    const directory = mkdtempSync(path.join(tmpdir(), "omp-spec-kit-opencode-project2-"));
    const previousAppData = process.env.APPDATA;
    const previousXdg = process.env.XDG_CONFIG_HOME;
    try {
      mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
      writeFileSync(
        path.join(home, ".config", "opencode", "spec-kit-guard.json"),
        JSON.stringify({ registryServer: "spec-registry" }),
      );
      writeFileSync(
        path.join(home, ".config", "opencode", "opencode.json"),
        JSON.stringify({ mcp: { "spec-registry": { type: "remote", url: "http://127.0.0.1:8650/mcp" } } }),
      );
      assert.equal(opencodeConfigured({ home }), true);
      execFileSync("git", ["-C", directory, "init", "-q"], { stdio: "ignore" });
      execFileSync("git", ["-C", directory, "remote", "add", "origin", "https://github.com/demo/foo.git"], { stdio: "ignore" });
      process.env.APPDATA = home;
      process.env.XDG_CONFIG_HOME = home;
      const unbound = { parts: [] };
      await (await OmpSpecKitSetup({ directory, home }))["chat.message"]({ sessionID: "s" }, unbound);
      assert.equal(unbound.parts.length, 1, "a configured endpoint without a binding still warns");
      assert.match(unbound.parts[0].text, /no project binding/u);

      writeUserConfig({ repositories: { "github.com/demo/foo": { project: "demo/foo" } } }, {
        env: process.env, platform: process.platform, home,
      });
      const boundWithoutToken = { parts: [] };
      await (await OmpSpecKitSetup({ directory, home }))["chat.message"]({ sessionID: "s" }, boundWithoutToken);
      assert.equal(boundWithoutToken.parts.length, 1);
      assert.match(boundWithoutToken.parts[0].text, /OMP_SPEC_REGISTRY_TOKEN is not set/u);
      assert.match(boundWithoutToken.parts[0].text, /registry owner/u);
      const previousToken = process.env.OMP_SPEC_REGISTRY_TOKEN;
      process.env.OMP_SPEC_REGISTRY_TOKEN = "not-a-real-token";
      const bound = { parts: [] };
      await (await OmpSpecKitSetup({ directory, home }))["chat.message"]({ sessionID: "s" }, bound);
      assert.equal(bound.parts.length, 0, "a bound workspace needs no setup message");
      if (previousToken === undefined) delete process.env.OMP_SPEC_REGISTRY_TOKEN;
      else process.env.OMP_SPEC_REGISTRY_TOKEN = previousToken;
    } finally {
      if (previousAppData === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = previousAppData;
      if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previousXdg;
      rmSync(home, { recursive: true, force: true });
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
