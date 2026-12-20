import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { spawnMcpServer } from "./helpers/mcp-world.mjs";
import { removeTempRepo } from "./helpers/kernel-world.mjs";
import { isolateGitEnvironment } from "./helpers/git-env.mjs";
import { startMigrationAuthMock } from "./service/lib/migration-http-auth.mjs";
import { startService } from "../src/service/index.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { computeMetrics, evaluateGates, expandLocalSchemaReferences, LIMITS } from "../scripts/measure-mcp-tool-blast.mjs";
import { OPERATIONS_SCHEMA } from "../src/adapters/tool-contracts.js";

const exec = promisify(execFile);

test("generated documentation matches actual stdio and hosted MCP tools/list", async (t) => {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "omp-mcp-docs-"));
  const auth = await startMigrationAuthMock();
  let service, stdio;
  t.after(async () => {
    await stdio?.close();
    service?.sync?.stop();
    service?.store?.close?.();
    if (service?.server) {
      service.server.closeAllConnections?.();
      await new Promise((resolve) => service.server.close(resolve));
    }
    await auth.close();
    await removeTempRepo(base);
  });
  const html = await readFile(path.resolve("docs/mcp-tools.html"), "utf8");
  const match = /window\.__MCP_CATALOG__ = (\{[^\n]*\});/u.exec(html);
  assert.ok(match, "generated HTML must embed a machine-readable catalog");
  const catalog = JSON.parse(match[1]);
  const root = path.join(base, "local");
  await mkdir(path.join(root, ".specs"), { recursive: true });
  stdio = spawnMcpServer({ serverPath: path.resolve("src/mcp/server.js"), root, cwd: root });
  await stdio.request("initialize", { protocolVersion: "2025-11-25", capabilities: {},
    clientInfo: { name: "docs-parity", version: "1" } });
  const stdioTools = (await stdio.request("tools/list", {})).result.tools;
  const bare = path.join(base, "remote.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config("stgmt/alpha", bare)));
  service = await startService({ configPath, cloneDir: path.join(base, "clone"),
    storeFile: path.join(base, "registry.db"), port: 0, identity: { name: "spec-bot", email: "bot@example.invalid" },
    logger: () => {}, env: { ...process.env, SPEC_REGISTRY_YT_URL: auth.url,
      SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0" } });
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, ["stgmt/alpha"]);
  const response = await fetch(`http://127.0.0.1:${service.server.address().port}/mcp`, {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream",
      authorization: `Bearer ${auth.owner}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  const hosted = (await response.json()).result.tools;
  const sorted = (tools) => tools.map(({ name }) => name).sort();
  const documentedStdio = catalog.tools.filter(({ availability }) => availability === "stdio and hosted");
  assert.deepEqual(sorted(stdioTools), documentedStdio.map(({ tool }) => tool).sort());
  assert.deepEqual(sorted(hosted), catalog.tools.map(({ tool }) => tool).sort());
  assert.equal(catalog.stdioToolCount, stdioTools.length);
  assert.equal(catalog.hostedOnlyToolCount, hosted.length - stdioTools.length);
  for (const actual of hosted) {
    const documented = catalog.tools.find(({ tool }) => tool === actual.name);
    assert.deepEqual(documented.inputSchema, actual.inputSchema, actual.name);
    assert.deepEqual(documented.annotations, actual.annotations, actual.name);
    assert.equal(documented.description, actual.description, actual.name);
  }
  for (const actual of stdioTools) {
    const hostedTool = hosted.find(({ name }) => name === actual.name);
    assert.deepEqual(actual.inputSchema, hostedTool.inputSchema, `${actual.name}: HTTP and stdio schema`);
    assert.deepEqual(actual.outputSchema, hostedTool.outputSchema, `${actual.name}: HTTP and stdio output schema`);
  }
  const gatesFor = (tools) => evaluateGates(computeMetrics(tools), tools);
  assert.equal(gatesFor(stdioTools).passed, true, "actual stdio catalogue stays within the growth caps");
  const oversizedPatch = structuredClone(stdioTools);
  const patchHeadroom = LIMITS.maxPatchInputSchemaBytes - computeMetrics(stdioTools).patchInputSchemaBytes;
  oversizedPatch.find(({ name }) => name === "spec_patch").inputSchema.description = "x".repeat(patchHeadroom + 1);
  assert.equal(gatesFor(oversizedPatch).patchInputSchemaWithinLimit, false, "patch schema has its own size cap");
  assert.equal(gatesFor(oversizedPatch).catalogBytesWithinLimit, true, "patch cap detects growth even within total cap");
  const oversizedOther = structuredClone(stdioTools);
  const totalHeadroom = LIMITS.maxTotalCatalogBytes - computeMetrics(stdioTools).totalCatalogBytes;
  oversizedOther.find(({ name }) => name === "mcp_preflight").inputSchema.description = "x".repeat(totalHeadroom + 1);
  assert.equal(gatesFor(oversizedOther).catalogBytesWithinLimit, false, "total cap detects growth outside spec_patch");
  assert.equal(gatesFor(oversizedOther).patchInputSchemaWithinLimit, true);
  const expandedGrowth = structuredClone(stdioTools);
  expandedGrowth.find(({ name }) => name === "spec_patch").inputSchema.$defs.step.description = "x".repeat(100);
  assert.equal(gatesFor(expandedGrowth).catalogBytesWithinLimit, true);
  assert.equal(gatesFor(expandedGrowth).patchInputSchemaWithinLimit, true);
  assert.equal(gatesFor(expandedGrowth).expandedCatalogWithinLimit, false, "repeated model-facing growth cannot hide behind refs");
  const advertisedPatch = stdioTools.find(({ name }) => name === "spec_patch").inputSchema;
  assert.deepEqual(expandLocalSchemaReferences(advertisedPatch).properties.operations, OPERATIONS_SCHEMA,
    "resolving published refs reproduces the original typed operations contract");
  assert.throws(() => expandLocalSchemaReferences({ type: "object", properties: { x: { $ref: "#/$defs/missing" } } }), /unresolved/iu);
  assert.throws(() => expandLocalSchemaReferences({ type: "object", $defs: { x: { $ref: "#/$defs/x" } },
    properties: { x: { $ref: "#/$defs/x" } } }), /Recursive/iu);

  // Compile both wire schemas independently: unresolved refs or a client that
  // drops definitions must fail here, not just compare equal in documentation.
  const story = { id: "US-1", title: "Story", actor: "User", goal: "Read", benefit: "Learn",
    scenarios: [{ id: "SCEN-one", title: "Read", kind: "scenario", steps: [{ keyword: "Given", text: "a document" }] }] };
  const useCase = { id: "UC-1", title: "Case", actor: "User", storyId: "US-1", boundary: "System",
    trigger: "Open", precondition: "Available", success: "Read", steps: [{ id: "one", text: "Read" }] };
  const patchBase = { intent: "patch", spec: "demo", requestId: "schema-parity", reason: "Schema parity" };
  const createStory = { ...patchBase, operations: [{ kind: "create_user_story", document: "demo-user-stories.feature", entity: story }] };
  const createCase = { ...patchBase, operations: [{ kind: "create_use_case", document: "demo-use-cases.feature", entity: useCase }] };
  const badStory = structuredClone(createStory); delete badStory.operations[0].entity.benefit;
  const extraStoryField = structuredClone(createStory); extraStoryField.operations[0].entity.unexpected = "not allowed";
  const badCase = structuredClone(createCase); delete badCase.operations[0].entity.boundary;
  const extraOperationField = structuredClone(createCase); extraOperationField.operations[0].text = "not allowed";
  const migration = { intent: "migrateSpec", spec: "demo", requestId: "migration-parity", reason: "Migrate", snapshot: "a".repeat(64),
    operations: [{ kind: "replace_document", document: "demo-user-stories.feature", content: "Feature: Stories" },
      { kind: "replace_document", document: "demo-use-cases.feature", content: "Feature: Cases" }],
    mapping: [{ sourceDocument: "USER_STORIES.md", sourceSha256: "b".repeat(64), sourceStartLine: 1, sourceEndLine: 1,
      targetDocument: "demo-user-stories.feature", targetStartLine: 1, targetEndLine: 1 }] };
  const badMigration = structuredClone(migration); delete badMigration.mapping[0].sourceSha256;
  const extraMigrationField = structuredClone(migration); extraMigrationField.mapping[0].unexpected = true;
  for (const [transport, tools] of [["stdio", stdioTools], ["HTTP", hosted]]) {
    const schema = tools.find(({ name }) => name === "spec_patch").inputSchema;
    const validate = new AjvJsonSchemaValidator().getValidator(schema);
    for (const [name, args, expected] of [
      ["story", createStory, true], ["case", createCase, true], ["migration", migration, true],
      ["missing story benefit", badStory, false], ["extra story field", extraStoryField, false],
      ["missing case boundary", badCase, false], ["extra operation field", extraOperationField, false],
      ["missing migration source hash", badMigration, false], ["extra migration field", extraMigrationField, false],
    ]) assert.equal(validate(args).valid, expected, `${transport}: ${name}`);
  }
  for (const text of ["reviewSemantic", "proposedMigration", "transferCoverage", "cancelTransfer"]) {
    assert.ok(html.includes(text), `documentation must expose ${text}`);
  }
});
