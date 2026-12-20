import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";
import { spawnMcpServer } from "./helpers/mcp-world.mjs";
import { removeTempRepo } from "./helpers/kernel-world.mjs";
import { spec as migrationSpec, oldStory, oldCase, oldFeature, migrationInput } from "./helpers/migration-fixture.mjs";
import { prepareGuidedPatch, applyGuidedPatch } from "../src/mcp/guided-client.js";
import { DOCUMENT_KINDS, NODE_KINDS } from "../src/kernel/types.js";

let project;
let server;
let initialization;
before(async () => {
  project = await mkdtemp(path.join(tmpdir(), "omp-instructions-mcp-"));
  await mkdir(path.join(project, ".specs"));
  server = spawnMcpServer({ serverPath: process.env.OMP_INSTRUCTION_TEST_SERVER ?? path.resolve("src/mcp/server.js"), root: project, cwd: project });
  initialization = await server.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "instructions-test", version: "1" } });
});
after(async () => { await server.close(); await removeTempRepo(project); });

test("MCP delivers the actual story-writing guide for the requested action", async () => {
  const response = await server.request("tools/call", { name: "spec_catalog", arguments: {
    view: "instruction", documentKind: "USER_STORIES", entityKind: "USER_STORY", action: "create", spec: "demo", clientContext: "author-a",
  } });
  const envelope = response.result.structuredContent;
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  assert.equal(envelope.data.guide.selector.entityKind, "USER_STORY");
  assert.match(envelope.data.guide.text, /actor|роль/iu);
  assert.match(envelope.data.guide.text, /benefit|польз/iu);
  assert.match(envelope.data.guide.sha256, /^[a-f0-9]{64}$/u);
  assert.ok(envelope.data.receipt);
});

test("MCP instructs the caller to read guides before drafting and describes local storage and option B", async () => {
  assert.match(initialization.result.instructions, /Before composing a proposal[\s\S]*no snapshot is needed/u);
  assert.match(initialization.result.instructions, /Then preview[\s\S]*Read all required full guides again/u);
  assert.match(initialization.result.instructions, /Hosted specs live[\s\S]*orphan spec-<slug>/u);
  assert.match(initialization.result.instructions, /Local stdio reads the \.specs directory[\s\S]*non-Git/u);
  const listed = await server.request("tools/list", {});
  const patch = listed.result.tools.find((tool) => tool.name === "spec_patch");
  const variant = patch.inputSchema.oneOf.find((branch) => branch.title === "intent: patch");
  assert.match(variant.description, /Create new US and UC only with create_user_story and create_use_case/u);
  assert.match(variant.description, /create or change other entities where their specific rules allow/u);
  assert.match(variant.description, /one text edit first, then the typed creation/u);
  assert.doesNotMatch(variant.description, /textual edits may only modify existing entities/u);
  const catalogTool = listed.result.tools.find((tool) => tool.name === "spec_catalog");
  const typesDescription = catalogTool.inputSchema.oneOf.find((branch) => branch.title === "view: types").description;
  assert.doesNotMatch(typesDescription, /15 entity kinds|7 edge types/u);
  const types = await call("spec_catalog", { view: "types" });
  assert.equal(types.ok, true, JSON.stringify(types.error));
  assert.ok(types.data.entityKinds.some((kind) => kind.kind === "ROADMAP" && !/waterfall/iu.test(kind.description)));
});

async function call(name, args) {
  const response = await server.request("tools/call", { name, arguments: args });
  return response.result.structuredContent;
}
async function previewWithGuides(args, context = "author-a") {
  const first = await call("spec_patch", { ...args, clientContext: context, dryRun: true });
  assert.equal(first.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(first));
  const receipts = [];
  for (const selector of first.error.requiredSelectors) {
    const delivered = await call("spec_catalog", { view: "instruction", ...selector, spec: args.spec,
      snapshot: first.error.instructionSnapshot, clientContext: context });
    assert.equal(delivered.ok, true, JSON.stringify(delivered.error));
    receipts.push(delivered.data.receipt);
  }
  const supplied = { ...args, clientContext: context, instructionReceipts: receipts };
  const preview = await call("spec_patch", { ...supplied, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview.error));
  assert.ok(preview.data.instructionPreview);
  return { supplied, preview };
}

test("stdio explicitly refuses hosted-only review of a proposed migration", async () => {
  const proposedMigration = { requestId: "migration-draft", reason: "Inspect a migration", snapshot: "snapshot",
    operations: [{ kind: "replace_document", document: "demo-user-stories.feature", content: "Feature: Stories\n" },
      { kind: "replace_document", document: "demo-use-cases.feature", content: "Feature: Cases\n" }],
    mapping: [{ sourceDocument: "USER_STORIES.md", sourceSha256: "a".repeat(64), sourceStartLine: 1, sourceEndLine: 1,
      targetDocument: "demo-user-stories.feature", targetStartLine: 1, targetEndLine: 1 }] };
  const result = await call("spec_patch", { intent: "reviewSemantic", spec: "demo", requestId: "local-migration-review",
    reason: "Inspect the proposed target", proposedMigration, dryRun: true });
  assert.equal(result.error?.code, "PATH_FORBIDDEN", JSON.stringify(result));
  assert.match(result.error.message, /authenticated hosted owner/u);
  const guidance = await call("spec_catalog", { view: "instruction", documentKind: "MIGRATION", action: "migrate",
    spec: "demo", clientContext: "migration-reviewer" });
  assert.equal(guidance.ok, true, JSON.stringify(guidance.error));
  assert.match(guidance.data.guide.text, /локальный stdio не поддерживает hosted reviewSemantic/iu);
  assert.match(guidance.data.guide.text, /review-migration-owner\.js/u);
  assert.match(guidance.data.guide.text, /OMP_SPEC_KIT_APPROVED_COVERAGE_REFS/u);
  assert.match(guidance.data.guide.text, /semanticDecisions и semanticReviewReceipt при preview и при apply/u);
  assert.match(guidance.data.guide.text, /expectedProposalHash из preview/u);
});

