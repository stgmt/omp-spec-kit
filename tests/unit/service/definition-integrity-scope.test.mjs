import assert from "node:assert/strict";
import { test } from "node:test";
import { blockingGraphErrors } from "../../../src/authoring/definition-integrity.js";
import { taskReferenceLinks } from "../../../src/authoring/task-reference-links.js";
import { buildKernelGraph } from "../../../src/kernel/index.js";

function graph({ linked = false, broken = true } = {}) {
  const docs = {
    ".specs/a/README.md": "# A\n",
    ".specs/a/DESIGN.md": `# Design\n\n## DEC-1: A\n${linked ? "\n**Refs:** b:FR-1\n" : ""}`,
    ".specs/b/FR.md": "# FR\n\n## FR-1: B\n\nB\n",
    ".specs/b/DESIGN.md": "# Design\n\n## DEC-1: B\n\n**Refs:** c:FR-1\n",
    ".specs/c/FR.md": "# FR\n\n## FR-1: C\n\nC\n",
    ...(broken ? { ".specs/c/c-user-stories.feature": "Feature: Broken\n  Rule not grammar\n" } : {}),
  };
  return buildKernelGraph({ files: Object.entries(docs).map(([path, text]) => ({ path, bytes: Buffer.from(text) })) });
}

test("only pre-existing errors in unrelated specs are ignored during authoring", () => {
  const unrelated = graph();
  assert.equal(unrelated.graph.valid, false);
  assert.deepEqual(blockingGraphErrors(unrelated, unrelated, "a"), []);
  assert.ok(blockingGraphErrors(unrelated, unrelated, "c").some((item) => item.specSlug === "c"));

  const transitivelyRelated = graph({ linked: true });
  assert.ok(blockingGraphErrors(transitivelyRelated, transitivelyRelated, "a").some((item) => item.specSlug === "c"));

  const beforeError = graph({ broken: false });
  assert.ok(blockingGraphErrors(beforeError, unrelated, "a").some((item) => item.specSlug === "c"));
  const unscoped = { ...unrelated, diagnostics: [...unrelated.diagnostics,
    { severity: "ERROR", code: "UNSCOPED", message: "Cannot identify the affected specification" }] };
  assert.ok(blockingGraphErrors(unrelated, unscoped, "a").some((item) => item.code === "UNSCOPED"));
});

test("truncated diagnostics cannot hide errors in the selected spec", () => {
  const cases = Array.from({ length: 6 }, (_, index) => {
    const id = index + 1;
    return `  @case:UC-${id} @story:US-${id}\n  Rule: Case ${id}\n    Actor: A\n    Boundary: B\n    Trigger: T\n    Precondition: P\n    Success: S\n    Step: start | Start\n`;
  }).join("\n");
  const build = (broken) => buildKernelGraph({ files: [
    { path: ".specs/aaa/aaa-user-stories.feature", bytes: Buffer.from("Feature: Stories\n") },
    { path: ".specs/aaa/aaa-use-cases.feature", bytes: Buffer.from(`Feature: Cases\n${cases}`) },
    { path: ".specs/zzz/zzz-use-cases.feature", bytes: Buffer.from("Feature: Cases\n") },
    { path: ".specs/zzz/zzz-user-stories.feature", bytes: Buffer.from(broken
      ? "Feature: Broken\n  Scenario: Bad\n    Given state\n    When used\n    Then result\n  Rule not grammar\n"
      : "Feature: Stories\n") },
  ], limits: { maxDiagnostics: 4 } });
  const before = build(false), after = build(true);
  assert.ok(before.diagnostics.some((item) => item.code === "DIAGNOSTIC_LIMIT_REACHED"));
  assert.ok(after.diagnostics.some((item) => item.code === "DIAGNOSTIC_LIMIT_REACHED"));
  assert.equal(after.diagnostics.some((item) => item.specSlug === "zzz" && item.severity === "ERROR"), false);
  assert.ok(blockingGraphErrors(before, after, "zzz").some((item) => item.code === "DIAGNOSTIC_LIMIT_REACHED"));
});

test("Markdown task links follow their actual foreign target even when the label looks local", () => {
  for (const label of ["FR-1", "approved requirement"]) {
    const docs = {
      ".specs/roadmap-main/TASKS.md": `# Tasks\n\n## TASK-1: Milestone\n\n**Status:** todo\n**Requirements:**\n- [${label}](../alpha/FR.md#fr-1-alpha-requirement)\n`,
      ".specs/roadmap-main/FR.md": "# Requirements\n\n## FR-1: Local\n\nLocal.\n",
      ".specs/alpha/FR.md": "# Requirements\n\n## FR-1: alpha requirement\n\nForeign.\n",
      ".specs/alpha/alpha-user-stories.feature": "Feature: Broken\n  Scenario: Bad\n    Given state\n    When used\n    Then result\n  Rule not grammar\n",
      ".specs/alpha/alpha-use-cases.feature": "Feature: Cases\n",
    };
    const result = buildKernelGraph({ files: Object.entries(docs).map(([path, text]) => ({ path, bytes: Buffer.from(text) })) });
    const task = result.graph.nodes.find((node) => node.canonicalId === "roadmap-main:TASK-1");
    assert.ok(taskReferenceLinks({ graph: result.graph, task }).links.some((link) => link.target === "alpha:FR-1"));
    assert.ok(blockingGraphErrors(result, result, "roadmap-main").some((item) => item.specSlug === "alpha"));
  }
});

test("a different neighboring error cannot reuse identical diagnostic text", () => {
  const rule = (id, hasActor) => `  @case:UC-${id} @story:US-${id}\n  Rule: Same\n${hasActor ? "    Actor: A\n" : ""}    Boundary: B\n    Trigger: T\n    Precondition: P\n    Success: S\n    Step: start | Start\n`;
  const build = (firstHasActor) => buildKernelGraph({ files: [
    { path: ".specs/other/other-user-stories.feature", bytes: Buffer.from("Feature: Stories\n") },
    { path: ".specs/other/other-use-cases.feature", bytes: Buffer.from(`Feature: Cases\n${rule(1, firstHasActor)}${rule(2, !firstHasActor)}`) },
  ] });
  const before = build(false), after = build(true);
  const earlier = before.diagnostics.find((item) => item.message === "Rule Same is missing Actor");
  const later = after.diagnostics.find((item) => item.message === "Rule Same is missing Actor");
  assert.ok(earlier && later);
  assert.notEqual(earlier.diagnosticId, later.diagnosticId);
  assert.ok(blockingGraphErrors(before, after, "selected").some((item) => item.diagnosticId === later.diagnosticId));
});
