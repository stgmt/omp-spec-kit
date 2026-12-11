import assert from "node:assert/strict";
import { test } from "node:test";
import { buildKernelGraph } from "../src/kernel/index.js";
import { approvedCoverageMap, changedReadyCoverageFindings, taskCoverageFindings, taskSemanticDependencies } from "../src/authoring/bdd-coverage.js";
import * as fixture from "./helpers/migration-fixture.mjs";

const spec = fixture.spec;
const prefix = `.specs/${spec}/`;
const readyStory = fixture.story.replace("@id:SCEN-preview", "@feature1 @id:SCEN-preview @spec-ready");

function graphWithStory(story = readyStory, requirement = "FR-1", field = "Requirements") {
  const files = [
    ["README.md", "# Legacy\n\nStatus: DRAFT\n"],
    ["FR.md", "# Requirements\n\n## FR-1: Preview\n\nShow the diff.\n"],
    ["ACCEPTANCE_CRITERIA.md", "# Criteria\n\n## AC-1.1: Preview works\n\n**Covers:** FR-1\n"],
    ["TASKS.md", `# Tasks\n\n## TASK-1: Review\n\n- **Status:** todo\n- **${field}:** ${requirement}\n`],
    [fixture.storyDoc, story], [fixture.caseDoc, fixture.useCase],
  ].map(([name, text]) => ({ path: prefix + name, bytes: Buffer.from(text) }));
  files.push({ path: ".specs/foreign/README.md", bytes: Buffer.from("# Foreign\n\nStatus: DRAFT\n") });
  files.push({ path: ".specs/foreign/FR.md", bytes: Buffer.from("# Requirements\n\n## FR-1: A different requirement\n") });
  return buildKernelGraph({ files }).graph;
}

test("a task depending on a covered FR also depends on its unlisted acceptance criterion", () => {
  const graph = graphWithStory();
  const task = graph.nodes.find((node) => node.canonicalId === `${spec}:TASK-1`);
  const criterion = graph.nodes.find((node) => node.canonicalId === `${spec}:AC-1.1`);
  assert.ok(task);
  assert.equal(criterion?.attributes.parentLocalId, "FR-1");
  const coverage = approvedCoverageMap({ schema: "omp-spec-kit/bdd-coverage@1",
    outcomes: { preview: { requirements: ["FR-1"], criteria: [], rule: "UC-1", outcome: "ok" } }, scopes: {} }, graph, spec);
  assert.ok(coverage.map, coverage.problem);
  const dependencies = taskSemanticDependencies({ graph, spec, task, approved: coverage.map });
  assert.ok(dependencies.ids.includes(`${spec}:FR-1`));
  assert.ok(dependencies.ids.includes(`${spec}:AC-1.1`));
});

test("same-numbered requirements in another spec cannot borrow local approval", () => {
  for (const [source, field] of [["foreign:FR-1", "Requirements"], ["foreign:AC-1.1", "Implements"]]) {
    const graph = graphWithStory(readyStory, source, field);
    const task = graph.nodes.find((node) => node.canonicalId === `${spec}:TASK-1`);
    assert.ok(graph.nodes.some((node) => node.canonicalId === "foreign:FR-1"));
    assert.ok(graph.nodes.some((node) => node.canonicalId === `${spec}:FR-1`));
    const coverage = approvedCoverageMap({ schema: "omp-spec-kit/bdd-coverage@1",
      outcomes: { preview: { requirements: ["FR-1"], criteria: [], rule: "UC-1", outcome: "ok" } },
      scopes: { local: { requirements: ["FR-1"], outcomes: ["preview"] } } }, graph, spec);
    assert.ok(coverage.map, coverage.problem);
    for (const scope of [null, "local"]) {
      const candidate = { ...task, attributes: { ...task.attributes, coverageScope: scope } };
      const dependencies = taskSemanticDependencies({ graph, spec, task: candidate, approved: coverage.map });
      assert.deepEqual(dependencies.requirements, ["foreign:FR-1"]);
      assert.ok(!dependencies.ids.includes(`${spec}:FR-1`));
      assert.ok(!dependencies.ids.includes(`${spec}:AC-1.1`));
      const findings = taskCoverageFindings({ graph, spec, requirements: dependencies.requirements,
        scope: dependencies.scope, proposed: coverage.map, approved: coverage.map });
      assert.ok(findings.length, "foreign requirements must fail closed until their own authority is checked");
    }
  }
});

