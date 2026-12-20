import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { spawnMcpServer } from "./helpers/mcp-world.mjs";
import { removeTempRepo } from "./helpers/kernel-world.mjs";
import * as fixture from "./helpers/migration-fixture.mjs";

async function workspace(t, documents) {
  const root = await mkdtemp(path.join(tmpdir(), "omp-migration-integrity-"));
  const directory = path.join(root, ".specs", fixture.spec);
  await mkdir(directory, { recursive: true });
  for (const [name, text] of Object.entries(documents)) await writeFile(path.join(directory, name), text);
  const server = spawnMcpServer({ serverPath: path.resolve("src/mcp/server.js"), root, cwd: root });
  t.after(async () => { await server.close(); await removeTempRepo(root); });
  await server.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "migration-integrity", version: "1" } });
  async function call(name, args) {
    return (await server.request("tools/call", { name, arguments: args })).result.structuredContent;
  }
  const list = await call("spec_documents", { action: "list", spec: fixture.spec, includeSnapshot: true });
  assert.equal(list.ok, true, JSON.stringify(list.error));
  return { call, directory, list: list.data };
}

async function previewWithGuides(call, args) {
  const context = "migration-integrity";
  const first = await call("spec_patch", { ...args, clientContext: context, dryRun: true });
  assert.equal(first.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(first.error));
  const receipts = [];
  for (const selector of first.error.requiredSelectors) {
    const result = await call("spec_catalog", { view: "instruction", ...selector, spec: args.spec,
      snapshot: first.error.instructionSnapshot ?? first.error.baseGenerationSha256, clientContext: context });
    assert.equal(result.ok, true, JSON.stringify(result.error));
    receipts.push(result.data.receipt);
  }
  const supplied = { ...args, clientContext: context, instructionReceipts: receipts };
  const preview = await call("spec_patch", { ...supplied, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview.error));
  return { supplied, preview };
}

const documents = (story = fixture.oldStory, useCase = fixture.oldCase) => ({
  "README.md": "# Legacy\n\nStatus: DRAFT\n", "USER_STORIES.md": story,
  "USE_CASES.md": useCase, [`${fixture.spec}.feature`]: fixture.oldFeature, "FR.md": "# Requirements\n",
});

test("MCP refuses a new scenario falsely mapped to a legacy header or blank line", async (t) => {
  const originalStory = fixture.oldStory.replace("# Stories\n", "# Stories\n\n");
  const { call, directory, list } = await workspace(t, documents(originalStory));
  const base = fixture.migrationInput(list);
  base.mapping[1].sourceStartLine = 3;
  base.mapping[1].sourceEndLine = 6;
  const storyHash = list.files.find(({ path: name }) => name === "USER_STORIES.md").sha256;
  const text = fixture.story + `    @id:SCEN-extra\n    Scenario: Stories\n      Given an invented condition\n      When an invented action\n      Then an invented result\n`;
  const scenarioLine = text.split("\n").findIndex((line) => line.includes("Scenario: Stories")) + 1;
  for (const sourceLine of [1, 2]) {
    const args = { ...base, requestId: `scenario-with-false-origin-${sourceLine}`,
      mapping: [...base.mapping, { sourceDocument: "USER_STORIES.md", sourceSha256: storyHash,
        sourceStartLine: sourceLine, sourceEndLine: sourceLine,
        targetDocument: fixture.storyDoc, targetStartLine: scenarioLine, targetEndLine: scenarioLine }],
      operations: [{ ...base.operations[0], content: text }, base.operations[1]] };
    for (const dryRun of [true, false]) {
      const response = await call("spec_patch", { ...args, clientContext: "auditor", dryRun,
        ...(dryRun ? {} : { expectedProposalHash: "0".repeat(64) }) });
      assert.equal(response.error?.causeCode, "MIGRATION_MAPPING_INVALID", JSON.stringify(response.error));
      assert.match(response.error.message, /scenario SCEN-extra.*source/iu);
    }
  }
  assert.equal(await readFile(path.join(directory, "USER_STORIES.md"), "utf8"), originalStory);
  assert.equal(await readFile(path.join(directory, `${fixture.spec}.feature`), "utf8"), fixture.oldFeature);
  await assert.rejects(readFile(path.join(directory, fixture.storyDoc)));
});

