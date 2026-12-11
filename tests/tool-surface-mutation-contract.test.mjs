// Product contract checks corresponding to the former synthetic mutation receipts.
// The data below are test inputs; only the mutation runner changes product files.
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  TOOL_CONTRACTS, annotationsFor, assertContractInvariants, contractIsMutating,
  jsonSchemaFor, validateContractArguments,
} from "../src/adapters/tool-contracts.js";
import { ENTITY_TYPE_DESCRIPTORS, EDGE_TYPE_DESCRIPTORS, KERNEL_SCHEMA_VERSION } from "../src/kernel/types.js";
import { executeQuery } from "../src/kernel/query/service.js";
import { resolveTarget } from "../src/enforcement/resolve-targets.js";
import { RETIRED_TOOL_NAMES, computeMetrics, evaluateGates } from "../scripts/measure-mcp-tool-blast.mjs";

const inventory = JSON.parse(await readFile(new URL("../docs/validation/mutation-legacy-case-inventory.json", import.meta.url), "utf8"));
const ids = (n) => inventory.groups[String(n)];
const contract = (name) => TOOL_CONTRACTS.find((c) => c.tool === name);
const fromId = (id, prefix) => {
  const rest = id.slice(prefix.length);
  const c = TOOL_CONTRACTS.find((v) => rest.startsWith(`${v.tool}-`));
  assert.ok(c, `unknown legacy tool: ${id}`);
  return [c, rest.slice(c.tool.length + 1)];
};
const advertised = () => TOOL_CONTRACTS.map((c) => ({
  name: c.tool, description: c.description, inputSchema: jsonSchemaFor(c), annotations: annotationsFor(c),
}));
function expectInvariantFailure(value, expected, marker) {
  let message = "";
  try { assertContractInvariants(value); }
  catch (error) {
    // Do not wrap an import, syntax or other unexpected runtime failure in an
    // assertion: only the product's own invariant rejection is domain evidence.
    if (error?.constructor !== Error || error.code !== undefined || !error.message.startsWith("Invariants failed:")) throw error;
    message = error.message;
  }
  assert.match(message, expected, marker);
}

test("contract-count", () => {
  for (const id of ids(1)) {
    const name = id.slice("delete-tool-".length);
    assert.ok(contract(name));
    expectInvariantFailure(TOOL_CONTRACTS.filter((c) => c.tool !== name), /expected exactly 9 contracts/, "contract-count");
  }
});

test("duplicate-tool-name", () => {
  for (const id of ids(2)) {
    const name = id.slice("duplicate-tool-name-".length);
    const index = TOOL_CONTRACTS.findIndex((c) => c.tool === name);
    assert.ok(index >= 0);
    const other = (index + 1) % TOOL_CONTRACTS.length;
    const changed = TOOL_CONTRACTS.map((c, i) => i === other ? { ...c, tool: name } : c);
    expectInvariantFailure(changed, /duplicate tool names/, "duplicate-tool-name");
  }
});

test("duplicate-operation", () => {
  for (const id of ids(3)) {
    const operation = id.slice("duplicate-operation-".length);
    const index = TOOL_CONTRACTS.findIndex((c) => c.operation === operation);
    assert.ok(index >= 0);
    const other = (index + 1) % TOOL_CONTRACTS.length;
    const changed = TOOL_CONTRACTS.map((c, i) => i === other ? { ...c, operation } : c);
    expectInvariantFailure(changed, /duplicate operation names/, "duplicate-operation");
  }
});

test("retired-names", () => {
  for (const id of ids(4)) {
    const name = id.slice("reintroduce-retired-".length);
    assert.ok(RETIRED_TOOL_NAMES.includes(name), `retired name disappeared from denylist: ${name}`);
    const tools = [...advertised(), { name, description: "historical", inputSchema: {}, annotations: { readOnlyHint: true } }];
    const gates = evaluateGates(computeMetrics(tools), tools);
    assert.equal(gates.noRetiredNames, false, "retired-names");
    assert.equal(gates.passed, false, "retired tool must fail the gate");
    assert.ok(gates.retiredPresent.includes(name));
  }
});

