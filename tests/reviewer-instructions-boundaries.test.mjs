import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { spawnMcpServer } from "./helpers/mcp-world.mjs";
import { removeTempRepo } from "./helpers/kernel-world.mjs";
import { patchWithMcpInstructions } from "./helpers/instruction-client.mjs";
import * as fixture from "./helpers/migration-fixture.mjs";

test("MCP refuses typed stories and use cases without a title before preview or writing", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "reviewer-typed-title-"));
  const directory = path.join(root, ".specs", fixture.spec);
  await mkdir(directory, { recursive: true });
  const documents = { "README.md": "# Draft\n\nStatus: DRAFT\n", "FR.md": "# Requirements\n",
    [fixture.storyDoc]: fixture.story, [fixture.caseDoc]: fixture.useCase };
  for (const [name, text] of Object.entries(documents)) await writeFile(path.join(directory, name), text);
  const server = spawnMcpServer({ serverPath: path.resolve("src/mcp/server.js"), root, cwd: root });
  t.after(async () => { await server.close(); await removeTempRepo(root); });
  await server.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "title-regression", version: "1" } });
  const call = async (name, args) => (await server.request("tools/call", { name, arguments: args })).result.structuredContent;
  const story = { id: "US-2", actor: "Author", goal: "Inspect", benefit: "Clarity", scenarios: [{ id: "SCEN-second",
    title: "Show result", kind: "scenario", steps: [{ keyword: "Given", text: "a request" },
      { keyword: "When", text: "the author inspects it" }, { keyword: "Then", text: "a result is shown" }] }] };
  const useCase = { id: "UC-2", actor: "Author", storyId: "US-1", boundary: "MCP", trigger: "Request",
    precondition: "A request exists", success: "A result appears", steps: [{ id: "check", text: "Check the request" }] };
  for (const [name, document, entity] of [["create_user_story", fixture.storyDoc, story], ["create_use_case", fixture.caseDoc, useCase]]) {
    const args = { intent: "patch", spec: fixture.spec, requestId: `missing-title-${name}`, reason: "Check required title",
      operations: [{ kind: name, document, entity }] };
    for (const dryRun of [true, false]) {
      const answer = await call("spec_patch", { ...args, dryRun });
      assert.equal(answer.ok, false, JSON.stringify(answer));
      assert.equal(answer.data?.proposalHash, undefined, JSON.stringify(answer));
      assert.match(JSON.stringify(answer.error), /title/iu);
    }
    const valid = { ...args, requestId: `valid-title-${name}`,
      operations: [{ kind: name, document, entity: { ...entity, title: "Inspect request" } }], dryRun: true };
    const preview = await patchWithMcpInstructions(`${root}-${name}`, call, valid);
    assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  }
  for (const [name, text] of Object.entries(documents)) assert.equal(await readFile(path.join(directory, name), "utf8"), text);
  assert.deepEqual((await readdir(directory)).sort(), Object.keys(documents).sort());
});
