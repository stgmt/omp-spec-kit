import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import { apply as applyDoctor } from "../../hosts/dsh/omp-spec-kit-dsh/lib/doctor.js";
import { apply as applyGate } from "../../hosts/dsh/omp-spec-kit-dsh/lib/gate.js";
import { SPEC_TOOLS } from "../../hosts/dsh/omp-spec-kit-dsh/lib/tool-names.js";
import { classifyToolCall, createMCPToolName } from "../../src/enforcement/classifier.js";
import { buildKernelGraph } from "../../src/kernel/graph/build.js";
import { parseMarkdownDocument } from "../../src/kernel/parsers/markdown.js";
import { canonicalGitRepository } from "../../src/kernel/repository-identity.js";
import { userConfigPath } from "../../src/enforcement/user-config.js";

const specs = ".specs";
const workspaces = [];
after(() => {
  for (const root of workspaces) rmSync(root, { recursive: true, force: true });
});

describe("DSH release coverage", () => {
  it("binds and unbinds the agent workspace through the doctor commands", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "dsh-doctor-"));
    const configRoot = mkdtempSync(path.join(tmpdir(), "dsh-config-"));
    workspaces.push(root, configRoot);
    execFileSync("git", ["-C", root, "init", "-q"], { stdio: "ignore" });
    execFileSync("git", ["-C", root, "remote", "add", "origin", "https://github.com/stgmt/demo.git"], { stdio: "ignore" });
    const previous = { APPDATA: process.env.APPDATA, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
    process.env.APPDATA = configRoot;
    process.env.XDG_CONFIG_HOME = configRoot;
    try {
      const commands = new Map();
      const ctx = {
        commands: { register: (definition) => commands.set(definition.name, definition) },
        get: () => undefined,
        logger: { info() {}, warn() {} },
      };
      applyDoctor(ctx);
      const messages = [];
      const agent = {
        id: "agent-1",
        session: { header: { cwd: root } },
        inject(message) { messages.push(message); },
      };
      const bind = await commands.get("spec-kit-bind").handler({ agent, rawInput: "stgmt/demo" });
      assert.equal(bind.kind, "success", bind.text);
      const configPath = userConfigPath({ env: process.env, platform: process.platform, home: configRoot });
      assert.equal(existsSync(configPath), true);
      assert.equal(messages.length, 1);
      assert.equal(messages[0].source.kind, "plugin:omp-spec-kit");
      const record = JSON.parse(readFileSync(configPath, "utf8"));
      assert.equal(record.repositories["github.com/stgmt/demo"].project, "stgmt/demo");

      const unbind = await commands.get("spec-kit-unbind").handler({ agent });
      assert.equal(unbind.kind, "success", unbind.text);
      assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")).repositories, {});
      assert.equal(messages.length, 2);
    } finally {
      if (previous.APPDATA === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = previous.APPDATA;
      if (previous.XDG_CONFIG_HOME === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previous.XDG_CONFIG_HOME;
    }
  });

  it("emits one STALE_LOCAL_ID warning and no edge for a retired NFR id", () => {
    const result = buildKernelGraph({ files: [
      { path: `${specs}/demo/NFR.md`, bytes: Buffer.from("# NFR\n\n## NFR-SECURITY-1: Auth\n") },
      { path: `${specs}/demo/TASKS.md`, bytes: Buffer.from("# Tasks\n\n## TASK-1: Work\n\n**Requirements:** NFR-5\n") },
    ] });
    const stale = result.graph.diagnostics.filter((entry) => entry.code === "STALE_LOCAL_ID");
    assert.equal(stale.length, 1);
    assert.equal(stale[0].severity, "WARNING");
    assert.match(stale[0].message, /retired identifier "NFR-5"/u);
    assert.equal(stale[0].localId, "TASK-1");
    assert.equal(result.graph.referenceOccurrences.some((edge) => edge.rawTarget === "NFR-5"), false);
  });

  it("records stale field tokens with exact offsets and never turns NFR-5 into FR-5", () => {
    const text = "# Tasks\n\n## TASK-1: Work\n\n**Requirements:** FR-1, NFR-5, AC-2.1\n- NFR-6\n";
    const parsed = parseMarkdownDocument({ path: `${specs}/demo/TASKS.md`, documentKind: "TASKS", text });
    assert.deepEqual(parsed.staleReferences.map((entry) => entry.token), ["NFR-5", "NFR-6"]);
    assert.deepEqual(parsed.fieldReferences.map((entry) => entry.rawTarget), ["FR-1", "AC-2.1"]);
    assert.equal(parsed.staleReferences[0].span.startOffset, text.indexOf("NFR-5"));
    assert.equal(parsed.fieldReferences.some((entry) => entry.rawTarget === "FR-5"), false);
  });

  it("does not treat category NFR ids or dotted AC ids as retired", () => {
    const text = "# Tasks\n\n## TASK-1: Work\n\n**Requirements:** NFR-SECURITY-5, AC-1.1, NFR-5\n";
    const parsed = parseMarkdownDocument({ path: `${specs}/demo/TASKS.md`, documentKind: "TASKS", text });
    assert.deepEqual(parsed.staleReferences.map((entry) => entry.token), ["NFR-5"]);
    assert.deepEqual(parsed.fieldReferences.map((entry) => entry.rawTarget), ["NFR-SECURITY-5", "AC-1.1"]);
  });

  it("canonicalizes Git remotes into stable binding keys", () => {
    assert.equal(canonicalGitRepository("https://GitHub.com/Owner/Repo.git/"), "github.com/owner/repo");
    assert.equal(canonicalGitRepository("git@github.com:Owner/Repo.git"), "github.com/owner/repo");
    assert.equal(canonicalGitRepository("https://user:token@github.com/o/r"), "github.com/o/r");
    for (const bad of ["a/../b", "a//b", "a%2Fb", "https://github.com/o/r?x=1", "C:\\repo"]) {
      assert.equal(canonicalGitRepository(bad), null, bad);
    }
  });
});
describe("DSH release coverage: gate, authority, table refs", () => {
  it("denies a spec call without project and calls next with an explicit project", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "dsh-gate-"));
    workspaces.push(root);
    const handlers = new Map();
    const ctx = {
      on: (event, handler) => handlers.set(event, handler),
      get: () => undefined,
      logger: { info() {}, warn() {} },
    };
    applyGate(ctx);
    const handler = handlers.get("tools/pre-execute");
    assert.equal(typeof handler, "function");
    const agent = { id: "gate-agent", session: { header: { cwd: root } } };
    let nextCalls = 0;
    const denied = await handler({ name: "mcp__omp-spec-kit__spec_catalog", arguments: {}, agent }, () => { nextCalls += 1; });
    assert.equal(denied.kind, "deny");
    assert.match(denied.reason, /PROJECT_REQUIRED/u);
    assert.equal(nextCalls, 0);
    const allowed = await handler({ name: "mcp__omp-spec-kit__spec_catalog", arguments: { project: "stgmt/demo" }, agent }, () => { nextCalls += 1; return "next"; });
    assert.equal(nextCalls, 1);
    assert.equal(allowed, "next");
  });

  it("counts exactly one complete core tool family and requires MCP provenance", () => {
    const entry = (name, source = "mcp") => ({ name, sourceInfo: { source, path: `<mcp:${name}>` } });
    const tools = SPEC_TOOLS.map((name) => entry(createMCPToolName("omp-spec-kit", name)));
    const call = (allTools, toolName = createMCPToolName("omp-spec-kit", "spec_patch")) =>
      classifyToolCall({ toolName, input: {}, cwd: process.cwd() }, { allTools });
    assert.equal(call(tools).action, "allow");
    assert.equal(call([...tools, tools[0]]).code, "AMBIGUOUS_TOOL_AUTHORITY");
    assert.equal(call(tools.slice(1)).code, "AMBIGUOUS_TOOL_AUTHORITY");
    const hosted = createMCPToolName("omp-spec-kit", "spec_registry");
    assert.equal(call([...tools, entry(hosted)], hosted).action, "allow");
    assert.equal(classifyToolCall({ toolName: hosted, input: {}, cwd: process.cwd() }, {}).action, "allow");
    assert.equal(call([...tools, entry(hosted, "host")], hosted).code, "AMBIGUOUS_TOOL_AUTHORITY");
  });

  it("keeps retired table references out of the table edge list", () => {
    const text = "# Tasks\n\n## TASK-1: Work\n\n| Requirements | Notes |\n| --- | --- |\n| NFR-5, AC-1.1 | x |\n";
    const parsed = parseMarkdownDocument({ path: `${specs}/demo/TASKS.md`, documentKind: "TASKS", text });
    assert.deepEqual(parsed.staleReferences.map((entry) => entry.token), ["NFR-5"]);
    assert.deepEqual(parsed.tableReferences.map((entry) => entry.rawTarget), ["AC-1.1"]);
    assert.equal(parsed.staleReferences[0].span.startOffset, text.indexOf("NFR-5"));
    assert.equal(parsed.tableReferences.some((entry) => entry.rawTarget === "FR-5"), false);
  });
});