test("a qualified requirement from the task's own spec still uses its approved local coverage", () => {
  const graph = graphWithStory(readyStory, `${spec}:FR-1`);
  const task = graph.nodes.find((node) => node.canonicalId === `${spec}:TASK-1`);
  const coverage = approvedCoverageMap({ schema: "omp-spec-kit/bdd-coverage@1",
    outcomes: { preview: { requirements: ["FR-1"], criteria: [], rule: "UC-1", outcome: "ok" } }, scopes: {} }, graph, spec);
  assert.ok(coverage.map, coverage.problem);
  const dependencies = taskSemanticDependencies({ graph, spec, task, approved: coverage.map });
  assert.deepEqual(dependencies.requirements, ["FR-1"]);
  assert.ok(dependencies.ids.includes(`${spec}:FR-1`));
  assert.deepEqual(taskCoverageFindings({ graph, spec, requirements: dependencies.requirements,
    scope: dependencies.scope, proposed: coverage.map, approved: coverage.map }), []);
});

test("a local requirement does not hide a foreign requirement in the same task", () => {
  const graph = graphWithStory(readyStory, "FR-1, foreign:FR-1");
  const task = graph.nodes.find((node) => node.canonicalId === `${spec}:TASK-1`);
  const coverage = approvedCoverageMap({ schema: "omp-spec-kit/bdd-coverage@1",
    outcomes: { preview: { requirements: ["FR-1"], criteria: [], rule: "UC-1", outcome: "ok" } }, scopes: {} }, graph, spec);
  assert.ok(coverage.map, coverage.problem);
  const dependencies = taskSemanticDependencies({ graph, spec, task, approved: coverage.map });
  assert.deepEqual([...dependencies.requirements].sort(), ["FR-1", "foreign:FR-1"]);
  assert.ok(dependencies.ids.includes(`${spec}:FR-1`));
  assert.ok(taskCoverageFindings({ graph, spec, requirements: dependencies.requirements,
    scope: dependencies.scope, proposed: coverage.map, approved: coverage.map }).length);
});

test("ready coverage ignores unchanged and explicitly preserved examples, but flags changed content", () => {
  const before = graphWithStory();
  const identical = graphWithStory();
  const changed = graphWithStory(readyStory.replace("Then the diff appears", "Then the diff disappears"));
  const scenario = before.nodes.find((node) => node.canonicalId === `${spec}:SCEN-preview`);
  assert.equal(scenario?.attributes.ready, true);
  const run = (graph, extra = {}) => changedReadyCoverageFindings({ baseline: before, graph, spec, proposed: null, approved: null, ...extra });
  assert.deepEqual(run(identical), []);
  const moved = structuredClone(identical);
  moved.nodes.find((node) => node.canonicalId === `${spec}:SCEN-preview`).span.path = `.specs/${spec}/old-layout.feature`;
  assert.ok(run(moved).length > 0, "a changed source path requires proof of preservation");
  assert.deepEqual(run(moved, { preservedScenarioIds: ["SCEN-preview"] }), []);
  const changedScenario = changed.nodes.find((node) => node.canonicalId === `${spec}:SCEN-preview`);
  assert.notDeepEqual(changedScenario.attributes.pickles, scenario.attributes.pickles);
  assert.ok(run(changed).length > 0, "an unreviewed changed example must produce a finding");
});
