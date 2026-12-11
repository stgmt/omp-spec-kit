import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { spawnMcpServer } from "./helpers/mcp-world.mjs";
import { removeTempRepo } from "./helpers/kernel-world.mjs";
import { spec, oldStory, oldCase, migrationInput, useCase } from "./helpers/migration-fixture.mjs";
import { prepareGuidedPatch, applyGuidedPatch } from "../src/mcp/guided-client.js";
import { normalizeMigrationDialect } from "../src/authoring/migration-dialect.js";

const localized = `# language: ru
Функция: Preview
  # the original feature comment
  # language: ru
  Предыстория: Existing setup
    Допустим storage exists
  @id:SCEN-preview @example
  Структура сценария: Show
    # the original scenario comment
    Допустим input <input>
      | field | value   |
      | key   | <input> |
    Когда the author requests preview
      """json
      {"input":"<input>"}
      """
    Тогда the diff shows <output>
    И the file remains unchanged
    Но no edit is committed
    * the owner can inspect the result
    Примеры: Values
      | example_id | input | output |
      | first      | A     | B      |
      | second     | C     | D      |
`;

const targetStory = `Feature: Stories
  Context: Feature Preview
  # the original feature comment
  # language: ru
  Background: Existing setup
    Given storage exists
  @story:US-1
  Rule: Review
    Actor: Author
    Goal: Inspect
    Benefit: Safety
    @id:SCEN-preview @example
    Scenario Outline: Show
      # the original scenario comment
      Given input <input>
        | field | value   |
        | key   | <input> |
      When the author requests preview
        """json
        {"input":"<input>"}
        """
      Then the diff shows <output>
      And the file remains unchanged
      But no edit is committed
      * the owner can inspect the result
      Examples: Values
        | example_id | input | output |
        | first      | A     | B      |
        | second     | C     | D      |
`;

async function world(t, feature = localized, files = null, serverPath = path.resolve("src/mcp/server.js")) {
  const root = await mkdtemp(path.join(tmpdir(), "omp-localized-migration-"));
  const directory = path.join(root, ".specs", spec);
  await mkdir(directory, { recursive: true });
  for (const [name, contents] of Object.entries(files ?? {
    "README.md": "# Legacy\n\nStatus: DRAFT\n", "USER_STORIES.md": oldStory,
    "USE_CASES.md": oldCase, [`${spec}.feature`]: feature, "FR.md": "# Requirements\n",
  })) await writeFile(path.join(directory, name), contents);
  const server = spawnMcpServer({ serverPath, root, cwd: root });
  t.after(async () => { await server.close(); await removeTempRepo(root); });
  await server.request("initialize", { protocolVersion: "2025-11-25", capabilities: {},
    clientInfo: { name: "localized-migration-test", version: "1" } });
  const call = async (name, args) => (await server.request("tools/call", { name, arguments: args })).result.structuredContent;
  return { root, directory, call };
}

async function proposal(call) {
  const list = await call("spec_documents", { action: "list", spec, includeSnapshot: true });
  assert.equal(list.ok, true, JSON.stringify(list.error));
  const args = migrationInput(list.data);
  const feature = `${spec}.feature`;
  const featureHash = list.data.files.find((file) => file.path === feature).sha256;
  const story = `${spec}-user-stories.feature`;
  const map = (sourceStartLine, sourceEndLine, targetStartLine, targetEndLine) => ({
    sourceDocument: feature, sourceSha256: featureHash, sourceStartLine, sourceEndLine,
    targetDocument: story, targetStartLine, targetEndLine,
  });
  const line = (text, part) => text.split("\n").findIndex((value) => value.includes(part)) + 1;
  const last = (text) => text.trimEnd().split("\n").length;
  const sourceBackground = line(localized, "Предыстория:");
  const targetBackground = line(targetStory, "Background:");
  const sourceScenario = line(localized, "@id:SCEN-preview");
  const targetRule = line(targetStory, "@story:US-1");
  const targetScenario = line(targetStory, "@id:SCEN-preview");
  args.mapping = [
    args.mapping[0], { ...args.mapping[1], targetStartLine: targetRule, targetEndLine: targetScenario - 1 },
    args.mapping[2], args.mapping[3], map(1, sourceBackground - 1, 1, targetBackground - 1),
    map(sourceBackground, sourceScenario - 1, targetBackground, targetRule - 1),
    map(sourceScenario, last(localized), targetScenario, last(targetStory)),
  ];
  args.operations[0].content = targetStory;
  args.operations[1].content = useCase.replace("SCEN-preview\n", "SCEN-preview#first\n");
  args.fieldDecisions = args.fieldDecisions.map((decision) => decision.field === "ScenarioRef:ok"
    ? { ...decision, value: "SCEN-preview#first" } : decision);
  return args;
}

