import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdtemp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { createSpecService } from "../src/adapters/query-service.js";
import { coverageRegion } from "../src/authoring/bdd-coverage.js";
import { approveSemanticReviews, replaceSemanticReviewRegion, semanticReviewTargets } from "../src/authoring/semantic-review.js";
import { readRepositorySpecs } from "../src/kernel/adapters/fs.js";
import { buildKernelGraph } from "../src/kernel/index.js";
import { isolateGitEnvironment } from "./helpers/git-env.mjs";
import { patchWithMcpInstructions } from "./helpers/instruction-client.mjs";
import { removeTempRepo } from "./helpers/kernel-world.mjs";
import { spawnMcpServer } from "./helpers/mcp-world.mjs";

const exec = promisify(execFile);
const script = path.resolve("src/mcp/review-bdd-owner.js");

test("local BDD coverage approval requires an interactive owner terminal", async () => {
  await assert.rejects(exec(process.execPath, [script, "--spec", "demo", "--map", "missing.json"]),
    (error) => /interactive terminal/iu.test(error.stderr));
});

test("the built plugin ships a runnable owner BDD command", async (t) => {
  const staged = await mkdtemp(path.join(tmpdir(), "omp-bdd-package-"));
  t.after(() => removeTempRepo(staged));
  await mkdir(path.join(staged, "scripts"));
  await mkdir(path.join(staged, "src"));
  await mkdir(path.join(staged, "plugins", "omp-spec-kit"), { recursive: true });
  await cp(path.resolve("package.json"), path.join(staged, "package.json"));
  await cp(path.resolve("scripts/build-plugin.mjs"), path.join(staged, "scripts", "build-plugin.mjs"));
  for (const tree of ["v0.1", "kernel", "adapters", "mcp", "authoring", "enforcement", "gate", "service"]) {
    await cp(path.resolve("src", tree), path.join(staged, "src", tree), { recursive: true });
  }
  await exec(process.execPath, [path.join(staged, "scripts", "build-plugin.mjs")], { cwd: staged });
  const installed = path.join(staged, "plugins", "omp-spec-kit", "dist", "mcp", "review-bdd-owner.js");
  await assert.rejects(exec(process.execPath, [installed, "--spec", "demo", "--map", "missing.json"]),
    (error) => /interactive terminal/iu.test(error.stderr));
});

test("the owner command refuses a project outside a Git working tree", { timeout: 45000 }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "omp-bdd-no-git-"));
  t.after(() => removeTempRepo(root));
  const map = path.join(root, "map.json");
  await writeFile(map, "{}\n");
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_TERMINAL_PROMPT: "0", PYTHONDONTWRITEBYTECODE: "1" };
  isolateGitEnvironment(env);
  const otherRepository = path.join(root, "unrelated-repo");
  await mkdir(otherRepository);
  await exec("git", ["init", "-q"], { cwd: otherRepository, env });
  // A parent hook or process must not make this non-Git project appear to be
  // backed by a different repository. The injection exists only in this child.
  env.GIT_DIR = path.join(otherRepository, ".git");
  env.GIT_WORK_TREE = root;
  const python = process.platform === "win32" ? "python" : "python3";
  const output = await exec(python, [path.resolve("tests/helpers/local-bdd-owner-pty.py"),
    process.execPath, script, root, "demo", map, "approve"], { cwd: root, env, timeout: 40000 });
  const result = JSON.parse(output.stdout);
  assert.equal(result.promptSeen, false, result.output);
  assert.notEqual(result.exitCode, 0, result.output);
  assert.match(result.output, /inside a Git working tree/iu);
  assert.equal(await readFile(map, "utf8"), "{}\n");
  assert.deepEqual((await readdir(root)).sort(), ["map.json", "unrelated-repo"]);
});

