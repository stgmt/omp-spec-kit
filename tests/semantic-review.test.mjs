import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { buildKernelGraph } from "../src/kernel/index.js";
import { applyOperation } from "../src/authoring/proposals.js";
import { DEFAULT_LIMITS } from "../src/kernel/limits.js";
import * as fixture from "./helpers/migration-fixture.mjs";
import {
  approveSemanticReviews, localApprovedSemanticReviews, missingSemanticReviews, replaceSemanticReviewRegion,
  semanticReviewRegion, semanticReviewTargets, transferSemanticReviews,
} from "../src/authoring/semantic-review.js";
import { removeTempRepo } from "./helpers/kernel-world.mjs";
import { replaceCoverageRegion } from "../src/authoring/bdd-coverage.js";

const reviewer = "a".repeat(64);
const owner = "b".repeat(64);
const canonical = { project: "team/product", spec: "demo", topic: null };
const topic = { ...canonical, topic: "feature-one" };

function sample() {
  const prefix = ".specs/demo/";
  const graph = { nodes: [
    { canonicalId: "demo:DOC-README", specSlug: "demo", kind: "DOCUMENT", documentKind: "README", span: { path: `${prefix}README.md` } },
    { canonicalId: "demo:FR-1", specSlug: "demo", kind: "FUNCTIONAL_REQUIREMENT", documentKind: "FUNCTIONAL_REQUIREMENTS",
      title: "Review", body: "Show a diff.\nStatus: DRAFT", attributes: { status: "DRAFT" }, span: { path: `${prefix}FR.md` } },
    { canonicalId: "demo:SCEN-view", specSlug: "demo", kind: "SCENARIO", documentKind: "USER_STORIES", title: "Show",
      body: "", attributes: { tags: ["@feature1", "@id:SCEN-view"], ready: false, steps: [{ keyword: "Given", text: "one edit" }],
        examples: [], pickles: [{ rowId: null, sha256: "1".repeat(64) }] }, span: { path: `${prefix}demo-user-stories.feature` } },
    { canonicalId: "demo:file-derived", specSlug: "demo", kind: "FILE", documentKind: "FILE_CHANGES" },
  ], referenceOccurrences: [{ sourceCanonicalId: "demo:FR-1", requestedEdgeType: "REFS", rawTarget: "other:FR-2" }] };
  const files = [
    { path: `${prefix}README.md`, bytes: Buffer.from("# Demo\n\nStatus: DRAFT\n\nPurpose.\n\n") },
    { path: `${prefix}demo-user-stories.feature`, bytes: Buffer.from("Feature: Demo\n  @story:US-1\n  Rule: View\n    @id:SCEN-view\n    Scenario: Show\n      Given one edit\n      When reviewed\n      Then visible\n") },
  ];
  return { graph, files, spec: "demo" };
}

function decide(input, scope = canonical, decision = "accept") {
  const targets = semanticReviewTargets(input);
  const result = approveSemanticReviews({ ...input, scope, reviewer, previous: null,
    decisions: targets.map(({ id, sha256 }) => ({ id, sha256, decision, reason: "Reviewed against the source" })) });
  assert.equal(result.ok, true, result.message);
  return result;
}

test("owner decisions bind all authored targets to content, scope, current guide and reviewer", () => {
  const input = sample();
  const result = decide(input);
  assert.deepEqual(result.targets.map((target) => target.entityKind), ["DOCUMENT", "FUNCTIONAL_REQUIREMENT", "SCENARIO"]);
  assert.deepEqual(missingSemanticReviews({ ...input, approved: result.map, scope: canonical }), []);
  assert.equal(missingSemanticReviews({ ...input, approved: result.map, scope: topic }).length, 3);
  const edited = sample();
  edited.graph.nodes[1].body = "Show a different diff.";
  edited.graph.referenceOccurrences[0].rawTarget = "other:FR-3";
  const missing = missingSemanticReviews({ ...edited, approved: result.map, scope: canonical });
  assert.deepEqual(missing.map(({ id, reason }) => [id, reason]), [["demo:FR-1", "stale"]]);
  const bad = approveSemanticReviews({ ...input, scope: canonical, reviewer: "untrusted-login", previous: result.map,
    decisions: [{ ...result.targets[0], decision: "accept", reason: "Reviewed" }] });
  assert.equal(bad.ok, false);
  const rejected = decide(input, canonical, "reject");
  assert.ok(missingSemanticReviews({ ...input, approved: rejected.map, scope: canonical }).every(({ reason }) => reason === "rejected"));
});