test("every advertised selector delivers its exact text and invalid selectors are refused", async () => {
  const catalog = await call("spec_catalog", { view: "instructions" });
  assert.equal(catalog.ok, true, JSON.stringify(catalog.error));
  assert.ok(catalog.data.selectors.length >= 90);
  const seenRoles = new Set();
  const seenKinds = new Set();
  for (const selector of catalog.data.selectors) {
    const answer = await call("spec_catalog", { view: "instruction", ...selector, spec: "demo", clientContext: "catalog-reader" });
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    assert.deepEqual(answer.data.guide.selector, selector);
    assert.equal(createHash("sha256").update(answer.data.guide.text, "utf8").digest("hex"), answer.data.guide.sha256);
    assert.ok(answer.data.guide.version);
    seenRoles.add(selector.documentKind);
    if (selector.entityKind) seenKinds.add(selector.entityKind);
  }
  // Every document role plus the two lifecycle guides; derived so a new
  // document kind cannot silently shrink the catalog.
  assert.equal(seenRoles.size, DOCUMENT_KINDS.length + 2);
  assert.equal(seenKinds.size, NODE_KINDS.length);
  assert.ok(catalog.data.selectors.some((s) => s.documentKind === "FILE_CHANGES" && s.entityKind === "FILE" && s.action === "read"));
  assert.ok(catalog.data.selectors.some((s) => s.documentKind === "ROADMAP" && s.entityKind === "ROADMAP" && s.action === "read"));
  for (const selector of [
    { documentKind: "UNKNOWN", entityKind: "DOCUMENT", action: "create" },
    { documentKind: "DESIGN", entityKind: "UNKNOWN", action: "create" },
    { documentKind: "FILE_CHANGES", entityKind: "FILE", action: "create" },
  ]) {
    const answer = await call("spec_catalog", { view: "instruction", ...selector, spec: "demo", clientContext: "catalog-reader" });
    assert.equal(answer.ok, false);
    assert.ok(["UNKNOWN_GUIDE_KIND", "UNSUPPORTED_GUIDE_ACTION"].includes(answer.error.code), answer.error.code);
  }
});

test("ROADMAP node guidance explains its source for reading and document changes", async () => {
  for (const action of ["read", "create", "update"]) {
    const answer = await call("spec_catalog", { view: "instruction", documentKind: "ROADMAP", entityKind: "ROADMAP", action,
      spec: "roadmap-demo", clientContext: "roadmap-reader" });
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    assert.match(answer.data.guide.text, /автоматически/u);
    assert.match(answer.data.guide.text, /фиксирован: ROADMAP/u);
    assert.match(answer.data.guide.text, /ROADMAP\.md/u);
    assert.match(answer.data.guide.text, /не создавай отдельное определение/iu);
  }
});

test("MCP guidance covers migration, constraints, defaults, fixtures, and supported design decisions", async () => {
  const guides = [
    [{ documentKind: "README", entityKind: "DOCUMENT", action: "update" }, /согласуй с владельцем новую свободную Version/iu, /том же предложении и коммите/iu],
    [{ documentKind: "MIGRATION", action: "migrate" }, /журнал и Git-тег/iu, /том же коммите/iu, /PUBLICATION_OWNER_REQUIRED/u],
    [{ documentKind: "NON_FUNCTIONAL_REQUIREMENTS", entityKind: "NON_FUNCTIONAL_REQUIREMENT", action: "create" }, /для измеримого качества/iu, /для обязательного ограничения/iu],
    [{ documentKind: "SCHEMA", entityKind: "SCHEMA_ENTITY", action: "create" }, /кто его применяет/iu, /default сам по себе не заполняет/iu],
    [{ documentKind: "FIXTURES", entityKind: "FIXTURE", action: "create" }, /какие значения синтетические/iu, /подтверждено источником/iu],
    [{ documentKind: "DESIGN", entityKind: "DECISION", action: "create" }, /учебный пример с условными данными/iu, /дешевле в поддержке/iu],
    [{ documentKind: "USER_STORIES", entityKind: "USER_STORY", action: "create" }, /entity\.covers содержит только локальные FR\/NFR/u, /entity\.refs — только полные ссылки/u],
    [{ documentKind: "USE_CASES", entityKind: "USE_CASE", action: "create" }, /decision ветки ссылается на ID существующего шага/u, /entity\.refs — полные ссылки/u],
    [{ documentKind: "USER_STORIES", entityKind: "SCENARIO", action: "create" }, /английские ключевые слова Gherkin/u, /текст шагов могут быть на языке проекта/u, /SCEN-show-preview/u, /уникален во всех таблицах этого сценария/u],
    [{ documentKind: "TASKS", entityKind: "TASK", action: "create" }, /для любой задачи, включая исследовательскую и документационную/iu, /не требует исполнять Gherkin/u, /approveBddCoverage/u, /repositoryRootFingerprint/u, /review-bdd-owner\.js/u],
    [{ documentKind: "ROADMAP", entityKind: "DOCUMENT", action: "create" }, /ответственного за карту, горизонт планирования и дату актуальности/u],
    [{ documentKind: "ACCEPTANCE_CRITERIA", entityKind: "ACCEPTANCE_CRITERION", action: "create" }, /review-bdd-owner\.js/u, /OMP_SPEC_KIT_APPROVED_COVERAGE_REFS/u],
  ];
  for (const [selector, ...requirements] of guides) {
    const answer = await call("spec_catalog", { view: "instruction", ...selector, spec: "demo", clientContext: "guide-review" });
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    for (const pattern of requirements) assert.match(answer.data.guide.text, pattern);
  }
});

test("a scaffold requires its delivered guide, a checked preview, and the existing elicitation guard", async () => {
  const args = { intent: "createSpec", requestId: "create-demo", reason: "Create a test scaffold", spec: "demo", title: "Demo" };
  const { supplied, preview } = await previewWithGuides(args);
  assert.deepEqual(preview.data.requiredSelectors, [{ documentKind: "SCAFFOLD", entityKind: null, action: "create" }]);
  const apply = { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false };
  const wrongContext = await call("spec_patch", { ...apply, clientContext: "author-b" });
  assert.equal(wrongContext.error?.code, "CONFLICT");
  const elicitation = await call("spec_patch", apply);
  assert.equal(elicitation.data?.error?.code, "ELICITATION_REQUIRED", JSON.stringify(elicitation));
  const created = await call("spec_patch", apply);
  assert.equal(created.data?.outcome, "APPLIED", JSON.stringify(created));
  assert.match(await readFile(path.join(project, ".specs", "demo", "demo-user-stories.feature"), "utf8"), /^Feature:/u);
  const readiness = await call("spec_patch", { intent: "confirmTaskCreation", spec: "demo", requestId: "draft-fix-label",
    reason: "Inspect admission", entity: "TASK-1", subject: "Draft", requirements: ["FR-1"], dryRun: true });
  assert.equal(readiness.error?.code, "SPEC_NOT_READY", JSON.stringify(readiness.error));
  assert.ok(readiness.error.fix.length > 0);
  assert.ok(readiness.error.fix.every((step) => step.arguments.reason.startsWith("Draft template requiring domain review:")));
});

test("scaffold title cannot smuggle authored content or new definitions", async () => {
  const result = await call("spec_patch", { intent: "createSpec", requestId: "scaffold-injection",
    reason: "Reject injected content", spec: "scaffold-injection",
    title: "Demo\n\n## FR-1: Injected behavior\n\nA secret requirement.", dryRun: true });
  assert.equal(result.error?.code, "INVALID_REQUEST", JSON.stringify(result.error));
  await assert.rejects(readFile(path.join(project, ".specs", "scaffold-injection", "FR.md")), { code: "ENOENT" });
});

