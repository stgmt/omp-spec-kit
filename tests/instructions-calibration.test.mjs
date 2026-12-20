import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import { DOCUMENT_KINDS, NODE_KINDS } from "../src/kernel/types.js";
import { gherkinPairFindings, parseGherkinDocument } from "../src/kernel/parsers/gherkin.js";
import { spawnMcpServer } from "./helpers/mcp-world.mjs";
import { removeTempRepo } from "./helpers/kernel-world.mjs";
import input from "./instructions-calibration-input.mjs";
import holdout from "./instructions-calibration-holdout.mjs";
import oracle from "./instructions-calibration-oracle.mjs";

test("JSON Schema calibration oracle matches a real Draft 2020-12 validator", () => {
  // JSON Schema permits required names to be defined in an enclosing schema;
  // Ajv's optional strictRequired lint is stricter than the standard here.
  const validate = new Ajv2020({ strict: true, strictRequired: false }).compile(input.dataContract.schema);
  for (const [examples, expected] of [
    [input.dataContract.examples, oracle.training.dataValidity],
    [holdout.dataContract.examples, oracle.holdout.dataValidity],
  ]) {
    for (const { id, value } of examples) {
      assert.equal(validate(value), expected[id], `${id}: ${JSON.stringify(validate.errors)}`);
    }
  }
});

test("Gherkin oracle distinguishes an existing Examples row from a missing row", () => {
  const parse = (text) => parseGherkinDocument({
    path: ".specs/calibration/calibration-user-stories.feature", specSlug: "calibration", text,
  });
  const broken = parse(input.scenario.feature);
  assert.deepEqual(broken.diagnostics, []);
  const findings = gherkinPairFindings(broken, null);
  assert.equal(findings.length, 1);
  assert.match(findings[0].message, /SCEN-preview#denied/u);
  const fixed = parse(input.scenario.feature.replace("SCEN-preview#denied", oracle.training.missingRowReplacement));
  assert.deepEqual(fixed.diagnostics, []);
  assert.deepEqual(gherkinPairFindings(fixed, null), []);
  assert.deepEqual(fixed.scenarios[0].pickles.map(({ rowId }) => rowId), ["shown", "rejected"]);
});

test("real stdio MCP delivers the complete canonical type/action matrix", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "omp-calibration-matrix-"));
  await mkdir(path.join(root, ".specs"));
  const server = spawnMcpServer({ serverPath: path.resolve("src/mcp/server.js"), root, cwd: root });
  t.after(async () => { await server.close(); await removeTempRepo(root); });
  await server.request("initialize", { protocolVersion: "2025-11-25", capabilities: {},
    clientInfo: { name: "instructions-matrix-calibration", version: "1" } });
  const call = async (args) => (await server.request("tools/call", {
    name: "spec_catalog", arguments: args,
  })).result.structuredContent;
  const list = await call({ view: "instructions" });
  assert.equal(list.ok, true, JSON.stringify(list.error));
  const selectors = list.data.selectors;
  assert.equal(new Set(selectors.map((s) => JSON.stringify(s))).size, selectors.length);
  assert.deepEqual([...new Set(selectors.map((s) => s.documentKind))].sort(),
    [...DOCUMENT_KINDS, "MIGRATION", "SCAFFOLD"].sort());
  assert.deepEqual([...new Set(selectors.map((s) => s.entityKind).filter(Boolean))].sort(), [...NODE_KINDS].sort());
  for (const kind of DOCUMENT_KINDS) for (const action of ["create", "update"]) {
    assert.ok(selectors.some((s) => s.documentKind === kind && s.entityKind === "DOCUMENT" && s.action === action), `${kind}:${action}`);
  }
  const file = selectors.filter((s) => s.entityKind === "FILE");
  assert.deepEqual(file, [{ documentKind: "FILE_CHANGES", entityKind: "FILE", action: "read" }]);
  for (const selector of selectors) {
    const result = await call({ view: "instruction", ...selector, spec: "calibration", clientContext: "matrix-calibration" });
    assert.equal(result.ok, true, `${JSON.stringify(selector)}: ${JSON.stringify(result.error)}`);
    const { guide, receipt } = result.data;
    assert.deepEqual(guide.selector, selector);
    assert.ok(guide.version && receipt);
    assert.equal(createHash("sha256").update(guide.text, "utf8").digest("hex"), guide.sha256);
    assert.ok(guide.text.length > 1000, `${JSON.stringify(selector)} did not return a full guide`);
  }
});