test("review section, lifecycle status and ready tags cannot invalidate their own decision", () => {
  const input = sample();
  const result = decide(input);
  const original = input.files[0].bytes.toString("utf8");
  const content = replaceSemanticReviewRegion(original.replace("Status: DRAFT", "Status: ACTIVE"), result.map);
  assert.deepEqual(semanticReviewRegion(content).map, result.map);
  input.files[0].bytes = Buffer.from(content);
  input.graph.nodes[2].attributes.ready = true;
  input.graph.nodes[2].attributes.tags.push("@spec-ready");
  assert.deepEqual(missingSemanticReviews({ ...input, approved: result.map, scope: canonical }), []);
  input.graph.nodes[2].attributes.pickles[0].sha256 = "2".repeat(64);
  assert.deepEqual(missingSemanticReviews({ ...input, approved: result.map, scope: canonical }).map(({ id }) => id), ["demo:SCEN-view"]);
});

test("a protected BDD owner decision does not review or rewrite criteria content", () => {
  const input = sample();
  const path = ".specs/demo/ACCEPTANCE_CRITERIA.md";
  input.graph.nodes.push({ canonicalId: "demo:DOC-AC", specSlug: "demo", kind: "DOCUMENT", documentKind: "ACCEPTANCE_CRITERIA", span: { path } });
  input.files.push({ path, bytes: Buffer.from("# Criteria\n\n## AC-1.1: Review\n\nThe author sees a diff.\n") });
  const approved = decide(input);
  const map = { schema: "omp-spec-kit/bdd-coverage@1", outcomes: { valid: { requirements: ["FR-1"], criteria: ["AC-1.1"],
    rule: "US-1", outcome: "valid", approvedSourceSha256: "a".repeat(64), approvedExamples: [] } }, scopes: {} };
  input.files.at(-1).bytes = Buffer.from(replaceCoverageRegion(input.files.at(-1).bytes.toString("utf8"), map));
  assert.deepEqual(missingSemanticReviews({ ...input, approved: approved.map, scope: canonical }), []);
  input.files.at(-1).bytes = Buffer.from(input.files.at(-1).bytes.toString("utf8").replace("sees a diff", "deletes all data"));
  assert.deepEqual(missingSemanticReviews({ ...input, approved: approved.map, scope: canonical }).map(({ id }) => id), ["demo:DOC-AC"]);
});

test("a business Status in requirements and design remains part of the reviewed meaning", () => {
  const input = sample();
  const result = decide(input);
  input.graph.nodes[1].body = "Show a diff.\nStatus: ACTIVE";
  input.graph.nodes[1].attributes.status = "ACTIVE";
  assert.deepEqual(missingSemanticReviews({ ...input, approved: result.map, scope: canonical }).map(({ id }) => id), ["demo:FR-1"]);
});

test("Git LF and Windows CRLF checkouts produce the same semantic content hash", () => {
  const input = sample();
  input.graph.nodes.push({ canonicalId: "demo:DOC-FR", specSlug: "demo", kind: "DOCUMENT",
    documentKind: "FUNCTIONAL_REQUIREMENTS", span: { path: ".specs/demo/FR.md" } });
  input.files.push({ path: ".specs/demo/FR.md", bytes: Buffer.from("# Requirements\n\n## FR-1: Review\n\nShow a diff.\n") });
  const before = semanticReviewTargets(input);
  for (const file of input.files) file.bytes = Buffer.from(file.bytes.toString("utf8").replaceAll("\n", "\r\n"));
  input.graph.nodes[1].body = input.graph.nodes[1].body.replaceAll("\n", "\r\n");
  assert.deepEqual(semanticReviewTargets(input), before);
});

