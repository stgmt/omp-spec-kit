import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { promisify } from "node:util";
import { coverageRegion, localApprovedCoverage, replaceCoverageRegion } from "../../../src/authoring/bdd-coverage.js";
import { localApprovedSemanticReviews, replaceSemanticReviewRegion, semanticReviewRegion } from "../../../src/authoring/semantic-review.js";
import { committedSpecificationSnapshot, localSnapshotGit } from "../../../src/authoring/git-spec-snapshot.js";
import { canonicalJson, sha256 } from "../../../src/authoring/transactions.js";
import { DEFAULT_LIMITS } from "../../../src/kernel/limits.js";
import { removeTempRepo } from "../../helpers/kernel-world.mjs";
import { spawnMcpServer } from "../../helpers/mcp-world.mjs";

const exec = promisify(execFile);
const spec = "demo";

function ownerData(project, digit) {
  const scope = { project, spec, topic: null };
  const semantic = { schema: "omp-spec-kit/semantic-reviews@1", scopes: {
    [sha256(canonicalJson(scope))]: { scope, reviews: {
      "demo:FR-1": { sha256: digit.repeat(64), decision: "accept", reason: "Synthetic owner", reviewer: "b".repeat(64) },
    } },
  } };
  const coverage = { schema: "omp-spec-kit/bdd-coverage@1", outcomes: {
    preview: { requirements: ["FR-1"], criteria: [], scenario: "SCEN-preview", approvedSourceSha256: digit.repeat(64),
      approvedExamples: [{ ref: "SCEN-preview", sha256: "c".repeat(64) }] },
  }, scopes: { preview: { requirements: ["FR-1"], outcomes: ["preview"] } } };
  return { semantic, coverage };
}

async function commit(repo, paths) {
  await exec("git", ["add", "--", ...paths], { cwd: repo });
  await exec("git", ["-c", `core.hooksPath=${path.join(repo, "empty-hooks")}`, "-c", "user.name=Fixture Owner",
    "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "Synthetic owner data"], { cwd: repo });
  return (await exec("git", ["rev-parse", "HEAD"], { cwd: repo })).stdout.trim();
}

test("inherited Git context cannot substitute another repository's owner decisions", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "omp-owner-git-boundary-"));
  t.after(() => removeTempRepo(base));
  const repoA = path.join(base, "repo-a"), repoB = path.join(base, "repo-b"), project = path.join(repoA, "nested");
  const dataA = ownerData("project-a", "1"), dataB = ownerData("project-b", "2");
  for (const [repo, selected, data] of [[repoA, project, dataA], [repoB, repoB, dataB]]) {
    const dir = path.join(selected, ".specs", spec);
    await mkdir(dir, { recursive: true });
    await mkdir(path.join(repo, "empty-hooks"));
    await writeFile(path.join(dir, "README.md"), replaceSemanticReviewRegion("# Demo\n", data.semantic));
    await writeFile(path.join(dir, "ACCEPTANCE_CRITERIA.md"), replaceCoverageRegion("# Criteria\n", data.coverage));
    await exec("git", ["init", "-q"], { cwd: repo });
  }
  const commitA = await commit(repoA, ["nested"]);
  const commitB = await commit(repoB, [".specs"]);
  const bddUrl = pathToFileURL(path.resolve("src/authoring/bdd-coverage.js")).href;
  const semanticUrl = pathToFileURL(path.resolve("src/authoring/semantic-review.js")).href;
  const probe = `import { localApprovedCoverage } from ${JSON.stringify(bddUrl)};\n` +
    `import { localApprovedSemanticReviews } from ${JSON.stringify(semanticUrl)};\n` +
    `const root = process.argv[1]; process.stdout.write(JSON.stringify({ coverage: await localApprovedCoverage(root, "demo"), semantic: await localApprovedSemanticReviews(root, "demo") }));`;
  const read = async (commitSha) => JSON.parse((await exec(process.execPath, ["--input-type=module", "-e", probe, project], {
    cwd: project, env: { ...process.env, GIT_DIR: path.join(repoB, ".git"), GIT_WORK_TREE: project,
      OMP_SPEC_KIT_APPROVED_COVERAGE_REFS: JSON.stringify({ [spec]: commitSha }) }, timeout: 30000,
  })).stdout);
  assert.deepEqual(await read(commitB), { coverage: null, semantic: null });
  assert.deepEqual(await read(commitA), dataA);
});

