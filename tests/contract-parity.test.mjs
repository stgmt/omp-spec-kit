import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TOOL_CONTRACTS,
  catalogVariants,
  contractFingerprint,
  contractSummary,
  jsonSchemaFor,
  validateContractArguments,
} from "../src/adapters/tool-contracts.js";
import { executeDocumentOperation } from "../src/adapters/document-service.js";

// Regression for the 2026-12-11 hosted contract skew: the client package
// advertised spec_catalog views "instructions"/"instruction" (plus the
// mandatory receipt flow built on them) while the serving hosted build's
// contract had only the six older views, so the mandatory first call was
// refused as an unknown variant and work dead-ended. Within one build the
// advertised schema and the validator read the same contract object; these
// tests pin that parity and the preflight fingerprint that exposes skew
// between builds before a client starts the instruction flow.

test("advertised discriminator variants equal the validator's variants for every tool", () => {
  for (const contract of TOOL_CONTRACTS) {
    if (!contract.discriminator) continue;
    const schema = jsonSchemaFor(contract);
    const advertised = (schema.oneOf ?? []).map((branch) => {
      const prefix = contract.discriminator + ": ";
      assert.ok(branch.title.startsWith(prefix), `${contract.tool}: branch title ${branch.title} lacks prefix`);
      return branch.title.slice(prefix.length);
    });
    assert.deepEqual(advertised, Object.keys(contract.variants), `${contract.tool}: advertised != validated variants`);
  }
});

test("validator never answers unknown-variant for a variant the schema advertises", () => {
  for (const contract of TOOL_CONTRACTS) {
    if (!contract.discriminator) continue;
    for (const name of Object.keys(contract.variants)) {
      const result = validateContractArguments(contract, { [contract.discriminator]: name });
      assert.ok(
        !(result.message ?? "").startsWith("unknown " + contract.discriminator + " variant"),
        `${contract.tool}:${name} refused as unknown: ${result.message}`,
      );
    }
  }
});

test("spec_catalog instructions validates in this build", () => {
  const catalog = TOOL_CONTRACTS.find((contract) => contract.tool === "spec_catalog");
  assert.equal(validateContractArguments(catalog, { view: "instructions" }).ok, true);
  assert.equal(validateContractArguments(catalog, { view: "bogus" }).ok, false);
});

test("contract fingerprint is stable and sensitive to a dropped variant", () => {
  const fingerprint = contractFingerprint();
  assert.equal(contractFingerprint(), fingerprint);
  assert.match(fingerprint, /^fnv1a64-[0-9a-f]{16}$/u);
  const skewed = TOOL_CONTRACTS.map((contract) => contract.tool !== "spec_catalog"
    ? contract
    : {
        ...contract,
        variants: Object.fromEntries(
          Object.entries(contract.variants).filter(([name]) => name !== "instructions" && name !== "instruction"),
        ),
      });
  assert.notEqual(contractFingerprint(skewed), fingerprint);
  assert.deepEqual(catalogVariants(skewed), ["types", "specs", "inventory", "overview", "status", "branches"]);
  assert.equal(contractSummary(skewed).instructionGuides, false);
  assert.equal(contractSummary().instructionGuides, true);
});

test("mcp_preflight publishes the serving build's contract summary", async () => {
  const result = await executeDocumentOperation(process.cwd(), "mcpPreflight", {}, {
    project: "owner/project",
    projectSource: "explicit",
    transport: "http",
    bindingStatus: "active",
  });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.data.contract.fingerprint, contractFingerprint());
  assert.deepEqual([...result.data.contract.catalogVariants], catalogVariants());
  assert.equal(result.data.contract.instructionGuides, true);
});