test("scenario and feature prose are included even when the expanded steps are unchanged", () => {
  const input = sample();
  const result = decide(input);
  const file = input.files.find((entry) => entry.path.endsWith(".feature"));
  const original = file.bytes.toString("utf8");
  file.bytes = Buffer.from(original.replace("Scenario: Show\n", "Scenario: Show\n      A new promise.\n"));
  assert.ok(missingSemanticReviews({ ...input, approved: result.map, scope: canonical }).some(({ id }) => id === "demo:SCEN-view"));
  file.bytes = Buffer.from(original.replace("Feature: Demo\n", "Feature: Demo\n  A new contract.\n"));
  assert.ok(missingSemanticReviews({ ...input, approved: result.map, scope: canonical }).some(({ id }) => id === "demo:SCEN-view"));
});

test("status text inside a code block and actual scenario changes stay reviewable", () => {
  const input = sample();
  input.files[0].bytes = Buffer.from("# Demo\n\n```text\nStatus: DRAFT\n```\n");
  const result = decide(input);
  input.files[0].bytes = Buffer.from("# Demo\n\n```text\nStatus: ACTIVE\n```\n");
  assert.deepEqual(missingSemanticReviews({ ...input, approved: result.map, scope: canonical }).map(({ id }) => id), ["demo:DOC-README"]);
  input.files[0].bytes = Buffer.from("# Demo\n\nStatus: payment pending\n");
  const specific = decide(input);
  input.files[0].bytes = Buffer.from("# Demo\n\nStatus: payment approved\n");
  assert.deepEqual(missingSemanticReviews({ ...input, approved: specific.map, scope: canonical }).map(({ id }) => id), ["demo:DOC-README"]);
});

test("adding root lifecycle metadata preserves reviewed text but not changed prose or fenced examples", () => {
  const input = sample();
  const before = "# Demo\n\nAn actual boundary.\n\n```yaml\nStatus: DRAFT\n```\n\n## Detail\nA requirement.\n";
  input.files[0].bytes = Buffer.from(before);
  const approved = decide(input);
  const changed = applyOperation(before, { kind: "replace_spec_status", status: "active" });
  assert.equal(changed.ok, true);
  assert.equal(changed.text, before.replace("# Demo\n", "# Demo\nStatus: ACTIVE\n"));
  input.files[0].bytes = Buffer.from(changed.text);
  assert.deepEqual(missingSemanticReviews({ ...input, approved: approved.map, scope: canonical }), []);
  input.files[0].bytes = Buffer.from(changed.text.replace("An actual boundary.", "A different boundary."));
  assert.deepEqual(missingSemanticReviews({ ...input, approved: approved.map, scope: canonical }).map(({ id }) => id), ["demo:DOC-README"]);
  input.files[0].bytes = Buffer.from(changed.text.replace("Status: DRAFT\n```", "Status: ACTIVE\n```"));
  assert.deepEqual(missingSemanticReviews({ ...input, approved: approved.map, scope: canonical }).map(({ id }) => id), ["demo:DOC-README"]);
});

test("lifecycle edits preserve BOM and every unrelated mixed line ending", () => {
  const input = sample();
  const before = "\uFEFF# Demo\r\n\nAn actual boundary.\r\n\n```yaml\r\nStatus: DRAFT\n```\n\nA neighboring paragraph.\r\n";
  input.files[0].bytes = Buffer.from(before);
  const approved = decide(input);
  const changed = applyOperation(before, { kind: "replace_spec_status", status: "active" });
  assert.equal(changed.ok, true);
  assert.deepEqual(Buffer.from(changed.text), Buffer.from(before.replace("# Demo\r\n", "# Demo\r\nStatus: ACTIVE\r\n")));
  input.files[0].bytes = Buffer.from(changed.text);
  assert.deepEqual(missingSemanticReviews({ ...input, approved: approved.map, scope: canonical }), []);
  const existing = "\uFEFF# Demo\nStatus:\tDRAFT  \r\n\nText.\r\n";
  const updated = applyOperation(existing, { kind: "replace_spec_status", status: "active" });
  assert.equal(updated.ok, true);
  assert.deepEqual(Buffer.from(updated.text), Buffer.from(existing.replace("DRAFT", "ACTIVE")));
});

