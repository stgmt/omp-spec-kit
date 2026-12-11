import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { evaluateToolCall } from "../../hosts/dsh/omp-spec-kit-dsh/lib/gate.js";
import { binding, cleanupTempDirs, workspace } from "./helpers.mjs";

after(cleanupTempDirs);

const root = workspace();
const bound = binding(root);

function decide(toolName, args, overrides = {}) {
  return evaluateToolCall({ toolName, arguments: args, root, binding: bound, ...overrides });
}

function assertDenied(decision, pattern) {
  assert.equal(decision.kind, "deny");
  assert.match(decision.reason, pattern);
  assert.doesNotMatch(decision.reason, /(?<!mcp__omp-spec-kit__)\bspec_(?:catalog|patch|documents)\b/u);
}

describe("DSH .specs gate", () => {
  it("allows an ordinary read outside .specs", () => {
    assert.deepEqual(decide("read", { file_path: "guide.md" }), { kind: "allow" });
  });

  it("redirects a direct read of .specs to the spec documents tool", () => {
    assertDenied(decide("read", { file_path: ".specs/spec.md" }), /SPEC_READ_REDIRECT/u);
  });

  it("redirects read_image and str_replace_editor view", () => {
    assertDenied(decide("read_image", { file_path: ".specs/spec.md" }), /SPEC_READ_REDIRECT/u);
    assertDenied(decide("str_replace_editor", { command: "view", path: ".specs/spec.md" }), /SPEC_READ_REDIRECT/u);
  });

  it("blocks writes, edits and str_replace_editor mutations under .specs", () => {
    assertDenied(decide("write", { file_path: ".specs/spec.md", content: "x" }), /RAW_SPEC_WRITE/u);
    assertDenied(decide("edit", { file_path: ".specs/spec.md", old_string: "a", new_string: "b" }), /RAW_SPEC_WRITE/u);
    assertDenied(decide("str_replace_editor", { command: "str_replace", path: ".specs/spec.md" }), /RAW_SPEC_WRITE/u);
  });

  it("treats a search rooted at .specs as a direct read", () => {
    assertDenied(decide("grep", { path: ".specs" }), /SPEC_READ_REDIRECT/u);
    assertDenied(decide("grep", { pattern: "x" }), /SPEC_READ_REDIRECT/u);
  });

  it("blocks a recursive glob from the workspace root but allows a top-level listing", () => {
    assertDenied(decide("glob", { pattern: "**/*.md" }), /SPEC_READ_REDIRECT/u);
    assert.deepEqual(decide("glob", { pattern: "*.md" }), { kind: "allow" });
  });

  it("blocks shell commands that mention .specs and passes unrelated commands", () => {
    assertDenied(decide("bash", { command: "Get-Content .specs/spec.md" }), /RAW_SPEC_WRITE/u);
    assertDenied(decide("pwsh", { command: "Get-Content .specs/spec.md" }), /RAW_SPEC_WRITE/u);
    assert.deepEqual(decide("bash", { command: "npm test" }), { kind: "allow" });
  });

  it("requires an explicit project for a spec MCP call", () => {
    const decision = decide("mcp__omp-spec-kit__spec_catalog", {});
    assert.equal(decision.kind, "deny");
    assert.match(decision.reason, /^PROJECT_REQUIRED:/u);
    assert.match(decision.reason, /"project": "stgmt\/omp-spec-kit"/u);
    assert.match(decision.reason, /mcp__omp-spec-kit__spec_patch/u);
  });

  it("allows a spec MCP call with project or gitRepository", () => {
    assert.deepEqual(decide("mcp__omp-spec-kit__spec_catalog", { project: "stgmt/omp-spec-kit" }), { kind: "allow" });
    assert.deepEqual(
      decide("mcp__omp-spec-kit__spec_catalog", { gitRepository: "github.com/stgmt/omp-spec-kit" }),
      { kind: "allow" },
    );
  });

  it("does not accept an empty or null project as explicit context", () => {
    for (const project of [null, "", "   "]) {
      const decision = decide("mcp__omp-spec-kit__spec_catalog", { project });
      assert.equal(decision.kind, "deny");
      assert.match(decision.reason, /^PROJECT_REQUIRED:/u);
    }
  });

  it("handles hosted registry operations like spec tools", () => {
    assert.deepEqual(decide("mcp__omp-spec-kit__spec_registry", {}), { kind: "allow" });
    assert.deepEqual(decide("mcp__omp-spec-kit__spec_repo", { action: "bindings" }), { kind: "allow" });
    assertDenied(decide("mcp__omp-spec-kit__spec_branch", {}), /^PROJECT_REQUIRED:/u);
    assert.deepEqual(decide("mcp__omp-spec-kit__spec_branch", { project: "stgmt/omp-spec-kit" }), { kind: "allow" });
    assertDenied(decide("spec_repo", { action: "bindings" }), /UNREGISTERED_AUTHORING_CALL/u);
  });

  it("fails closed on an unknown MCP tool in the spec namespace", () => {
    assertDenied(decide("mcp__omp-spec-kit__spec_future", { project: "stgmt/omp-spec-kit" }), /UNREGISTERED_AUTHORING_CALL/u);
  });

  it("allows project-independent spec calls and irrelevant tools", () => {
    assert.deepEqual(decide("mcp__omp-spec-kit__mcp_preflight", {}), { kind: "allow" });
    assert.deepEqual(decide("mcp__omp-spec-kit__spec_repo", { action: "bindings" }), { kind: "allow" });
    assert.deepEqual(decide("todo_write", { todos: [] }), { kind: "allow" });
  });

  it("refuses a raw short tool name", () => {
    assertDenied(decide("spec_catalog", {}), /UNREGISTERED_AUTHORING_CALL/u);
  });

  it("fails closed on classifier and argument errors", () => {
    const thrown = decide("read", { file_path: "guide.md" }, {
      classify: () => {
        throw new Error("classifier exploded");
      },
    });
    assert.equal(thrown.kind, "deny");
    assert.match(thrown.reason, /^SPEC_GATE_FAILED: classifier exploded/u);

    const malformed = decide("read", {});
    assert.equal(malformed.kind, "deny");
    assert.match(malformed.reason, /^SPEC_GATE_FAILED:/u);
  });

  it("explains the missing binding without inventing a project", () => {
    const decision = evaluateToolCall({
      toolName: "mcp__omp-spec-kit__spec_catalog",
      arguments: {},
      root,
      binding: binding(root, { repository: null, project: null, source: "none" }),
    });
    assert.equal(decision.kind, "deny");
    assert.match(decision.reason, /^PROJECT_REQUIRED:/u);
    assert.match(decision.reason, /spec-kit-bind/u);
  });

  it("keeps every refusal bounded and actionable", () => {
    const decisions = [
      decide("read", { file_path: ".specs/spec.md" }),
      decide("mcp__omp-spec-kit__spec_catalog", {}),
      decide("spec_catalog", {}),
    ];
    for (const decision of decisions) {
      assert.ok(Buffer.byteLength(decision.reason, "utf8") <= 900, decision.reason);
    }
  });
});