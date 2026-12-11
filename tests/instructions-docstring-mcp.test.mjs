import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseFeature } from "../src/kernel/parsers/gherkin.js";
import { removeTempRepo } from "./helpers/kernel-world.mjs";
import { spawnMcpServer } from "./helpers/mcp-world.mjs";

test("typed creation round-trips DocStrings and rejects unrepresentable content over MCP", async (t) => {
  const project = await mkdtemp(path.join(tmpdir(), "omp-docstring-mcp-"));
  const dir = path.join(project, ".specs", "demo");
  await mkdir(dir, { recursive: true });
  const original = "Feature: Demo\r\n# Existing trailing comment\r\n";
  for (const [name, content] of Object.entries({
    "README.md": "# Demo\n\nStatus: DRAFT\n",
    "demo-user-stories.feature": original,
    "demo-use-cases.feature": "Feature: Cases\n",
  })) await writeFile(path.join(dir, name), content);
  const server = spawnMcpServer({ serverPath: path.resolve("src/mcp/server.js"), root: project, cwd: project });
  t.after(async () => { await server.close(); await removeTempRepo(project); });
  await server.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "docstring-test", version: "1" } });
  const call = async (name, args) => (await server.request("tools/call", { name, arguments: args })).result.structuredContent;
  const delimiter = '"""';
  const ticks = "```";
  const escape = (value) => [...value].map((character) => `\\${character}`).join("");
  const bodies = [
    `Both inline: ${delimiter} and ${ticks}; originals: ${escape(delimiter)} and ${escape(ticks)}`,
    `  ${delimiter} pretend closing separator\n${ticks} other separator\nlast \\ slash`,
    `literal ${escape(delimiter)} plus ${ticks}`,
  ];
  const operation = { kind: "create_user_story", document: "demo-user-stories.feature", entity: {
    id: "US-1", title: "Store samples", actor: "Author", goal: "Preserve samples", benefit: "Inspect exact content",
    scenarios: [{ id: "SCEN-samples", title: "Samples remain exact", kind: "scenario", steps: [
      ...bodies.map((content, index) => ({ keyword: "Given", text: `sample ${index + 1}`, docString: { content, mediaType: "text/plain" } })),
      { keyword: "When", text: "the story is created" }, { keyword: "Then", text: "the samples remain exact" },
    ] }],
  } };
  const args = { intent: "patch", requestId: "docstring-create", reason: "Preserve documented samples",
    spec: "demo", clientContext: "docstring-writer", operations: [operation] };
  const initial = await call("spec_patch", { ...args, dryRun: true });
  assert.equal(initial.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(initial));
  const receipts = [];
  for (const selector of initial.error.requiredSelectors) {
    const delivered = await call("spec_catalog", { view: "instruction", ...selector, spec: "demo",
      clientContext: args.clientContext, snapshot: initial.error.instructionSnapshot });
    assert.equal(delivered.ok, true, JSON.stringify(delivered));
    receipts.push(delivered.data.receipt);
  }
  const supplied = { ...args, instructionReceipts: receipts };
  const preview = await call("spec_patch", { ...supplied, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const applied = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  const read = await call("spec_documents", { action: "read", spec: "demo", doc: operation.document, readForEdit: true });
  assert.equal(read.ok, true, JSON.stringify(read));
  const stored = await readFile(path.join(dir, operation.document), "utf8");
  assert.ok(stored.startsWith(original), `the original bytes and CRLF remain intact: ${JSON.stringify(stored.slice(0, 100))}`);
  assert.equal(read.data.content, stored);
  const rule = parseFeature(read.data.content, operation.document).ast.feature.children[0].rule;
  const scenario = rule.children[0].scenario;
  assert.deepEqual(scenario.steps.slice(0, bodies.length).map(({ docString }) => docString.content), bodies);
  assert.deepEqual(scenario.steps.slice(0, bodies.length).map(({ docString }) => docString.mediaType), bodies.map(() => "text/plain"));

  const impossible = structuredClone(operation);
  impossible.entity.id = "US-2";
  impossible.entity.scenarios[0].id = "SCEN-impossible";
  impossible.entity.scenarios[0].steps[0].docString.content = `${escape(delimiter)} ${escape(ticks)}`;
  const refused = await call("spec_patch", { ...args, requestId: "docstring-unrepresentable", operations: [impossible], dryRun: true });
  assert.equal(refused.error?.code, "INVALID_REQUEST", JSON.stringify(refused));
  assert.match(refused.error.message, /cannot be represented.*fixture/u);
  const reread = await call("spec_documents", { action: "read", spec: "demo", doc: operation.document, readForEdit: true });
  assert.equal(reread.data.content, read.data.content);
});