test("creating an empty target directory after scaffold preview is a conflict", async () => {
  const args = { intent: "createSpec", requestId: "scaffold-race", reason: "Test absence precondition", spec: "scaffold-race" };
  const { supplied, preview } = await previewWithGuides(args);
  const dir = path.join(project, ".specs", args.spec);
  await mkdir(dir);
  const stale = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false });
  assert.equal(stale.error?.code, "CONFLICT", JSON.stringify(stale.error));
  await rmdir(dir);
});

test("typed US and UC compile atomically against the final snapshot", async () => {
  const operations = [
    { kind: "create_user_story", document: "demo-user-stories.feature", entity: {
      id: "US-1", title: "Просмотр", actor: "Автор", goal: "Видеть пример", benefit: "Понять результат",
      scenarios: [{ id: "SCEN-view", title: "Show result", kind: "scenario", steps: [
        { keyword: "Given", text: "a prepared request" }, { keyword: "When", text: "the author submits it" },
        { keyword: "Then", text: "a result appears" },
      ] }],
    } },
    { kind: "create_use_case", document: "demo-use-cases.feature", entity: {
      id: "UC-1", title: "Preview", actor: "Author", storyId: "US-1", boundary: "MCP",
      trigger: "request", precondition: "data exist", success: "view", steps: [{ id: "send", text: "Send request" }],
      branches: [{ id: "valid", decision: "send", condition: "Valid request", outcome: "Diff", exit: "end", scenarioRef: "SCEN-view" }],
    } },
  ];
  const args = { intent: "patch", requestId: "typed-demo", reason: "Add a story and case", spec: "demo", operations };
  const { supplied, preview } = await previewWithGuides(args);
  assert.ok(preview.data.requiredSelectors.some((s) => s.entityKind === "USER_STORY" && s.action === "create"));
  assert.ok(preview.data.requiredSelectors.some((s) => s.entityKind === "USE_CASE" && s.action === "create"));
  assert.ok(preview.data.requiredSelectors.some((s) => s.entityKind === "SCENARIO" && s.action === "create"));
  const applied = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
});

test("text edits and typed US/UC creation share one atomic MCP proposal", async () => {
  const storyPath = path.join(project, ".specs", "demo", "demo-user-stories.feature");
  const casePath = path.join(project, ".specs", "demo", "demo-use-cases.feature");
  const beforeStory = await readFile(storyPath, "utf8");
  const beforeCase = await readFile(casePath, "utf8");
  const storyEdit = beforeStory.replace("Actor: Автор", "Actor: Редактор");
  const caseEdit = beforeCase.replace("Actor: Author", "Actor: Reviewer");
  assert.notEqual(storyEdit, beforeStory);
  assert.notEqual(caseEdit, beforeCase);
  const newStory = { kind: "create_user_story", document: "demo-user-stories.feature", entity: {
    id: "US-4", title: "Review a change", actor: "Reviewer", goal: "See the result", benefit: "Avoid mistakes",
    scenarios: [{ id: "SCEN-mixed", title: "Inspect", kind: "scenario", steps: [
      { keyword: "Given", text: "a change" }, { keyword: "When", text: "it is reviewed" },
      { keyword: "Then", text: "its result is visible" },
    ] }],
  } };
  const newCase = { kind: "create_use_case", document: "demo-use-cases.feature", entity: {
    id: "UC-4", title: "Inspect change", actor: "Reviewer", storyId: "US-4", boundary: "MCP",
    trigger: "review", precondition: "change exists", success: "result is visible",
    steps: [{ id: "inspect", text: "Inspect the change" }],
    branches: [{ id: "valid", decision: "inspect", condition: "Valid change", outcome: "Result", exit: "end", scenarioRef: "SCEN-mixed" }],
  } };
  const args = { intent: "patch", requestId: "mixed-typed-text", reason: "Revise existing entries and create linked entries",
    spec: "demo", operations: [
      { kind: "replace_document", document: "demo-user-stories.feature", content: storyEdit }, newStory,
      { kind: "replace_document", document: "demo-use-cases.feature", content: caseEdit }, newCase,
    ] };
  const { supplied, preview } = await previewWithGuides(args, "mixed-author");
  for (const kind of ["USER_STORY", "USE_CASE"]) {
    assert.ok(preview.data.requiredSelectors.some((s) => s.entityKind === kind && s.action === "update"), kind);
    assert.ok(preview.data.requiredSelectors.some((s) => s.entityKind === kind && s.action === "create"), kind);
  }
  const applied = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error));
  const afterStory = await readFile(storyPath, "utf8");
  const afterCase = await readFile(casePath, "utf8");
  assert.match(afterStory, /Actor: Редактор/u);
  assert.match(afterStory, /@story:US-4/u);
  assert.match(afterCase, /Actor: Reviewer/u);
  assert.match(afterCase, /@case:UC-4 @story:US-4/u);

  const backwards = await call("spec_patch", { ...args, requestId: "mixed-reversed",
    operations: [{ ...newStory, entity: { ...newStory.entity, id: "US-6", scenarios: [
      { ...newStory.entity.scenarios[0], id: "SCEN-reversed" },
    ] } }, { kind: "replace_document", document: newStory.document, content: afterStory }], dryRun: true });
  assert.equal(backwards.error?.code, "INVALID_REQUEST", JSON.stringify(backwards.error));
  assert.match(backwards.error.message, /must precede typed creations/u);

  const hiddenStory = "\n  @story:US-666\n  Rule: Unapproved raw creation\n    Actor: Person\n    Goal: Bypass typed creation\n    Benefit: Hide a new story\n    @id:SCEN-hidden\n    Scenario: Hidden\n      Given a request\n      When it runs\n      Then a result appears\n";
  const bypass = await call("spec_patch", { intent: "patch", requestId: "mixed-bypass",
    reason: "Reject untyped story", spec: "demo", dryRun: true, operations: [
      { kind: "replace_document", document: newStory.document, content: afterStory + hiddenStory },
      { ...newStory, entity: { ...newStory.entity, id: "US-5", scenarios: [
        { ...newStory.entity.scenarios[0], id: "SCEN-another" },
      ] } },
    ] });
  assert.equal(bypass.error?.code, "VALIDATION_FAILED", JSON.stringify(bypass.error));
  assert.equal(bypass.error.causeCode, "TYPED_GHERKIN_CREATE_REQUIRED", JSON.stringify(bypass.error));
  assert.equal(await readFile(storyPath, "utf8"), afterStory);
  assert.equal(await readFile(casePath, "utf8"), afterCase);
});