test("localized legacy scenario is read, previewed, applied and read back through MCP", async (t) => {
  const { call } = await world(t);
  const before = await call("spec_documents", { action: "read", spec, doc: `${spec}.feature` });
  assert.equal(before.ok, true, JSON.stringify(before.error));
  assert.equal(before.data.content, localized);
  const guide = await call("spec_catalog", { view: "instruction", documentKind: "MIGRATION",
    action: "migrate", spec, clientContext: "localized-author" });
  assert.equal(guide.ok, true, JSON.stringify(guide.error));
  assert.match(guide.data.guide.text, /официальным локализованным Gherkin/u);
  assert.match(guide.data.guide.text, /Строку исходной директивы # language сопоставь с Feature/u);
  assert.match(guide.data.guide.text, /неоднозначное ключевое слово/iu);
  const args = await proposal(call);
  const prepared = await prepareGuidedPatch(call, args, "localized-author");
  assert.equal(prepared.preview.outcome, "PREVIEW");
  assert.ok(prepared.preview.requiredSelectors.some((selector) => selector.documentKind === "MIGRATION"));
  const applied = await applyGuidedPatch(call, prepared);
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
  const after = await call("spec_documents", { action: "read", spec, doc: `${spec}-user-stories.feature` });
  assert.equal(after.ok, true, JSON.stringify(after.error));
  assert.equal(after.data.content, targetStory);
  const cases = await call("spec_documents", { action: "read", spec, doc: `${spec}-use-cases.feature` });
  assert.match(cases.data.content, /ScenarioRef: ok \| SCEN-preview#first/u);
});

test("an incomplete spec with a localized canonical-named file can migrate", async (t) => {
  const stories = `${spec}-user-stories.feature`;
  const cases = `${spec}-use-cases.feature`;
  const source = `# language: ru
Функция: Stories
  @story:US-1
  Правило: Review
    Actor: Author
    Goal: Inspect
    Benefit: Safety
    @id:SCEN-preview
    Сценарий: Show
      Допустим one edit
      Когда the author requests preview
      Тогда the diff appears
`;
  const target = `Feature: Stories
  @story:US-1
  Rule: Review
    Actor: Author
    Goal: Inspect
    Benefit: Safety
    @id:SCEN-preview
    Scenario: Show
      Given one edit
      When the author requests preview
      Then the diff appears
`;
  const { root, call } = await world(t, source, {
    "README.md": "# Legacy\n\nStatus: DRAFT\n", [stories]: source, [cases]: useCase,
  });
  const neighbor = path.join(root, ".specs", "normal");
  await mkdir(neighbor);
  await writeFile(path.join(neighbor, "README.md"), "# Normal\n\nStatus: DRAFT\n");
  await writeFile(path.join(neighbor, "normal-user-stories.feature"), "Feature: Normal stories\n");
  await writeFile(path.join(neighbor, "normal-use-cases.feature"), "Feature: Normal cases\n");
  const list = await call("spec_documents", { action: "list", spec, includeSnapshot: true });
  assert.equal(list.ok, true, JSON.stringify(list.error));
  const blocked = await call("spec_patch", { intent: "patch", spec, requestId: "localized-needs-migration",
    reason: "Attempt an unrelated change before migration", clientContext: "localized-canonical-author", dryRun: true,
    operations: [{ kind: "replace_document", document: "README.md", content: "# Changed\n" }] });
  assert.equal(blocked.error?.causeCode, "UNSUPPORTED_GHERKIN_DIALECT", JSON.stringify(blocked));
  assert.ok(blocked.error.paths.includes(stories));
  const unaffected = await call("spec_patch", { intent: "patch", spec: "normal", requestId: "localized-neighbor",
    reason: "Preview an unrelated spec", clientContext: "neighbor-author", dryRun: true,
    operations: [{ kind: "replace_document", document: "README.md", content: "# Normal\n\nStatus: DRAFT\n\nMore detail.\n" }] });
  assert.equal(unaffected.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(unaffected.error));
  const hashes = Object.fromEntries(list.data.files.map((file) => [file.path, file.sha256]));
  const map = (document, sourceStartLine, sourceEndLine, targetStartLine, targetEndLine) => ({
    sourceDocument: document, sourceSha256: hashes[document], sourceStartLine, sourceEndLine,
    targetDocument: document, targetStartLine, targetEndLine,
  });
  const args = { intent: "migrateSpec", spec, requestId: "localized-canonical",
    reason: "Preserve localized source while converting the dialect", snapshot: list.data.snapshot,
    operations: [{ kind: "replace_document", document: stories, content: target },
      { kind: "replace_document", document: cases, content: useCase }],
    mapping: [map(stories, 1, 2, 1, 1), map(stories, 3, 7, 2, 6), map(stories, 8, 12, 7, 11),
      map(cases, 1, 1, 1, 1), map(cases, 2, useCase.trimEnd().split("\n").length, 2, useCase.trimEnd().split("\n").length)],
  };
  const prepared = await prepareGuidedPatch(call, args, "localized-canonical-author");
  const applied = await applyGuidedPatch(call, prepared);
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
  const read = await call("spec_documents", { action: "read", spec, doc: stories });
  assert.equal(read.data.content, target);
});

test("localized migration rejects changed content, arguments, comments, types, tags and mapping", async (t) => {
  const { call, directory } = await world(t);
  const base = await proposal(call);
  const edits = [
    ["scenario kind", (text) => text.replace("Scenario Outline: Show", "Scenario: Show")],
    ["scenario title", (text) => text.replace("Scenario Outline: Show", "Scenario Outline: Different")],
    ["step text", (text) => text.replace("When the author requests preview", "When someone deletes the file")],
    ["step type", (text) => text.replace("When the author requests preview", "Given the author requests preview")],
    ["conjunction kind", (text) => text.replace("But no edit is committed", "And no edit is committed")],
    ["background", (text) => text.replace("Given storage exists", "Given storage is missing")],
    ["data table", (text) => text.replace("| key   | <input> |", "| key   | changed |")],
    ["DocString", (text) => text.replace('{"input":"<input>"}', '{"input":"different"}')],
    ["DocString media type", (text) => text.replace('"""json', '"""text')],
    ["examples title", (text) => text.replace("Examples: Values", "Examples: Different")],
    ["examples header", (text) => text.replace("| example_id | input | output |", "| example_id | input | result |")],
    ["examples", (text) => text.replace("| first      | A     | B", "| first      | A     | C")],
    ["examples row order", (text) => text.replace("        | first      | A     | B      |\n        | second     | C     | D      |",
      "        | second     | C     | D      |\n        | first      | A     | B      |")],
    ["scenario tag", (text) => text.replace("@id:SCEN-preview @example", "@id:SCEN-preview @changed")],
    ["ordinary comment", (text) => text.replace("# the original scenario comment", "# a different scenario comment")],
    ["language-like comment", (text) => text.replace("  # language: ru", "  # language: fr")],
    ["comment trailing whitespace", (text) => text.replace("# the original scenario comment", "# the original scenario comment ")],
  ];
  for (const [label, edit] of edits) {
    const args = { ...base, requestId: `reject-${label.replace(/\s+/gu, "-")}`,
      operations: [{ ...base.operations[0], content: edit(base.operations[0].content) }, base.operations[1]] };
    const result = await call("spec_patch", { ...args, clientContext: "localized-author", dryRun: true });
    assert.equal(result.error?.causeCode, "MIGRATION_MAPPING_INVALID", `${label}: ${JSON.stringify(result)}`);
  }
  const movedBackground = targetStory.replace("  Background: Existing setup\n    Given storage exists\n", "")
    .replace("    Benefit: Safety\n", "    Benefit: Safety\n    Background: Existing setup\n      Given storage exists\n");
  const line = (text, part) => text.split("\n").findIndex((value) => value.includes(part)) + 1;
  const movedMapping = base.mapping.map((entry, index) => {
    if (index === 1) return { ...entry, targetStartLine: line(movedBackground, "@story:US-1"),
      targetEndLine: line(movedBackground, "Benefit: Safety") };
    if (index === 4) return { ...entry, targetEndLine: line(movedBackground, "@story:US-1") - 1 };
    if (index === 5) return { ...entry, targetStartLine: line(movedBackground, "Background:"),
      targetEndLine: line(movedBackground, "Background:") + 1 };
    return entry;
  });
  const scope = await call("spec_patch", { ...base, requestId: "reject-background-scope",
    operations: [{ ...base.operations[0], content: movedBackground }, base.operations[1]],
    mapping: movedMapping, clientContext: "localized-author", dryRun: true });
  assert.equal(scope.error?.causeCode, "MIGRATION_MAPPING_INVALID", JSON.stringify(scope));
  assert.match(scope.error.message, /changes scenario/u);
  const misplaced = { ...base, requestId: "reject-language-mapping", mapping: base.mapping.map((entry) =>
    entry.sourceDocument === `${spec}.feature` && entry.sourceStartLine === 1
      ? { ...entry, targetStartLine: 11, targetEndLine: 13 } : entry) };
  const rejected = await call("spec_patch", { ...misplaced, clientContext: "localized-author", dryRun: true });
  assert.equal(rejected.error?.causeCode, "MIGRATION_MAPPING_INVALID", JSON.stringify(rejected));
  assert.match(rejected.error.message, /language directive.*target Feature/u);
  assert.equal(await readFile(path.join(directory, `${spec}.feature`), "utf8"), localized);
});

test("localized legacy CRLF line coordinates survive preview and apply", async (t) => {
  const { call } = await world(t, localized.replaceAll("\n", "\r\n"));
  const args = await proposal(call);
  args.requestId = "localized-crlf";
  const prepared = await prepareGuidedPatch(call, args, "localized-crlf-author");
  const applied = await applyGuidedPatch(call, prepared);
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
  const read = await call("spec_documents", { action: "read", spec, doc: `${spec}-user-stories.feature` });
  assert.equal(read.data.content, targetStory);
});

test("a freshly packaged plugin migrates localized Gherkin through its stdio MCP", async (t) => {
  const staging = await mkdtemp(path.join(tmpdir(), "omp-localized-plugin-"));
  t.after(() => removeTempRepo(staging));
  await mkdir(path.join(staging, "scripts"));
  await mkdir(path.join(staging, "src"));
  await mkdir(path.join(staging, "plugins", "omp-spec-kit"), { recursive: true });
  await cp(path.resolve("package.json"), path.join(staging, "package.json"));
  await cp(path.resolve("scripts/build-plugin.mjs"), path.join(staging, "scripts", "build-plugin.mjs"));
  for (const tree of ["v0.1", "kernel", "adapters", "mcp", "authoring", "enforcement", "gate", "service"]) {
    await cp(path.resolve("src", tree), path.join(staging, "src", tree), { recursive: true });
  }
  await promisify(execFile)(process.execPath, [path.join(staging, "scripts", "build-plugin.mjs")], { cwd: staging });
  const serverPath = path.join(staging, "plugins", "omp-spec-kit", "dist", "mcp", "server.js");
  const { call } = await world(t, localized, null, serverPath);
  const args = await proposal(call);
  args.requestId = "localized-packaged";
  const prepared = await prepareGuidedPatch(call, args, "packaged-author");
  const applied = await applyGuidedPatch(call, prepared);
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
  const read = await call("spec_documents", { action: "read", spec, doc: `${spec}-user-stories.feature` });
  assert.equal(read.data.content, targetStory);
});

for (const [name, source] of [["French", `# language: fr
Fonctionnalité: Preview
  @id:SCEN-preview
  Scénario: Show
    Soit one edit
    Quand the author requests preview
    Alors the diff appears
`], ["Japanese without keyword whitespace", `# language: ja
機能: Preview
  @id:SCEN-preview
  シナリオ: Show
    前提one edit
    もしthe author requests preview
    ならばthe diff appears
`]]) test(`${name} legacy Gherkin migrates without changing scenario text`, async (t) => {
  const { call } = await world(t, source);
  const list = await call("spec_documents", { action: "list", spec, includeSnapshot: true });
  const args = migrationInput(list.data);
  args.mapping = args.mapping.map((entry) => entry.sourceDocument === `${spec}.feature`
    ? { ...entry, sourceStartLine: entry.sourceStartLine === 1 ? 1 : entry.sourceStartLine + 1,
      sourceEndLine: entry.sourceEndLine + 1 } : entry);
  const prepared = await prepareGuidedPatch(call, args, "french-author");
  const applied = await applyGuidedPatch(call, prepared);
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
  const read = await call("spec_documents", { action: "read", spec, doc: `${spec}-user-stories.feature` });
  assert.match(read.data.content, /Given one edit\n\s+When the author requests preview\n\s+Then the diff appears/u);
});

test("the vendored Cucumber dialect inventory normalizes all supported keyword families", async () => {
  const dialects = JSON.parse(await readFile(new URL("../node_modules/@cucumber/gherkin/src/gherkin-languages.json", import.meta.url), "utf8"));
  for (const [language, dialect] of Object.entries(dialects)) {
    if (language === "en") continue;
    const word = (kind) => dialect[kind].find((value) => value.trim() !== "*");
    const source = `# language: ${language}\n${word("feature")}: Demo\n  ${word("background")}: Setup\n` +
      `    ${word("given")}precondition\n  @id:SCEN-demo\n  ${word("scenarioOutline")}: Example\n` +
      `    ${word("given")}one <x>\n    ${word("when")}two\n    ${word("then")}three\n` +
      `    ${word("and")}four\n    ${word("but")}five\n  ${word("examples")}: Values\n` +
      "    | example_id | x |\n    | first | y |\n";
    const normalized = normalizeMigrationDialect(source, `${language}.feature`);
    assert.match(normalized.text, /Feature: Demo/u, language);
    assert.match(normalized.text, /Scenario Outline: Example/u, language);
    assert.match(normalized.text, /Then three\n\s+And four\n\s+But five/u, language);
  }
});