test("lifecycle status affects only root metadata, never a section's business Status", () => {
  const original = "# Demo\n\n## Payment example\nStatus: payment pending\n";
  const input = sample();
  input.files[0].bytes = Buffer.from(original);
  const approved = decide(input);
  const inserted = applyOperation(original, { kind: "replace_spec_status", status: "active" });
  assert.equal(inserted.ok, true);
  assert.equal(inserted.text, "# Demo\nStatus: ACTIVE\n\n## Payment example\nStatus: payment pending\n");
  input.files[0].bytes = Buffer.from(inserted.text);
  assert.deepEqual(missingSemanticReviews({ ...input, approved: approved.map, scope: canonical }), []);
  const updated = applyOperation(inserted.text, { kind: "replace_spec_status", status: "backlog" });
  assert.equal(updated.ok, true);
  assert.equal(updated.text, inserted.text.replace("Status: ACTIVE", "Status: BACKLOG"));
  input.files[0].bytes = Buffer.from(updated.text.replace("payment pending", "payment approved"));
  assert.deepEqual(missingSemanticReviews({ ...input, approved: approved.map, scope: canonical }).map(({ id }) => id), ["demo:DOC-README"]);
  const ambiguous = "# Demo\n\nStatus: payment pending\n\n## Detail\nRetain the business state.\n";
  const refused = applyOperation(ambiguous, { kind: "replace_spec_status", status: "active" });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "VALIDATION_FAILED");
  assert.match(refused.message, /root Status.*lifecycle/iu);
});

test("protected review sections remain readable with BOM, CRLF and mixed endings", () => {
  const input = sample();
  const approved = decide(input);
  const authored = "\uFEFF# Demo\r\n\n```text\r\n## Semantic reviews\r\nexample only\n```\r\n\nAn actual paragraph.\r\n";
  assert.equal(semanticReviewRegion(authored).start, null);
  const mixed = replaceSemanticReviewRegion(authored, approved.map);
  assert.deepEqual(semanticReviewRegion(mixed).map, approved.map);
  assert.deepEqual(semanticReviewRegion(mixed.replace(/\r?\n/gu, "\r\n")).map, approved.map);
});

test("writing a review preserves all document bytes outside the protected block", () => {
  const approved = decide(sample());
  const authored = "\uFEFF# Demo\r\n\nA reviewed paragraph.  \t\r\n\nA second line.\n \t\r\n";
  const inserted = replaceSemanticReviewRegion(authored, approved.map);
  assert.deepEqual(Buffer.from(inserted).subarray(0, Buffer.byteLength(authored)), Buffer.from(authored));
  const withFollowing = `${inserted}\r\n \t\n## Following\r\nUnchanged content.  \n`;
  const oldRegion = semanticReviewRegion(withFollowing);
  assert.deepEqual(oldRegion.map, approved.map);
  const replacement = replaceSemanticReviewRegion(withFollowing, approved.map);
  const newRegion = semanticReviewRegion(replacement);
  assert.deepEqual(Buffer.from(replacement.slice(0, newRegion.start)), Buffer.from(withFollowing.slice(0, oldRegion.start)));
  assert.deepEqual(Buffer.from(replacement.slice(newRegion.start + newRegion.material.length)),
    Buffer.from(withFollowing.slice(oldRegion.start + oldRegion.material.length)));
});