test("MCP update guides lead to a checked text edit of an existing story", async () => {
  for (const [documentKind, entityKind] of [["USER_STORIES", "USER_STORY"], ["USE_CASES", "USE_CASE"],
    ["USER_STORIES", "SCENARIO"]]) {
    const guide = await call("spec_catalog", { view: "instruction", documentKind, entityKind, action: "update",
      spec: "demo", clientContext: "edit-author" });
    assert.equal(guide.ok, true, JSON.stringify(guide.error));
    assert.match(guide.data.guide.text, /replace_document/u);
    assert.match(guide.data.guide.text, /expectedSha/u);
    assert.doesNotMatch(guide.data.guide.text, /## Пример типизированного создания/u);
  }
  const document = "demo-user-stories.feature";
  const read = await call("spec_documents", { action: "read", spec: "demo", doc: document, readForEdit: true });
  assert.equal(read.ok, true, JSON.stringify(read.error));
  const content = read.data.content.replace("Benefit: Понять результат", "Benefit: Понять проверенный результат");
  assert.notEqual(content, read.data.content);
  const operation = { kind: "replace_document", document, content, expectedSha: read.data.sha256 };
  const args = { intent: "patch", requestId: "guided-story-edit", reason: "Clarify an existing story",
    spec: "demo", operations: [operation] };
  const stale = await call("spec_patch", { ...args, operations: [{ ...operation, expectedSha: "0".repeat(64) }], dryRun: true });
  assert.equal(stale.error?.code, "CONFLICT", JSON.stringify(stale.error));
  const { supplied, preview } = await previewWithGuides(args, "edit-author");
  const applied = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error));
  const after = await call("spec_documents", { action: "read", spec: "demo", doc: document, readForEdit: true });
  assert.equal(after.data.content, content);
});
test("typed examples delivered by MCP are accepted as a linked story and use case", async () => {
  const operations = [];
  let deliveredPair;
  for (const [documentKind, entityKind, expectedKind] of [
    ["USER_STORIES", "USER_STORY", "create_user_story"],
    ["USE_CASES", "USE_CASE", "create_use_case"],
  ]) {
    const result = await call("spec_catalog", { view: "instruction", documentKind, entityKind,
      action: "create", spec: "demo", clientContext: "guide-example-reader" });
    assert.equal(result.ok, true, JSON.stringify(result.error));
    const example = result.data.guide.text.match(/```json\n([\s\S]*?)\n```/u);
    assert.ok(example, `No typed example returned for ${entityKind}`);
    const operation = JSON.parse(example[1]);
    assert.equal(operation.kind, expectedKind);
    operations.push(operation);
    if (entityKind === "USE_CASE") {
      deliveredPair = [...result.data.guide.text.matchAll(/```json\n([\s\S]*?)\n```/gu)]
        .map((match) => JSON.parse(match[1])).find(Array.isArray);
      assert.ok(deliveredPair, "use-case guide must show a linked pair in one proposal");
    }
  }
  assert.deepEqual(deliveredPair, operations);
  const args = { intent: "patch", requestId: "delivered-guide-examples", reason: "Exercise the delivered examples",
    spec: "demo", operations: deliveredPair };
  const { supplied, preview } = await previewWithGuides(args, "guide-example-writer");
  const applied = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  const stories = await readFile(path.join(project, ".specs", "demo", "demo-user-stories.feature"), "utf8");
  const cases = await readFile(path.join(project, ".specs", "demo", "demo-use-cases.feature"), "utf8");
  assert.match(stories, /@story:US-9001/u);
  assert.match(stories, /@id:SCEN-guide-preview/u);
  assert.match(cases, /@case:UC-9001 @story:US-9001/u);
  assert.match(cases, /ScenarioRef: valid \| SCEN-guide-preview/u);
});
test("scenario creation guides lead to new scenarios in existing story and use-case rules", async () => {
  const operations = [];
  for (const [documentKind, document, scenarioId] of [
    ["USER_STORIES", "demo-user-stories.feature", "SCEN-existing-story"],
    ["USE_CASES", "demo-use-cases.feature", "SCEN-existing-case"],
  ]) {
    const guide = await call("spec_catalog", { view: "instruction", documentKind, entityKind: "SCENARIO",
      action: "create", spec: "demo", clientContext: "scenario-guide-reader" });
    assert.equal(guide.ok, true, JSON.stringify(guide.error));
    assert.match(guide.data.guide.text, /replace_document/u);
    assert.match(guide.data.guide.text, /expectedSha/u);
    assert.match(guide.data.guide.text, /существующ/iu);
    const read = await call("spec_documents", { action: "read", spec: "demo", doc: document, readForEdit: true });
    assert.equal(read.ok, true, JSON.stringify(read.error));
    const addition = `\n    @id:${scenarioId}\n    Scenario: Show a verified result\n      Given a prepared change\n      When the author requests a preview\n      Then the result is visible\n`;
    operations.push({ kind: "replace_document", document, content: `${read.data.content.trimEnd()}\n${addition}`, expectedSha: read.data.sha256 });
  }
  const input = { intent: "patch", requestId: "existing-rule-scenarios", reason: "Add examples to existing rules", spec: "demo", operations };
  const { supplied, preview } = await previewWithGuides(input, "existing-rule-author");
  assert.ok(preview.data.requiredSelectors.some((selector) => selector.entityKind === "SCENARIO" && selector.action === "create"));
  const applied = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
  for (const id of ["SCEN-existing-story", "SCEN-existing-case"]) {
    const result = await call("spec_entities", { mode: "get", canonicalId: `demo:${id}` });
    assert.equal(result.ok, true, JSON.stringify(result.error));
    assert.equal(result.data.node.kind, "SCENARIO");
  }
});