test("owner approves the exact BDD map in a nested Git project before stdio task admission", { timeout: 180000 }, async (t) => {
  const repository = await mkdtemp(path.join(tmpdir(), "omp-local-bdd-owner-"));
  t.after(() => removeTempRepo(repository));
  const root = path.join(repository, "projects", "sample");
  const spec = "bdd-owner-demo";
  const dir = path.join(root, ".specs", spec);
  const sourcePath = path.join(dir, `${spec}-user-stories.feature`);
  const criteriaPath = path.join(dir, "ACCEPTANCE_CRITERIA.md");
  const mapPath = path.join(repository, "proposed-bdd-map.json");
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_TERMINAL_PROMPT: "0", PYTHONDONTWRITEBYTECODE: "1" };
  isolateGitEnvironment(env);
  const git = async (...args) => (await exec("git", args, { cwd: repository, env })).stdout.trim();
  await mkdir(dir, { recursive: true });
  const detail = "Assembled specification context that clears the scaffold threshold. ".repeat(5);
  const files = {
    "README.md": `# ${spec}\n\n${detail}\n`,
    "REQUIREMENTS.md": `# Requirements\n\n${detail}\n`,
    "FR.md": "# Functional requirements\n\n## FR-1 — Read\n\nA read is available to the caller.\nEvidence\roverwritten\n",
    "NFR.md": "# Non-functional requirements\n\n## NFR-PERF-1 — Budget\n\nA read stays inside its budget.\n",
    "ACCEPTANCE_CRITERIA.md": "# Acceptance criteria\n\n## AC-1.1 — Read\n\nGiven a read, when it completes, then it is bounded.\n",
    "DESIGN.md": `# Design\n\n${detail}\n`,
    [`${spec}_SCHEMA.md`]: `# Schema\n\n${detail}\n`,
    "TASKS.md": "# Tasks\n\nStatus: DRAFT\n",
    [`${spec}-user-stories.feature`]: `Feature: User stories
  @contract
  Rule: Read behavior
    @id:SCEN-read @feature1 @AC-1.1
    Scenario: Read completes
      Given a read
      When it completes
      Then it is bounded
`,
    [`${spec}-use-cases.feature`]: "Feature: Use cases\n",
  };
  await Promise.all(Object.entries(files).map(([name, content]) => writeFile(path.join(dir, name), content)));
  const candidate = { schema: "omp-spec-kit/bdd-coverage@1",
    outcomes: { read: { requirements: ["FR-1"], criteria: ["AC-1.1"], scenario: "SCEN-read" } }, scopes: {} };
  const saveCandidate = (value) => writeFile(mapPath, `${JSON.stringify(value, null, 2)}\n`);
  await saveCandidate(candidate);

  // Semantic approval is a separate existing prerequisite for task admission.
  // Seed an explicit synthetic owner decision; the BDD approval below is made
  // only through the real interactive CLI, not through this fixture helper.
  async function seedSemanticApproval() {
    const source = await readRepositorySpecs({ root });
    assert.equal(source.error, undefined, JSON.stringify(source.error));
    const graph = buildKernelGraph(source).graph;
    const scope = { project: createSpecService(root).provenance.resolvedRootId, spec, topic: null };
    const targets = semanticReviewTargets({ graph, files: source.files, spec });
    const result = approveSemanticReviews({ graph, files: source.files, spec, previous: null, scope,
      reviewer: createHash("sha256").update("synthetic semantic owner").digest("hex"),
      decisions: targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Synthetic owner reviewed the content" })) });
    assert.equal(result.ok, true, result.message);
    const readme = path.join(dir, "README.md");
    await writeFile(readme, replaceSemanticReviewRegion(await readFile(readme, "utf8"), result.map));
  }

  await git("init", "-q", "--initial-branch=main");
  await seedSemanticApproval();
  await mkdir(path.join(repository, "empty-hooks"));
  const commitFixture = async (message) => {
    await git("add", "--", "projects/sample/.specs");
    await git("-c", `core.hooksPath=${path.join(repository, "empty-hooks")}`, "-c", "user.name=Fixture Owner",
      "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  const initialCommit = await commitFixture("Synthetic content with no approved BDD map");
  const task = (requestId, entity) => ({ intent: "confirmTaskCreation", requestId,
    reason: "Exercise BDD task admission", spec, entity, subject: "Verify the read", requirements: ["FR-1"] });
  async function mcp(commit, run) {
    const refs = JSON.stringify({ [spec]: commit });
    const server = spawnMcpServer({ serverPath: path.resolve("src/mcp/server.js"), root, cwd: root,
      env: { ...env, OMP_SPEC_KIT_APPROVED_COVERAGE_REFS: refs } });
    try {
      await server.request("initialize", { protocolVersion: "2025-11-25", capabilities: {},
        clientInfo: { name: "local-bdd-owner-test", version: "1" } });
      const call = async (name, args) => (await server.request("tools/call", { name, arguments: args })).result.structuredContent;
      await run((args) => patchWithMcpInstructions(`${root}\0${refs}`, call, args), call);
    } finally { await server.close(); }
  }
  const beforeCriteria = await readFile(criteriaPath, "utf8");
  assert.equal(coverageRegion(beforeCriteria).map, null);
  await mcp(initialCommit, async (patch) => {
    const denied = await patch({ ...task("without-bdd", "TASK-1"), dryRun: true });
    assert.equal(denied.error?.code, "BDD_COVERAGE_INCOMPLETE", JSON.stringify(denied));
  });

  const pty = async (mode) => {
    const python = process.platform === "win32" ? "python" : "python3";
    const result = await exec(python, [path.resolve("tests/helpers/local-bdd-owner-pty.py"),
      process.execPath, script, root, spec, mapPath, mode], { cwd: repository, env, timeout: 45000, maxBuffer: 8 * 1024 * 1024 });
    return JSON.parse(result.stdout);
  };
  // Even error messages from untrusted map keys must not be able to move the
  // cursor or inject a terminal control sequence into the owner's display.
  const hostileKey = "bad\rFAKE\u001b]0;spoof\u0007";
  await saveCandidate({ ...candidate, outcomes: { [hostileKey]: candidate.outcomes.read } });
  const unsafe = await pty("approve");
  assert.notEqual(unsafe.exitCode, 0, unsafe.output);
  assert.equal(unsafe.promptSeen, false, unsafe.output);
  assert.match(unsafe.output, /bad\\u000dFAKE\\u001b\]0;spoof\\u0007/u);
  assert.equal(await readFile(criteriaPath, "utf8"), beforeCriteria);
  await saveCandidate(candidate);

  const malformedSection = `${beforeCriteria}\n## BDD coverage\n\nnot valid JSON\n\n## Other owner notes\n\nDo not delete.\n`;
  await writeFile(criteriaPath, malformedSection);
  const malformed = await pty("approve");
  assert.notEqual(malformed.exitCode, 0, malformed.output);
  assert.equal(malformed.promptSeen, false, malformed.output);
  assert.match(malformed.output, /malformed/iu);
  assert.equal(await readFile(criteriaPath, "utf8"), malformedSection);
  await writeFile(criteriaPath, beforeCriteria);

  // The current document fits the line budget, but appending the approved map
  // would cross it. Refuse before prompting or changing a readable corpus.
  const lineCount = (beforeCriteria.match(/\n/gu) ?? []).length;
  const almostFull = beforeCriteria + "\n".repeat(99998 - lineCount);
  await writeFile(criteriaPath, almostFull);
  const overLimit = await pty("approve");
  assert.notEqual(overLimit.exitCode, 0, overLimit.output);
  assert.equal(overLimit.promptSeen, false, overLimit.output);
  assert.match(overLimit.output, /FILE_TOO_LARGE|limit|invalid/iu);
  assert.equal(await readFile(criteriaPath, "utf8"), almostFull);
  await writeFile(criteriaPath, beforeCriteria);
  const refused = await pty("reject");
  assert.equal(refused.promptSeen, true, refused.output);
  assert.notEqual(refused.exitCode, 0, refused.output);
  assert.equal(await readFile(criteriaPath, "utf8"), beforeCriteria);

  const mapTamper = await pty("tamper-map");
  assert.equal(mapTamper.promptSeen, true, mapTamper.output);
  assert.notEqual(mapTamper.exitCode, 0, mapTamper.output);
  assert.match(mapTamper.output, /(?:changed|mismatch)/iu);
  assert.equal(await readFile(criteriaPath, "utf8"), beforeCriteria);
  await saveCandidate(candidate);

  const originalScenario = await readFile(sourcePath, "utf8");
  const scenarioTamper = await pty("tamper-scenario");
  assert.equal(scenarioTamper.promptSeen, true, scenarioTamper.output);
  assert.notEqual(scenarioTamper.exitCode, 0, scenarioTamper.output);
  assert.match(scenarioTamper.output, /(?:changed|mismatch)/iu);
  assert.match(await readFile(sourcePath, "utf8"), /Then it is rejected/u);
  assert.equal(await readFile(criteriaPath, "utf8"), beforeCriteria);
  await writeFile(sourcePath, originalScenario);

  const otherFiles = new Map(await Promise.all((await readdir(dir)).filter((name) => name !== "ACCEPTANCE_CRITERIA.md")
    .map(async (name) => [name, await readFile(path.join(dir, name))])));
  const accepted = await pty("approve");
  assert.equal(accepted.promptSeen, true, accepted.output);
  assert.equal(accepted.exitCode, 0, accepted.output);
  assert.match(accepted.output, /A read is available to the caller/u);
  assert.match(accepted.output, /Evidence\\u000doverwritten/u);
  assert.match(accepted.output, /Then it is bounded/u);
  assert.match(accepted.output, /SCEN-read/u);
  let approvedText = await readFile(criteriaPath, "utf8");
  let approved = coverageRegion(approvedText).map;
  assert.equal(approved?.outcomes.read.approvedExamples[0].ref, "SCEN-read");
  assert.ok(approvedText.startsWith(beforeCriteria));
  for (const [name, bytes] of otherFiles) assert.deepEqual(await readFile(path.join(dir, name)), bytes, name);

  // A previously stored map is accepted as input, but its old hashes are not
  // trusted: the owner sees and approves hashes recomputed from current files.
  const staleStoredMap = structuredClone(approved);
  staleStoredMap.outcomes.read.approvedSourceSha256 = "0".repeat(64);
  staleStoredMap.outcomes.read.approvedExamples[0].sha256 = "f".repeat(64);
  await saveCandidate(staleStoredMap);
  const storedReapproval = await pty("approve");
  assert.equal(storedReapproval.exitCode, 0, storedReapproval.output);
  assert.deepEqual(coverageRegion(await readFile(criteriaPath, "utf8")).map, approved);

  // The same owner workflow also replaces a previously approved map.
  const revised = { ...candidate, scopes: { "read-only": { requirements: ["FR-1"], outcomes: ["read"] } } };
  await saveCandidate(revised);
  const reapproved = await pty("approve");
  assert.equal(reapproved.exitCode, 0, reapproved.output);
  approvedText = await readFile(criteriaPath, "utf8");
  approved = coverageRegion(approvedText).map;
  assert.deepEqual(approved.scopes["read-only"], revised.scopes["read-only"]);
  const approvedCommit = await commitFixture("Owner approved BDD coverage");

  await mcp(approvedCommit, async (patch) => {
    // A modified protected map in the worktree must not be trusted just because
    // an owner configured a SHA for a different approved map.
    const oldHash = approved.outcomes.read.approvedSourceSha256;
    const forged = approvedText.replace(oldHash, `${oldHash[0] === "0" ? "1" : "0"}${oldHash.slice(1)}`);
    await writeFile(criteriaPath, forged);
    const denied = await patch({ ...task("forged-map", "TASK-2"), dryRun: true });
    assert.equal(denied.error?.code, "BDD_COVERAGE_INCOMPLETE", JSON.stringify(denied));
    await writeFile(criteriaPath, approvedText);
    const preview = await patch({ ...task("approved-bdd", "TASK-1"), dryRun: true });
    assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
    const applied = await patch({ ...task("approved-bdd", "TASK-1"), dryRun: false });
    assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
    assert.match(await readFile(path.join(dir, "TASKS.md"), "utf8"), /TASK-1/u);
  });

  // Reapprove semantics independently for the modified example, keeping the
  // original BDD map. This isolates the BDD gate from the semantic-review gate.
  await writeFile(sourcePath, originalScenario.replace("Then it is bounded", "Then it is rejected"));
  await seedSemanticApproval();
  const changedCommit = await commitFixture("Change example without BDD approval");
  await mcp(changedCommit, async (patch) => {
    const denied = await patch({ ...task("changed-example", "TASK-3"), dryRun: true });
    assert.equal(denied.error?.code, "BDD_COVERAGE_INCOMPLETE", JSON.stringify(denied));
  });

  // An unrelated broken neighbour must not prevent the owner from reviewing
  // this spec, but a malformed selected spec must still fail closed.
  const neighbour = path.join(root, ".specs", "broken-neighbour");
  await mkdir(neighbour);
  const broken = "Feature: Broken neighbour\n  Scenario: Orphan\n    Given a\n    When b\n    Then c\n";
  await writeFile(path.join(neighbour, "broken-neighbour-user-stories.feature"), broken);
  await writeFile(path.join(neighbour, "broken-neighbour-use-cases.feature"), "Feature: Empty\n");
  const besideBroken = await pty("approve");
  assert.equal(besideBroken.exitCode, 0, besideBroken.output);
  assert.equal(await readFile(path.join(neighbour, "broken-neighbour-user-stories.feature"), "utf8"), broken);
  const acceptedBesideBroken = await readFile(criteriaPath, "utf8");
  const badTarget = (await readFile(sourcePath, "utf8")).replace("When it completes", "Then it completes");
  await writeFile(sourcePath, badTarget);
  const deniedTarget = await pty("approve");
  assert.notEqual(deniedTarget.exitCode, 0, deniedTarget.output);
  assert.equal(deniedTarget.promptSeen, false, deniedTarget.output);
  assert.match(deniedTarget.output, /invalid|diagnostic/iu);
  assert.equal(await readFile(criteriaPath, "utf8"), acceptedBesideBroken);
});