test("MCP refuses unsourced prose added to migrated feature, rule, and scenario descriptions", async (t) => {
  const variants = [
    { name: "feature", content: fixture.story.replace("  Context: Feature Preview\n", "  Context: Feature Preview\n  Sensitive data is retained forever\n"),
      shifted: [1, 5] },
    { name: "rule", content: fixture.story.replace("    Benefit: Safety\n", "    Benefit: Safety\n    Context: Sensitive data is retained forever\n"),
      shifted: [5] },
    { name: "scenario", content: fixture.story.replace("    Scenario: Show\n", "    Scenario: Show\n      Sensitive data is retained forever\n"),
      shifted: [5], extendOnly: true },
  ];
  for (const variant of variants) await t.test(variant.name, async (st) => {
    const { call, directory, list } = await workspace(st, documents());
    const base = fixture.migrationInput(list);
    for (const index of variant.shifted) {
      if (!variant.extendOnly) base.mapping[index].targetStartLine++;
      base.mapping[index].targetEndLine++;
    }
    const args = { ...base, requestId: `invented-${variant.name}-description`,
      operations: [{ ...base.operations[0], content: variant.content }, base.operations[1]] };
    for (const dryRun of [true, false]) {
      const response = await call("spec_patch", { ...args, clientContext: "auditor", dryRun,
        ...(dryRun ? {} : { expectedProposalHash: "0".repeat(64) }) });
      assert.equal(response.error?.causeCode, "MIGRATION_MAPPING_INVALID", JSON.stringify(response.error));
      assert.match(response.error.message, /(?:description|prose|context|source)/iu);
    }
    assert.equal(await readFile(path.join(directory, `${fixture.spec}.feature`), "utf8"), fixture.oldFeature);
    await assert.rejects(readFile(path.join(directory, fixture.storyDoc)));
  });
});

test("MCP preserves mapped legacy prose and scenario descriptions", async (t) => {
  const originalStory = fixture.oldStory + "Safety notes are visible\n";
  const originalFeature = fixture.oldFeature.replace("  Scenario: Show\n", "  Scenario: Show\n    Existing scenario note\n");
  const targetStory = fixture.story.replace("    Benefit: Safety\n", "    Benefit: Safety\n    Context: Safety notes are visible\n")
    .replace("    Scenario: Show\n", "    Scenario: Show\n      Existing scenario note\n");
  const { call, directory, list } = await workspace(t, { ...documents(originalStory),
    [`${fixture.spec}.feature`]: originalFeature });
  const args = fixture.migrationInput(list);
  args.mapping[1].sourceEndLine++;
  args.mapping[1].targetEndLine++;
  args.mapping[5].sourceEndLine++;
  args.mapping[5].targetStartLine++;
  args.mapping[5].targetEndLine += 2;
  args.operations[0] = { ...args.operations[0], content: targetStory };
  const { supplied, preview } = await previewWithGuides(call, args);
  const applied = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview,
    expectedProposalHash: preview.data.proposalHash, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error));
  assert.match(await readFile(path.join(directory, fixture.storyDoc), "utf8"), /Context: Safety notes are visible/u);
  assert.match(await readFile(path.join(directory, fixture.storyDoc), "utf8"), /Existing scenario note/u);
});