test("an unrelated malformed neighbor does not prevent a selected draft edit", async () => {
  const neighbor = path.join(project, ".specs", "bad-legacy");
  const filename = path.join(neighbor, "bad-legacy-user-stories.feature");
  const requirement = path.join(neighbor, "FR.md");
  const malformed = "Feature: Broken\n  Scenario: Bad\n    Given state\n    When used\n    Then outcome\n  Rule not grammar\n";
  await mkdir(neighbor);
  await writeFile(filename, malformed);
  await writeFile(requirement, "# Requirements\n\n## FR-1: Referenced behavior\n\nExternal behavior.\n");
  try {
    const create = { intent: "createSpec", requestId: "create-next-to-broken", reason: "Create an isolated draft",
      spec: "isolated-new", title: "Isolated draft" };
    const prepared = await previewWithGuides(create);
    const applyCreate = { ...prepared.supplied, instructionPreview: prepared.preview.data.instructionPreview, dryRun: false };
    let created = await call("spec_patch", applyCreate);
    if (created.data?.error?.code === "ELICITATION_REQUIRED") created = await call("spec_patch", applyCreate);
    assert.equal(created.data?.outcome, "APPLIED", JSON.stringify(created.error ?? created.data));
    const doc = path.join(project, ".specs", "demo", "DESIGN.md");
    const original = await readFile(doc, "utf8");
    const args = { intent: "patch", requestId: "unrelated-legacy-draft", reason: "Edit only the selected draft",
      spec: "demo", operations: [{ kind: "replace_document", document: "DESIGN.md", content: `${original}\nDraft design note.\n` }] };
    const { supplied, preview } = await previewWithGuides(args);
    const applied = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false });
    assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
    assert.equal(await readFile(filename, "utf8"), malformed);

    const withDependency = `${await readFile(doc, "utf8")}\n## DEC-990: External\n\n**Refs:** bad-legacy:FR-1\n`;
    const blocked = await call("spec_patch", { intent: "patch", requestId: "related-invalid-draft",
      reason: "Do not use a malformed dependency", spec: "demo", clientContext: "author-a", dryRun: true,
      operations: [{ kind: "replace_document", document: "DESIGN.md", content: withDependency }] });
    assert.equal(blocked.error?.code, "VALIDATION_FAILED", JSON.stringify(blocked));
    assert.ok(blocked.error.findings.some((finding) => finding.path?.startsWith(".specs/bad-legacy/")), JSON.stringify(blocked));
  } finally {
    await unlink(filename);
    await unlink(requirement);
    await rmdir(neighbor);
  }
});

test("a legacy migration retains its snapshot and owner-decision checks through MCP", async (t) => {
  const neighbor = path.join(project, ".specs", "broken-neighbor");
  const brokenFile = path.join(neighbor, "broken-neighbor-user-stories.feature");
  const brokenText = "Feature: Broken neighbor\n  Rule not grammar\n";
  await mkdir(neighbor);
  await writeFile(brokenFile, brokenText);
  t.after(async () => { await unlink(brokenFile); await rmdir(neighbor); });
  const dir = path.join(project, ".specs", migrationSpec);
  await mkdir(dir);
  for (const [name, contents] of Object.entries({
    "README.md": "# Legacy\n\nStatus: DRAFT\n", "USER_STORIES.md": oldStory,
    "USE_CASES.md": oldCase, [`${migrationSpec}.feature`]: oldFeature, "FR.md": "# Requirements\n",
  })) await writeFile(path.join(dir, name), contents);
  const list = await call("spec_documents", { action: "list", spec: migrationSpec, includeSnapshot: true });
  assert.equal(list.ok, true, JSON.stringify(list.error));
  const args = migrationInput(list.data);
  const inventedScenario = { ...args, requestId: "invented-migration-scenario",
    operations: [{ ...args.operations[0], content: args.operations[0].content + `
    @id:SCEN-invented
    Scenario: Stories
      Given an invented input
      When someone invokes it
      Then an invented outcome appears
` }, args.operations[1]] };
  const invented = await call("spec_patch", { ...inventedScenario, dryRun: true, clientContext: "author-a" });
  assert.equal(invented.error?.causeCode, "MIGRATION_MAPPING_INVALID", JSON.stringify(invented.error));
  assert.match(invented.error.message, /scenario/iu);
  const fakeScenarioMapping = { ...inventedScenario, requestId: "fake-migration-scenario-map", mapping: [...args.mapping, {
    sourceDocument: "USER_STORIES.md", sourceSha256: list.data.files.find((file) => file.path === "USER_STORIES.md").sha256,
    sourceStartLine: 1, sourceEndLine: 1, targetDocument: args.operations[0].document, targetStartLine: 15, targetEndLine: 15,
  }] };
  const falselyMapped = await call("spec_patch", { ...fakeScenarioMapping, dryRun: true, clientContext: "author-a" });
  assert.equal(falselyMapped.error?.causeCode, "MIGRATION_MAPPING_INVALID", JSON.stringify(falselyMapped.error));
  const hiddenChanges = await call("spec_patch", { ...args, clientContext: "author-a", dryRun: true,
    operations: [...args.operations,
      { kind: "replace_document", document: "FR.md", content: "# Requirements\n\n## FR-1: New behavior\n\nA new assertion.\n" },
      { kind: "replace_document", document: "README.md", content: "# Legacy\n\nStatus: DRAFT\n\nA new assertion.\n" },
    ] });
  assert.equal(hiddenChanges.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(hiddenChanges.error));
  assert.ok(hiddenChanges.error.requiredSelectors.some((s) => s.documentKind === "FUNCTIONAL_REQUIREMENTS" && s.entityKind === "FUNCTIONAL_REQUIREMENT"));
  assert.ok(hiddenChanges.error.requiredSelectors.some((s) => s.documentKind === "README" && s.entityKind === "DOCUMENT"));
  assert.equal(await readFile(path.join(dir, "FR.md"), "utf8"), "# Requirements\n");
  const { supplied, preview } = await previewWithGuides(args);
  assert.ok(preview.data.requiredSelectors.some((s) => s.documentKind === "MIGRATION"));
  assert.ok(preview.data.requiredSelectors.some((s) => s.entityKind === "USE_CASE" && s.action === "update"));
  await writeFile(path.join(dir, "USER_STORIES.md"), oldStory + "\n");
  const changedList = await call("spec_documents", { action: "list", spec: migrationSpec, includeSnapshot: true });
  const changedArgs = migrationInput(changedList.data);
  const changed = await call("spec_patch", { ...changedArgs, clientContext: "author-a",
    instructionReceipts: supplied.instructionReceipts, dryRun: true });
  assert.equal(changed.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(changed.error));
  assert.notEqual(changed.error.instructionSnapshot, preview.data.instructionSnapshot);
  await writeFile(path.join(dir, "USER_STORIES.md"), oldStory);
  const applied = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview,
    expectedProposalHash: preview.data.proposalHash, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  const replay = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview,
    expectedProposalHash: preview.data.proposalHash, dryRun: false });
  assert.equal(replay.data?.outcome, "APPLIED", JSON.stringify(replay));
  assert.match(await readFile(path.join(dir, `${migrationSpec}-use-cases.feature`), "utf8"), /@case:UC-1/u);
  assert.equal(await readFile(brokenFile, "utf8"), brokenText);
});

test("raw text cannot introduce another story, including in a mixed package", async () => {
  const doc = "demo-user-stories.feature";
  const file = path.join(project, ".specs", "demo", doc);
  const before = await readFile(file, "utf8");
  const added = `\n  @story:US-2\n  Rule: Raw bypass\n    Actor: Author\n    Goal: Alter the spec\n    Benefit: None\n    @id:SCEN-raw\n    Scenario: Raw\n      Given an edit\n      When it is submitted\n      Then it is stored\n`;
  const response = await call("spec_patch", { intent: "patch", requestId: "raw-bypass", reason: "Test bypass",
    spec: "demo", dryRun: false, operations: [{ kind: "replace_document", document: doc, content: before + added }] });
  assert.equal(response.error?.causeCode, "TYPED_GHERKIN_CREATE_REQUIRED", JSON.stringify(response.error));
  assert.equal(await readFile(file, "utf8"), before);
});

