import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { localApprovedCoverage, replaceCoverageRegion } from "../../../src/authoring/bdd-coverage.js";
import { localApprovedSemanticReviews, replaceSemanticReviewRegion, semanticReviewRegion } from "../../../src/authoring/semantic-review.js";
import { committedSpecificationSnapshot, localSnapshotGit } from "../../../src/authoring/git-spec-snapshot.js";
import { canonicalJson, sha256 } from "../../../src/authoring/transactions.js";
import { removeTempRepo } from "../../helpers/kernel-world.mjs";

const exec = promisify(execFile);
const spec = "demo";

function semanticMap(project, digest) {
  const scope = { project, spec, topic: null };
  return { schema: "omp-spec-kit/semantic-reviews@1", scopes: {
    [sha256(canonicalJson(scope))]: { scope, reviews: {
      "demo:FR-1": { sha256: digest.repeat(64), decision: "accept", reason: "Synthetic owner review", reviewer: "b".repeat(64) },
    } },
  } };
}

function coverageMap(digest) {
  return { schema: "omp-spec-kit/bdd-coverage@1", outcomes: {
    preview: { requirements: ["FR-1"], criteria: [], scenario: "SCEN-preview", approvedSourceSha256: digest.repeat(64),
      approvedExamples: [{ ref: "SCEN-preview", sha256: "c".repeat(64) }] },
  }, scopes: { preview: { requirements: ["FR-1"], outcomes: ["preview"] } } };
}

test("local owner proofs resolve within the selected project, not another spec at the Git root", async (t) => {
  const repo = await mkdtemp(path.join(tmpdir(), "omp-review-subproject-"));
  const project = path.join(repo, "nested", "project");
  const hooks = path.join(repo, "empty-hooks");
  const oldRefs = process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS;
  t.after(async () => {
    if (oldRefs === undefined) delete process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS;
    else process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS = oldRefs;
    await removeTempRepo(repo);
  });
  const rootReview = semanticMap("root-project", "1");
  const nestedReview = semanticMap("nested-project", "2");
  const rootCoverage = coverageMap("3");
  const nestedCoverage = coverageMap("4");
  for (const [base, reviews, coverage] of [[repo, rootReview, rootCoverage], [project, nestedReview, nestedCoverage]]) {
    const dir = path.join(base, ".specs", spec);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "README.md"), replaceSemanticReviewRegion("# Demo\n", reviews));
    await writeFile(path.join(dir, "ACCEPTANCE_CRITERIA.md"), replaceCoverageRegion("# Criteria\n", coverage));
  }
  await mkdir(hooks);
  await exec("git", ["init", "-q"], { cwd: repo });
  await exec("git", ["add", "--", ".specs", "nested"], { cwd: repo });
  await exec("git", ["-c", `core.hooksPath=${hooks}`, "-c", "user.name=Fixture Owner", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgsign=false", "commit", "-qm", "Record synthetic owner proofs"], { cwd: repo });
  const commit = (await exec("git", ["rev-parse", "HEAD"], { cwd: repo })).stdout.trim();
  process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS = JSON.stringify({ [spec]: commit });

  // A changed working tree must not replace the immutable owner-approved data.
  await writeFile(path.join(project, ".specs", spec, "README.md"), "# Uncommitted replacement\n");
  await writeFile(path.join(project, ".specs", spec, "ACCEPTANCE_CRITERIA.md"), "# Uncommitted replacement\n");
  assert.deepEqual(await localApprovedSemanticReviews(repo, spec), rootReview);
  assert.deepEqual(await localApprovedCoverage(repo, spec), rootCoverage);
  assert.deepEqual(await localApprovedSemanticReviews(project, spec), nestedReview);
  assert.deepEqual(await localApprovedCoverage(project, spec), nestedCoverage);

  const rootGit = await localSnapshotGit(repo);
  const nestedGit = await localSnapshotGit(project);
  const rootSnapshot = await committedSpecificationSnapshot({ ...rootGit, cwd: repo, revision: commit, spec });
  const nestedSnapshot = await committedSpecificationSnapshot({ ...nestedGit, cwd: project, revision: commit, spec });
  assert.notEqual(nestedSnapshot.digest, rootSnapshot.digest);
  assert.deepEqual(semanticReviewRegion(nestedSnapshot.files.find((file) => file.path === `.specs/${spec}/README.md`).bytes.toString("utf8")).map, nestedReview);
  assert.deepEqual(semanticReviewRegion(rootSnapshot.files.find((file) => file.path === `.specs/${spec}/README.md`).bytes.toString("utf8")).map, rootReview);

  process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS = JSON.stringify({ [spec]: "HEAD" });
  assert.equal(await localApprovedSemanticReviews(project, spec), null);
  assert.equal(await localApprovedCoverage(project, spec), null);
});