test("MCP preserves mapped Unicode comments and inline step text with CRLF", async (t) => {
  const inline = "one edit # embedded text";
  const oldFeature = `${fixture.oldFeature.replace("one edit", inline)}    # Причина решения\n    # 第二行\n`.replace(/\n/gu, "\r\n");
  const targetStory = `${fixture.story.replace("one edit", inline)}    # Причина решения\n    # 第二行\n`.replace(/\r?\n/gu, "\r\n");
  const { call, list, directory } = await workspace(t, { ...documents(), [`${fixture.spec}.feature`]: oldFeature });
  const args = fixture.migrationInput(list);
  args.operations[0] = { ...args.operations[0], content: targetStory };
  args.mapping.push({ ...args.mapping.at(-1), sourceStartLine: 7, sourceEndLine: 8, targetStartLine: 13, targetEndLine: 14 });
  const { preview } = await previewWithGuides(call, args);
  assert.equal(preview.data.migration.summary.provenPreserved, false);
  for (const [name, text] of [["removed", targetStory.replace("    # 第二行\r\n", "")],
    ["altered", targetStory.replace("# Причина решения", "# Подмена")],
    ["inline", targetStory.replace(inline, "one edit # modified")]]) {
    const response = await call("spec_patch", { ...args, requestId: `comment-${name}`, clientContext: "auditor",
      operations: [{ ...args.operations[0], content: text }, args.operations[1]], dryRun: true });
    assert.equal(response.error?.causeCode, "MIGRATION_MAPPING_INVALID", JSON.stringify(response));
  }
  assert.equal(await readFile(path.join(directory, `${fixture.spec}.feature`), "utf8"), oldFeature);
});

test("MCP requires the exact source-backed Examples title, description and tags", async (t) => {
  const append = "    Examples: Legitimate baseline\n      Existing explanation\n      | example_id | item |\n      | first | sample |\n";
  const source = fixture.oldFeature.replace("Scenario: Show", "Scenario Outline: Show").replace("Given one edit", "Given <item>") + append;
  const target = fixture.story.replace("Scenario: Show", "Scenario Outline: Show").replace("Given one edit", "Given <item>") + append;
  const { call, list, directory } = await workspace(t, { ...documents(), [`${fixture.spec}.feature`]: source });
  const args = fixture.migrationInput(list);
  args.mapping[5].sourceEndLine = 10;
  args.mapping[5].targetEndLine = 16;
  args.operations[0] = { ...args.operations[0], content: target };
  args.operations[1] = { ...args.operations[1], content: args.operations[1].content.replace("SCEN-preview", "SCEN-preview#first") };
  args.fieldDecisions.find(({ field }) => field === "ScenarioRef:ok").value = "SCEN-preview#first";
  const { preview } = await previewWithGuides(call, args);
  assert.equal(preview.data.outcome, "PREVIEW");
  for (const [name, changed] of [
    ["title", target.replace("Examples: Legitimate baseline", "Examples: Legitimate baseline withdrawals are unlimited")],
    ["description", target.replace("Existing explanation", "Existing explanation and new obligations")],
    ["tag", target.replace("    Examples:", "    @unexpected\n    Examples:")],
  ]) {
    const response = await call("spec_patch", { ...args, requestId: `examples-${name}`, clientContext: "auditor", dryRun: true,
      operations: [{ ...args.operations[0], content: changed }, args.operations[1]] });
    assert.equal(response.error?.causeCode, "MIGRATION_MAPPING_INVALID", JSON.stringify(response));
  }
  assert.equal(await readFile(path.join(directory, `${fixture.spec}.feature`), "utf8"), source);
});

test("MCP refuses an unsupported renamed Feature or existing Rule hidden by copied source text", async (t) => {
  for (const kind of ["feature", "rule"]) await t.test(kind, async (st) => {
    const { call, list } = await workspace(st, documents());
    const args = fixture.migrationInput(list);
    if (kind === "feature") {
      args.operations[0] = { ...args.operations[0], content: fixture.story.replace("Feature: Stories\n", "Feature: Invented sensitive workflow\n")
        .replace("  Context: Feature Preview\n", "  Context: Feature Preview\n  Context: Stories\n") };
      args.mapping[0].targetStartLine = 3;
      args.mapping[0].targetEndLine = 3;
      args.mapping[1].targetStartLine++;
      args.mapping[1].targetEndLine++;
      args.mapping[5].targetStartLine++;
      args.mapping[5].targetEndLine++;
    } else {
      args.operations[0] = { ...args.operations[0], content: fixture.story.replace("  Rule: Review\n", "  Rule: Invented sensitive workflow\n")
        .replace("    Benefit: Safety\n", "    Benefit: Safety\n    Context: Review\n") };
      args.mapping[1].targetEndLine++;
      args.mapping[5].targetStartLine++;
      args.mapping[5].targetEndLine++;
    }
    const response = await call("spec_patch", { ...args, requestId: `invented-${kind}-title`, clientContext: "auditor", dryRun: true });
    assert.equal(response.error?.causeCode, "MIGRATION_MAPPING_INVALID", JSON.stringify(response.error));
    assert.match(response.error.message, /(?:title|name).*source/iu);
  });
});