test("patch-annotations", () => {
  assert.equal(annotationsFor(contract("spec_patch")).readOnlyHint, false, "patch-annotations");
  assert.equal(annotationsFor(contract("spec_catalog")).readOnlyHint, true);
});

test("mutating-predicate", () => {
  assert.equal(contractIsMutating({ ...contract("spec_catalog"), mutating: true }), true, "mutating-predicate");
  assert.equal(contractIsMutating(contract("spec_catalog")), false);
  assert.equal(contractIsMutating(contract("spec_patch")), true);
});

test("reject-extra-mutating-tool", () => {
  const changed = TOOL_CONTRACTS.map((c) => c.tool === "spec_catalog" ? { ...c, mutating: true } : c);
  expectInvariantFailure(changed, /expected exactly one mutating tool/, "reject-extra-mutating-tool");
});

test("declared-branches", () => {
  for (const id of ids(7)) {
    const [c, branch] = fromId(id, "delete-branch-");
    assert.ok(Object.hasOwn(c.variants, branch), "declared-branches");
    const result = validateContractArguments(c, { [c.discriminator]: branch });
    assert.notEqual(result.parameter === c.discriminator && result.message?.startsWith("unknown "), true, "branch must be recognized even when another required field is missing");
  }
});

test("branch-uniqueness", () => {
  for (const id of ids(8)) {
    const [c] = fromId(id, "duplicate-branch-");
    const schema = jsonSchemaFor(c);
    assert.equal(schema.oneOf.length, Object.keys(c.variants).length, "branch-uniqueness");
    assert.equal(new Set(schema.oneOf.map((v) => v.properties[c.discriminator].enum[0])).size, schema.oneOf.length);
  }
});

test("cross-branch-fields", () => {
  for (const id of ids(9)) {
    const [c, rest] = fromId(id, "cross-branch-");
    const [branch, field] = rest.split("-with-");
    const result = validateContractArguments(c, { [c.discriminator]: branch, [field]: "cross_branch_val" });
    assert.equal(result.code, "INVALID_REQUEST", "cross-branch-fields");
    assert.equal(result.parameter, field, "cross-branch-fields");
  }
});

test("unknown-fields", () => {
  for (const id of ids(10)) {
    const c = contract(id.slice("unknown-field-".length));
    assert.ok(c);
    const result = validateContractArguments(c, { unexpected_field_123: true });
    assert.equal(result.code, "UNKNOWN_FIELD", "unknown-fields");
  }
});

const patchArgs = { intent: "patch", spec: "plugin-distribution", reason: "test", requestId: "req-1", repositoryRootFingerprint: "0".repeat(64) };
test("operations-schema", () => {
  const result = validateContractArguments(contract("spec_patch"), { ...patchArgs, operations: [{ bogus_field: true }] });
  assert.equal(result.code, "INVALID_REQUEST", "operations-schema");
  assert.equal(result.parameter, "operations");
});

test("operations-advertised-schema", () => {
  const operations = jsonSchemaFor(contract("spec_patch")).properties.operations;
  assert.equal(operations.type, "array", "operations-advertised-schema");
  assert.equal(operations.items.type, "object", "operations-advertised-schema");
  assert.ok(operations.items.required.includes("kind"), "operations-advertised-schema");
  assert.ok(operations.items.required.includes("document"), "operations-advertised-schema");
});

test("dryrun-type", () => {
  const result = validateContractArguments(contract("spec_patch"), { ...patchArgs, dryRun: "not-a-boolean", operations: [{ kind: "insert_at_eof", document: "README.md", text: "t" }] });
  assert.equal(result.code, "INVALID_REQUEST", "dryrun-type");
  assert.equal(result.parameter, "dryRun");
});

test("dryrun-advertised-schema", () => {
  assert.equal(jsonSchemaFor(contract("spec_patch")).properties.dryRun.type, "boolean", "dryrun-advertised-schema");
});

test("entity-descriptors", () => {
  for (const id of ids(13)) {
    const kind = id.slice("delete-entity-descriptor-".length);
    assert.ok(ENTITY_TYPE_DESCRIPTORS.some((d) => d.kind === kind), "entity-descriptors");
  }
});

test("edge-descriptors", () => {
  for (const id of ids(14)) {
    const type = id.slice("delete-edge-descriptor-".length);
    assert.ok(EDGE_TYPE_DESCRIPTORS.some((d) => d.type === type), "edge-descriptors");
  }
});