test("all README text edits preserve unrelated mixed-EOL bytes and the review block", () => {
  const approved = decide(sample());
  const authored = "\uFEFF# Demo\r\n\n## Payment\r\nFirst line\r\nSecond line\n<!-- begin -->\r\nold\r\n<!-- end -->\n\n";
  const original = replaceSemanticReviewRegion(authored, approved.map);
  const review = semanticReviewRegion(original).material;
  const edits = [
    [{ kind: "replace_in_section", heading: "Payment", oldText: "First line\nSecond line", newText: "New first\nNew second" },
      original.replace("First line\r\nSecond line", "New first\nNew second")],
    [{ kind: "insert_after_heading", heading: "Payment", text: "After heading.\n" },
      original.replace("## Payment\r\n", "## Payment\r\nAfter heading.\n")],
    [{ kind: "append_to_section", heading: "Payment", text: "Section end.\n" },
      original.replace("## Semantic reviews", "Section end.\n## Semantic reviews")],
    [{ kind: "rename_heading", heading: "Payment", newHeading: "Payment details" },
      original.replace("## Payment", "## Payment details")],
    [{ kind: "replace_section", heading: "Payment", content: "Replacement.\r\n" },
      original.replace("First line\r\nSecond line\n<!-- begin -->\r\nold\r\n<!-- end -->\n\n", "Replacement.\r\n")],
    [{ kind: "replace_marked_region", startMarker: "<!-- begin -->", endMarker: "<!-- end -->", content: "new\n" },
      original.replace("<!-- begin -->\r\nold\r\n<!-- end -->", "<!-- begin -->\nnew\n<!-- end -->")],
    [{ kind: "insert_at_eof", text: "\n## More\nDraft.\n" }, original + "\n## More\nDraft.\n"],
  ];
  for (const [operation, expected] of edits) {
    const changed = applyOperation(original, { ...operation, document: "README.md" });
    assert.equal(changed.ok, true, `${operation.kind}: ${changed.message ?? ""}`);
    assert.deepEqual(Buffer.from(changed.text), Buffer.from(expected), operation.kind);
    assert.equal(semanticReviewRegion(changed.text).material, review, operation.kind);
  }
  const repeated = original.replace("First line\r\nSecond line", "same\r\nsame");
  const ambiguous = applyOperation(repeated, { kind: "replace_in_section", document: "README.md", heading: "Payment",
    oldText: "same", newText: "different" });
  assert.equal(ambiguous.code, "CONFLICT");
  const replaceAll = applyOperation(repeated, { kind: "replace_in_section", document: "README.md", heading: "Payment",
    oldText: "same", newText: "different", replaceAll: true });
  assert.equal(replaceAll.ok, true);
  assert.deepEqual(Buffer.from(replaceAll.text), Buffer.from(repeated.replaceAll("same", "different")));
});

test("feature document excludes only actual readiness tags, not text inside DocStrings", () => {
  const input = sample();
  const feature = ".specs/demo/demo-user-stories.feature";
  input.files = input.files.filter((file) => file.path !== feature);
  input.graph.nodes.push({ canonicalId: "demo:DOC-STORIES", specSlug: "demo", kind: "DOCUMENT", documentKind: "USER_STORIES", span: { path: feature } });
  const content = `Feature: Demo\n  @story:US-1\n  Rule: View\n    @id:SCEN-view\n    Scenario: Show\n      Given example\n        """\n        @spec-ready\n        """\n      When read\n      Then shown\n`;
  input.files.push({ path: feature, bytes: Buffer.from(content) });
  const approved = decide(input);
  input.files[1].bytes = Buffer.from(content.replace("@id:SCEN-view\n", "@id:SCEN-view @spec-ready\n"));
  assert.deepEqual(missingSemanticReviews({ ...input, approved: approved.map, scope: canonical }), []);
  input.files[1].bytes = Buffer.from(content.replace("        @spec-ready\n", "        another value\n"));
  assert.deepEqual(missingSemanticReviews({ ...input, approved: approved.map, scope: canonical }).map(({ id }) => id), ["demo:DOC-STORIES"]);
});

