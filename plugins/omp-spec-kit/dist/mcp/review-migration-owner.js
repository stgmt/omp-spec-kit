#!/usr/bin/env node
// An interactive owner reviews an in-memory legacy migration without changing
// the original worktree. The resulting immutable Git commit is a local trust
// anchor only when the owner explicitly configures its SHA in the approved ref.
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { promisify } from "node:util";
import { createResponseProvenance } from "../adapters/query-service.js";
import { TOOL_CONTRACTS, validateContractArguments } from "../adapters/tool-contracts.js";
import { ProposalCompiler } from "../authoring/proposals.js";
import { localProposedMigrationHash } from "../authoring/proposed-migration-review.js";
import { localGitEnvironment } from "../authoring/git-environment.js";
import { addLocalMigrationApproval, approveSemanticReviews, localApprovedSemanticReviews, replaceSemanticReviewRegion,
  semanticReviewTargets } from "../authoring/semantic-review.js";
import { canonicalJson, sha256, specificationDirectoryDigest, withWriteLock } from "../authoring/transactions.js";
import { readRepositorySpecs } from "../kernel/adapters/fs.js";
import { buildKernelGraph } from "../kernel/index.js";
import { isValidSpecSlug } from "../kernel/identity.js";

const exec = promisify(execFile);
async function git(cwd, args) {
  const result = await exec("git", args, { cwd, env: localGitEnvironment({ preserveIdentity: true }), windowsHide: true, timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
  return result.stdout.trim();
}
function inside(parent, child) {
  const relative = path.relative(parent, child);
  return !!relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function main() {
  if (!stdin.isTTY || !stdout.isTTY) throw new Error("Run this owner command in an interactive terminal, not through MCP or redirected stdin.");
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== "--spec" || !isValidSpecSlug(args[1]) || args[2] !== "--proposal" || !args[3]) {
    throw new Error("Usage: node review-migration-owner.js --spec <spec-slug> --proposal <migration.json> (run from the project root)");
  }
  const spec = args[1], root = await realpath(process.cwd()), proposalPath = await realpath(args[3]);
  if ((await stat(proposalPath)).size > 64 * 1024 * 1024) throw new Error("The proposal exceeds the 64 MiB owner-review limit.");
  const proposalBytes = await readFile(proposalPath);
  let input;
  try { input = JSON.parse(proposalBytes.toString("utf8")); } catch { throw new Error("The proposal must be valid UTF-8 JSON."); }
  const contract = TOOL_CONTRACTS.find((entry) => entry.tool === "spec_patch");
  const valid = validateContractArguments(contract, input);
  if (!valid.ok || input.intent !== "migrateSpec" || input.spec !== spec || input.semanticDecisions !== undefined ||
      input.semanticReviewReceipt !== undefined || input.topic !== undefined || input.project !== undefined || input.declaredWorktree !== undefined) {
    throw new Error(`Invalid local migrateSpec proposal: ${valid.message ?? "scope or review fields are not permitted"}`);
  }
  const project = createResponseProvenance({ resolvedRoot: root }).resolvedRootId;
  const scope = { project, spec, topic: null };
  const snapshot = await readRepositorySpecs({ root });
  const directory = await specificationDirectoryDigest(root, spec);
  if (snapshot.error || !directory.ok || directory.digest !== input.snapshot) throw new Error("The local source snapshot changed; prepare the migration again.");
  const graph = buildKernelGraph(snapshot).graph;
  const compiler = new ProposalCompiler(root);
  const compiled = await compiler.compile({ ...input, dryRun: true }, graph, { project, inspectProposedMigration: true });
  if (!compiled.ok) throw new Error(`The proposed migration is invalid: ${compiled.error.message}`);
  const proposal = compiled.data;
  const candidateHash = localProposedMigrationHash(input, graph.fingerprint, project);
  if (!candidateHash || !proposal.candidateReview) throw new Error("The proposed migration could not be bound to this source snapshot.");
  const changed = new Map(proposal.changes.map((change) => [change.document, change.deleteAfter ? null : change.afterBytes]));
  const prefix = `.specs/${spec}/`;
  const resultingFiles = snapshot.files.filter((file) => !changed.has(file.path.startsWith(prefix) ? file.path.slice(prefix.length) : ""))
    .concat(proposal.changes.filter((change) => !change.deleteAfter).map((change) => ({ path: `${prefix}${change.document}`, bytes: change.afterBytes })))
    .sort((left, right) => left.path.localeCompare(right.path));
  const targetGraph = buildKernelGraph({ files: resultingFiles }).graph;
  const targets = semanticReviewTargets({ graph: targetGraph, files: resultingFiles, spec });
  const targetDirectory = new Map();
  for (const file of directory.files) {
    const absolute = path.resolve(directory.absolute, ...file.path.split("/"));
    if (!inside(directory.absolute, absolute)) throw new Error("The source contains an invalid path.");
    const bytes = await readFile(absolute);
    if (sha256(bytes) !== file.sha256 || bytes.length !== file.bytes) throw new Error("The source changed during review preparation.");
    if (!changed.has(file.path)) targetDirectory.set(file.path, bytes);
  }
  for (const [name, bytes] of changed) if (bytes !== null) targetDirectory.set(name, bytes);
  const gitRoot = await realpath(await git(root, ["rev-parse", "--show-toplevel"]));
  const relativeRoot = path.relative(gitRoot, root);
  if (relativeRoot === ".." || relativeRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relativeRoot)) throw new Error("The project is outside the selected Git repository.");
  const tempBase = await realpath(tmpdir());
  const tempParent = await mkdtemp(path.join(tempBase, "omp-migration-owner-"));
  const worktree = path.join(tempParent, "worktree");
  const workRoot = path.resolve(worktree, relativeRoot);
  const targetSpec = path.resolve(workRoot, ".specs", spec);
  if (!inside(tempBase, tempParent) || !inside(tempParent, worktree) || !inside(worktree, targetSpec) || path.basename(targetSpec) !== spec) {
    throw new Error("The isolated review worktree path is not safe.");
  }
  let created = false, committed = false, stagedBeforeReview = null;
  try {
    await git(gitRoot, ["worktree", "add", "--detach", worktree, "HEAD"]);
    created = true;
    await rm(targetSpec, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    for (const [name, bytes] of targetDirectory) {
      const destination = path.resolve(targetSpec, ...name.split("/"));
      if (!inside(targetSpec, destination)) throw new Error("A target document escapes the isolated review directory.");
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, bytes);
    }
    stagedBeforeReview = await specificationDirectoryDigest(workRoot, spec);
    if (!stagedBeforeReview.ok) throw new Error("Cannot verify the isolated migration target.");
    const previous = await localApprovedSemanticReviews(root, spec);
    const reviewer = createHash("sha256").update("omp-local-owner-v1\0").update(userInfo().username).digest("hex");
    const prompt = createInterface({ input: stdin, output: stdout });
    const decisions = [];
    try {
      stdout.write(`\nInspect ALL target files in ${targetSpec}\nInspect the complete mapping, owner decisions and operations in ${proposalPath}\n`);
      stdout.write(`Source snapshot: ${input.snapshot}\nProposal SHA-256: ${proposal.proposalHash}\nMigration review SHA-256: ${candidateHash}\nMapping SHA-256: ${sha256(canonicalJson(input.mapping))}\n`);
      stdout.write("Review actual content and evidence; this command records your decisions and does not certify quality automatically.\n");
      for (const target of targets) {
        const answer = (await prompt.question(`\n${target.id} (${target.documentKind}/${target.entityKind})\nSHA-256 ${target.sha256}\nAccept [a], reject [r], skip [s]: `)).trim().toLowerCase();
        if (answer === "s") continue;
        if (answer !== "a" && answer !== "r") throw new Error("Use a, r, or s; no review commit was created.");
        const reason = (await prompt.question("Reason for this decision: ")).trim();
        if (!reason) throw new Error("A reason is required; no review commit was created.");
        decisions.push({ id: target.id, sha256: target.sha256, decision: answer === "a" ? "accept" : "reject", reason });
      }
      const accepted = new Set(decisions.filter((decision) => decision.decision === "accept").map((decision) => decision.id));
      const missing = proposal.candidateReview.findings.filter((finding) => !accepted.has(finding.id));
      if (missing.length) throw new Error(`Accept all required proposed targets before proceeding: ${missing.map(({ id }) => id).join(", ")}`);
      if (!decisions.length) throw new Error("No decisions selected; no review commit was created.");
      if ((await prompt.question("\nCreate the isolated owner review commit? Type REVIEW to confirm: ")).trim() !== "REVIEW") {
        throw new Error("Not confirmed; no review commit was created.");
      }
    } finally { prompt.close(); }
    const reviewed = approveSemanticReviews({ graph: targetGraph, files: resultingFiles, spec, previous, decisions, scope, reviewer });
    if (!reviewed.ok) throw new Error(reviewed.message);
    const approved = addLocalMigrationApproval({ map: reviewed.map, scope, candidateHash, reviewer });
    if (!approved.ok) throw new Error(approved.message);
    let commit;
    await withWriteLock(root, `local-migration-review-${randomUUID()}`, async () => {
      const latest = await readRepositorySpecs({ root });
      const currentDirectory = await specificationDirectoryDigest(root, spec);
      const tempDirectory = await specificationDirectoryDigest(workRoot, spec);
      if (latest.error || buildKernelGraph(latest).graph.fingerprint !== graph.fingerprint || !currentDirectory.ok ||
          currentDirectory.digest !== input.snapshot || !tempDirectory.ok || tempDirectory.digest !== stagedBeforeReview.digest ||
          sha256(await readFile(proposalPath)) !== sha256(proposalBytes)) throw new Error("The source, proposal or reviewed target changed; start again.");
      const readme = path.join(targetSpec, "README.md");
      await writeFile(readme, replaceSemanticReviewRegion(await readFile(readme, "utf8"), approved.map));
      const relativeSpec = path.join(relativeRoot, ".specs", spec).split(path.sep).join("/");
      const auditDir = path.join(worktree, ".omp-spec-kit-owner-reviews");
      await mkdir(auditDir, { recursive: true });
      const auditName = `${candidateHash}-${randomUUID()}.json`;
      const auditPath = path.join(auditDir, auditName);
      const exactProposal = { intent: input.intent, spec: input.spec, requestId: input.requestId, reason: input.reason,
        actorRef: input.actorRef ?? null, snapshot: input.snapshot, operations: input.operations, mapping: input.mapping,
        decisions: input.decisions ?? [], fieldDecisions: input.fieldDecisions ?? [], repairs: input.repairs ?? [] };
      await writeFile(auditPath, JSON.stringify({ schema: "omp-spec-kit/local-migration-review@1", project, candidateHash,
        graphFingerprint: graph.fingerprint, proposalHash: proposal.proposalHash, reviewer, proposal: exactProposal, decisions }, null, 2),
      { encoding: "utf8", flag: "wx" });
      const auditRelative = `.omp-spec-kit-owner-reviews/${auditName}`;
      await git(worktree, ["add", "-A", "--", relativeSpec]);
      await git(worktree, ["add", "-f", "--", auditRelative]);
      const hooks = path.join(tempParent, "empty-hooks");
      await mkdir(hooks, { recursive: true });
      await git(worktree, ["-c", `core.hooksPath=${hooks}`, "commit", "-m", `Owner review proposed migration ${spec}`]);
      commit = await git(worktree, ["rev-parse", "HEAD"]);
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(commit)) throw new Error("The review commit could not be verified.");
      const ref = `refs/omp-spec-kit/reviews/${spec}/${commit}`;
      await git(gitRoot, ["update-ref", ref, commit, "0".repeat(commit.length)]);
      committed = true;
    });
    stdout.write(`\nOwner review commit: ${commit}\nIts .omp-spec-kit-owner-reviews/ file contains the reviewed mapping, proposal and decisions. Configure OMP_SPEC_KIT_APPROVED_COVERAGE_REFS with {"${spec}":"${commit}"}, preserving other entries; restart stdio MCP and preview/apply the SAME migration proposal.\n`);
    stdout.write("The original worktree was not changed. Agents sharing this OS account and owner-configured ref are not technically distinguishable.\n");
  } finally {
    if (created) {
      try {
        const dirty = await git(worktree, ["status", "--porcelain=v1", "--untracked-files=all"]);
        if (dirty && committed) throw new Error("the isolated worktree acquired additional changes");
        if (dirty && !committed) {
          const relativeSpec = path.join(relativeRoot, ".specs", spec).split(path.sep).join("/");
          const outside = await git(worktree, ["status", "--porcelain=v1", "--untracked-files=all", "--", ".", `:(exclude,top)${relativeSpec}/**`]);
          const current = stagedBeforeReview ? await specificationDirectoryDigest(workRoot, spec) : null;
          if (outside || !current?.ok || current.digest !== stagedBeforeReview.digest) {
            throw new Error("the isolated worktree has unexpected or modified files");
          }
        }
        await git(gitRoot, ["worktree", "remove", "--force", worktree]);
        await rm(tempParent, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
      } catch (error) {
        process.stderr.write(`Isolated review worktree retained at ${worktree}; remove it only after inspecting it: ${error.message}\n`);
      }
    } else {
      await rm(tempParent, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
  }
}
main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