test("MCP proves preservation only when every target field has its own source", async (t) => {
  const completeCase = "# Cases\n## UC-1: Review\nStory: US-1\nActor: Author\nBoundary: MCP\nTrigger: Request\nPrecondition: An edit exists\nSuccess: The diff appears\nStep: inspect | Inspect the edit\nBranch: ok | inspect | An edit exists | The diff appears | end\nScenarioRef: ok | SCEN-preview\n";
  const { call, list } = await workspace(t, documents(fixture.oldStory, completeCase));
  const args = fixture.migrationInput(list);
  args.fieldDecisions = [];
  args.mapping[3].sourceEndLine = 11;
  args.mapping[3].targetEndLine = 11;
  const { preview } = await previewWithGuides(call, args);
  assert.equal(preview.data.migration.summary.provenPreserved, true, JSON.stringify(preview.data.migration.summary));
});

test("MCP reports full preservation only when Background retains its source scope", async (t) => {
  const completeCase = "# Cases\n## UC-1: Review\nStory: US-1\nActor: Author\nBoundary: MCP\nTrigger: Request\nPrecondition: An edit exists\nSuccess: The diff appears\nStep: inspect | Inspect the edit\nBranch: ok | inspect | An edit exists | The diff appears | end\nScenarioRef: ok | SCEN-preview\n";
  const oldFeature = fixture.oldFeature.replace("Feature: Preview\n", "Feature: Preview\n  Background: Stable setup\n    Given the service is ready\n");
  const target = fixture.story.replace("  @story:US-1\n", "  Background: Stable setup\n    Given the service is ready\n  @story:US-1\n");
  const { call, list } = await workspace(t, { ...documents(fixture.oldStory, completeCase), [`${fixture.spec}.feature`]: oldFeature });
  const base = fixture.migrationInput(list);
  base.fieldDecisions = [];
  base.mapping[3].sourceEndLine = 11;
  base.mapping[3].targetEndLine = 11;
  const findLine = (text, needle) => {
    const index = text.split("\n").findIndex((line) => line.includes(needle));
    assert.notEqual(index, -1, needle);
    return index + 1;
  };
  const candidate = (text, requestId) => ({ ...base, requestId,
    mapping: [base.mapping[0], { ...base.mapping[1], targetStartLine: findLine(text, "@story:US-1"),
      targetEndLine: findLine(text, "Benefit: Safety") }, ...base.mapping.slice(2, 5),
    { ...base.mapping[5], sourceStartLine: findLine(oldFeature, "Background:"), sourceEndLine: findLine(oldFeature, "Background:") + 1,
      targetStartLine: findLine(text, "Background:"), targetEndLine: findLine(text, "Background:") + 1 },
    { ...base.mapping[5], sourceStartLine: findLine(oldFeature, "@id:SCEN-preview"), sourceEndLine: oldFeature.trimEnd().split("\n").length,
      targetStartLine: findLine(text, "@id:SCEN-preview"), targetEndLine: text.trimEnd().split("\n").length }],
    operations: [{ ...base.operations[0], content: text }, base.operations[1]] });
  const exact = await previewWithGuides(call, candidate(target, "background-unchanged"));
  assert.equal(exact.preview.data.migration.summary.provenPreserved, true, JSON.stringify(exact.preview));
  assert.equal(exact.preview.data.migration.summary.completeTargetProvenance, true);
  const moved = target.replace("  Background: Stable setup\n    Given the service is ready\n", "")
    .replace("    Benefit: Safety\n", "    Benefit: Safety\n    Background: Stable setup\n      Given the service is ready\n");
  const changed = await previewWithGuides(call, candidate(moved, "background-scope-changed"));
  assert.equal(changed.preview.data.migration.summary.provenPreserved, false, JSON.stringify(changed.preview));
  assert.equal(changed.preview.data.migration.summary.completeTargetProvenance, false);
  assert.equal(changed.preview.data.migration.summary.preservationOnly, false);
});

