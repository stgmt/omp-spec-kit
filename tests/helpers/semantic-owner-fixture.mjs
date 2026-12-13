import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { createSpecService } from "../../src/adapters/query-service.js";
import { approveSemanticReviews, replaceSemanticReviewRegion, semanticReviewTargets } from "../../src/authoring/semantic-review.js";
import { readRepositorySpecs } from "../../src/kernel/adapters/fs.js";
import { buildKernelGraph } from "../../src/kernel/graph/build.js";

const exec = promisify(execFile);

// Synthetic owner decisions use the same immutable Git SHA trust boundary as
// local stdio. No production gate or receipt validation is replaced.
export async function approveFixtureAsLocalOwner(root, spec) {
  const files = (await readRepositorySpecs({ root })).files;
  const graph = buildKernelGraph({ files }).graph;
  const scope = { project: createSpecService(root).provenance.resolvedRootId, spec, topic: null };
  const targets = semanticReviewTargets({ graph, files, spec });
  const reviewed = approveSemanticReviews({ graph, files, spec, previous: null, scope,
    reviewer: createHash("sha256").update("synthetic fixture owner").digest("hex"),
    decisions: targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Fixture owner reviewed this content" })) });
  if (!reviewed.ok) throw new Error(reviewed.message);
  const readme = path.join(root, ".specs", spec, "README.md");
  await writeFile(readme, replaceSemanticReviewRegion(await readFile(readme, "utf8"), reviewed.map));
  await exec("git", ["init", "-q"], { cwd: root });
  const hooks = path.join(root, ".test-empty-hooks");
  await mkdir(hooks, { recursive: true });
  await exec("git", ["add", "--", ".specs"], { cwd: root });
  await exec("git", ["-c", `core.hooksPath=${hooks}`, "-c", "user.name=Fixture Owner", "-c", "user.email=fixture@example.invalid",
    "commit", "-qm", "Review fixture"], { cwd: root });
  const commit = (await exec("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim();
  const previous = process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS;
  process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS = JSON.stringify({ [spec]: commit });
  return () => {
    if (previous === undefined) delete process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS;
    else process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS = previous;
  };
}