test("real kernel graph retains approvals across ready marker changes but detects changed examples", () => {
  const spec = fixture.spec;
  const prefix = `.specs/${spec}/`;
  const story = fixture.story.replace("@id:SCEN-preview", "@feature1 @id:SCEN-preview");
  const files = [["README.md", "# Legacy\n\nStatus: DRAFT\n"], ["FR.md", "# Requirements\n\n## FR-1: Show\n\nShow the diff.\n"],
    [fixture.storyDoc, story], [fixture.caseDoc, fixture.useCase]].map(([name, text]) => ({ path: prefix + name, bytes: Buffer.from(text) }));
  const graph = buildKernelGraph({ files }).graph;
  const scope = { project: "team/product", spec, topic: null };
  const input = { graph, files, spec };
  const approved = decide(input, scope);
  const readyFiles = files.map((file) => file.path.endsWith(fixture.storyDoc)
    ? { ...file, bytes: Buffer.from(story.replace("@feature1 @id:SCEN-preview", "@feature1 @id:SCEN-preview @spec-ready")) } : file);
  const readyGraph = buildKernelGraph({ files: readyFiles }).graph;
  assert.deepEqual(missingSemanticReviews({ graph: readyGraph, files: readyFiles, spec, approved: approved.map, scope }), []);
  const changedFiles = readyFiles.map((file) => file.path.endsWith(fixture.storyDoc)
    ? { ...file, bytes: Buffer.from(file.bytes.toString("utf8").replace("Then the diff appears", "Then the diff disappears")) } : file);
  const changedGraph = buildKernelGraph({ files: changedFiles }).graph;
  const stale = missingSemanticReviews({ graph: changedGraph, files: changedFiles, spec, approved: approved.map, scope });
  assert.ok(stale.some(({ entityKind }) => entityKind === "SCENARIO"));
  assert.ok(stale.some(({ entityKind, documentKind }) => entityKind === "DOCUMENT" && documentKind === "USER_STORIES"));
});

test("topic reviews transfer explicitly only against the exact merged contents and preserve trusted actors", () => {
  const input = sample();
  const approved = decide(input, topic);
  const moved = transferSemanticReviews({ ...input, approved: approved.map, fromScope: topic, toScope: canonical, reviewer: owner });
  assert.equal(moved.ok, true, moved.message);
  assert.deepEqual(missingSemanticReviews({ ...input, approved: moved.map, scope: canonical }), []);
  const canonicalEntry = Object.values(moved.map.scopes).find(({ scope }) => scope.topic === null);
  assert.equal(canonicalEntry.reviews["demo:FR-1"].reviewer, reviewer);
  assert.deepEqual(canonicalEntry.reviews["demo:FR-1"].transfer, { fromScope: topic, reviewer: owner });
  const changed = sample();
  changed.graph.nodes[2].attributes.pickles[0].sha256 = "2".repeat(64);
  assert.equal(transferSemanticReviews({ ...changed, approved: approved.map, fromScope: topic, toScope: canonical, reviewer: owner }).ok, false);
  assert.equal(transferSemanticReviews({ ...input, approved: approved.map, fromScope: { ...topic, topic: "different" }, toScope: canonical, reviewer: owner }).ok, false);
  assert.equal(transferSemanticReviews({ ...input, approved: approved.map, fromScope: topic, toScope: canonical, reviewer: "untrusted" }).ok, false);
  assert.equal(transferSemanticReviews({ ...input, approved: null, fromScope: topic, toScope: canonical, reviewer: owner }).ok, false);
});

