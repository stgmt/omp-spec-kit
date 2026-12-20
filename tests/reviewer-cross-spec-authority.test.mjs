import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildKernelGraph } from "../src/kernel/index.js";
import { approvedCoverageMap, replaceCoverageRegion, taskCoverageFindings, taskSemanticDependencies } from "../src/authoring/bdd-coverage.js";
import { approveSemanticReviews, semanticReviewTargets } from "../src/authoring/semantic-review.js";
import { canonicalJson, sha256, specificationDirectoryDigest } from "../src/authoring/transactions.js";
import { reviewForeignTaskDependencies } from "../src/authoring/foreign-task-review.js";
import { story, useCase } from "./helpers/migration-fixture.mjs";
import { removeTempRepo } from "./helpers/kernel-world.mjs";

const project = "cross-project";
const repository = sha256("synthetic repository");
const spec = "roadmap-main";
const reviewer = sha256("synthetic test owner");

function file(name, text) { return { path: name, bytes: Buffer.from(text) }; }
function build(files) { return buildKernelGraph({ files }).graph; }
function specFiles(files, owner) { return files.filter((entry) => entry.path.startsWith(`.specs/${owner}/`)); }
function replaceFile(files, name, fn) {
  return files.map((entry) => entry.path === name ? file(name, fn(Buffer.from(entry.bytes).toString("utf8"))) : entry);
}

function fixture({ field = "**Requirements:** alpha:FR-1, beta:FR-1", scope = "", alphaDesign = null } = {}) {
  let files = [
    file(`.specs/${spec}/README.md`, "# Roadmap\n\nStatus: DRAFT\n"),
    file(`.specs/${spec}/FR.md`, "# Requirements\n\n## FR-1: Local and unrelated\n\nLocal detail.\n"),
    file(`.specs/${spec}/TASKS.md`, `# Tasks\n\n## TASK-1: Milestone\n\n**Status:** todo\n${field}\n${scope}\n`),
  ];
  for (const owner of ["alpha", "beta"]) {
    files.push(
      file(`.specs/${owner}/README.md`, `# ${owner}\n\nStatus: DRAFT\n`),
      file(`.specs/${owner}/FR.md`, `# Requirements\n\n## FR-1: ${owner} requirement\n\n${owner} content.\n`),
      file(`.specs/${owner}/ACCEPTANCE_CRITERIA.md`, `# Criteria\n\n## AC-1.1: ${owner} works\n\n**Covers:** FR-1\n`),
      file(`.specs/${owner}/DESIGN.md`, owner === "alpha" && alphaDesign !== null ? alphaDesign : `# Design\n\n${owner} design.\n`),
      file(`.specs/${owner}/${owner}-user-stories.feature`, story),
      file(`.specs/${owner}/${owner}-use-cases.feature`, useCase),
    );
  }
  let graph = build(files);
  const bdd = {};
  for (const owner of ["alpha", "beta"]) {
    const result = approvedCoverageMap({ schema: "omp-spec-kit/bdd-coverage@1",
      outcomes: { preview: { requirements: ["FR-1"], criteria: [], rule: "UC-1", outcome: "ok" } },
      scopes: { single: { requirements: ["FR-1"], outcomes: ["preview"] } } }, graph, owner);
    assert.ok(result.map, result.problem);
    bdd[owner] = result.map;
    files = replaceFile(files, `.specs/${owner}/ACCEPTANCE_CRITERIA.md`, (text) => replaceCoverageRegion(text, result.map));
  }
  graph = build(files);
  const authorities = [];
  for (const owner of ["alpha", "beta"]) {
    const scopeValue = { project, spec: owner, topic: null };
    const targets = semanticReviewTargets({ graph, files, spec: owner });
    const decisions = targets.map(({ id, sha256: digest }) => ({ id, sha256: digest, decision: "accept", reason: "Synthetic fixture review" }));
    const review = approveSemanticReviews({ graph, files, spec: owner, scope: scopeValue, reviewer, decisions });
    assert.equal(review.ok, true, review.message);
    const head = owner === "alpha" ? "a".repeat(40) : "b".repeat(40);
    const tree = sha256(`synthetic directory ${owner}`);
    const fingerprint = buildKernelGraph({ files: specFiles(files, owner), limits: graph.limits }).graph.fingerprint;
    authorities.push({ scope: { project, repository, spec: owner, topic: null },
      snapshot: { head, tree, fingerprint }, observed: { head, tree },
      bdd: { status: "trusted", authorityDigest: sha256(`bdd ${owner}`), map: bdd[owner] },
      semantic: { status: "trusted", digest: sha256(`semantic ${owner}`), map: review.map } });
  }
  const task = graph.nodes.find((node) => node.canonicalId === `${spec}:TASK-1`);
  assert.ok(task);
  return { graph, files, project, repository, spec, task, authorities, phase: "capture" };
}