test("committed BDD coverage accepts the kernel document limit and reports oversize as unavailable", async (t) => {
  const repo = await mkdtemp(path.join(tmpdir(), "omp-owner-large-coverage-"));
  const oldRefs = process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS;
  t.after(async () => {
    if (oldRefs === undefined) delete process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS;
    else process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS = oldRefs;
    await removeTempRepo(repo);
  });
  const dir = path.join(repo, ".specs", spec), file = path.join(dir, "ACCEPTANCE_CRITERIA.md");
  await mkdir(dir, { recursive: true });
  await mkdir(path.join(repo, "empty-hooks"));
  await exec("git", ["init", "-q"], { cwd: repo });
  const data = ownerData("large-project", "3");
  await writeFile(path.join(dir, "README.md"), "# Demo\n\nStatus: DRAFT\n");
  await writeFile(path.join(dir, "DESIGN.md"), "# Design\n");
  await writeFile(path.join(dir, `${spec}-user-stories.feature`), "Feature: Stories\n");
  await writeFile(path.join(dir, `${spec}-use-cases.feature`), "Feature: Cases\n");
  const line = `${"x".repeat(99)}\n`;
  await writeFile(file, replaceCoverageRegion(`# Criteria\n${line.repeat(21500)}`, data.coverage));
  const validSha = await commit(repo, [".specs"]);
  process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS = JSON.stringify({ [spec]: validSha });
  assert.deepEqual(await localApprovedCoverage(repo, spec), data.coverage);

  await writeFile(file, replaceCoverageRegion(`# Criteria\n${line.repeat(Math.ceil(DEFAULT_LIMITS.maxBytesPerDocument / 100) + 1)}`, data.coverage));
  const oversizedSha = await commit(repo, [".specs"]);
  process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS = JSON.stringify({ [spec]: oversizedSha });
  await assert.rejects(localApprovedCoverage(repo, spec), { code: "BDD_COVERAGE_UNAVAILABLE" });

  // A normal worktree with an oversized trusted commit must report unavailable
  // through MCP instead of pretending no approval was ever recorded.
  await writeFile(file, "# Criteria\n");
  const server = spawnMcpServer({ serverPath: path.resolve("src/mcp/server.js"), root: repo, cwd: repo });
  try {
    await server.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "bdd-limit-test", version: "1" } });
    const response = await server.request("tools/call", { name: "spec_patch", arguments: {
      intent: "patch", spec, requestId: "oversized-owner-proof", reason: "Check unavailable owner coverage", dryRun: true,
      clientContext: "bdd-limit-test", operations: [{ kind: "replace_document", document: "DESIGN.md", content: "# Design\n\nDraft.\n" }],
    } });
    const result = response.result.structuredContent;
    assert.equal(result.error?.code, "BDD_COVERAGE_UNAVAILABLE", JSON.stringify(result));
    assert.equal(result.error?.retryable, true);
  } finally { await server.close(); }
});

test("Git replace refs cannot substitute content under an owner-approved commit SHA", async (t) => {
  const repo = await mkdtemp(path.join(tmpdir(), "omp-owner-replace-ref-"));
  const oldRefs = process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS;
  t.after(async () => {
    if (oldRefs === undefined) delete process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS;
    else process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS = oldRefs;
    await removeTempRepo(repo);
  });
  const dir = path.join(repo, ".specs", spec);
  await mkdir(dir, { recursive: true });
  await mkdir(path.join(repo, "empty-hooks"));
  await exec("git", ["init", "-q"], { cwd: repo });
  const original = ownerData("original", "4"), replacement = ownerData("replacement", "5");
  const save = async (data) => {
    await writeFile(path.join(dir, "README.md"), replaceSemanticReviewRegion("# Demo\n", data.semantic));
    await writeFile(path.join(dir, "ACCEPTANCE_CRITERIA.md"), replaceCoverageRegion("# Criteria\n", data.coverage));
    return commit(repo, [".specs"]);
  };
  const originalSha = await save(original), replacementSha = await save(replacement);
  await exec("git", ["replace", originalSha, replacementSha], { cwd: repo });
  const ordinary = await exec("git", ["show", `${originalSha}:.specs/${spec}/ACCEPTANCE_CRITERIA.md`], { cwd: repo });
  assert.deepEqual(coverageRegion(ordinary.stdout).map, replacement.coverage, "the test must exercise an active replace ref");
  process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS = JSON.stringify({ [spec]: originalSha });
  assert.deepEqual(await localApprovedCoverage(repo, spec), original.coverage);
  assert.deepEqual(await localApprovedSemanticReviews(repo, spec), original.semantic);
  const local = await localSnapshotGit(repo);
  const snapshot = await committedSpecificationSnapshot({ ...local, cwd: repo, revision: originalSha, spec });
  const readme = snapshot.files.find((item) => item.path === `.specs/${spec}/README.md`);
  assert.deepEqual(semanticReviewRegion(readme.bytes.toString("utf8")).map, original.semantic);
});