test("preview detects forged receipts, changed context and changed snapshots", async () => {
  const design = path.join(project, ".specs", "demo", "DESIGN.md");
  const readme = path.join(project, ".specs", "demo", "README.md");
  const beforeDesign = await readFile(design, "utf8");
  const beforeReadme = await readFile(readme, "utf8");
  const args = { intent: "patch", requestId: "design-update", reason: "Document a decision", spec: "demo",
    operations: [{ kind: "replace_document", document: "DESIGN.md", content: beforeDesign + "\n## DEC-1: Choose existing library\n\nCompare maintained options.\n" }] };
  const { supplied, preview } = await previewWithGuides(args);
  assert.ok(preview.data.requiredSelectors.some((s) => s.documentKind === "DESIGN" && s.entityKind === "DOCUMENT"));
  assert.ok(preview.data.requiredSelectors.some((s) => s.documentKind === "DESIGN" && s.entityKind === "DECISION"));
  const forged = await call("spec_patch", { ...supplied, instructionReceipts: ["e30.fake"], dryRun: true });
  assert.equal(forged.error?.code, "INSTRUCTION_REQUIRED");
  const other = await call("spec_patch", { ...supplied, clientContext: "author-b", dryRun: true });
  assert.equal(other.error?.code, "INSTRUCTION_REQUIRED");
  await writeFile(readme, beforeReadme + "\nAnother editor changed the snapshot.\n");
  const stale = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false });
  assert.equal(stale.error?.code, "CONFLICT", JSON.stringify(stale.error));
  assert.equal(await readFile(design, "utf8"), beforeDesign);
  await writeFile(readme, beforeReadme);
});

test("typed creation preserves mixed original newlines and supports several rules in one document", async () => {
  const file = path.join(project, ".specs", "demo", "demo-user-stories.feature");
  const text = await readFile(file, "utf8");
  const mixed = text.replace("\n", "\r\n");
  await writeFile(file, mixed);
  const story = (id, scenario) => ({ kind: "create_user_story", document: "demo-user-stories.feature", entity: {
    id, title: `Story ${id}`, actor: "Author", goal: "Review an example", benefit: "Find errors",
    scenarios: [{ id: scenario, title: "Show", kind: "outline", steps: [
      { keyword: "Given", text: "input <input>", dataTable: { rows: [["key", "value"], ["x", "y"]] } },
      { keyword: "When", text: "submitted", docString: { content: "{\"value\":1}", mediaType: "json" } },
      { keyword: "Then", text: "result <result>" },
    ], examples: [{ headers: ["example_id", "input", "result"], rows: [["one", "1", "ok"]] }] }],
  } });
  const args = { intent: "patch", requestId: "two-stories", reason: "Create two stories", spec: "demo",
    operations: [story("US-2", "SCEN-two"), story("US-3", "SCEN-three")] };
  const { supplied, preview } = await previewWithGuides(args);
  const applied = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error));
  const after = await readFile(file, "utf8");
  assert.ok(after.startsWith(mixed));
  assert.match(after, /@story:US-2/u);
  assert.match(after, /@story:US-3/u);
});