test("MCP refuses an invented tag on a migrated rule without scenarios", async (t) => {
  const { call, list } = await workspace(t, documents());
  const args = fixture.migrationInput(list);
  args.operations[1] = { ...args.operations[1], content: fixture.useCase.replace("@case:UC-1 @story:US-1", "@case:UC-1 @story:US-1 @invented-tag") };
  const response = await call("spec_patch", { ...args, requestId: "invented-rule-tag", clientContext: "auditor", dryRun: true });
  assert.equal(response.error?.causeCode, "MIGRATION_MAPPING_INVALID", JSON.stringify(response.error));
  assert.match(response.error.message, /tag.*source/iu);
});

test("MCP refuses a new comment presented as preserved feature content", async (t) => {
  const { call, list } = await workspace(t, documents());
  const args = fixture.migrationInput(list);
  args.operations[0] = { ...args.operations[0], content: fixture.story.replace("Feature: Stories\n",
    "Feature: Stories\n  # Sensitive records are shipped externally\n") };
  args.mapping[1].targetStartLine++;
  args.mapping[1].targetEndLine++;
  args.mapping[4].targetEndLine++;
  args.mapping[5].targetStartLine++;
  args.mapping[5].targetEndLine++;
  const response = await call("spec_patch", { ...args, requestId: "invented-comment", clientContext: "auditor", dryRun: true });
  assert.equal(response.error?.causeCode, "MIGRATION_MAPPING_INVALID", JSON.stringify(response.error));
  assert.match(response.error.message, /comment.*source/iu);
});

test("MCP preserves an inherited source tag without treating it as full proof", async (t) => {
  const originalFeature = `@existing\n${fixture.oldFeature}`;
  const { call, list } = await workspace(t, { ...documents(), [`${fixture.spec}.feature`]: originalFeature });
  const args = fixture.migrationInput(list);
  args.mapping[4].sourceEndLine = 2;
  args.mapping[4].targetEndLine = 3;
  args.mapping[5].sourceStartLine = 3;
  args.mapping[5].sourceEndLine = 7;
  args.operations[0] = { ...args.operations[0], content: fixture.story.replace("@story:US-1", "@story:US-1 @existing") };
  const { supplied, preview } = await previewWithGuides(call, args);
  assert.equal(preview.data.migration.summary.provenPreserved, false);
  const result = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview,
    expectedProposalHash: preview.data.proposalHash, dryRun: false });
  assert.equal(result.data?.outcome, "APPLIED", JSON.stringify(result.error));
});

test("MCP refuses to add a ready marker to an unready migrated scenario", async (t) => {
  const { call, list } = await workspace(t, documents());
  const args = fixture.migrationInput(list);
  args.operations[0] = { ...args.operations[0], content: fixture.story.replace("@id:SCEN-preview", "@spec-ready @id:SCEN-preview") };
  const response = await call("spec_patch", { ...args, requestId: "invented-ready", clientContext: "auditor", dryRun: true });
  assert.equal(response.error?.causeCode, "MIGRATION_MAPPING_INVALID", JSON.stringify(response.error));
  assert.match(response.error.message, /scenario SCEN-preview.*tags/iu);
});

