import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { approvedCoverageMap, replaceCoverageRegion } from "../src/authoring/bdd-coverage.js";
import { readRepositorySpecs } from "../src/kernel/adapters/fs.js";
import { buildKernelGraph } from "../src/kernel/graph/build.js";
import { applyGuidedPatch, prepareGuidedPatch } from "../src/mcp/guided-client.js";
import { writeCoveredSpec } from "./helpers/approved-coverage-fixture.mjs";
import { removeTempRepo } from "./helpers/kernel-world.mjs";
import { spawnMcpServer } from "./helpers/mcp-world.mjs";
import { approveFixtureAsLocalOwner } from "./helpers/semantic-owner-fixture.mjs";

test("the delivered task example creates a reviewed task with its Done When", { timeout: 60000 }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "omp-task-guide-"));
  let server, restoreOwner;
  t.after(async () => { await server?.close(); restoreOwner?.(); await removeTempRepo(root); });
  const spec = "demo";
  const { dir } = await writeCoveredSpec(root, spec);
  const graph = buildKernelGraph(await readRepositorySpecs({ root })).graph;
  const coverage = approvedCoverageMap({ schema: "omp-spec-kit/bdd-coverage@1",
    outcomes: { read: { requirements: ["FR-1"], criteria: ["AC-1.1"], scenario: "SCEN-read" } },
    scopes: { preview: { requirements: ["FR-1"], outcomes: ["read"] } } }, graph, spec);
  assert.equal(coverage.problem, undefined, coverage.problem);
  const criteria = path.join(dir, "ACCEPTANCE_CRITERIA.md");
  await writeFile(criteria, replaceCoverageRegion(await readFile(criteria, "utf8"), coverage.map));
  restoreOwner = await approveFixtureAsLocalOwner(root, spec);
  server = spawnMcpServer({ serverPath: process.env.OMP_INSTRUCTION_TEST_SERVER ?? path.resolve("src/mcp/server.js"), root, cwd: root });
  await server.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "task-guide-example", version: "1" } });
  const call = async (name, args) => (await server.request("tools/call", { name, arguments: args })).result.structuredContent;
  const delivered = await call("spec_catalog", { view: "instruction", documentKind: "TASKS", entityKind: "TASK",
    action: "create", spec, clientContext: "task-guide-reader" });
  assert.equal(delivered.ok, true, JSON.stringify(delivered.error));
  const block = delivered.data.guide.text.match(/```json\n([\s\S]*?)\n```/u);
  assert.ok(block, "the guide must deliver an executable task request");
  const example = JSON.parse(block[1]);
  const prepared = await prepareGuidedPatch(call, example, "task-guide-author");
  const applied = await applyGuidedPatch(call, prepared);
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
  const document = await call("spec_documents", { action: "read", spec, doc: "TASKS.md" });
  assert.equal(document.ok, true, JSON.stringify(document.error));
  assert.match(document.data.content, /\*\*Done When:\*\* Автор видит diff/u);
  const node = await call("spec_entities", { mode: "get", canonicalId: "demo:TASK-12" });
  assert.equal(node.data?.node?.kind, "TASK", JSON.stringify(node.error ?? {}));
});