test("an owner explicitly withdraws a deleted topic target without transferring its old approval", () => {
  const input = sample();
  const result = decide(input, topic);
  const removed = result.targets.find(({ id }) => id === "demo:FR-1");
  input.graph.nodes = input.graph.nodes.filter(({ canonicalId }) => canonicalId !== removed.id);
  const arguments_ = { ...input, approved: result.map, fromScope: topic, toScope: canonical, reviewer: owner };
  assert.equal(transferSemanticReviews(arguments_).ok, false);
  assert.equal(transferSemanticReviews({ ...arguments_, withdrawals: [{ id: removed.id, sha256: "0".repeat(64), reason: "Deleted" }] }).ok, false);
  const transferred = transferSemanticReviews({ ...arguments_, withdrawals: [{ id: removed.id, sha256: removed.sha256, reason: "Owner approved deletion" }] });
  assert.equal(transferred.ok, true, transferred.message);
  const entries = Object.values(transferred.map.scopes);
  const original = entries.find((entry) => entry.scope.topic === topic.topic);
  const target = entries.find((entry) => entry.scope.topic === null);
  assert.equal(original.reviews[removed.id].decision, "accept");
  assert.equal(target.reviews[removed.id].decision, "withdraw");
  assert.equal(target.reviews[removed.id].reviewer, owner);
});

test("promotion preserves current canonical decisions instead of the topic's stale copy", () => {
  const input = sample();
  const targets = semanticReviewTargets(input);
  const current = approveSemanticReviews({ ...input, scope: canonical, reviewer, previous: null,
    decisions: [{ id: targets[0].id, sha256: targets[0].sha256, decision: "accept", reason: "Current canonical review" }] });
  const work = approveSemanticReviews({ ...input, scope: topic, reviewer, previous: null,
    decisions: [{ id: targets[1].id, sha256: targets[1].sha256, decision: "accept", reason: "Topic review" }] });
  assert.equal(current.ok, true);
  assert.equal(work.ok, true);
  const result = transferSemanticReviews({ ...input, approved: work.map, canonicalApproved: current.map,
    fromScope: topic, toScope: canonical, reviewer: owner });
  assert.equal(result.ok, true, result.message);
  const entry = Object.values(result.map.scopes).find(({ scope }) => scope.topic === null);
  assert.equal(entry.reviews[targets[0].id].reason, "Current canonical review");
  assert.equal(entry.reviews[targets[1].id].reason, "Topic review");
});

test("local trust reads only an owner-configured immutable Git commit, never the worktree", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "semantic-review-git-"));
  t.after(async () => removeTempRepo(root));
  const exec = promisify(execFile);
  const git = async (...args) => (await exec("git", args, { cwd: root, windowsHide: true })).stdout.trim();
  await git("init", "--initial-branch=main");
  await git("config", "user.name", "Test Owner");
  await git("config", "user.email", "test@example.invalid");
  const dir = path.join(root, ".specs", "demo");
  await mkdir(dir, { recursive: true });
  const approved = decide(sample()).map;
  const file = path.join(dir, "README.md");
  await writeFile(file, replaceSemanticReviewRegion("# Demo\n", approved));
  await git("add", ".specs/demo/README.md");
  await git("commit", "-m", "owner-approved");
  const commit = await git("rev-parse", "HEAD");
  const old = process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS;
  t.after(() => { if (old === undefined) delete process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS; else process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS = old; });
  process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS = JSON.stringify({ demo: commit });
  await writeFile(file, "# Forged working tree\n");
  assert.deepEqual(await localApprovedSemanticReviews(root, "demo"), approved);
  process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS = JSON.stringify({ demo: "main" });
  assert.equal(await localApprovedSemanticReviews(root, "demo"), null);

  const large = replaceSemanticReviewRegion(`# Demo\n\n${"x".repeat(2 * 1024 * 1024 + 17)}\n`, approved);
  await writeFile(file, large);
  await git("add", ".specs/demo/README.md");
  await git("commit", "-m", "large owner-approved README");
  process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS = JSON.stringify({ demo: await git("rev-parse", "HEAD") });
  assert.deepEqual(await localApprovedSemanticReviews(root, "demo"), approved);

  await writeFile(file, `# Demo\n\n${"x".repeat(DEFAULT_LIMITS.maxBytesPerDocument)}\n`);
  await git("add", ".specs/demo/README.md");
  await git("commit", "-m", "oversized README");
  process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS = JSON.stringify({ demo: await git("rev-parse", "HEAD") });
  await assert.rejects(localApprovedSemanticReviews(root, "demo"), { code: "SEMANTIC_REVIEW_UNAVAILABLE" });
});
