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

// Regression for the hosted contract skew: a client package and a hosted
// deployment are versioned independently, so the client can advertise a
// tool variant the serving build's validator does not know, and the call
// dead-ends with a bare "unknown variant" refusal. Within one build the
// advertised schema and the validator read the same contract object; these
// tests pin that parity and the preflight fingerprint that exposes skew
// between builds before a client relies on a newer variant.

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

test("a fieldless spec_catalog variant validates and a bogus one does not", () => {
  const catalog = TOOL_CONTRACTS.find((contract) => contract.tool === "spec_catalog");
  const fieldless = Object.entries(catalog.variants).find(([, variant]) => (variant.fields ?? []).length === 0);
  assert.ok(fieldless, "spec_catalog must keep at least one fieldless variant");
  assert.equal(validateContractArguments(catalog, { view: fieldless[0] }).ok, true);
  assert.equal(validateContractArguments(catalog, { view: "bogus" }).ok, false);
});

test("contract fingerprint is stable and sensitive to a dropped variant", () => {
  const fingerprint = contractFingerprint();
  assert.equal(contractFingerprint(), fingerprint);
  assert.match(fingerprint, /^fnv1a64-[0-9a-f]{16}$/u);
  const [dropped] = catalogVariants();
  const skewed = TOOL_CONTRACTS.map((contract) => contract.tool !== "spec_catalog"
    ? contract
    : {
        ...contract,
        variants: Object.fromEntries(
          Object.entries(contract.variants).filter(([name]) => name !== dropped),
        ),
      });
  assert.notEqual(contractFingerprint(skewed), fingerprint);
  assert.deepEqual(catalogVariants(skewed), catalogVariants().filter((name) => name !== dropped));
  assert.equal(contractSummary(skewed).instructionGuides, catalogVariants(skewed).includes("instruction"));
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
  assert.equal(result.data.contract.instructionGuides, contractSummary().instructionGuides);
});