test("MCP refuses unrelated stories and cases mapped to blank lines or a header, even with owner decisions", async (t) => {
  const originalStory = fixture.oldStory.replace("# Stories\n", "# Stories\n\n");
  const originalCase = fixture.oldCase.replace("# Cases\n", "# Cases\n\n");
  const { call, directory, list } = await workspace(t, documents(originalStory, originalCase));
  const base = fixture.migrationInput(list);
  base.mapping[1].sourceStartLine = 3;
  base.mapping[1].sourceEndLine = 6;
  base.mapping[3].sourceStartLine = 3;
  base.mapping[3].sourceEndLine = 5;
  for (const decision of base.fieldDecisions) { decision.sourceStartLine = 3; decision.sourceEndLine = 5; }
  const storyHash = list.files.find(({ path: name }) => name === "USER_STORIES.md").sha256;
  const caseHash = list.files.find(({ path: name }) => name === "USE_CASES.md").sha256;

  for (const source of ["blank", "header"]) {
    const label = source === "header" ? "Stories" : "Invented";
    const text = fixture.story + `  @story:US-2\n  Rule: ${label}\n    Actor: Intruder\n    Goal: Capture\n    Benefit: Success\n    @id:SCEN-added\n    Scenario: ${label}\n      Given context\n      When act\n      Then outcome\n`;
    const rows = text.split("\n");
    const line = (needle) => rows.findIndex((row) => row.includes(needle)) + 1;
    const sourceLine = source === "header" ? 1 : 2;
    const mapped = (start) => ({ sourceDocument: "USER_STORIES.md", sourceSha256: storyHash,
      sourceStartLine: sourceLine, sourceEndLine: sourceLine, targetDocument: fixture.storyDoc,
      targetStartLine: start, targetEndLine: rows.length - 1 });
    const fieldDecisions = Object.entries({ Actor: "Intruder", Goal: "Capture", Benefit: "Success" }).map(([field, value]) => ({
      entityId: "US-2", field, value, reason: "Owner decision alone is not provenance", sourceDocument: "USER_STORIES.md",
      sourceSha256: storyHash, sourceStartLine: sourceLine, sourceEndLine: sourceLine,
    }));
    const args = { ...base, requestId: `new-story-${source}`, mapping: [...base.mapping,
      mapped(line("@story:US-2")), mapped(line("@id:SCEN-added"))], fieldDecisions: [...base.fieldDecisions, ...fieldDecisions],
    operations: [{ ...base.operations[0], content: text }, base.operations[1]] };
    for (const dryRun of [true, false]) {
      const response = await call("spec_patch", { ...args, clientContext: "auditor", dryRun,
        ...(dryRun ? {} : { expectedProposalHash: "0".repeat(64) }) });
      assert.equal(response.error?.causeCode, "MIGRATION_MAPPING_INVALID", JSON.stringify(response.error));
      assert.match(response.error.message, /target US-2 has no mapped source definition or preserved scenario/u);
    }
  }

  const text = fixture.useCase + `  @case:UC-2 @story:US-1\n  Rule: Invented\n    Actor: Intruder\n    Boundary: API\n    Trigger: Request\n    Precondition: Data exist\n    Success: Collected\n    Step: inspect | Inspect data\n    Branch: ok | inspect | Data exist | Collected | end\n`;
  const rows = text.split("\n");
  const start = rows.findIndex((row) => row.includes("@case:UC-2")) + 1;
  const extraFields = { Actor: "Intruder", Boundary: "API", Trigger: "Request", Precondition: "Data exist", Success: "Collected",
    "Step:inspect": "Inspect data", "Branch:ok": "inspect | Data exist | Collected | end" };
  const args = { ...base, requestId: "new-case", decisions: [{ caseId: "UC-2", storyId: "US-1", reason: "Owner decision" }],
    mapping: [...base.mapping, { sourceDocument: "USE_CASES.md", sourceSha256: caseHash, sourceStartLine: 2, sourceEndLine: 2,
      targetDocument: fixture.caseDoc, targetStartLine: start, targetEndLine: rows.length - 1 }],
    fieldDecisions: [...base.fieldDecisions, ...Object.entries(extraFields).map(([field, value]) => ({
      entityId: "UC-2", field, value, reason: "Owner decision alone is not provenance", sourceDocument: "USE_CASES.md",
      sourceSha256: caseHash, sourceStartLine: 2, sourceEndLine: 2,
    }))], operations: [base.operations[0], { ...base.operations[1], content: text }] };
  for (const dryRun of [true, false]) {
    const response = await call("spec_patch", { ...args, clientContext: "auditor", dryRun,
      ...(dryRun ? {} : { expectedProposalHash: "0".repeat(64) }) });
    assert.equal(response.error?.causeCode, "MIGRATION_MAPPING_INVALID", JSON.stringify(response.error));
    assert.match(response.error.message, /target UC-2 has no mapped source definition or preserved scenario/u);
  }
  assert.equal(await readFile(path.join(directory, "USER_STORIES.md"), "utf8"), originalStory);
  assert.equal(await readFile(path.join(directory, "USE_CASES.md"), "utf8"), originalCase);
  await assert.rejects(readFile(path.join(directory, fixture.storyDoc)));
  await assert.rejects(readFile(path.join(directory, fixture.caseDoc)));
});