function selectAuthorities(input, ...owners) {
  return { ...input, authorities: input.authorities.filter((source) => owners.includes(source.scope.spec)) };
}

test("foreign requirements use their own approved BDD and semantic decisions", () => {
  const input = fixture();
  const result = reviewForeignTaskDependencies(input);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.vector.map((entry) => entry.scope.spec), ["alpha", "beta"]);
  assert.deepEqual(result.vector.map((entry) => entry.requirements), [["alpha:FR-1"], ["beta:FR-1"]]);
  for (const entry of result.vector) {
    assert.ok(entry.semanticIds.includes(`${entry.scope.spec}:FR-1`));
    assert.ok(entry.semanticIds.includes(`${entry.scope.spec}:SCEN-preview`));
    assert.ok(!entry.semanticIds.includes(`${spec}:FR-1`));
  }
  assert.equal(reviewForeignTaskDependencies({ ...input, phase: "verify", expectedVector: result.vector }).ok, true);
});

test("local and foreign requirements stay separate and ambiguous named scopes fail", () => {
  const input = selectAuthorities(fixture({ field: "**Requirements:** FR-1, alpha:FR-1" }), "alpha");
  const result = reviewForeignTaskDependencies(input);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.localRequirements, ["FR-1"]);
  assert.deepEqual(result.vector[0].requirements, ["alpha:FR-1"]);
  const namedMixed = selectAuthorities(fixture({ field: "**Requirements:** FR-1, alpha:FR-1", scope: "**Coverage scope:** single" }), "alpha");
  assert.equal(reviewForeignTaskDependencies(namedMixed).code, "CROSS_SPEC_SCOPE_AMBIGUOUS");
  const namedForeign = selectAuthorities(fixture({ field: "**Requirements:** alpha:FR-1", scope: "**Coverage scope:** single" }), "alpha");
  assert.equal(reviewForeignTaskDependencies(namedForeign).ok, true);
});

test("missing, swapped or untrusted foreign authority never borrows the local or another spec's review", () => {
  const input = fixture();
  assert.equal(reviewForeignTaskDependencies({ ...input, authorities: [] }).code, "CROSS_SPEC_AUTHORITY_REQUIRED");
  const swapped = structuredClone(input.authorities);
  swapped[0].bdd.map = swapped[1].bdd.map;
  assert.equal(reviewForeignTaskDependencies({ ...input, authorities: swapped }).code, "BDD_COVERAGE_INCOMPLETE");
  const wrongSemantic = structuredClone(input.authorities);
  wrongSemantic[0].semantic.map = wrongSemantic[1].semantic.map;
  assert.equal(reviewForeignTaskDependencies({ ...input, authorities: wrongSemantic }).code, "SEMANTIC_REVIEW_REQUIRED");
  const legacy = structuredClone(input.authorities);
  legacy[0].bdd.status = "legacy";
  assert.equal(reviewForeignTaskDependencies({ ...input, authorities: legacy }).code, "CROSS_SPEC_AUTHORITY_REQUIRED");
  const wrongScope = structuredClone(input.authorities);
  wrongScope[0].scope.project = "another-project";
  assert.equal(reviewForeignTaskDependencies({ ...input, authorities: wrongScope }).code, "CROSS_SPEC_SNAPSHOT_MISMATCH");
});

