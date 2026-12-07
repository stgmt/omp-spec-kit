import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, describe, it } from "node:test";
import { formatDoctorReport, collectDoctorReport } from "../../hosts/dsh/omp-spec-kit-dsh/lib/doctor.js";
import { MCP_PREFIX, SPEC_TOOLS } from "../../hosts/dsh/omp-spec-kit-dsh/lib/tool-names.js";
import { bindingOptions, cleanupTempDirs, gitWorkspace, tempDir, workspace, writeJson } from "./helpers.mjs";
import path from "node:path";

after(cleanupTempDirs);

function agentAt(root) {
  return { id: "s1", session: { header: { cwd: root } } };
}

function fakeCtx({ tools = [], credentials = "configured", skills = [] } = {}) {
  return {
    tools: { definitions: () => tools.map((name) => ({ name })) },
    get(name) {
      if (name === "workingDirectory") return undefined;
      if (name === "credentials") {
        return { describe: async () => ({ configured: credentials === "configured" }) };
      }
      if (name === "skills") {
        return { list: async () => skills.map((name) => ({ name })) };
      }
      return undefined;
    },
  };
}

const allTools = SPEC_TOOLS.map((name) => `${MCP_PREFIX}${name}`);

describe("DSH doctor report", () => {
  it("collects tools, credentials, skills and migrates a legacy binding", async () => {
    const base = tempDir("dsh-doctor-");
    const root = gitWorkspace("github.com/legacy/project");
    writeJson(path.join(root, ".omp-spec-kit", "project.json"), {
      schema: "omp-spec-kit/project-binding@1",
      project: "legacy/project",
    });
    const report = await collectDoctorReport(
      fakeCtx({ tools: allTools, skills: ["spec-inventory", "spec-elicitation", "engineering-anti-bike"] }),
      agentAt(root),
      bindingOptions(base),
    );
    assert.equal(report.tools.registered.length, 9);
    assert.equal(report.credentials.url, "configured");
    assert.equal(report.credentials.token, "configured");
    assert.equal(report.skills.registered.length, 3);
    assert.equal(report.binding.project, "legacy/project");
    assert.equal(report.binding.source, "user");
    assert.equal(existsSync(path.join(root, ".omp-spec-kit", "project.json")), false);
    const text = formatDoctorReport(report);
    assert.match(text, /tools: 9\/9/u);
    assert.match(text, /project: legacy\/project \(source: user\)/u);
    assert.match(text, /MCP row: mcp-omp-spec-kit \(effective\)/u);
    assert.match(text, /ready:/u);
  });

  it("renders actionable setup lines when everything is missing", async () => {
    const base = tempDir("dsh-doctor-empty-");
    const root = workspace();
    const report = await collectDoctorReport(fakeCtx({ credentials: "missing" }), agentAt(root), bindingOptions(base));
    assert.equal(report.tools.registered.length, 0);
    assert.equal(report.mcpRow, "not-effective");
    const text = formatDoctorReport(report);
    assert.match(text, /tools: 0\/9/u);
    assert.match(text, /OMP_SPEC_REGISTRY_URL=missing/u);
    assert.match(text, /PROJECT_REQUIRED/u);
    assert.match(text, /next: .*mcp-omp-spec-kit/u);
  });

  it("does not print a token value", async () => {
    const base = tempDir("dsh-doctor-secret-");
    const root = workspace();
    const report = await collectDoctorReport(fakeCtx({ tools: allTools }), agentAt(root), bindingOptions(base));
    const text = formatDoctorReport(report);
    assert.doesNotMatch(text, /Bearer|secret|token-value/u);
  });
});