test("branch-metadata", () => {
  for (const id of ids(15).filter((x) => x.startsWith("missing-oneof-metadata-"))) {
    const c = contract(id.slice("missing-oneof-metadata-".length));
    for (const branch of jsonSchemaFor(c).oneOf) {
      assert.ok(branch.title && branch.description, "branch-metadata");
    }
  }
});

test("discriminator-metadata", () => {
  for (const id of ids(15).filter((x) => x.startsWith("missing-discriminator-description-"))) {
    const c = contract(id.slice("missing-discriminator-description-".length));
    assert.ok(jsonSchemaFor(c).properties[c.discriminator].description, "discriminator-metadata");
  }
});

test("retired-inspect-branches", () => {
  for (const id of ids(16)) {
    const old = id.slice("accept-retired-check-".length);
    assert.equal(validateContractArguments(contract("spec_inspect"), { check: old }).code, "INVALID_REQUEST", "retired-inspect-branches");
  }
});

const graph = (diagnostics) => ({
  schemaVersion: KERNEL_SCHEMA_VERSION, fingerprint: "mutation-fixture", valid: false,
  documents: [{ specSlug: "target-spec" }, { specSlug: "other-spec" }], nodes: [], edges: [], diagnostics,
  counts: { discoveredDocuments: 2, unresolvedReferenceOccurrences: 0, markdownHeadingOccurrences: 0, markdownLinkOccurrences: 0 },
  limits: { maxPageLimit: 200, maxResponseBytes: 1048576, maxCursorBytes: 512 },
});
const validation = (diagnostics, extra = {}) => executeQuery(graph(diagnostics), {
  schemaVersion: KERNEL_SCHEMA_VERSION, requestId: "mutation-test", operation: "validation",
  args: { severities: [], codes: [], specSlugs: ["target-spec"], paths: [], limit: 50, cursor: null, ...extra },
});

test("verdict-before-filters", () => {
  const result = validation([
    { diagnosticId: "err", severity: "ERROR", code: "BROKEN_REFERENCE", specSlug: "target-spec", span: null },
    { diagnosticId: "warn", severity: "WARNING", code: "BROKEN_MARKDOWN_LINK", specSlug: "target-spec", span: null },
  ], { severities: ["WARNING"] });
  assert.equal(result.data.verdict, "INVALID", "verdict-before-filters");
  assert.equal(result.data.counts.errors, 1);
  assert.equal(result.data.items.length, 1);
});

test("scope-by-slug", () => {
  const result = validation([
    { diagnosticId: "in", severity: "ERROR", code: "BROKEN_REFERENCE", specSlug: "target-spec", span: { path: ".specs/other-spec/FR.md" } },
    { diagnosticId: "out", severity: "WARNING", code: "BROKEN_MARKDOWN_LINK", specSlug: null, span: { path: ".specs/target-spec/README.md" } },
  ]);
  assert.deepEqual(result.data.items.map((d) => d.diagnosticId), ["in"], "scope-by-slug");
});

test("internal-targets", () => {
  for (const input of ["skill://plain-russian-progress", "local://plan.md", "xd://propose", "conflict://1"]) {
    assert.equal(resolveTarget(process.cwd(), input).resolution, "NON_SPEC", "internal-targets");
  }
});

async function withMissingSpecs(callback) {
  const root = await mkdtemp(path.join(tmpdir(), "omp-mut-contract-"));
  try { await callback(root); }
  finally {
    const absolute = path.resolve(root);
    if (path.dirname(absolute) !== path.resolve(tmpdir()) || !path.basename(absolute).startsWith("omp-mut-contract-")) {
      throw new Error("Refusing to remove a directory outside the test-owned scratch path");
    }
    await rm(absolute, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
}
test("missing-spec-root", () => withMissingSpecs(async (root) => {
  assert.equal(resolveTarget(root, "plain.txt").resolution, "NON_SPEC", "missing-spec-root");
}));
test("future-spec-path", () => withMissingSpecs(async (root) => {
  assert.equal(resolveTarget(root, ".specs/future/FR.md").resolution, "SPEC", "future-spec-path");
}));