test("preview is bound to exact heads, snapshots, authority and document bytes", () => {
  const input = fixture();
  const captured = reviewForeignTaskDependencies(input);
  assert.equal(captured.ok, true, JSON.stringify(captured));
  assert.equal(reviewForeignTaskDependencies({ ...input, phase: "verify" }).code, "CROSS_SPEC_SNAPSHOT_REQUIRED");
  for (const mutation of [
    (sources) => { sources[0].observed.head = "c".repeat(40); },
    (sources) => { sources[0].snapshot.head = sources[0].observed.head = "c".repeat(40); },
    (sources) => { sources[0].observed.tree = sha256("other tree"); },
    (sources) => { sources[0].snapshot.tree = sources[0].observed.tree = sha256("other tree"); },
    (sources) => { sources[0].snapshot.fingerprint = sha256("other fingerprint"); },
    (sources) => { sources[0].semantic.digest = sha256("new owner decision"); },
    (sources) => { sources[0].bdd.authorityDigest = sha256("new BDD decision"); },
    (sources) => { sources[0].bdd.map.scopes.additional = { requirements: ["FR-1"], outcomes: ["preview"] }; },
    (sources) => {
      const key = sha256(canonicalJson({ project, spec: "alpha", topic: null }));
      sources[0].semantic.map.scopes[key].reviews["alpha:FR-1"].reason = "Changed decision evidence";
    },
  ]) {
    const sources = structuredClone(input.authorities);
    mutation(sources);
    const result = reviewForeignTaskDependencies({ ...input, authorities: sources, phase: "verify", expectedVector: captured.vector });
    assert.equal(result.code, "CROSS_SPEC_SNAPSHOT_MISMATCH", JSON.stringify(result));
  }
  const staleFiles = replaceFile(input.files, ".specs/alpha/FR.md", (text) => text.replace("alpha content", "changed content"));
  assert.equal(reviewForeignTaskDependencies({ ...input, files: staleFiles }).code, "CROSS_SPEC_SNAPSHOT_MISMATCH");
  const alteredTask = { ...input.task, attributes: { ...input.task.attributes, requirements: [] } };
  assert.equal(reviewForeignTaskDependencies({ ...input, task: alteredTask }).code, "CROSS_SPEC_INPUT_INVALID");
});

test("scoped document fingerprint matches real Git blobs at the pinned head", async (t) => {
  const input = fixture();
  const root = await mkdtemp(path.join(tmpdir(), "omp-foreign-review-"));
  t.after(() => removeTempRepo(root));
  const globalConfig = path.join(root, "empty-git-config");
  const hooks = path.join(root, "empty-hooks");
  await writeFile(globalConfig, "", { flag: "wx" });
  await mkdir(hooks);
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: globalConfig, GIT_TERMINAL_PROMPT: "0" };
  const git = (...args) => execFileSync("git", ["-c", `core.hooksPath=${hooks}`, "-c", "core.autocrlf=false",
    "-c", "user.name=Synthetic owner", "-c", "user.email=owner@example.invalid", ...args], { cwd: root, env });
  git("init", "--initial-branch=main", root);
  for (const entry of input.files) {
    const destination = path.join(root, ...entry.path.split("/"));
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, entry.bytes);
  }
  git("add", ".specs");
  git("commit", "-m", "synthetic committed review");
  const head = git("rev-parse", "HEAD").toString("utf8").trim();
  const sources = structuredClone(input.authorities);
  for (const source of sources) {
    const owner = source.scope.spec;
    const prefix = `.specs/${owner}/`;
    const paths = git("ls-tree", "-r", "--name-only", "-z", head, "--", prefix).toString("utf8").split("\0").filter(Boolean).sort();
    const committed = paths.map((name) => ({ path: name, bytes: git("show", `${head}:${name}`) }));
    const fingerprint = buildKernelGraph({ files: committed, limits: input.graph.limits }).graph.fingerprint;
    const gitDirectoryMaterial = committed.map(({ path: name, bytes }) =>
      `${name.slice(prefix.length)}\0${sha256(bytes)}\0${bytes.length}\n`).join("");
    const gitTreeDigest = sha256(Buffer.from(gitDirectoryMaterial));
    const current = await specificationDirectoryDigest(root, owner);
    assert.equal(current.ok, true);
    assert.equal(current.digest, gitTreeDigest, "the current directory must match the exact committed Git blobs");
    source.snapshot = { head, tree: gitTreeDigest, fingerprint };
    source.observed = { head, tree: current.digest };
  }
  const captured = reviewForeignTaskDependencies({ ...input, authorities: sources });
  assert.equal(captured.ok, true, JSON.stringify(captured));
  const changedPath = path.join(root, ".specs", "alpha", "FR.md");
  await writeFile(changedPath, (await readFile(changedPath, "utf8")).replace("alpha content", "changed after preview"));
  sources[0].observed.tree = (await specificationDirectoryDigest(root, "alpha")).digest;
  const changed = reviewForeignTaskDependencies({ ...input, authorities: sources, phase: "verify", expectedVector: captured.vector });
  assert.equal(changed.code, "CROSS_SPEC_SNAPSHOT_MISMATCH");
});