test("MCP still migrates real Markdown definitions with blank lines and no case-owned scenario", async (t) => {
  const originalStory = fixture.oldStory.replace("Actor: Author\n", "Actor: Author\n\n");
  const originalCase = fixture.oldCase.replace("Story: US-1\n", "Story: US-1\n\n");
  const { call, directory, list } = await workspace(t, documents(originalStory, originalCase));
  const args = fixture.migrationInput(list);
  args.mapping[1].sourceEndLine = 6;
  args.mapping[3].sourceEndLine = 5;
  for (const decision of args.fieldDecisions) decision.sourceEndLine = 5;
  const { supplied, preview } = await previewWithGuides(call, args);
  assert.equal(preview.data.migration.summary.provenPreserved, false,
    "owner field decisions allow migration but do not prove unchanged source content");
  const applied = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview,
    expectedProposalHash: preview.data.proposalHash, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error));
  assert.match(await readFile(path.join(directory, fixture.storyDoc), "utf8"), /@story:US-1/u);
  assert.match(await readFile(path.join(directory, fixture.caseDoc), "utf8"), /@case:UC-1/u);
});

test("MCP can group an actually preserved standalone scenario into a story", async (t) => {
  const { call, directory, list } = await workspace(t, {
    "README.md": "# Legacy\n\nStatus: DRAFT\n", [`${fixture.spec}.feature`]: fixture.oldFeature, "FR.md": "# Requirements\n",
  });
  const hash = list.files.find(({ path: name }) => name === `${fixture.spec}.feature`).sha256;
  const content = `Feature: Stories\n  @story:US-1\n  Rule: Review\n    Actor: Author\n    Goal: Inspect\n    Benefit: Safety\n    Context: Feature Preview\n    @id:SCEN-preview\n    Scenario: Show\n      Given one edit\n      When the author requests preview\n      Then the diff appears\n`;
  const sourceDocument = `${fixture.spec}.feature`;
  const map = (a, b, c, d) => ({ sourceDocument, sourceSha256: hash, sourceStartLine: a, sourceEndLine: b,
    targetDocument: fixture.storyDoc, targetStartLine: c, targetEndLine: d });
  const args = { intent: "migrateSpec", spec: fixture.spec, requestId: "scenario-only", reason: "Migrate the scenario",
    snapshot: list.snapshot, mapping: [map(1, 1, 7, 7), map(2, 6, 8, 12)],
    fieldDecisions: Object.entries({ Actor: "Author", Goal: "Inspect", Benefit: "Safety" }).map(([field, value]) => ({
      entityId: "US-1", field, value, reason: "Owner supplied the missing story field", sourceDocument, sourceSha256: hash,
      sourceStartLine: 1, sourceEndLine: 1,
    })), operations: [{ kind: "replace_document", document: fixture.storyDoc, content },
      { kind: "replace_document", document: fixture.caseDoc, content: "Feature: Cases\n" }] };
  const { supplied, preview } = await previewWithGuides(call, args);
  const applied = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview,
    expectedProposalHash: preview.data.proposalHash, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error));
  assert.match(await readFile(path.join(directory, fixture.storyDoc), "utf8"), /@id:SCEN-preview/u);
});