test("delivered Markdown heading examples create the expected nodes through MCP", async () => {
  const slug = "heading-check";
  const dir = path.join(project, ".specs", slug);
  await mkdir(dir);
  for (const [name, content] of Object.entries({
    "README.md": "# Heading checks\n\nStatus: DRAFT\n",
    [slug + "-user-stories.feature"]: "Feature: Stories\n",
    [slug + "-use-cases.feature"]: "Feature: Cases\n",
  })) await writeFile(path.join(dir, name), content);
  const definitions = [
    ["RESEARCH", "RESEARCH_FINDING", "RF-1", "## RF-1: Наблюдение"],
    ["RESEARCH", "RISK", "RISK-1", "## RISK-1: Риск"],
    ["FUNCTIONAL_REQUIREMENTS", "FUNCTIONAL_REQUIREMENT", "FR-1", "## FR-1: Поведение"],
    ["NON_FUNCTIONAL_REQUIREMENTS", "NON_FUNCTIONAL_REQUIREMENT", "NFR-LATENCY-1", "## NFR-LATENCY-1: Задержка"],
    ["ACCEPTANCE_CRITERIA", "ACCEPTANCE_CRITERION", "AC-1.1", "## AC-1.1: Наблюдение"],
    ["ACCEPTANCE_CRITERIA", "ACCEPTANCE_CRITERION", "AC-NFR-LATENCY-1.1", "## AC-NFR-LATENCY-1.1: Измерение"],
    ["DESIGN", "DECISION", "DEC-1", "## DEC-1: Решение"],
    ["FILE_CHANGES", "FILE_CHANGE", "FC-1", "## FC-1: Изменение пути"],
    ["FIXTURES", "FIXTURE", "FIXTURE-1", "## FIXTURE-1: Тестовые данные"],
    ["SCHEMA", "SCHEMA_ENTITY", "SCHEMA-1", "## SCHEMA-1: Контракт"],
  ];
  for (const [documentKind, entityKind, , heading] of definitions) {
    const guide = await call("spec_catalog", { view: "instruction", documentKind, entityKind, action: "create",
      spec: slug, clientContext: "heading-author" });
    assert.equal(guide.ok, true, JSON.stringify(guide.error));
    assert.ok(guide.data.guide.text.includes(heading), heading);
    assert.match(guide.data.guide.text, /spec_entities/u);
  }
  const taskGuide = await call("spec_catalog", { view: "instruction", documentKind: "TASKS", entityKind: "TASK",
    action: "create", spec: slug, clientContext: "heading-author" });
  assert.match(taskGuide.data.guide.text, /## TASK-1: Результат/u);
  assert.match(taskGuide.data.guide.text, /не создавай её вставкой этого заголовка/u);
  const documents = {
    "RESEARCH.md": "# Research\n\n## RF-1: Наблюдение\n\nSource: fixture\n\n## RISK-1: Риск\n\nImpact: Unknown\n",
    "FR.md": "# Requirements\n\n## FR-1: Поведение\n\nThe system shows a result.\n",
    "NFR.md": "# Quality\n\n## NFR-LATENCY-1: Задержка\n\nBudget: Pending owner decision\n",
    "ACCEPTANCE_CRITERIA.md": "# Acceptance\n\n## AC-1.1: Наблюдение\n\nThe result is visible.\n\n" +
      "## AC-NFR-LATENCY-1.1: Измерение\n\nLatency is measured.\n",
    "DESIGN.md": "# Design\n\n## DEC-1: Решение\n\nRationale: Compare supported options.\n",
    "FILE_CHANGES.md": "# Changes\n\n## FC-1: Изменение пути\n\nAction: create\nPlanned: true\nPath: src/example.txt\n",
    "FIXTURES.md": "# Fixtures\n\n## FIXTURE-1: Тестовые данные\n\nfixtureType: synthetic\n",
    [slug + "_SCHEMA.md"]: "# Schema\n\n## SCHEMA-1: Контракт\n\nA bounded request.\n",
  };
  const args = { intent: "patch", requestId: "heading-examples", reason: "Exercise guide syntax in a synthetic corpus",
    spec: slug, operations: Object.entries(documents).map(([document, content]) => ({ kind: "replace_document", document, content })) };
  const { supplied, preview } = await previewWithGuides(args, "heading-author");
  const apply = { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false };
  let applied = await call("spec_patch", apply);
  if (applied.data?.error?.code === "ELICITATION_REQUIRED") applied = await call("spec_patch", apply);
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
  for (const [, kind, id] of definitions) {
    const read = await call("spec_entities", { mode: "get", canonicalId: slug + ":" + id });
    assert.equal(read.ok, true, JSON.stringify(read.error));
    assert.equal(read.data.node.kind, kind, id);
  }
});
test("the delivered criterion example uses the allocator and the task example exposes its gated inputs", async () => {
  const slug = "heading-check";
  const criterionGuide = await call("spec_catalog", { view: "instruction", documentKind: "ACCEPTANCE_CRITERIA",
    entityKind: "ACCEPTANCE_CRITERION", action: "create", spec: slug, clientContext: "criterion-example" });
  assert.equal(criterionGuide.ok, true, JSON.stringify(criterionGuide.error));
  const criterionBlock = criterionGuide.data.guide.text.match(/```json\n([\s\S]*?)\n```/u);
  assert.ok(criterionBlock);
  const criterion = { ...JSON.parse(criterionBlock[1]), spec: slug, requestId: "criterion-guide-test" };
  assert.equal(criterion.intent, "addAcceptanceCriterion");
  assert.equal(Object.hasOwn(criterion, "entity"), false);
  const { supplied, preview } = await previewWithGuides(criterion, "criterion-guide-author");
  assert.match(JSON.stringify(preview.data.operations), /AC-1\.2/u, "preview must show the allocated next ID");
  const applied = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
  const readback = await call("spec_entities", { mode: "get", canonicalId: `${slug}:AC-1.2` });
  assert.equal(readback.data?.node?.kind, "ACCEPTANCE_CRITERION", JSON.stringify(readback.error ?? {}));

  const taskGuide = await call("spec_catalog", { view: "instruction", documentKind: "TASKS", entityKind: "TASK",
    action: "create", spec: slug, clientContext: "task-example" });
  assert.equal(taskGuide.ok, true, JSON.stringify(taskGuide.error));
  const taskBlock = taskGuide.data.guide.text.match(/```json\n([\s\S]*?)\n```/u);
  assert.ok(taskBlock);
  const task = { ...JSON.parse(taskBlock[1]), spec: slug, requestId: "task-guide-test" };
  assert.equal(task.intent, "confirmTaskCreation");
  assert.equal(typeof task.entity, "string");
  assert.equal(typeof task.subject, "string");
  assert.deepEqual(task.requirements, ["FR-1"]);
  assert.equal(task.coverageScope, "preview");
  assert.match(task.description, /исходный файл остаётся неизменным/u);
  assert.match(taskGuide.data.guide.text, /description[\s\S]*Done When/u);
  const attempted = await call("spec_patch", task);
  assert.equal(attempted.error?.code, "SPEC_NOT_READY", JSON.stringify(attempted));
  assert.notEqual(attempted.data?.outcome, "APPLIED", "the example must not bypass owner and BDD gates");
});
test("MCP keeps unknown fixture provenance and file-change intent unknown", async () => {
  const slug = "observed-facts";
  const dir = path.join(project, ".specs", slug);
  await mkdir(dir);
  const fixtures = "# Fixtures\n\n## FIXTURE-1: Source not established\n\nUnknown source.\n\n" +
    "## FIXTURE-2: Confirmed real\n\nType: real\n\n" +
    "## FIXTURE-3: Confirmed synthetic\n\nfixtureType: synthetic\n\n" +
    "## FIXTURE-4: Unsupported type\n\nType: anonymized\n";
  const changes = "# File changes\n\n## FC-1: Unspecified\n\nPath: src/unknown.txt\n\n" +
    "## FC-2: Unsupported action\n\nAction: rename\nPath: src/renamed.txt\n\n" +
    "## FC-3: Legacy declared plan\n\nAction: create (planned for v4)\nPath: src/planned.txt\n\n" +
    "## FC-4: Explicitly not planned\n\nAction: delete\nPlanned: false\nPath: src/removed.txt\n\n" +
    "## FC-5: Undecided status\n\nAction: edit\nPlanned: undecided\nPath: src/edited.txt\n";
  for (const [name, content] of Object.entries({
    "README.md": "# Observed facts\n\nStatus: DRAFT\n",
    [slug + "-user-stories.feature"]: "Feature: Stories\n",
    [slug + "-use-cases.feature"]: "Feature: Cases\n",
    "FIXTURES.md": fixtures,
    "FILE_CHANGES.md": changes,
  })) await writeFile(path.join(dir, name), content);
  const refreshed = await call("spec_patch", { intent: "reviewSemantic", spec: slug, requestId: "read-observed-facts",
    reason: "Inspect the synthetic test corpus", dryRun: true });
  assert.equal(refreshed.ok, true, JSON.stringify(refreshed.error));
  const get = async (id) => {
    const result = await call("spec_entities", { mode: "get", canonicalId: slug + ":" + id, projection: "full" });
    assert.equal(result.ok, true, JSON.stringify(result.error));
    return result.data.node.attributes;
  };
  assert.equal((await get("FIXTURE-1")).fixtureType, "unknown");
  assert.equal((await get("FIXTURE-2")).fixtureType, "real");
  assert.equal((await get("FIXTURE-3")).fixtureType, "synthetic");
  assert.equal((await get("FIXTURE-4")).fixtureType, "unknown");
  assert.deepEqual({ action: (await get("FC-1")).action, planned: (await get("FC-1")).planned },
    { action: "unknown", planned: null });
  assert.deepEqual({ action: (await get("FC-2")).action, planned: (await get("FC-2")).planned },
    { action: "unknown", planned: null });
  assert.deepEqual({ action: (await get("FC-3")).action, planned: (await get("FC-3")).planned },
    { action: "create", planned: true });
  assert.deepEqual({ action: (await get("FC-4")).action, planned: (await get("FC-4")).planned },
    { action: "delete", planned: false });
  assert.deepEqual({ action: (await get("FC-5")).action, planned: (await get("FC-5")).planned },
    { action: "edit", planned: null });
  const files = await call("spec_entities", { mode: "find", specSlugs: [slug], kinds: ["FILE"], projection: "full" });
  assert.equal(files.ok, true, JSON.stringify(files.error));
  assert.equal(files.data.nodes.find((node) => node.attributes.path === "src/renamed.txt").attributes.plannedAction, "unknown");
  assert.equal(await readFile(path.join(dir, "FIXTURES.md"), "utf8"), fixtures);
  assert.equal(await readFile(path.join(dir, "FILE_CHANGES.md"), "utf8"), changes);
});
test("ROADMAP review through MCP ignores line-ending-only changes but detects changed meaning", async () => {
  const slug = "roadmap-review";
  const dir = path.join(project, ".specs", slug);
  await mkdir(dir);
  const roadmap = "# Roadmap\n\n## Phase 1: Foundation\n\nImplement the original scope.\n";
  for (const [name, text] of Object.entries({
    "README.md": "# Roadmap review\n\nStatus: DRAFT\n",
    [`${slug}-user-stories.feature`]: "Feature: Stories\n",
    [`${slug}-use-cases.feature`]: "Feature: Cases\n",
    "ROADMAP.md": roadmap,
  })) await writeFile(path.join(dir, name), text);
  const inspect = async () => call("spec_patch", { intent: "reviewSemantic", spec: slug, requestId: "roadmap-review",
    reason: "Inspect roadmap content", dryRun: true });
  const before = await inspect();
  assert.equal(before.data?.outcome, "REVIEW_TARGETS", JSON.stringify(before.error));
  const initial = before.data.targets.find((target) => target.entityKind === "ROADMAP");
  assert.ok(initial);
  await writeFile(path.join(dir, "ROADMAP.md"), roadmap.replaceAll("\n", "\r\n"));
  const same = await inspect();
  assert.equal(same.data.targets.find((target) => target.id === initial.id).sha256, initial.sha256);
  await writeFile(path.join(dir, "ROADMAP.md"), roadmap.replace("original scope", "different scope"));
  const changed = await inspect();
  assert.notEqual(changed.data.targets.find((target) => target.id === initial.id).sha256, initial.sha256);
});

test("stdio MCP reports the exact unknown directory and recovers after the owner preserves it", { timeout: 60000 }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "omp-create-mcp-recovery-"));
  await mkdir(path.join(root, ".specs"));
  const child = spawnMcpServer({ serverPath: path.resolve("src/mcp/server.js"), root, cwd: root });
  t.after(async () => { await child.close(); await removeTempRepo(root); });
  await child.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "create-recovery-test", version: "1" } });
  const localCall = async (name, args) => (await child.request("tools/call", { name, arguments: args })).result.structuredContent;
  const input = { intent: "createSpec", spec: "recovery-fixture", requestId: "create-recovery-fixture", reason: "Create after a recovered crash" };
  const prepared = await prepareGuidedPatch(localCall, input, "recovery-author");
  const moduleUrl = pathToFileURL(path.resolve("src/authoring/transactions.js")).href;
  const script = `import {commitDocuments,withWriteLock} from ${JSON.stringify(moduleUrl)}; const root=process.argv[1]; const change={spec:'recovery-fixture',document:'README.md',beforeMissing:true,afterBytes:Buffer.from('scaffold\\n')}; await withWriteLock(root,'create-recovery-fixture',()=>commitDocuments(root,'create-recovery-fixture',[change],{expectedMissingSpec:'recovery-fixture',faultInjector(p){if(p==='after-spec-mkdir-before-journal') process.exit(37)}}));`;
  const crashed = spawnSync(process.execPath, ["--input-type=module", "-e", script, root], { cwd: process.cwd(), windowsHide: true, encoding: "utf8" });
  assert.equal(crashed.status, 37, crashed.stderr);
  const dir = path.join(root, ".specs", input.spec);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const refused = await applyGuidedPatch(localCall, prepared);
    assert.equal(refused.error?.code, "RECOVERY_REQUIRED", JSON.stringify(refused));
    assert.equal(refused.error?.recoveryPath, dir);
    assert.ok(refused.error.message.includes(dir));
    assert.match(refused.error.recoveryAction, /preserve or move.*only when safe/iu);
  }
  assert.deepEqual(await readdir(dir), []);
  await rmdir(dir); // Simulates the owner inspecting the empty directory and removing it.
  const elicitation = await applyGuidedPatch(localCall, prepared);
  assert.equal(elicitation.data?.error?.code, "ELICITATION_REQUIRED", JSON.stringify(elicitation));
  const applied = await applyGuidedPatch(localCall, prepared);
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  assert.match(await readFile(path.join(dir, "recovery-fixture-user-stories.feature"), "utf8"), /^Feature:/u);
});