test("changed foreign content or a rejected exact semantic target needs new approval", () => {
  const input = selectAuthorities(fixture({ field: "**Requirements:** alpha:FR-1" }), "alpha");
  const rejected = structuredClone(input.authorities);
  const scopeKey = sha256(canonicalJson({ project, spec: "alpha", topic: null }));
  rejected[0].semantic.map.scopes[scopeKey].reviews["alpha:FR-1"].decision = "reject";
  assert.equal(reviewForeignTaskDependencies({ ...input, authorities: rejected }).code, "SEMANTIC_REVIEW_REQUIRED");
  const files = replaceFile(input.files, ".specs/alpha/DESIGN.md", (text) => text.replace("alpha design", "changed design"));
  const graph = build(files);
  const task = graph.nodes.find((node) => node.canonicalId === `${spec}:TASK-1`);
  const sources = structuredClone(input.authorities);
  sources[0].snapshot.fingerprint = buildKernelGraph({ files: specFiles(files, "alpha"), limits: graph.limits }).graph.fingerprint;
  sources[0].snapshot.tree = sha256("new alpha tree");
  sources[0].observed.tree = sources[0].snapshot.tree;
  assert.equal(reviewForeignTaskDependencies({ ...input, graph, files, task, authorities: sources }).code, "SEMANTIC_REVIEW_REQUIRED");
});

test("malformed and unresolved requirements fail while continuation bullets remain valid references", () => {
  for (const field of ["**Requirements:** alpha:FR-0", "**Requirements:** alpha:FR-1, invalid", "**Requirements:**",
    "**Implements:** alpha:FR-0", "**Implements:**\n- alpha:FR-0",
    "| Title | Implements |\n| --- | --- |\n| bad | alpha:FR-0 | "]) {
    const input = fixture({ field });
    assert.equal(reviewForeignTaskDependencies({ ...input, authorities: [] }).code, "CROSS_SPEC_DEPENDENCY_INVALID");
  }
  const unresolved = fixture({ field: "**Requirements:** missing:FR-1" });
  assert.equal(reviewForeignTaskDependencies({ ...unresolved, authorities: [] }).code, "CROSS_SPEC_REFERENCE_UNRESOLVED");
  const bullet = fixture({ field: "**Requirements:**\n- alpha:FR-1" });
  assert.equal(reviewForeignTaskDependencies({ ...bullet, authorities: [] }).code, "CROSS_SPEC_AUTHORITY_REQUIRED");
  const other = selectAuthorities(fixture({ field: "**Requirements:** alpha:FR-1\n**Refs:** alpha:US-1\n**Related:** Details about FR-0 in a report" }), "alpha");
  const otherResult = reviewForeignTaskDependencies(other);
  assert.equal(otherResult.ok, true, JSON.stringify(otherResult));
});

test("Markdown requirement links use their resolved target, not a same-numbered local requirement", () => {
  for (const label of ["See alpha requirement", "FR-1", "alpha:FR-1"]) {
    const field = `**Requirements:** [${label}](../alpha/FR.md#fr-1-alpha-requirement)`;
    const input = selectAuthorities(fixture({ field }), "alpha");
    const dependencies = taskSemanticDependencies({ graph: input.graph, spec, task: input.task, approved: null });
    assert.deepEqual(dependencies.requirements, ["alpha:FR-1"]);
    assert.ok(!dependencies.ids.includes(`${spec}:FR-1`));
    const result = reviewForeignTaskDependencies(input);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.vector[0].requirements, ["alpha:FR-1"]);
    assert.equal(reviewForeignTaskDependencies({ ...input, authorities: [] }).code, "CROSS_SPEC_AUTHORITY_REQUIRED");
  }
  const mixed = selectAuthorities(fixture({ field: "**Requirements:** FR-1, [See alpha requirement](../alpha/FR.md#fr-1-alpha-requirement)" }), "alpha");
  const mixedResult = reviewForeignTaskDependencies(mixed);
  assert.equal(mixedResult.ok, true, JSON.stringify(mixedResult));
  assert.deepEqual(mixedResult.localRequirements, ["FR-1"]);
  for (const field of [
    "**Requirements:** [alpha:FR-1](../alpha/FR.md)",
    "**Requirements:** [See alpha][alpha-ref]\n\n[alpha-ref]: ../alpha/FR.md#fr-1-alpha-requirement",
    "**Requirements:** FR-1, [See alpha requirement, now](../alpha/FR.md#fr-1-alpha-requirement)",
  ]) {
    const input = selectAuthorities(fixture({ field }), "alpha");
    const result = reviewForeignTaskDependencies(input);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.vector[0].requirements, ["alpha:FR-1"]);
  }
});

