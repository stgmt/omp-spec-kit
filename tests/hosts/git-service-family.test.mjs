import test from "node:test";
import assert from "node:assert/strict";
import { TOOL_CONTRACTS } from "../../src/adapters/tool-contracts.js";
import { classifyToolCall, createMCPToolName } from "../../src/enforcement/classifier.js";

const services = ["spec_repo", "spec_registry", "spec_claim", "spec_release", "spec_branch", "spec_drift"];
const servers = ["omp-spec-kit", "omp-spec-kit:omp-spec-kit"];
const registration = (name) => ({ name, sourceInfo: { source: "mcp", path: `<mcp:${name}>` } });
const family = (server) => TOOL_CONTRACTS.map(({ tool }) => registration(createMCPToolName(server, tool)));
const classify = (toolName, options = {}) => classifyToolCall({ toolName, input: {} }, options);

test("registered hosted tools use the one complete core family", () => {
  for (const server of servers) {
    const core = family(server);
    for (const logicalName of services) {
      const name = createMCPToolName(server, logicalName);
      const result = classify(name, { allTools: [...core, registration(name)] });
      assert.equal(result.action, "allow", name);
      assert.equal(result.logicalName, logicalName);
      assert.equal(result.touchesSpecs, true);
      assert.equal(classify(name, { allTools: core }).action, "block", "unregistered service");
    }
  }
});

test("hosted names without registration require an authenticated host adapter", () => {
  for (const server of servers) {
    for (const logicalName of services) {
      const name = createMCPToolName(server, logicalName);
      assert.equal(classify(name).action, "block");
      const result = classify(name, { trustedMcpServer: true });
      assert.equal(result.action, "allow");
      assert.equal(result.logicalName, logicalName);
      assert.equal(result.touchesSpecs, true);
      assert.equal(classify(logicalName, { trustedMcpServer: true }).action, "block");
    }
  }
  assert.notEqual(classify(createMCPToolName("other-server", "spec_repo"), { trustedMcpServer: true }).action, "allow");
});

test("hosted registration cannot spoof provenance or cross MCP families", () => {
  const name = createMCPToolName(servers[0], "spec_repo");
  const core = family(servers[0]);
  for (const sourceInfo of [{ source: "extension", path: `<mcp:${name}>` }, { source: "mcp", path: "<mcp:other>" }, undefined]) {
    assert.equal(classify(name, { allTools: [...core, { name, sourceInfo }] }).action, "block");
  }
  assert.equal(classify(name, { allTools: [...core, registration(name), registration(name)] }).action, "block");
  assert.equal(classify(name, { allTools: [...core, ...family(servers[1]), registration(name)] }).action, "block");
  assert.equal(classify(name, { allTools: [...family(servers[1]), registration(name)] }).action, "block");
  assert.equal(classify(name, { allTools: [...core.slice(1), core[1], registration(name)] }).action, "block");
});