test("stdio MCP reports a late exclusive-link collision as a conflict and preserves owner bytes", { timeout: 60000 }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "omp-create-mcp-collision-"));
  await mkdir(path.join(root, ".specs"));
  const spec = "late-collision", target = path.join(root, ".specs", spec, "README.md");
  const preload = path.join(root, "fixture-preload.mjs");
  await writeFile(preload, `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module'; const original=fs.promises.link; let inserted=false; fs.promises.link=async function(source,destination){if(!inserted && destination===process.env.OMP_TEST_LINK_TARGET){inserted=true; await fs.promises.writeFile(destination,'owner data\\n',{flag:'wx'});} return original(source,destination)}; syncBuiltinESMExports();`);
  const child = spawnMcpServer({ args: ["--import", pathToFileURL(preload).href, path.resolve("src/mcp/server.js")],
    root, cwd: root, env: { OMP_TEST_LINK_TARGET: target } });
  t.after(async () => { await child.close(); await removeTempRepo(root); });
  await child.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "create-collision-test", version: "1" } });
  const localCall = async (name, args) => (await child.request("tools/call", { name, arguments: args })).result.structuredContent;
  const prepared = await prepareGuidedPatch(localCall, { intent: "createSpec", spec, requestId: "late-collision",
    reason: "Create a specification while another writer acts" }, "collision-author");
  const elicitation = await applyGuidedPatch(localCall, prepared);
  assert.equal(elicitation.data?.error?.code, "ELICITATION_REQUIRED", JSON.stringify(elicitation));
  const refused = await applyGuidedPatch(localCall, prepared);
  assert.equal(refused.data?.error?.code, "CONFLICT", JSON.stringify(refused));
  assert.match(refused.data.error.message, /reread.*preview/iu);
  assert.equal(await readFile(target, "utf8"), "owner data\n");
});