test("link identity survives normalized newlines and an anchored subsection", () => {
  const input = fixture({ field: "**Requirements:** [Alpha details](../alpha/FR.md#details)" });
  let files = replaceFile(input.files, ".specs/alpha/FR.md", (text) => `${text}\n### Details\n\nMore detail.\n`);
  files = replaceFile(files, `.specs/${spec}/TASKS.md`, (text) => `\uFEFF${text.replaceAll("\n", "\r\n")}`);
  const graph = build(files);
  const task = graph.nodes.find((node) => node.canonicalId === `${spec}:TASK-1`);
  const dependencies = taskSemanticDependencies({ graph, spec, task, approved: null });
  assert.deepEqual(dependencies.requirements, ["alpha:FR-1"]);
});

test("Markdown label/destination mismatch or a missing anchor cannot pass BDD through a local FR", () => {
  for (const field of [
    "**Requirements:** [alpha:FR-1](../beta/FR.md#fr-1-beta-requirement)",
    "**Requirements:** [alpha:FR-0](../alpha/FR.md#fr-1-alpha-requirement)",
    "**Requirements:** [See alpha requirement](../alpha/FR.md#FR-1)",
  ]) {
    const input = fixture({ field });
    const dependencies = taskSemanticDependencies({ graph: input.graph, spec, task: input.task, approved: input.authorities[0].bdd.map });
    assert.ok(dependencies.linkFindings?.length);
    assert.ok(dependencies.requirements.includes("<invalid-requirement-link>"));
    assert.ok(taskCoverageFindings({ graph: input.graph, spec, requirements: dependencies.requirements, scope: null,
      proposed: input.authorities[0].bdd.map, approved: input.authorities[0].bdd.map }).length);
    const result = reviewForeignTaskDependencies(input);
    assert.ok(["CROSS_SPEC_REFERENCE_MISMATCH", "CROSS_SPEC_REFERENCE_UNRESOLVED"].includes(result.code), JSON.stringify(result));
  }
});

test("a resolved Markdown target supplies the foreign FR when no local FR exists", () => {
  const input = selectAuthorities(fixture({ field: "**Requirements:** [FR-1](../alpha/FR.md#fr-1-alpha-requirement)" }), "alpha");
  const files = input.files.filter((entry) => entry.path !== `.specs/${spec}/FR.md`);
  const graph = build(files);
  const task = graph.nodes.find((node) => node.canonicalId === `${spec}:TASK-1`);
  assert.ok(graph.referenceOccurrences.some((entry) => entry.sourceCanonicalId === task.canonicalId &&
    entry.rawTarget === "FR-1" && entry.outcome === "UNRESOLVED" && entry.unresolvedReason === "UNQUALIFIED_CROSS_SPEC"));
  const result = reviewForeignTaskDependencies({ ...input, graph, files, task });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.vector[0].requirements, ["alpha:FR-1"]);
});

test("a resolved foreign decision link uses its exact semantic review without requiring foreign BDD", () => {
  for (const label of ["DEC-1", "alpha:DEC-1"]) {
    const input = selectAuthorities(fixture({
      field: `**Requirements:** FR-1\n**Refs:** [${label}](../alpha/DESIGN.md#dec-1-example)`,
      alphaDesign: "# Design\n\n## DEC-1: Example\n\nA real decision.\n",
    }), "alpha");
    if (label === "DEC-1") assert.ok(input.graph.referenceOccurrences.some((entry) =>
      entry.sourceCanonicalId === input.task.canonicalId && entry.rawTarget === "DEC-1" && entry.outcome === "UNRESOLVED"));
    delete input.authorities[0].bdd;
    const result = reviewForeignTaskDependencies(input);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.localRequirements, ["FR-1"]);
    assert.deepEqual(result.vector[0].requirements, []);
    assert.ok(result.vector[0].semanticIds.includes("alpha:DEC-1"));
    const rejected = structuredClone(input.authorities);
    const key = sha256(canonicalJson({ project, spec: "alpha", topic: null }));
    rejected[0].semantic.map.scopes[key].reviews["alpha:DEC-1"].decision = "reject";
    assert.equal(reviewForeignTaskDependencies({ ...input, authorities: rejected }).code, "SEMANTIC_REVIEW_REQUIRED");
  }
});

test("a resolved Markdown link does not hide a separate unresolved reference", () => {
  const input = selectAuthorities(fixture({
    field: "**Requirements:** [FR-1](../alpha/FR.md#fr-1-alpha-requirement)\n**Refs:** missing:US-1",
  }), "alpha");
  const result = reviewForeignTaskDependencies(input);
  assert.equal(result.code, "CROSS_SPEC_REFERENCE_UNRESOLVED", JSON.stringify(result));
  assert.equal(result.target, "missing:US-1");
});
