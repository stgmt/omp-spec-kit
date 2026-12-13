import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createSpecService } from "../src/adapters/query-service.js";
import { approveSemanticReviews } from "../src/authoring/semantic-review.js";
import { readRepositorySpecs } from "../src/kernel/adapters/fs.js";
import { buildKernelGraph } from "../src/kernel/graph/build.js";
import { patchWithInstructions } from "./helpers/instruction-client.mjs";

const specsDirectory = "." + "specs";
const spec = "first-launch-lifecycle";

describe("first specification authoring lifecycle", () => {
  let root;
  let service;
  let requestSequence;
  let trustedSemanticMap;
  const owner = createHash("sha256").update("lifecycle fixture owner").digest("hex");

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "spec-first-lifecycle-"));
    await cp(
      path.resolve("tests/fixtures/kernel/authoring-real-corpus", specsDirectory),
      path.join(root, specsDirectory),
      { recursive: true },
    );
    service = createSpecService(root);
    requestSequence = 0;
    trustedSemanticMap = null;
    const creation = {
      intent: "createSpec",
      spec,
      title: "Retain the permitted project after restart",
      reason: "exercise first-spec lifecycle",
      dryRun: false,
    };
    const elicitation = await patch(creation);
    assert.equal(elicitation.data?.outcome, "REFUSED", JSON.stringify(elicitation));
    assert.equal(elicitation.data?.error?.code, "ELICITATION_REQUIRED");
    const created = await patch(creation);
    assert.equal(created.data?.outcome, "APPLIED", JSON.stringify(created));
  });

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });

  function patch(arguments_) {
    return patchWithInstructions(service, arguments_, {
      requestId: `first-lifecycle-${++requestSequence}`, project: root,
      hostedCoverage: true, coverageOwner: true, guidePrincipal: owner, trustedSemanticMap,
    });
  }

  async function reviewCurrent() {
    const listing = await patch({ intent: "reviewSemantic", spec, reason: "inspect the fixture for owner review", dryRun: true });
    assert.equal(listing.data?.outcome, "REVIEW_TARGETS", JSON.stringify(listing.error));
    if (listing.data.targets.length === 0) {
      trustedSemanticMap = null;
      return;
    }
    const source = await readRepositorySpecs({ root });
    assert.equal(source.error, undefined);
    const graph = buildKernelGraph({ files: source.files }).graph;
    const reviewed = approveSemanticReviews({ graph, files: source.files, spec, previous: trustedSemanticMap,
      scope: { project: root, spec, topic: null }, reviewer: owner,
      decisions: listing.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Fixture owner reviewed the content" })) });
    assert.equal(reviewed.ok, true, reviewed.message);
    // This direct-service test supplies the same verified owner map that the
    // hosted authority layer would pass to the compiler after review.
    trustedSemanticMap = reviewed.map;
  }

  async function readLifecycleDocument() {
    const result = await service.runQuery("documents", { action: "read", spec, doc: "README.md" });
    assert.equal(result.ok, true, JSON.stringify(result));
    const states = result.data.content.split(/\r?\n/u).flatMap((line) => {
      const field = /^\s*(?:-\s+)?(?:\*\*)?Status:(?:\*\*)?\s*(.*?)\s*$/iu.exec(line);
      return field ? [field[1].toLowerCase()] : [];
    });
    return { document: result.data, states };
  }

  it("changes a newly created specification's lifecycle without a hand-written status section", async () => {
    const before = await readLifecycleDocument();
    const unreviewed = await patch({ intent: "setSpecStatus", spec, status: "active",
      reason: "require owner review before activation", dryRun: false });
    assert.equal(unreviewed.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(unreviewed));
    assert.ok(unreviewed.error.findings.some(({ id }) => id === `${spec}:DOC:README.md`));
    assert.equal((await readLifecycleDocument()).document.sha256, before.document.sha256);
    await reviewCurrent();
    for (const status of ["active", "backlog", "active"]) {
      const changed = await patch({
        intent: "setSpecStatus",
        spec,
        status,
        reason: "change declared lifecycle state",
        dryRun: false,
      });
      assert.equal(changed.ok, true, JSON.stringify(changed));
      assert.equal(changed.data?.outcome, "APPLIED", JSON.stringify(changed));
      const { states } = await readLifecycleDocument();
      assert.deepEqual(states, [status], "the published document must have one authoritative lifecycle state, not conflicting old and new states");
    }
  });

  it("sets lifecycle metadata without requiring a pre-existing field and preserves other content", async () => {
    const context = "The team must retain its allowed project across a restart.";
    const prepared = await patch({
      intent: "patch",
      spec,
      reason: "author context before declaring lifecycle",
      dryRun: false,
      operations: [{ kind: "replace_document", document: "README.md", content: `# Restart scope\n\n${context}\n` }],
    });
    assert.equal(prepared.data?.outcome, "APPLIED", JSON.stringify(prepared));
    await reviewCurrent();
    const changed = await patch({ intent: "setSpecStatus", spec, status: "active", reason: "declare lifecycle", dryRun: false });
    assert.equal(changed.data?.outcome, "APPLIED", JSON.stringify(changed));
    const { document, states } = await readLifecycleDocument();
    assert.deepEqual(states, ["active"]);
    assert.ok(document.content.includes(context), "changing lifecycle must not discard the authored context");
  });

  it("preserves a fenced Status example while adding the real reviewed lifecycle field", async () => {
    const content = "# Restart scope\n\nAn example, not the specification status:\n\n```yaml\nStatus: DRAFT\n```\n\nThe project remains available.\n";
    const prepared = await patch({ intent: "patch", spec, reason: "author a fenced example", dryRun: false,
      operations: [{ kind: "replace_document", document: "README.md", content }] });
    assert.equal(prepared.data?.outcome, "APPLIED", JSON.stringify(prepared));
    await reviewCurrent();
    const changed = await patch({ intent: "setSpecStatus", spec, status: "active", reason: "set the reviewed lifecycle", dryRun: false });
    assert.equal(changed.data?.outcome, "APPLIED", JSON.stringify(changed));
    const { document } = await readLifecycleDocument();
    assert.equal(document.content, content.replace("# Restart scope\n", "# Restart scope\nStatus: ACTIVE\n"));
  });

  it("refuses ambiguous lifecycle metadata without changing the specification", async () => {
    const original = await readLifecycleDocument();
    const content = "# Restart scope\n\nStatus: draft\n- **Status:** backlog\n\n## Public states\n";
    const prepared = await patch({
      intent: "patch",
      spec,
      reason: "exercise conflicting lifecycle metadata",
      dryRun: false,
      operations: [{ kind: "replace_document", document: "README.md", content }],
    });
    assert.equal(prepared.error?.code, "VALIDATION_FAILED", JSON.stringify(prepared));
    assert.equal((await readLifecycleDocument()).document.sha256, original.document.sha256);
    // Simulate a pre-existing ambiguous legacy document in this isolated
    // fixture; normal MCP writes cannot create the ambiguity above.
    await writeFile(path.join(root, specsDirectory, spec, "README.md"), content, "utf8");
    const before = await readLifecycleDocument();
    const changed = await patch({ intent: "setSpecStatus", spec, status: "active", reason: "refuse ambiguous state", dryRun: false });
    assert.equal(changed.ok, false, JSON.stringify(changed));
    assert.equal(changed.error?.code, "VALIDATION_FAILED");
    const after = await readLifecycleDocument();
    assert.equal(after.document.sha256, before.document.sha256);
    assert.deepEqual(after.states, before.states);
  });

  it("lists an authored task before the new specification is activated", async () => {
    const requirement = await patch({
      intent: "patch",
      spec,
      reason: "define the work before creating its task",
      dryRun: false,
      operations: [{
        kind: "insert_at_eof",
        document: "FR.md",
        text: "\n## FR-1 — Retain the permitted project\n\nAfter restart, the team continues work only within its saved project.\n",
      }],
    });
    assert.equal(requirement.data?.outcome, "APPLIED", JSON.stringify(requirement));
    await reviewCurrent();
    const createTask = () =>
      patch({
        intent: "confirmTaskCreation",
        spec,
        entity: "TASK-1",
        subject: "Verify retained project scope",
        requirements: ["FR-1"],
        reason: "verify draft task visibility",
        dryRun: false,
      });
    const unready = await createTask();
    assert.equal(unready.error?.code, "SPEC_NOT_READY", JSON.stringify(unready));
    const detail = "The saved project must remain accessible after the service restarts. ".repeat(5);
    const documents = {
      "REQUIREMENTS.md": `# Requirements\n\n${detail}\n`,
      "NFR.md": "# Quality\n\n## NFR-PERF-1: Restart time\n\nProject access is restored promptly.\n",
      "ACCEPTANCE_CRITERIA.md": "# Criteria\n\n## AC-1.1: Retained project\n\n**Covers:** FR-1\n\nThe same project is available after restart.\n",
      "DESIGN.md": `# Design\n\n${detail}\n`,
      [`${spec}_SCHEMA.md`]: `# Schema\n\n${detail}\n`,
      [`${spec}-user-stories.feature`]: "Feature: Project retention\n  @contract\n  Rule: Restore project access\n    @feature1 @id:SCEN-retained-project\n    Scenario: Resume after restart\n      Given a saved project\n      When the service restarts\n      Then the same project is available\n",
    };
    const authored = await patch({
      intent: "patch", spec, reason: "describe the task's behavior and prerequisites", dryRun: false,
      operations: Object.entries(documents).map(([document, content]) => ({ kind: "replace_document", document, content })),
    });
    assert.equal(authored.data?.outcome, "APPLIED", JSON.stringify(authored));
    await reviewCurrent();
    const uncovered = await createTask();
    assert.equal(uncovered.error?.code, "BDD_COVERAGE_INCOMPLETE", JSON.stringify(uncovered));
    const map = {
      schema: "omp-spec-kit/bdd-coverage@1",
      outcomes: { retained: { requirements: ["FR-1"], criteria: ["AC-1.1"], scenario: "SCEN-retained-project" } },
      scopes: {},
    };
    const preview = await patch({ intent: "approveBddCoverage", spec, map, reason: "approve the described outcome", dryRun: true });
    const approval = await patch({
      intent: "approveBddCoverage", spec, map, reason: "approve the described outcome", dryRun: false,
      repositoryRootFingerprint: preview.data.baseGenerationSha256,
    });
    assert.equal(approval.data?.outcome, "APPLIED", JSON.stringify(approval));
    await reviewCurrent();
    const task = await createTask();
    assert.equal(task.data?.outcome, "APPLIED", JSON.stringify(task).slice(0, 300));
    const listed = await service.runQuery("tasks", { spec, statuses: ["todo"] });
    assert.equal(listed.ok, true, JSON.stringify(listed));
    const entry = listed.data.tasks.find((candidate) => candidate.localId === "TASK-1");
    assert.ok(entry, "the created task must be readable without an unrelated lifecycle transition");
    assert.equal(entry.status, "todo");
    assert.ok(entry.requirements.some((id) => id.endsWith(":FR-1")));
  });
});
