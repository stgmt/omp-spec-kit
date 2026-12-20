import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { startService } from "../../src/service/index.js";
import { prepareGuidedPatch, applyGuidedPatch } from "../../src/mcp/guided-client.js";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";
import { removeTempRepo } from "../helpers/kernel-world.mjs";
import { spec, oldStory, migrationInput } from "../helpers/migration-fixture.mjs";
import { seedSpecBranch } from "./lib/spec-repo.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";

const exec = promisify(execFile);
const project = "stgmt/alpha";
const localized = `# language: ru
Функция: Preview
  @id:SCEN-preview
  Сценарий: Show
    Допустим one edit
    Когда the author requests preview
    Тогда the diff appears
`;
const completeCase = `# Cases
## UC-1: Review
Story: US-1
Actor: Author
Boundary: MCP
Trigger: Request
Precondition: An edit exists
Success: The diff appears
Step: inspect | Inspect the edit
Branch: ok | inspect | An edit exists | The diff appears | end
ScenarioRef: ok | SCEN-preview
`;

test("hosted MCP reads, migrates and reads back localized BACKLOG content", { timeout: 60000 }, async (t) => {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "omp-localized-hosted-"));
  const auth = await startMigrationAuthMock();
  let service;
  t.after(async () => {
    service?.sync?.stop();
    service?.store?.close?.();
    if (service?.server) {
      service.server.closeAllConnections?.();
      await new Promise((resolve) => service.server.close(resolve));
    }
    await auth.close();
    await removeTempRepo(base);
  });
  const bare = path.join(base, "specs.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  await seedSpecBranch(bare, { project, spec, files: {
    "README.md": "# Legacy\n\nStatus: BACKLOG\n", "USER_STORIES.md": oldStory,
    "USE_CASES.md": completeCase, [`${spec}.feature`]: localized, "FR.md": "# Requirements\n",
  } });
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  const env = { ...process.env, SPEC_REGISTRY_YT_URL: auth.url,
    SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0" };
  service = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"),
    port: 0, identity: { name: "spec-bot", email: "bot@example.invalid" }, logger: () => {}, env });
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
  const url = `http://127.0.0.1:${service.server.address().port}/mcp`;
  const call = async (name, args) => {
    const response = await fetch(url, { method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream",
        authorization: `Bearer ${auth.owner}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const body = await response.json();
    assert.ok(body.result?.structuredContent, `HTTP ${response.status}: ${JSON.stringify(body)}`);
    return body.result.structuredContent;
  };
  const list = await call("spec_documents", { action: "list", project, spec, includeSnapshot: true });
  assert.equal(list.ok, true, JSON.stringify(list.error));
  const before = await call("spec_documents", { action: "read", project, spec, doc: `${spec}.feature`, snapshot: list.data.snapshot });
  assert.equal(before.ok, true, JSON.stringify(before.error));
  assert.equal(before.data.content, localized);
  const args = { ...migrationInput(list.data), project, requestId: "hosted-localized-migration", fieldDecisions: [] };
  args.mapping[3].sourceEndLine = completeCase.trimEnd().split("\n").length;
  args.mapping[3].targetEndLine = args.operations[1].content.trimEnd().split("\n").length;
  args.mapping = args.mapping.map((entry) => entry.sourceDocument === `${spec}.feature`
    ? { ...entry, sourceStartLine: entry.sourceStartLine === 1 ? 1 : entry.sourceStartLine + 1,
      sourceEndLine: entry.sourceEndLine + 1 } : entry);
  const prepared = await prepareGuidedPatch(call, args, "hosted-localized-author");
  assert.equal(prepared.preview.outcome, "PREVIEW");
  assert.ok(prepared.preview.requiredSelectors.some((selector) => selector.documentKind === "MIGRATION"));
  const applied = await applyGuidedPatch(call, prepared);
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
  const story = await call("spec_documents", { action: "read", project, spec, doc: `${spec}-user-stories.feature` });
  assert.equal(story.ok, true, JSON.stringify(story.error));
  assert.equal(story.data.content, args.operations[0].content);
  assert.match(story.data.content, /Given one edit\n\s+When the author requests preview\n\s+Then the diff appears/u);
  const caseReadback = await call("spec_documents", { action: "read", project, spec, doc: `${spec}-use-cases.feature` });
  assert.equal(caseReadback.data.content, args.operations[1].content);
});
