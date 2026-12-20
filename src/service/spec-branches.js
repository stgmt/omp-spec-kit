import { lstat, mkdtemp, mkdir, readFile, readdir, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { serviceErrorEnvelope, serviceSuccess } from "./dispatch.js";
import { commitMessage } from "./git.js";
import { listSpecRefs, readSpecBinding } from "./spec-discovery.js";
import { specBranchName, specWorkBranchName, validateSpecBinding } from "./spec-binding.js";
import { publishTagName, createOwnedPublicationTag, pushBranchAndPublicationTag, removeOwnedPublicationTag, protectPublicationTag, removePublicationProtection, publicationProtectionRef } from "./publish.js";
import { authoredField } from "./registry.js";
import { parseSpecMetadata, specMetadataIssue, specMetadataTransitionIssue } from "../kernel/parsers/spec-metadata.js";
import { canonicalJson, sha256 } from "../authoring/transactions.js";
import { isValidSpecSlug } from "../kernel/identity.js";
import { approvedCoverageMap, changedReadyCoverageFindings, changedTaskCoverageFindings, coverageRegion, taskSemanticDependencies, taskCoverageFindings } from "../authoring/bdd-coverage.js";
import { introducedDefinitionFindings } from "../authoring/definition-integrity.js";
import { readRepositorySpecs } from "../kernel/adapters/fs.js";
import { buildKernelGraph } from "../kernel/graph/build.js";
import { canonicalDocumentFilename, canonicalDocumentKind, GHERKIN_DOCUMENT_KINDS, isLegacySpecificationDocument } from "../kernel/types.js";
import { gherkinPairFindings, parseGherkinDocument } from "../kernel/parsers/gherkin.js";
import { semanticReviewRegion, replaceSemanticReviewRegion, semanticReviewTargets, missingSemanticReviews, transferSemanticReviews } from "../authoring/semantic-review.js";
import { trustedSemanticReview, readSemanticReviewAuthority, readSemanticReviewReservation, readReservedSemanticState, reserveSemanticReview, confirmSemanticReview, cancelSemanticReview } from "./semantic-authority.js";
import { materializeBranchRoot, repositoryBindingId } from "./migration-snapshot.js";
import { authorityScope } from "./authority-scope.js";
import { trustedPreservedMigration } from "./migration-preservation.js";
import { readBddCoverageAuthority, readReservedBddSource, reserveBddTransfer, confirmBddTransfer, cancelBddTransfer } from "./bdd-authority.js";
import { withAuthorityRunnerLease } from "./authority-runner.js";
import { hasPendingRetirement, noResetObstacles, protectedWorktreeDigest } from "./worktree-safety.js";
import { clearNonMaterializedWorktreeFiles, createIsolatedGitWorktree, markIndexOnlyPaths } from "./isolated-git.js";

const SPEC_BINDING_FILE = ".spec-kit.json";

function failure(requestId, code, message, extra = {}) {
  return serviceErrorEnvelope("specBranch", requestId, code, message, extra);
}

function parseArgs(args) {
  const action = args?.action;
  if (!["create", "merge", "cancelTransfer", "delete", "deleteSpec"].includes(action)) {
    return { error: ["action must be create, merge, cancelTransfer, delete, or deleteSpec", { parameter: "action" }] };
  }
  if (typeof args.spec !== "string" || args.spec.length === 0) {
    return { error: ["spec is required", { parameter: "spec" }] };
  }
  if (!isValidSpecSlug(args.spec)) {
    return { error: ["spec must be a valid slug", { parameter: "spec" }] };
  }
  if (args.topic !== undefined && (typeof args.topic !== "string" || args.topic.length === 0)) {
    return { error: ["topic must be a non-empty string", { parameter: "topic" }] };
  }
  if (args.topic !== undefined && !isValidSpecSlug(args.topic)) {
    return { error: ["topic must be a valid slug", { parameter: "topic" }] };
  }
  if (args.transferReviews !== undefined && (typeof args.transferReviews !== "boolean" || !["merge", "cancelTransfer"].includes(action))) {
    return { error: ["transferReviews is a boolean for merge or transfer cancellation", { parameter: "transferReviews" }] };
  }
  if (args.transferCoverage !== undefined && (typeof args.transferCoverage !== "boolean" || !["merge", "cancelTransfer"].includes(action))) {
    return { error: ["transferCoverage is a boolean for merge or transfer cancellation", { parameter: "transferCoverage" }] };
  }
  if (args.withdrawals !== undefined && (!Array.isArray(args.withdrawals) || args.withdrawals.length > 10000 || args.transferReviews !== true)) {
    return { error: ["withdrawals require transferReviews: true and must be a bounded array", { parameter: "withdrawals" }] };
  }
  return { action, spec: args.spec, topic: args.topic ?? null, transferReviews: args.transferReviews === true,
    transferCoverage: args.transferCoverage === true, withdrawals: args.withdrawals ?? [] };
}

function semanticTransferRequestHash({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage, withdrawals }) {
  return sha256(canonicalJson({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage, withdrawals }));
}

async function tempRepo() {
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), "spec-branch-"));
  const stat = await lstat(dir);
  return { dir, dev: stat.dev, ino: stat.ino };
}

async function cleanup(owned, git) {
  try {
    const { dir } = owned;
    const tempRoot = await realpath(tmpdir());
    const stat = await lstat(dir);
    const actual = await realpath(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev !== owned.dev || stat.ino !== owned.ino ||
        path.dirname(actual) !== tempRoot || !path.basename(actual).startsWith("spec-branch-")) return false;
    // Keep an operation directory when another actor has put untracked or
    // ignored data into it, or when any entry is a link/reparse point.
    const [untracked, ignored] = await Promise.all([
      git.run(["ls-files", "--others", "--exclude-standard", "-z"], { cwd: actual }),
      git.run(["ls-files", "--others", "--ignored", "--exclude-standard", "-z"], { cwd: actual }),
    ]);
    if (untracked.stdout || ignored.stdout) return false;
    const pending = [actual];
    let visited = 0;
    while (pending.length) {
      const parent = pending.pop();
      for (const name of await readdir(parent)) {
        if (++visited > 100_000) return false;
        const entry = path.join(parent, name);
        const info = await lstat(entry);
        if (info.isSymbolicLink()) return false;
        if (info.isDirectory()) pending.push(entry);
      }
    }
    await rm(actual, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    return true;
  } catch { return false; }
}

async function localBranchHead(mount, branch) {
  try {
    const result = await mount.git.run(["rev-parse", "--verify", "--quiet", `refs/heads/work/${branch}`], { cwd: mount.mirrorDir });
    return result.stdout.trim();
  } catch (error) {
    if (error?.exitCode === 1) return null;
    throw error;
  }
}

async function pathExists(target) {
  try { await lstat(target); return true; }
  catch (error) { if (error?.code === "ENOENT") return false; throw error; }
}

function confirmedNewRef(stdout, source, destination) {
  const records = stdout.split(/\r?\n/u).map((line) => line.split("\t"))
    .filter((fields) => fields.length === 3 && fields[1] === `${source}:${destination}`);
  return records.length === 1 && records[0][0] === "*";
}

// Remote deletion must not hide a checkout that still contains another
// actor's work. Even a clean checkout is retained; it is never recursively
// removed as a side effect of deleting the remote branch.
async function inspectRetainedCheckout({ mount, branch, spec, expectedHead }) {
  try {
    const dir = path.join(mount.cwd, "worktrees", branch);
    const localHead = await localBranchHead(mount, branch);
    if (localHead && localHead !== expectedHead) {
      const ancestor = await mount.git.run(["merge-base", "--is-ancestor", localHead, expectedHead], { cwd: mount.mirrorDir })
        .then(() => true, () => false);
      if (!ancestor) return { ok: false, code: "SPEC_WORKTREE_AHEAD" };
    }
    const checkedOut = (await mount.git.run(["for-each-ref", "--format=%(worktreepath)", `refs/heads/work/${branch}`], { cwd: mount.mirrorDir })).stdout.replace(/\r?\n$/u, "");
    if (!await pathExists(dir)) return checkedOut ? { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" } : { ok: true, retained: Boolean(localHead) };
    const parent = path.dirname(dir);
    const parentStat = await lstat(parent);
    const dirStat = await lstat(dir);
    if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || !dirStat.isDirectory() || dirStat.isSymbolicLink()) return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
    const parentReal = await realpath(parent);
    const dirReal = await realpath(dir);
    if (path.relative(await realpath(mount.cwd), parentReal) !== "worktrees") return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
    if (path.relative(parentReal, dirReal) !== branch) return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
    if (!checkedOut || await realpath(checkedOut) !== dirReal) return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
    const dotGit = await lstat(path.join(dir, ".git"));
    if (!dotGit.isFile() || dotGit.isSymbolicLink()) return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
    const options = { cwd: dir };
    const current = (await mount.git.run(["symbolic-ref", "--quiet", "HEAD"], options)).stdout.trim();
    const common = (await mount.git.run(["rev-parse", "--git-common-dir"], options)).stdout.trim();
    if (current !== `refs/heads/work/${branch}` || await realpath(path.resolve(dir, common)) !== await realpath(mount.mirrorDir)) return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
    if (!localHead || await mount.git.revParse("HEAD", options) !== localHead) return { ok: false, code: "SPEC_WORKTREE_AHEAD" };
    const ignored = await mount.git.run(["ls-files", "--others", "--ignored", "--exclude-standard", "-z"], options);
    if (ignored.stdout || !await protectedWorktreeDigest({ git: mount.git, cwd: dir, spec })) return { ok: false, code: "SPEC_WORKTREE_DIRTY" };
    return { ok: true, retained: true };
  } catch {
    return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
  }
}

async function hasRetainedCheckout(mount, branch) {
  return await pathExists(path.join(mount.cwd, "worktrees", branch)) || Boolean(await localBranchHead(mount, branch));
}

async function retirementClaimPath(mount, branch, create = false) {
  const root = path.join(mount.cwd, "retirement-pending");
  if (create) await mkdir(root, { recursive: true });
  if (!await pathExists(root)) return null;
  const stat = await lstat(root);
  const real = await realpath(root);
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(await realpath(mount.cwd), real) !== "retirement-pending") {
    throw new Error("retirement claim directory cannot be verified");
  }
  return path.join(real, `${sha256(branch)}.json`);
}

async function releaseRetirementClaim(claim) {
  if (!claim) return true;
  try {
    const before = await lstat(claim.path);
    if (!before.isFile() || before.isSymbolicLink() || await readFile(claim.path, "utf8") !== claim.content) return false;
    const after = await lstat(claim.path);
    if (after.isSymbolicLink() || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) return false;
    await unlink(claim.path);
    return true;
  } catch { return false; }
}

async function pendingRetirementDetails({ mount, branch, project, spec }) {
  let claimPath;
  try { claimPath = await retirementClaimPath(mount, branch); }
  catch { return { pending: true }; }
  if (!claimPath) return { pending: false };
  let stat;
  try { stat = await lstat(claimPath); }
  catch (error) { return { pending: error?.code !== "ENOENT" }; }
  const result = { pending: true };
  try {
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8192) return result;
    const data = JSON.parse(await readFile(claimPath, "utf8"));
    const after = await lstat(claimPath);
    if (!after.isFile() || after.isSymbolicLink() || stat.ino !== after.ino || stat.size !== after.size || stat.mtimeMs !== after.mtimeMs ||
        data.branch !== branch || data.project !== project || data.spec !== spec ||
        !/^retained\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(data.retainedName ?? "") ||
        !/^[a-f0-9]{40,64}$/u.test(data.head ?? "")) return result;
    result.retirementClaim = claimPath;
    if (typeof data.destination !== "string") return result;
    const rootPath = path.join(mount.cwd, "retired-worktrees");
    const rootStat = await lstat(rootPath);
    const root = await realpath(rootPath);
    const name = data.retainedName.slice("retained/".length);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink() ||
        path.relative(await realpath(mount.cwd), root) !== "retired-worktrees" ||
        path.resolve(data.destination) !== path.join(root, name)) return result;
    const destinationStat = await lstat(data.destination);
    const actual = await realpath(data.destination);
    if (!destinationStat.isDirectory() || destinationStat.isSymbolicLink() || path.relative(root, actual) !== name) return result;
    const listed = (await mount.git.run(["worktree", "list", "--porcelain", "-z"], { cwd: mount.mirrorDir })).stdout;
    const registrations = listed.split("\0\0").filter(Boolean).map((entry) => entry.split("\0"));
    const matching = registrations.filter((entry) => entry.includes(`branch refs/heads/${data.retainedName}`));
    const registered = matching[0]?.find((field) => field.startsWith("worktree "))?.slice("worktree ".length);
    if (matching.length !== 1 || !matching[0].includes(`HEAD ${data.head}`) || !registered || await realpath(registered) !== actual ||
        await mount.git.revParse(`refs/heads/${data.retainedName}`, { cwd: mount.mirrorDir }) !== data.head) return result;
    result.retainedCheckout = { branch: data.retainedName, worktree: actual };
  } catch { /* Keep the claim and omit paths that could not be verified. */ }
  return result;
}

async function cancellationCheckoutDetails({ git, cwd, baseCommit, targetCommit = null }) {
  const head = await git.revParse("HEAD", { cwd }).catch(() => null);
  if (head && head === baseCommit) return { checkoutRestored: true };
  return { checkoutRestored: false, worktree: cwd, checkoutHead: head, expectedBase: baseCommit,
    next: targetCommit && head === targetCommit
      ? "Preserve or move your uncommitted files, then repeat this exact cancelTransfer request to restore the checkout."
      : "The checkout has not been restored to the original base. Preserve its files and reconcile this checkout manually before relying on it." };
}

function incompleteRetirementFailure(requestId, spec, details, extra = {}) {
  const { retirementClaim, retainedCheckout } = details;
  return failure(requestId, "SPEC_WORKTREE_STATE_UNKNOWN", "The checkout move is incomplete; its state requires manual reconciliation", {
    retryable: false, specSlug: spec, ...extra, ...(retirementClaim ? { retirementClaim } : {}), ...(retainedCheckout ? { retainedCheckout } : {}),
    next: "Manually inspect the retirement claim, retained branch and Git worktree registrations while preserving their files and the recovery ref. Reconcile the managed checkout with expectedBase and verify its files and refs before clearing the claim; do not retry automatically.",
  });
}

// Reuse of a deleted slug gets a fresh checkout. Move the old, verified
// checkout and rename its ref instead of deleting either, so a failed move or
// concurrent change never discards its contents or commits.
async function retireRetainedCheckout({ mount, branch, project, spec, expectedHead = null }) {
  const existingClaim = await retirementClaimPath(mount, branch);
  if (existingClaim && await pathExists(existingClaim)) return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
  if (!await hasRetainedCheckout(mount, branch)) return { ok: true, retained: null };
  const head = await localBranchHead(mount, branch);
  if (!head) return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
  if (expectedHead && head !== expectedHead) return { ok: false, code: "SPEC_WORKTREE_AHEAD" };
  const binding = await readSpecBinding({ git: mount.git, cwd: mount.mirrorDir, branch: head });
  const valid = validateSpecBinding(binding, { branch: specBranchName(spec), repoUrl: mount.repoUrl });
  if (!valid.ok || binding.project !== project || binding.spec !== spec) return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
  const inspected = head && await inspectRetainedCheckout({ mount, branch, spec, expectedHead: head });
  if (!inspected?.ok) return { ok: false, code: inspected?.code ?? "SPEC_WORKTREE_STATE_UNKNOWN" };
  const dir = path.join(mount.cwd, "worktrees", branch);
  const hasWorktree = await pathExists(dir);
  const retainedName = `retained/${randomUUID()}`;
  let destination = null;
  if (hasWorktree) {
    const root = path.join(mount.cwd, "retired-worktrees");
    await mkdir(root, { recursive: true });
    const rootStat = await lstat(root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
    const mountReal = await realpath(mount.cwd);
    const rootReal = await realpath(root);
    if (path.relative(mountReal, rootReal) !== "retired-worktrees") return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
    destination = path.join(rootReal, retainedName.slice("retained/".length));
    if (await pathExists(destination)) return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
  }
  const claimPath = await retirementClaimPath(mount, branch, true);
  const claimContent = `${JSON.stringify({ branch, project, spec, head, retainedName, destination, token: randomUUID() })}\n`;
  await writeFile(claimPath, claimContent, { flag: "wx" });
  const claim = { path: claimPath, content: claimContent };
  await mount.git.run(["branch", "-m", `work/${branch}`, retainedName], { cwd: mount.mirrorDir });
  if (await mount.git.revParse(`refs/heads/${retainedName}`, { cwd: mount.mirrorDir }) !== head) return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
  if (destination) await mount.git.run(["worktree", "move", dir, destination], { cwd: mount.mirrorDir });
  // Git treats an existing destination as a parent directory and can report
  // success after moving the checkout *inside* it.  It may have appeared
  // since our existence check.  Keep the claim until both Git's registered
  // path and the actual directory match the exact destination we selected.
  const listed = (await mount.git.run(["worktree", "list", "--porcelain", "-z"], { cwd: mount.mirrorDir })).stdout;
  const registrations = listed.split("\0\0").filter(Boolean).map((entry) => entry.split("\0"));
  const matching = registrations.filter((entry) => entry.includes(`branch refs/heads/${retainedName}`));
  if (destination) {
    const stat = await lstat(destination);
    const actual = await realpath(destination);
    const rootPath = path.join(mount.cwd, "retired-worktrees");
    const rootStat = await lstat(rootPath);
    const root = await realpath(rootPath);
    const registered = matching[0]?.find((field) => field.startsWith("worktree "))?.slice("worktree ".length);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || path.relative(await realpath(mount.cwd), root) !== "retired-worktrees" ||
        !stat.isDirectory() || stat.isSymbolicLink() || path.relative(root, actual) !== path.basename(destination) ||
        matching.length !== 1 || !matching[0].includes(`HEAD ${head}`) || !registered || await realpath(registered) !== actual) {
      return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
    }
  } else if (matching.length) return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
  if (await mount.git.revParse(`refs/heads/${retainedName}`, { cwd: mount.mirrorDir }) !== head ||
      await localBranchHead(mount, branch) || await pathExists(dir)) return { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" };
  return { ok: true, retained: { branch: retainedName, ...(destination ? { worktree: destination } : {}) }, claim };
}

// Restore a branch without resetting an existing directory. The old checkout
// is kept intact, and the replacement is populated at a new path before Git
// moves it into the now-vacant slot. An interrupted operation keeps its claim.
async function restoreCheckoutWithoutReset({ mount, branch, project, spec, target, expectedHead, expectedDigest }) {
  try {
    const dir = path.join(mount.cwd, "worktrees", branch);
    if (!expectedDigest || await protectedWorktreeDigest({ git: mount.git, cwd: dir, spec }) !== expectedDigest ||
        !await noResetObstacles({ git: mount.git, cwd: dir, target })) return { ok: false };
    const retired = await retireRetainedCheckout({ mount, branch, project, spec, expectedHead });
    if (!retired.ok || !retired.retained?.worktree) return { ok: false };
    const mountReal = await realpath(mount.cwd);
    const activeRoot = path.join(mount.cwd, "worktrees");
    const activeStat = await lstat(activeRoot);
    const activeReal = await realpath(activeRoot);
    const stagingRoot = path.join(mount.cwd, "retired-worktrees");
    const stagingStat = await lstat(stagingRoot);
    const stagingReal = await realpath(stagingRoot);
    if (!activeStat.isDirectory() || activeStat.isSymbolicLink() || path.relative(mountReal, activeReal) !== "worktrees" ||
        !stagingStat.isDirectory() || stagingStat.isSymbolicLink() || path.relative(mountReal, stagingReal) !== "retired-worktrees") return { ok: false };
    const destination = path.join(activeReal, branch);
    const staging = path.join(stagingReal, `fresh-${randomUUID()}`);
    if (await pathExists(destination) || await pathExists(staging)) return { ok: false };
    await mount.git.run(["worktree", "add", "-b", `work/${branch}`, staging, target], { cwd: mount.mirrorDir });
    if (path.relative(stagingReal, await realpath(staging)) !== path.basename(staging) ||
        await mount.git.revParse("HEAD", { cwd: staging }) !== target || await pathExists(destination)) return { ok: false };
    await mount.git.run(["worktree", "move", staging, destination], { cwd: mount.mirrorDir });
    if (path.relative(activeReal, await realpath(destination)) !== branch || await mount.git.revParse("HEAD", { cwd: destination }) !== target) return { ok: false };
    const retirementCleared = await releaseRetirementClaim(retired.claim);
    return { ok: true, retained: retired.retained, retirementCleared };
  } catch { return { ok: false }; }
}

// Merge works in an isolated repository with its own config, hooks, index and
// refs. Only Git objects are shared with the mirror. Pin both input refs in
// scratch so a fetch cannot silently change the parents under review.
async function isolatedMergeWorktree({ mount, project, spec, branch, ref, head, baseHead = head, topicRef, topicHead }) {
  const worktree = await createIsolatedGitWorktree({ mount, project, spec, topic: null, branch, ref, head, purpose: "merge" });
  if (!/^[a-f0-9]{40,64}$/u.test(baseHead ?? "") || !/^[a-f0-9]{40,64}$/u.test(topicHead ?? "") ||
      typeof topicRef !== "string") throw new Error("Invalid merge parent identity");
  await worktree.git.run(["check-ref-format", topicRef], { cwd: worktree.cwd });
  await worktree.git.run(["update-ref", ref, baseHead, head], { cwd: worktree.cwd });
  await worktree.git.run(["update-ref", topicRef, topicHead, "0".repeat(topicHead.length)], { cwd: worktree.cwd });
  return worktree;
}

// A scratch repo has separate refs. Store operation-owned protection refs in
// the shared mirror, using the scratch repo's empty hooks path and exact CAS.
function mirrorRefControl(worktree) {
  if (!worktree.isolated) return { git: worktree.git, cwd: worktree.cwd };
  const git = Object.create(worktree.git);
  git.run = (args, options) => worktree.git.run(["-c", `core.hooksPath=${path.join(worktree.scratchRoot, "empty-hooks")}`, ...args], options);
  return { git, cwd: worktree.mirrorDir };
}

async function protectTransferObject({ worktree, requestHash, kind, object }) {
  if (!/^[a-f0-9]{64}$/u.test(requestHash) || !["tree", "commit"].includes(kind) || !/^[a-f0-9]{40,64}$/u.test(object)) throw new Error("Invalid transfer protection identity");
  const ref = `refs/omp-spec-kit/prepared-transfer/${requestHash}/${kind}`;
  const control = mirrorRefControl(worktree);
  const existing = await control.git.revParse(ref, { cwd: control.cwd }).catch(() => null);
  if (existing && existing !== object) throw new Error("Transfer protection belongs to a different object");
  if (!existing) await control.git.run(["update-ref", ref, object, "0".repeat(object.length)], { cwd: control.cwd });
  return ref;
}

function preparedPublicationRef({ project, spec, topic, requestId, baseCommit, topicHead }) {
  return `refs/omp-spec-kit/prepared-publication/${sha256(canonicalJson({ project, spec, topic, requestId, baseCommit, topicHead }))}`;
}

async function protectPublicationCommit({ worktree, ref, commit }) {
  const control = mirrorRefControl(worktree);
  const existing = await control.git.revParse(ref, { cwd: control.cwd }).catch(() => null);
  if (existing && existing !== commit) throw new Error("A different publication merge is already protected for this request");
  if (!existing) await control.git.run(["update-ref", ref, commit, "0".repeat(commit.length)], { cwd: control.cwd });
}

// A normal draft merge must preserve the canonical authority block, not copy
// an untrusted or differently scoped block from the work branch. Only the
// explicitly authorized transfer path may replace it.
function restoreCanonicalReviewBlock(text, canonicalText) {
  const incoming = semanticReviewRegion(text);
  const canonical = semanticReviewRegion(canonicalText);
  if ((incoming.start !== null && !incoming.map) || (canonical.start !== null && !canonical.map)) {
    throw new Error("semantic review section is malformed; an owner must repair it before merging");
  }
  const replacement = canonical.start === null ? "" : canonicalText.slice(canonical.start, canonical.end ?? canonicalText.length);
  if (incoming.start === null) return replacement ? `${text.trimEnd()}\n\n${replacement}` : text;
  return text.slice(0, incoming.start) + replacement + text.slice(incoming.end ?? text.length);
}

// Compare the owner-approved map with values recomputed from the final merged
// graph, including all scenario/outline hashes, not just an unchanged JSON
// section. Missing or malformed data fail closed.
function currentCoverageMap(map, graph, spec) {
  try {
    if (!map || typeof map !== "object" || !map.outcomes || typeof map.outcomes !== "object") return false;
    const outcomes = Object.fromEntries(Object.entries(map.outcomes).map(([id, value]) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid outcome");
      const { approvedSourceSha256, approvedExamples, ...input } = value;
      return [id, input];
    }));
    const computed = approvedCoverageMap({ schema: map.schema, outcomes, scopes: map.scopes }, graph, spec);
    return !computed.problem && canonicalJson(computed.map) === canonicalJson(map);
  } catch { return false; }
}

/**
 * `spec_branch` (P3): canonical specs are orphan `spec-<slug>` branches;
 * `spec-<slug>--<topic>` holds unmerged work and is merged directly by the
 * service under the project write lock. Deleting a canonical branch is never
 * allowed — archive is a separate, audited operation.
 */
export function createSpecBranchManager({ mounts, claims = null, identity, logger = () => {}, audit = () => {}, publish = null, projection = null, store = null, dependents = null }) {
  const transferSlotKey = sha256("omp-spec-kit/active-branch-transfer@1");

  async function activeTransfer(scope) {
    if (typeof store?.getScopedAuthority !== "function") return { status: "missing" };
    try { return await store.getScopedAuthority("branch-transfer", scope, transferSlotKey); }
    catch { return { status: "unavailable" }; }
  }

  async function claimTransfer(scope, requestHash) {
    const current = await activeTransfer(scope);
    if (!current || !["present", "missing"].includes(current.status)) return false;
    if (current.status === "present" && current.value?.state === "active") return current.value.requestHash === requestHash;
    if (current.status === "present" && current.value?.state !== "released") return false;
    const value = { schema: "omp-spec-kit/active-branch-transfer@1", state: "active", requestHash };
    const result = await store.compareAndSetScopedAuthority("branch-transfer", scope, transferSlotKey, current.digest ?? null, value);
    return result.ok;
  }

  async function releaseTransfer(scope, requestHash) {
    const current = await activeTransfer(scope);
    if (current.status === "missing") return true; // Transfers from older versions had no slot.
    if (current.status !== "present" || current.value?.schema !== "omp-spec-kit/active-branch-transfer@1") return false;
    if (current.value.state === "released") return true;
    if (current.value.state !== "active") return false;
    if (current.value.requestHash !== requestHash) return true; // Another request acquired a released slot.
    const result = await store.compareAndSetScopedAuthority("branch-transfer", scope, transferSlotKey, current.digest,
      { ...current.value, state: "released" });
    return result.ok;
  }

  async function branchExists(mount, branch) {
    return (await mount.git.revParse(`refs/remotes/origin/${branch}`, { cwd: mount.mirrorDir }).catch(() => null)) !== null;
  }

  /**
   * A branch is only addressable through the project named in its own
   * `.spec-kit.json`. One repository may host several projects, so the
   * `<owner>/<project>` request scope alone is not enough: a writer of project
   * A must not delete project B's branch in the same mirror.
   */
  async function ownedBinding({ mount, project, spec, ref }) {
    try {
      const raw = await readSpecBinding({ git: mount.git, cwd: mount.mirrorDir, branch: ref });
      const valid = validateSpecBinding(raw, { branch: specBranchName(spec), repoUrl: mount.repoUrl });
      if (!valid.ok || raw.project !== project || raw.spec !== spec) {
        return { error: `branch ${ref} does not belong to ${project}/${spec}: ${valid.errors.join("; ") || "metadata disagrees"}` };
      }
      return { binding: raw };
    } catch (error) {
      return { error: String(error?.message ?? error).split("\n")[0] };
    }
  }

  async function createCanonical({ project, spec, requestId, login, skeleton = true, role = null, demo = false, specFiles = null, createProof = null }) {
    const mount = await mounts.ensureRepo(project);
    const branch = specBranchName(spec);
    // A branch with this name means the slug is taken repository-wide, even
    // when its metadata belongs to another project or is invalid. Never try
    // to overwrite it with a non-fast-forward push.
    if (await branchExists(mount, branch)) {
      return failure(requestId, "SPEC_EXISTS", `spec ${spec} already exists in ${project}`);
    }
    const { branches } = await mounts.listBranches(project);
    if (branches.some((entry) => entry.spec === spec)) {
      return failure(requestId, "SPEC_EXISTS", `spec ${spec} already exists in ${project}`);
    }
    let retained;
    try { retained = await retireRetainedCheckout({ mount, branch, project, spec }); }
    catch { retained = { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" }; }
    if (!retained.ok) return failure(requestId, retained.code, `A previous checkout for ${branch} could not be preserved safely; resolve it before creating the branch`, { specSlug: spec });
    const temporary = await tempRepo();
    const { dir } = temporary;
    try {
      await mount.git.run(["init", "-q"], { cwd: dir });
      const metadata = {
        schema: "omp-spec-kit/spec-binding@1",
        project,
        spec,
        repo: mount.repoUrl,
        branch,
        createdAt: new Date().toISOString(),
        owner: project.split("/")[0],
        ...(demo === true ? { demo: true } : {}),
      };
      await writeFile(path.join(dir, SPEC_BINDING_FILE), `${JSON.stringify(metadata, null, 2)}\n`);
      if (skeleton) {
        const specDir = path.join(dir, ".specs", spec);
        await mkdir(specDir, { recursive: true });
        await writeFile(path.join(specDir, "README.md"), `# ${spec}\n\nStatus: DRAFT\n`);
      }
      // A validated createSpec scaffold is published as the branch's initial
      // commit, so a refused apply never leaves an empty branch behind.
      if (specFiles !== null) {
        const specDir = path.join(dir, ".specs", spec);
        await mkdir(specDir, { recursive: true });
        for (const file of specFiles) {
          if (!canonicalDocumentKind(file.document, spec) || !Buffer.isBuffer(file.bytes)) {
            throw new Error("invalid validated scaffold file");
          }
          await writeFile(path.join(specDir, file.document), file.bytes);
        }
      }
      await mount.git.run(["-C", dir, "add", "-A"], { cwd: mount.cwd });
      const message = createProof ? commitMessage({ subject: `chore: create ${branch}`, trailers: {
        "Spec-Create-Request": createProof.requestHash, "Spec-Create-Content": createProof.contentHash,
        "Spec-Create-Proposal": createProof.proposalHash, "Spec-Create-Signature": createProof.signature,
      } }) : `chore: create ${branch}`;
      await mount.git.run([
        "-C", dir,
        "-c", `user.name=${identity.name}`,
        "-c", `user.email=${identity.email}`,
        "commit", "-qm", message,
      ], { cwd: mount.cwd });
      let pushed;
      try {
        pushed = await mount.git.run(["-C", dir, "push", "--porcelain", `--force-with-lease=refs/heads/${branch}:`, mount.repoUrl, `HEAD:refs/heads/${branch}`], { cwd: mount.cwd });
      } catch {
        return failure(requestId, "BRANCH_CREATE_UNKNOWN", `Cannot confirm creation of ${branch}; inspect the remote before retrying`, { retryable: false, specSlug: spec });
      }
      if (!confirmedNewRef(pushed.stdout, "HEAD", `refs/heads/${branch}`)) {
        return failure(requestId, "BRANCH_CREATE_UNKNOWN", `Creation of ${branch} was not confirmed as a new ref; inspect the remote before retrying`, { retryable: false, specSlug: spec });
      }
      const commit = await mount.git.run(["-C", dir, "rev-parse", "HEAD"], { cwd: mount.cwd }).then((result) => result.stdout.trim());
      const retirementCleared = await releaseRetirementClaim(retained.claim);
      // The push already committed the operation. A subsequent cache refresh
      // failure cannot turn the landed commit into an unknown JSON-RPC error.
      try { await mounts.ensureRepo(project); await mounts.refreshProject(project); }
      catch { logger(`created ${branch}; project refresh will retry`); }
      audit({ login, role, project, op: "spec-branch-create", spec, result: `ok:${branch}` });
      projection?.syncNow();
      logger(`created ${branch} for ${project}`);
      return serviceSuccess("specBranch", requestId, { action: "create", kind: "spec", branch, spec, topic: null, commit,
        ...(retained.retained ? { retainedCheckout: retained.retained } : {}), ...(!retirementCleared ? { retirementCleanupRequired: true } : {}) });
    } catch (error) {
      console.error("spec_branch canonical create failed:", error?.stack ?? error);
      throw error;
    } finally {
      if (!await cleanup(temporary, mount.git)) logger(`preserved temporary spec creation checkout ${dir}`);
    }
  }

  async function createWork({ project, spec, topic, requestId, login, role = null }) {
    const mount = await mounts.ensureRepo(project);
    const canonical = specBranchName(spec);
    const canonicalRef = `refs/remotes/origin/${canonical}`;
    if (!(await branchExists(mount, canonical))) {
      return failure(requestId, "SPEC_NOT_FOUND", `spec ${spec} has no ${canonical} branch`);
    }
    const owned = await ownedBinding({ mount, project, spec, ref: canonicalRef });
    if (owned.error) return failure(requestId, "SPEC_BINDING_INVALID", owned.error);
    if (owned.binding.archive !== undefined) {
      return failure(requestId, "SPEC_ARCHIVED", `spec ${spec} is archived; its branch is read-only`, { specSlug: spec });
    }
    const prefix = `.specs/${spec}/`;
    const listed = await mount.git.run(["ls-tree", "-r", "-z", "--name-only", canonicalRef, "--", prefix], { cwd: mount.mirrorDir });
    const names = new Set(listed.stdout.split("\u0000").filter(Boolean).map((filename) => filename.slice(prefix.length)));
    const legacy = [...names].filter((name) => isLegacySpecificationDocument(name, spec));
    const missing = GHERKIN_DOCUMENT_KINDS.map((kind) => canonicalDocumentFilename(kind, spec)).filter((name) => !names.has(name));
    const readmeEntry = names.size === 1 && names.has("README.md")
      ? await mount.git.run(["ls-tree", canonicalRef, "--", `${prefix}README.md`], { cwd: mount.mirrorDir }) : null;
    const scaffold = /^100(?:644|755) blob [0-9a-f]+\t/u.test(readmeEntry?.stdout ?? "") &&
      await mount.git.show(canonicalRef, `${prefix}README.md`, { cwd: mount.mirrorDir }) === `# ${spec}\n\nStatus: DRAFT\n`;
    if (legacy.length || (missing.length && !scaffold)) {
      return failure(requestId, "VALIDATION_FAILED", "Migrate the canonical specification before creating a work branch", {
        causeCode: legacy.length ? "LEGACY_SPEC_LAYOUT" : "INCOMPLETE_GHERKIN_PAIR", specSlug: spec,
        fix: [{ tool: "spec_documents", arguments: { action: "list", project, spec, includeSnapshot: true } }],
      });
    }
    const branch = specWorkBranchName(spec, topic);
    if (await branchExists(mount, branch)) {
      return failure(requestId, "BRANCH_EXISTS", `branch ${branch} already exists`);
    }
    let retained;
    try { retained = await retireRetainedCheckout({ mount, branch, project, spec }); }
    catch { retained = { ok: false, code: "SPEC_WORKTREE_STATE_UNKNOWN" }; }
    if (!retained.ok) return failure(requestId, retained.code, `A previous checkout for ${branch} could not be preserved safely; resolve it before creating the branch`, { specSlug: spec });
    let pushed;
    try {
      pushed = await mount.git.run(
        ["--git-dir", mount.mirrorDir, "push", "--porcelain", `--force-with-lease=refs/heads/${branch}:`, mount.repoUrl, `${canonicalRef}:refs/heads/${branch}`],
        { cwd: mount.cwd },
      );
    } catch {
      return failure(requestId, "BRANCH_CREATE_UNKNOWN", `Cannot confirm creation of ${branch}; inspect the remote before retrying`, { retryable: false, specSlug: spec });
    }
    if (!confirmedNewRef(pushed.stdout, canonicalRef, `refs/heads/${branch}`)) {
      return failure(requestId, "BRANCH_CREATE_UNKNOWN", `Creation of ${branch} was not confirmed as a new ref; inspect the remote before retrying`, { retryable: false, specSlug: spec });
    }
    const retirementCleared = await releaseRetirementClaim(retained.claim);
    await mounts.ensureRepo(project);
    audit({ login, role, project, op: "spec-branch-create", spec, result: `ok:${branch}` });
    logger(`created work branch ${branch}`);
    return serviceSuccess("specBranch", requestId, { action: "create", kind: "work", branch, spec, topic, commit: null,
      ...(retained.retained ? { retainedCheckout: retained.retained } : {}), ...(!retirementCleared ? { retirementCleanupRequired: true } : {}) });
  }

  /** Resume only the exact operation-owned merge commit recorded before crash. */
  async function verifyTransferredSnapshot({ project, spec, topic, reviewer, transferReviews, transferCoverage, withdrawals,
    requestHash, lease, worktree, topicHead, canonicalHead, mergedHead }) {
    let source = null, prior = null, confirmedSemantic = null, bdd = null;
    if (transferReviews) {
      const scope = { store, project, spec, topic: null, worktree, requestHash, reviewer, lease };
      const current = await readSemanticReviewAuthority({ store, project, spec, topic: null, worktree: { ...worktree, head: mergedHead } });
      if (current.status === "trusted" && current.receipt?.requestHash === requestHash && current.receipt?.reviewer === reviewer) {
        confirmedSemantic = current.map;
      } else {
        const [sourceState, targetState] = await Promise.all([
          readReservedSemanticState({ ...scope, participant: "source" }), readReservedSemanticState({ ...scope, participant: "target" }),
        ]);
        if (!sourceState.ok || !targetState.ok || sourceState.head !== topicHead || targetState.head !== canonicalHead) {
          return { ok: false, message: "The reserved semantic review no longer matches the source or target" };
        }
        source = sourceState.map; prior = targetState.map;
        if (!source) return { ok: false, message: "The source topic review is no longer trusted" };
      }
    } else {
      prior = await trustedSemanticReview({ store, project, spec, topic: null, worktree: { ...worktree, head: canonicalHead } });
    }
    if (transferCoverage) {
      const state = await readReservedBddSource({ store, project, repository: repositoryBindingId(worktree.repoUrl), spec, topic: null,
        requestHash, reviewer, worktree, lease });
      if (!state.ok || state.entry.sourceCommit !== topicHead || state.entry.baseCommit !== canonicalHead || state.entry.targetCommit !== mergedHead) {
        return { ok: false, message: "The reserved BDD review no longer matches the source or target" };
      }
      bdd = state.map;
    }
    let materialized;
    try {
      materialized = await materializeBranchRoot({ mounts, project, spec, worktree: { ...worktree, head: mergedHead } });
      const repository = await readRepositorySpecs({ root: materialized.root });
      if (repository.error) return { ok: false, message: "The merged specification cannot be read" };
      const { graph } = buildKernelGraph(repository);
      const text = await worktree.git.show(mergedHead, `.specs/${spec}/README.md`, { cwd: worktree.cwd });
      let effective = prior;
      if (confirmedSemantic) {
        effective = confirmedSemantic;
      } else if (transferReviews) {
        const transfer = transferSemanticReviews({ graph, files: repository.files, spec, approved: source, canonicalApproved: prior,
          fromScope: { project, spec, topic }, toScope: { project, spec, topic: null }, reviewer, withdrawals });
        const actual = semanticReviewRegion(text);
        if (!transfer.ok || canonicalJson(transfer.map) !== canonicalJson(actual.map)) {
          return { ok: false, message: transfer.message ?? "Merged review no longer matches the selected source" };
        }
        effective = transfer.map;
      }
      if (transferCoverage) {
        const criteria = repository.files.find((file) => file.path === `.specs/${spec}/ACCEPTANCE_CRITERIA.md`);
        const actual = coverageRegion(Buffer.from(criteria?.bytes ?? "").toString("utf8")).map;
        if (canonicalJson(actual) !== canonicalJson(bdd) || !currentCoverageMap(bdd, graph, spec)) {
          return { ok: false, message: "The reserved BDD map no longer matches the merged graph" };
        }
      }
      const metadata = parseSpecMetadata(text);
      const metadataIssue = specMetadataIssue(metadata);
      if (metadataIssue) return { ok: false, message: metadataIssue.message };
      if (metadata.status.value === "ACTIVE" && missingSemanticReviews({ graph, files: repository.files, spec,
        approved: effective, scope: { project, spec, topic: null } }).length) {
        return { ok: false, message: "The merged ACTIVE specification has missing or stale reviews" };
      }
      return { ok: true };
    } catch {
      return { ok: false, message: "The merged review could not be verified" };
    } finally {
      await materialized?.cleanup().catch(() => {});
    }
  }

  async function readPreparedTransfer({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage, withdrawals,
    worktree, baseCommit, topicHead, stagedTree }) {
    const scope = authorityScope({ project, spec, topic: null, worktree });
    const requestHash = semanticTransferRequestHash({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage, withdrawals });
    const saved = await store.getScopedAuthority("branch-transfer", scope, requestHash);
    if (saved.status !== "present") return { ok: false, code: "BRANCH_TRANSFER_INTENT_MISSING" };
    const value = saved.value;
    if (value?.schema !== "omp-spec-kit/branch-transfer@1" || value.state !== "prepared" || canonicalJson(value.scope) !== canonicalJson(scope) ||
        value.requestHash !== requestHash || value.reviewer !== reviewer || value.sourceTopic !== topic ||
        value.baseCommit !== baseCommit || value.sourceCommit !== topicHead || value.stagedTree !== stagedTree ||
        value.transferReviews !== transferReviews || value.transferCoverage !== transferCoverage ||
        canonicalJson(value.withdrawals) !== canonicalJson(withdrawals) || typeof value.message !== "string") {
      return { ok: false, code: "BRANCH_TRANSFER_INTENT_CONFLICT" };
    }
    const opts = { cwd: worktree.cwd };
    const refs = await worktree.git.lsRemote(`refs/heads/${specBranchName(spec)}`, opts);
    const source = await worktree.git.lsRemote(`refs/heads/${specWorkBranchName(spec, topic)}`, opts);
    if (refs.get(`refs/heads/${specBranchName(spec)}`) !== baseCommit ||
        source.get(`refs/heads/${specWorkBranchName(spec, topic)}`) !== topicHead) return { ok: false, code: "BRANCH_TRANSFER_SOURCE_CHANGED" };
    if (transferCoverage) {
      const [from, to] = await Promise.all([
        readBddCoverageAuthority({ store, project, spec, topic, worktree: { ...worktree, head: topicHead } }),
        readBddCoverageAuthority({ store, project, spec, topic: null, worktree: { ...worktree, head: baseCommit } }),
      ]);
      if (from.status !== "trusted" || from.authorityDigest !== value.bddSourceDigest ||
          !["trusted", "legacy", "missing"].includes(to.status) || (to.authorityDigest ?? null) !== value.bddExpectedDigest) {
        return { ok: false, code: "BDD_TRANSFER_SOURCE_UNTRUSTED" };
      }
    }
    if (transferReviews) {
      const [from, to] = await Promise.all([
        readSemanticReviewAuthority({ store, project, spec, topic, worktree: { ...worktree, head: topicHead } }),
        readSemanticReviewAuthority({ store, project, spec, topic: null, worktree: { ...worktree, head: baseCommit } }),
      ]);
      if (from.status !== "trusted" || from.digest !== value.semanticSourceGuard?.expectedDigest ||
          !["trusted", "missing", "invalid"].includes(to.status) || (to.digest ?? null) !== value.semanticExpectedDigest) {
        return { ok: false, code: "SEMANTIC_REVIEW_SOURCE_UNTRUSTED" };
      }
    }
    return { ok: true, value, scope, requestHash };
  }

  // Finish barriers interrupted before push. The caller has already found an
  // exact service-owned runner entry; a Git trailer is never the authority.
  async function resumeTransferReservations({ project, spec, topic, reviewer, transferReviews, transferCoverage,
    requestHash, lease, worktree, topicHead, baseCommit, targetCommit }) {
    const scope = authorityScope({ project, spec, topic: null, worktree });
    const targetTree = await worktree.git.objectId(targetCommit, `.specs/${spec}`, { cwd: worktree.cwd });
    if (transferCoverage) {
      const saved = await store.getScopedAuthority("bdd-transfer", scope, requestHash);
      if (saved.status === "unavailable") return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" };
      let input;
      if (saved.status === "present") {
        input = saved.value;
        if (input.project !== project || input.repository !== scope.repository || input.spec !== spec || input.topic !== null ||
            input.requestHash !== requestHash || input.reviewer !== reviewer || input.sourceTopic !== topic || input.sourceCommit !== topicHead ||
            input.baseCommit !== baseCommit || input.targetCommit !== targetCommit || input.targetTree !== targetTree) return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
      } else {
        const [source, canonical] = await Promise.all([
          readBddCoverageAuthority({ store, project, spec, topic, worktree: { ...worktree, head: topicHead } }),
          readBddCoverageAuthority({ store, project, spec, topic: null, worktree: { ...worktree, head: baseCommit } }),
        ]);
        if (source.status !== "trusted" || !["trusted", "legacy", "missing"].includes(canonical.status)) return { ok: false, code: "BDD_TRANSFER_SOURCE_UNTRUSTED" };
        input = { ...scope, requestHash, reviewer, sourceTopic: topic, sourceCommit: topicHead,
          sourceTree: await worktree.git.objectId(topicHead, `.specs/${spec}`, { cwd: worktree.cwd }),
          sourceAuthorityDigest: source.authorityDigest, baseCommit, targetCommit, targetTree, expectedDigest: canonical.authorityDigest ?? null };
      }
      const result = await reserveBddTransfer({ ...input, store, worktree, lease });
      if (!result.ok) return result;
    }
    if (transferReviews) {
      const saved = await readSemanticReviewReservation({ store, project, spec, topic: null, worktree, requestHash });
      if (saved.status === "unavailable") return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" };
      let input;
      if (saved.status === "present") {
        input = saved.value;
        if (input.reviewer !== reviewer || input.requestHash !== requestHash || input.baseCommit !== baseCommit ||
            input.targetCommit !== targetCommit || input.targetTree !== targetTree || input.sourceHead !== topicHead ||
            input.sourceGuard?.scope?.topic !== topic) return { ok: false, code: "SEMANTIC_REVIEW_REQUEST_CONFLICT" };
      } else {
        const [source, canonical] = await Promise.all([
          readSemanticReviewAuthority({ store, project, spec, topic, worktree: { ...worktree, head: topicHead } }),
          readSemanticReviewAuthority({ store, project, spec, topic: null, worktree: { ...worktree, head: baseCommit } }),
        ]);
        if (source.status !== "trusted" || !["trusted", "missing"].includes(canonical.status)) return { ok: false, code: "SEMANTIC_REVIEW_SOURCE_UNTRUSTED" };
        input = { requestHash, reviewer, baseCommit, targetCommit, targetTree, expectedDigest: canonical.digest ?? null,
          sourceGuard: { kind: "semantic", scope: source.scope, key: source.key, expectedDigest: source.digest }, sourceHead: topicHead, response: null };
      }
      const result = await reserveSemanticReview({ store, project, spec, topic: null, worktree, lease,
        requestHash, reviewer, baseCommit, targetCommit, targetTree, expectedDigest: input.expectedDigest,
        sourceGuard: input.sourceGuard, sourceHead: input.sourceHead, response: input.response ?? null });
      if (!result.ok) return result;
    }
    return { ok: true };
  }

  async function recoverReservedMerge({ project, spec, topic, requestId, login, role, reviewer, transferReviews, transferCoverage, withdrawals, worktree, canonicalRef, topicRef, canonical, branch, lease = null }) {
    const { git, cwd } = worktree;
    const protectionStore = mirrorRefControl(worktree);
    const remoteHead = await git.revParse(canonicalRef, { cwd });
    const localHead = await git.revParse("HEAD", { cwd });
    if (localHead === remoteHead) return { restart: true };
    const message = await git.run(["show", "-s", "--format=%B", localHead], { cwd });
    const version = /^Spec-Migration-Merge-Version: ([^\r\n]+)$/mu.exec(message.stdout)?.[1];
    const originalRequest = /^Spec-Migration-Merge-Request-Id: ([^\r\n]+)$/mu.exec(message.stdout)?.[1];
    const firstParent = await git.revParse(`${localHead}^1`, { cwd }).catch(() => null);
    const secondParent = await git.revParse(`${localHead}^2`, { cwd }).catch(() => null);
    const topicHead = await git.revParse(topicRef, { cwd });
    const author = (await git.run(["show", "-s", "--format=%ae", localHead], { cwd })).stdout.trim();
    const dirty = await git.run(["status", "--porcelain"], { cwd });
    if (!version || originalRequest !== requestId || firstParent !== remoteHead || secondParent !== topicHead || author !== identity.email || dirty.stdout.trim()) return null;
    const semanticReviewer = /^Spec-Semantic-Transfer-Reviewer: ([a-f0-9]{64})$/mu.exec(message.stdout)?.[1];
    const semanticRequest = /^Spec-Semantic-Transfer-Request-Id: ([^\r\n]+)$/mu.exec(message.stdout)?.[1];
    const semanticHash = /^Spec-Semantic-Transfer-Request-Hash: ([a-f0-9]{64})$/mu.exec(message.stdout)?.[1];
    if (semanticReviewer || semanticRequest) {
      if (role !== "owner" || (!transferReviews && !transferCoverage) || semanticReviewer !== reviewer || semanticRequest !== requestId ||
          semanticHash !== semanticTransferRequestHash({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage, withdrawals })) {
        return { result: failure(requestId, "CONFLICT", "The pending review transfer requires the same owner and requestId", { retryable: false }) };
      }
      const intentScope = authorityScope({ project, spec, topic: null, worktree });
      const intentState = await store.getScopedAuthority("branch-transfer", intentScope, semanticHash);
      if (intentState.status !== "present" || intentState.value?.state !== "prepared") {
        return { result: failure(requestId, "BRANCH_TRANSFER_CANCELLED", "The transfer is being cancelled or its owner intent is unavailable", { retryable: false }) };
      }
      if (!lease) {
        const scope = authorityScope({ project, spec, topic: null, worktree });
        try {
          const prior = await store.getScopedAuthority("authority-runner", scope, semanticHash);
          let tag;
          if (prior.status === "missing") {
            const stagedTree = await git.revParse(`${localHead}^{tree}`, { cwd });
            const prepared = await readPreparedTransfer({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage,
              withdrawals, worktree, baseCommit: remoteHead, topicHead, stagedTree });
            if (!prepared.ok || prepared.value.publicationVersion !== version || message.stdout.trimEnd() !== prepared.value.message.trimEnd()) {
              return { result: failure(requestId, "PUBLICATION_RECOVERY_REQUIRED", "The exact ACTIVE transfer intent or current approvals are unavailable", { causeCode: prepared.code, retryable: false }) };
            }
            const hash = sha256(canonicalJson({ project, spec, topic, requestId, expectedHead: remoteHead, version }));
            let object = await protectionStore.git.revParse(publicationProtectionRef(hash), { cwd: protectionStore.cwd }).catch(() => null);
            if (!object) {
              const created = await createOwnedPublicationTag({ git, cwd, project, spec, version, commit: localHead, identity });
              await protectPublicationTag({ tag: { ...created, ...protectionStore }, requestHash: hash });
              object = created.object;
            }
            tag = { ref: `refs/tags/${publishTagName(project, spec, version)}`, object };
          } else if (prior.status === "present" && prior.value?.tag?.ref === `refs/tags/${publishTagName(project, spec, version)}`) {
            tag = prior.value.tag;
          } else {
            return { result: failure(requestId, "PUBLICATION_RECOVERY_REQUIRED", "The exact service-owned transfer runner or publication tag is unavailable", { retryable: false }) };
          }
          const targetTree = await git.objectId(localHead, `.specs/${spec}`, { cwd });
          return await withAuthorityRunnerLease({ store, scope, requestHash: semanticHash, ref: `refs/heads/${canonical}`,
            baseCommit: remoteHead, targetCommit: localHead, targetTree, worktree, tag }, (owned) => recoverReservedMerge({ project, spec, topic, requestId,
            login, role, reviewer, transferReviews, transferCoverage, withdrawals, worktree, canonicalRef, topicRef, canonical, branch, lease: owned }));
        } catch (error) {
          return { result: failure(requestId, error?.code ?? "AUTHORITY_RUNNER_UNAVAILABLE", error?.message ?? "Authority runner unavailable", {
            retryable: false, phase: error?.phase ?? null, host: error?.host ?? null, pid: error?.pid ?? null,
            ref: error?.ref ?? null, baseCommit: error?.baseCommit ?? null, targetCommit: error?.targetCommit ?? null, action: error?.action ?? null,
          }) };
        }
      }
      const resumed = await resumeTransferReservations({ project, spec, topic, reviewer, transferReviews, transferCoverage,
        requestHash: semanticHash, lease, worktree, topicHead, baseCommit: remoteHead, targetCommit: localHead });
      if (!resumed.ok) return { result: failure(requestId, "SEMANTIC_REVIEW_UNAVAILABLE", "The exact transfer reservation could not be resumed", { causeCode: resumed.code, retryable: true }) };
      const checked = await verifyTransferredSnapshot({ project, spec, topic, reviewer, transferReviews, transferCoverage, withdrawals,
        requestHash: semanticHash, lease, worktree, topicHead, canonicalHead: remoteHead, mergedHead: localHead });
      if (!checked.ok) return { result: failure(requestId, "SEMANTIC_REVIEW_REQUIRED", checked.message, { retryable: false }) };
    }
    const requestHash = sha256(canonicalJson({ project, spec, topic, requestId, expectedHead: remoteHead, version }));
    let pending = publish?.findMigrationReservation?.({ project, spec, requestHash }) ?? null;
    if (!pending) {
      // A crash can leave the operation's protection ref just before the
      // durable reservation is written. Reuse that exact commit and tag.
      const object = await protectionStore.git.revParse(publicationProtectionRef(requestHash), { cwd: protectionStore.cwd }).catch(() => null);
      if (!object) {
        if (semanticReviewer) return { result: failure(requestId, "PUBLICATION_RECOVERY_REQUIRED", "The review transfer has no publication protection; retain its checkout and recover the exact reservation", { retryable: true }) };
        return { result: failure(requestId, "PUBLICATION_RECOVERY_REQUIRED", "The pending merge has no trusted worktree snapshot; preserve the checkout and reconcile it before retrying", { retryable: false }) };
      }
      if (await git.revParse(`${object}^{}`, { cwd }).catch(() => null) !== localHead) {
        return { result: failure(requestId, "PUBLICATION_PROTECTION_CONFLICT", "Pending protection belongs to a different merge", { specSlug: spec }) };
      }
      pending = { commitSha: localHead, expectedHead: remoteHead, repoUrl: worktree.repoUrl, repoBranch: canonical, tagObject: object, digest: await git.objectId(localHead, `.specs/${spec}`, { cwd }) };
    }
    if (pending.commitSha !== localHead || pending.expectedHead !== remoteHead || pending.repoUrl !== worktree.repoUrl || pending.repoBranch !== canonical || !pending.tagObject) {
      return { result: failure(requestId, "PUBLICATION_RECOVERY_REQUIRED", "Reserved merge does not match the selected branch", { specSlug: spec }) };
    }
    const actualTree = await git.objectId(localHead, `.specs/${spec}`, { cwd });
    const peeled = await git.revParse(`${pending.tagObject}^{}`, { cwd }).catch(() => null);
    const tagRef = `refs/tags/${publishTagName(project, spec, version)}`;
    const tagText = await git.run(["cat-file", "-p", pending.tagObject], { cwd }).then((result) => result.stdout).catch(() => "");
    if (actualTree !== pending.digest || peeled !== localHead || !tagText.split(/\r?\n/u).includes(`tag ${publishTagName(project, spec, version)}`)) {
      return { result: failure(requestId, "PUBLICATION_RECOVERY_REQUIRED", "Reserved merge commit or annotated tag is unavailable", { specSlug: spec }) };
    }
    const readme = await git.show(localHead, `.specs/${spec}/README.md`, { cwd });
    const publication = await publish.inspectMigration({ project, spec, worktree: { ...worktree, head: remoteHead }, role, requestHash, allowStatusChange: true,
      operations: [{ kind: "replace_document", document: "README.md", content: readme }] });
    if (!publication.ok) return { result: failure(requestId, "VALIDATION_FAILED", publication.message, { causeCode: publication.code, specSlug: spec }) };
    const protection = await protectPublicationTag({ tag: { ref: tagRef, object: pending.tagObject, ...protectionStore }, requestHash });
    const reservation = await publish.reserveMigrationPublication({ project, spec, publication, metadata: {
      requestHash, commitSha: localHead, tagObject: pending.tagObject, digest: pending.digest, expectedHead: remoteHead, repoUrl: worktree.repoUrl, repoBranch: canonical,
    } });
    if (!reservation.ok) return { result: failure(requestId, "CONFLICT", reservation.message, { causeCode: reservation.code, specSlug: spec }) };
    try {
      const push = () => pushBranchAndPublicationTag({ git, cwd, branch: canonical, expectedHead: remoteHead, tag: { ref: tagRef, object: pending.tagObject } });
      if (lease) await lease.runBoundedPush({ git, cwd }); else await push();
    } catch (error) {
      if (lease) throw error; // A rejected push can still be in flight.
      let refs = null;
      try {
        const result = await git.runBounded(["ls-remote", "origin", `refs/heads/${canonical}`, `${tagRef}*`], { cwd, timeoutMs: 5_000 });
        refs = new Map(result.stdout.split(/\r?\n/u).filter(Boolean).map((line) => { const [sha, ref] = line.split("\t"); return [ref, sha]; }));
      } catch {}
      const tagged = refs?.get(`${tagRef}^{}`) ?? refs?.get(tagRef) ?? null;
      if (refs?.get(`refs/heads/${canonical}`) !== localHead || tagged !== localHead) {
        if (refs && tagged !== localHead) {
          reservation.rollback();
          await removePublicationProtection(protection);
        }
        return { result: failure(requestId, "PUBLISHED_LEDGER_UNCONFIRMED", "Could not confirm the reserved merge; retry after checking the remote", { retryable: true, specSlug: spec }) };
      }
    }
    try {
      reservation.commit({ digest: pending.digest, commitSha: localHead, repoUrl: pending.repoUrl, repoBranch: canonical });
    } catch {
      return { result: failure(requestId, "PUBLISHED_LEDGER_UNCONFIRMED", "Merge reached Git, but its ledger is not confirmed", { retryable: true, specSlug: spec }) };
    }
    const confirmation = await publish.confirmMigrationPublication({ project, spec, version, commit: localHead, requestHash });
    if (!confirmation.ok) return { result: failure(requestId, "PUBLISHED_LEDGER_UNCONFIRMED", "Merge reached Git, but its ledger is not confirmed", { retryable: true, specSlug: spec }) };
    if (semanticReviewer && transferCoverage) {
      const confirmed = await confirmBddTransfer({ store, project, repository: repositoryBindingId(worktree.repoUrl), spec, topic: null,
        requestHash: semanticHash, reviewer, worktree, lease });
      if (!confirmed.ok) return { result: failure(requestId, "BDD_COVERAGE_UNAVAILABLE", "Merge reached Git but its BDD authority was not confirmed", { causeCode: confirmed.code, retryable: true, commit: localHead }) };
    }
    if (semanticReviewer && transferReviews) {
      const confirmed = await confirmSemanticReview({ store, project, spec, topic: null, worktree,
        requestHash: semanticHash, reviewer, lease });
      if (!confirmed.ok) {
        return { result: failure(requestId, "SEMANTIC_REVIEW_UNAVAILABLE", "Merge reached Git but its review authority was not confirmed; retry the same owner transfer", { retryable: true, commit: localHead }) };
      }
    }
    if (semanticReviewer && !await releaseTransfer(authorityScope({ project, spec, topic: null, worktree }), semanticHash)) {
      return { result: failure(requestId, "BRANCH_TRANSFER_UNAVAILABLE", "Merge reached Git but its pending transfer slot could not be released", { retryable: true, commit: localHead }) };
    }
    await git.run(["push", `--force-with-lease=refs/heads/${branch}:${topicHead}`, "origin", `:refs/heads/${branch}`], { cwd }).catch((error) => logger(`recovered merge but could not delete ${branch}: ${error.message}`));
    await mounts.refreshProject(project);
    audit({ login, role, project, op: "spec-branch-merge", spec, result: `ok:${branch}:${localHead.slice(0, 12)}` });
    projection?.syncNow();
    return { result: serviceSuccess("specBranch", requestId, { action: "merge", kind: "work", branch, spec, topic, commit: localHead }) };
  }

  async function recoverSemanticTransfer({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage, withdrawals, mount, canonical, branch, canonicalRef, topicRef, lease = null }) {
    const options = { cwd: mount.mirrorDir };
    const tip = await mount.git.revParse(canonicalRef, options);
    const topicHead = await mount.git.revParse(topicRef, options);
    const secondParent = await mount.git.revParse(`${tip}^2`, options).catch(() => null);
    if (secondParent !== topicHead) return null;
    const message = (await mount.git.run(["show", "-s", "--format=%B", tip], options)).stdout;
    const savedReviewer = /^Spec-Semantic-Transfer-Reviewer: ([a-f0-9]{64})$/mu.exec(message)?.[1];
    const savedRequest = /^Spec-Semantic-Transfer-Request-Id: ([^\r\n]+)$/mu.exec(message)?.[1];
    const savedHash = /^Spec-Semantic-Transfer-Request-Hash: ([a-f0-9]{64})$/mu.exec(message)?.[1];
    if (!savedReviewer && !savedRequest) return null;
    if (savedReviewer !== reviewer || savedRequest !== requestId ||
        savedHash !== semanticTransferRequestHash({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage, withdrawals })) {
      return failure(requestId, "CONFLICT", "The merged review must be recovered by the same owner and exact request", { retryable: false });
    }
    const firstParent = await mount.git.revParse(`${tip}^1`, options).catch(() => null);
    if (!firstParent) return failure(requestId, "SEMANTIC_REVIEW_UNAVAILABLE", "The reviewed merge parent is unavailable", { retryable: true });
    const worktree = { ...mount, cwd: mount.mirrorDir, head: tip };
    const scope = authorityScope({ project, spec, topic: null, worktree });
    const intentState = await store.getScopedAuthority("branch-transfer", scope, savedHash);
    if (intentState.status !== "present" || intentState.value?.state !== "prepared") return failure(requestId, "BRANCH_TRANSFER_CANCELLED", "The transfer is being cancelled or its owner intent is unavailable", { retryable: false });
    const version = /^Spec-Migration-Merge-Version: ([^\r\n]+)$/mu.exec(message)?.[1];
    if (!lease) {
      try {
        const prior = await store.getScopedAuthority("authority-runner", scope, savedHash);
        const tag = prior.status === "present" ? prior.value?.tag : undefined;
        if (prior.status !== "present" || (version ? tag?.ref !== `refs/tags/${publishTagName(project, spec, version)}` : tag !== null)) {
          return failure(requestId, "AUTHORITY_RUNNER_UNAVAILABLE", "The exact service-owned transfer runner is missing", { retryable: false });
        }
        const targetTree = await mount.git.objectId(tip, `.specs/${spec}`, options);
        return await withAuthorityRunnerLease({ store, scope, requestHash: savedHash, ref: `refs/heads/${canonical}`,
          baseCommit: firstParent, targetCommit: tip, targetTree, worktree, tag }, (owned) => recoverSemanticTransfer({ project, spec, topic, requestId,
          reviewer, transferReviews, transferCoverage, withdrawals, mount, canonical, branch, canonicalRef, topicRef, lease: owned }));
      } catch (error) {
        return failure(requestId, error?.code ?? "AUTHORITY_RUNNER_UNAVAILABLE", error?.message ?? "Authority runner unavailable", {
          retryable: false, phase: error?.phase ?? null, host: error?.host ?? null, pid: error?.pid ?? null,
          ref: error?.ref ?? null, baseCommit: error?.baseCommit ?? null, targetCommit: error?.targetCommit ?? null, action: error?.action ?? null,
        });
      }
    }
    // A previous attempt may have written the target authority and then
    // crashed before recording/releasing its reservation. Finish that exact
    // journal entry first; the guarded confirm never revives a newer decision.
    if (transferReviews) {
      const reservation = await readSemanticReviewReservation({ store, project, spec, topic: null, worktree, requestHash: savedHash });
      if (reservation.status === "present" && reservation.value.state === "confirmed") {
        const finished = await confirmSemanticReview({ store, project, spec, topic: null, worktree, requestHash: savedHash, reviewer, lease });
        if (!finished.ok) return failure(requestId, "SEMANTIC_REVIEW_UNAVAILABLE", "The merged review authority could not be recovered", { causeCode: finished.code, retryable: true });
      }
    }
    const checked = await verifyTransferredSnapshot({ project, spec, topic, reviewer, transferReviews, transferCoverage, withdrawals,
      requestHash: savedHash, lease, worktree, topicHead, canonicalHead: firstParent, mergedHead: tip });
    if (!checked.ok) return failure(requestId, "SEMANTIC_REVIEW_REQUIRED", checked.message, { retryable: false });
    if (transferCoverage) {
      const confirmed = await confirmBddTransfer({ store, ...scope, requestHash: savedHash, reviewer, worktree, lease });
      if (!confirmed.ok) return failure(requestId, "BDD_COVERAGE_UNAVAILABLE", "The merged BDD authority could not be confirmed", { causeCode: confirmed.code, retryable: true });
    }
    if (transferReviews) {
      const confirmed = await confirmSemanticReview({ store, project, spec, topic: null, worktree, requestHash: savedHash, reviewer, lease });
      if (!confirmed.ok) return failure(requestId, "SEMANTIC_REVIEW_UNAVAILABLE", "The merged review authority could not be confirmed", { causeCode: confirmed.code, retryable: true });
    }
    if (version) {
      const hash = sha256(canonicalJson({ project, spec, topic, requestId, expectedHead: firstParent, version }));
      const publication = await publish?.confirmMigrationPublication?.({ project, spec, version, commit: tip, requestHash: hash });
      if (!publication?.ok) return failure(requestId, "PUBLISHED_LEDGER_UNCONFIRMED", "Merge reached Git, but its publication ledger is not yet confirmed", { retryable: true, specSlug: spec });
    }
    if (!await releaseTransfer(scope, savedHash)) return failure(requestId, "BRANCH_TRANSFER_UNAVAILABLE", "Merge reached Git but its pending transfer slot could not be released", { retryable: true, commit: tip });
    await mount.git.run(["push", `--force-with-lease=refs/heads/${branch}:${topicHead}`, "origin", `:refs/heads/${branch}`], options)
      .catch((error) => logger(`recovered review transfer but could not delete ${branch}: ${error.message}`));
    await mounts.refreshProject(project);
    projection?.syncNow();
    return serviceSuccess("specBranch", requestId, { action: "merge", kind: "work", branch, spec, topic, commit: tip, recovered: true });
  }

  // A DRAFT transfer can stop after committing locally but before its push.
  // Resume only the exact owner-authorized request and exact two parents;
  // never reset or consume another actor's checkout contents.
  async function recoverPendingDraftTransfer({ project, spec, topic, requestId, login, role, reviewer, transferReviews, transferCoverage, withdrawals, worktree, canonicalRef, topicRef, canonical, branch, lease = null }) {
    const { git, cwd } = worktree;
    const options = { cwd };
    const remoteHead = await git.revParse(canonicalRef, options);
    const localHead = await git.revParse("HEAD", options);
    if (localHead === remoteHead) return null;
    const topicHead = await git.revParse(topicRef, options);
    const parents = await Promise.all([git.revParse(`${localHead}^1`, options).catch(() => null), git.revParse(`${localHead}^2`, options).catch(() => null)]);
    const message = (await git.run(["show", "-s", "--format=%B", localHead], options)).stdout;
    const savedReviewer = /^Spec-Semantic-Transfer-Reviewer: ([a-f0-9]{64})$/mu.exec(message)?.[1];
    const savedRequest = /^Spec-Semantic-Transfer-Request-Id: ([^\r\n]+)$/mu.exec(message)?.[1];
    const savedHash = /^Spec-Semantic-Transfer-Request-Hash: ([a-f0-9]{64})$/mu.exec(message)?.[1];
    if (!savedReviewer && !savedRequest && !savedHash) return null;
    if (role !== "owner" || savedReviewer !== reviewer || savedRequest !== requestId ||
        savedHash !== semanticTransferRequestHash({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage, withdrawals })) {
      return failure(requestId, "CONFLICT", "The pending review transfer requires the same owner and exact request", { retryable: false });
    }
    if (parents[0] !== remoteHead || parents[1] !== topicHead) {
      return failure(requestId, "CONFLICT", "The pending merge no longer has the reviewed branch parents", { retryable: false });
    }
    const dirty = await git.run(["status", "--porcelain=v1", "-z", "--untracked-files=all"], options);
    if (dirty.stdout !== "") return failure(requestId, "SPEC_WORKTREE_DIRTY", "Spec branch worktree contains local changes; preserve and resolve them before recovery");
    const readme = await git.show(localHead, `.specs/${spec}/README.md`, options);
    const recoveryMetadata = parseSpecMetadata(readme);
    const recoveryIssue = specMetadataIssue(recoveryMetadata);
    if (recoveryIssue) return failure(requestId, "VALIDATION_FAILED", recoveryIssue.message, { causeCode: recoveryIssue.code, specSlug: spec });
    if (recoveryMetadata.status.value === "ACTIVE") return null;
    const scope = authorityScope({ project, spec, topic: null, worktree });
    const intentState = await store.getScopedAuthority("branch-transfer", scope, savedHash);
    if (intentState.status !== "present" || intentState.value?.state !== "prepared") return failure(requestId, "BRANCH_TRANSFER_CANCELLED", "The transfer is being cancelled or its owner intent is unavailable", { retryable: false });
    if (!lease) {
      try {
        const prior = await store.getScopedAuthority("authority-runner", scope, savedHash);
        if (prior.status === "missing") {
          const stagedTree = await git.revParse(`${localHead}^{tree}`, options);
          const prepared = await readPreparedTransfer({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage,
            withdrawals, worktree, baseCommit: remoteHead, topicHead, stagedTree });
          if (!prepared.ok || message.trimEnd() !== prepared.value.message.trimEnd()) {
            return failure(requestId, "AUTHORITY_RUNNER_UNAVAILABLE", "The exact pre-commit owner intent or current approvals are unavailable", { causeCode: prepared.code, retryable: false });
          }
        } else if (prior.status !== "present" || prior.value?.tag !== null) {
          return failure(requestId, "AUTHORITY_RUNNER_UNAVAILABLE", "The exact service-owned transfer runner is missing; preserve the checkout for recovery", { retryable: false });
        }
        const targetTree = await git.objectId(localHead, `.specs/${spec}`, options);
        return await withAuthorityRunnerLease({ store, scope, requestHash: savedHash, ref: `refs/heads/${canonical}`,
          baseCommit: remoteHead, targetCommit: localHead, targetTree, worktree, tag: null }, (owned) => recoverPendingDraftTransfer({ project, spec, topic, requestId,
          login, role, reviewer, transferReviews, transferCoverage, withdrawals, worktree, canonicalRef, topicRef, canonical, branch, lease: owned }));
      } catch (error) {
        return failure(requestId, error?.code ?? "AUTHORITY_RUNNER_UNAVAILABLE", error?.message ?? "Authority runner unavailable", {
          retryable: false, phase: error?.phase ?? null, host: error?.host ?? null, pid: error?.pid ?? null,
          ref: error?.ref ?? null, baseCommit: error?.baseCommit ?? null, targetCommit: error?.targetCommit ?? null, action: error?.action ?? null,
        });
      }
    }
    const resumed = await resumeTransferReservations({ project, spec, topic, reviewer, transferReviews, transferCoverage,
      requestHash: savedHash, lease, worktree, topicHead, baseCommit: remoteHead, targetCommit: localHead });
    if (!resumed.ok) return failure(requestId, "SEMANTIC_REVIEW_UNAVAILABLE", "The exact transfer reservation could not be resumed", { causeCode: resumed.code, retryable: true });
    const checked = await verifyTransferredSnapshot({ project, spec, topic, reviewer, transferReviews, transferCoverage, withdrawals,
      requestHash: savedHash, lease, worktree, topicHead, canonicalHead: remoteHead, mergedHead: localHead });
    if (!checked.ok) return failure(requestId, "SEMANTIC_REVIEW_REQUIRED", checked.message, { retryable: false });
    await lease.runBoundedPush({ git, cwd });
    if (transferCoverage) {
      const confirmation = await confirmBddTransfer({ store, ...scope, requestHash: savedHash, reviewer, worktree, lease });
      if (!confirmation.ok) return failure(requestId, "BDD_COVERAGE_UNAVAILABLE", "Merge reached Git but its BDD authority was not confirmed", { causeCode: confirmation.code, retryable: true, commit: localHead });
    }
    if (transferReviews) {
      const confirmation = await confirmSemanticReview({ store, project, spec, topic: null, worktree, requestHash: savedHash, reviewer, lease });
      if (!confirmation.ok) return failure(requestId, "SEMANTIC_REVIEW_UNAVAILABLE", "Merge reached Git but its review authority was not confirmed; retry the same owner transfer", { causeCode: confirmation.code, retryable: true, commit: localHead });
    }
    if (!await releaseTransfer(scope, savedHash)) return failure(requestId, "BRANCH_TRANSFER_UNAVAILABLE", "Merge reached Git but its pending transfer slot could not be released", { retryable: true, commit: localHead });
    await git.run(["push", `--force-with-lease=refs/heads/${branch}:${topicHead}`, "origin", `:refs/heads/${branch}`], options)
      .catch((error) => logger(`recovered draft merge but could not delete ${branch}: ${error.message}`));
    await mounts.refreshProject(project);
    audit({ login, role, project, op: "spec-branch-merge", spec, result: `ok:${branch}:${localHead.slice(0, 12)}` });
    projection?.syncNow();
    return serviceSuccess("specBranch", requestId, { action: "merge", kind: "work", branch, spec, topic, commit: localHead, recovered: true });
  }

  // A transfer can stop after its exact staged tree is recorded, or after the
  // resulting commit is recorded but before its authority runner starts.
  // Rebuild/reopen only that immutable snapshot in a new private checkout;
  // the managed checkout can contain unrelated work and is never reset.
  async function recoverIsolatedTransfer({ mount, project, spec, topic, requestId, login, role, reviewer, transferReviews, transferCoverage, withdrawals, canonicalRef, topicRef, canonical, branch, baseCommit, topicHead }) {
    if (!transferReviews && !transferCoverage) return null;
    const scope = authorityScope({ project, spec, topic: null, worktree: mount });
    const requestHash = semanticTransferRequestHash({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage, withdrawals });
    let state;
    try { state = await store?.getScopedAuthority?.("branch-transfer", scope, requestHash); }
    catch { return failure(requestId, "BRANCH_TRANSFER_UNAVAILABLE", "Cannot inspect the prepared transfer", { retryable: true }); }
    if (!state || !["present", "missing"].includes(state.status)) return failure(requestId, "BRANCH_TRANSFER_UNAVAILABLE", "Cannot inspect the prepared transfer", { retryable: true });
    if (state.status === "missing") return null;
    const saved = state.value;
    if (saved?.state !== "prepared") return failure(requestId, "BRANCH_TRANSFER_CANCELLED", "The transfer is being cancelled or has been cancelled", { retryable: false });
    if (saved.schema !== "omp-spec-kit/branch-transfer@1" || canonicalJson(saved.scope) !== canonicalJson(scope) ||
        saved.requestHash !== requestHash || saved.reviewer !== reviewer || saved.sourceTopic !== topic ||
        saved.transferReviews !== transferReviews || saved.transferCoverage !== transferCoverage ||
        canonicalJson(saved.withdrawals) !== canonicalJson(withdrawals) || saved.baseCommit !== baseCommit ||
        saved.sourceCommit !== topicHead || typeof saved.message !== "string" || !/^[a-f0-9]{40,64}$/u.test(saved.stagedTree ?? "")) {
      return failure(requestId, "BRANCH_TRANSFER_CONFLICT", "The prepared transfer no longer matches the request or branch heads", { retryable: false });
    }
    try {
      let commit = saved.worktreeCommit ?? await mount.git.revParse(`refs/omp-spec-kit/prepared-transfer/${requestHash}/commit`, { cwd: mount.mirrorDir }).catch(() => null);
      if (!commit) {
        const worktree = { ...mount, cwd: mount.mirrorDir, head: baseCommit };
        const checked = await readPreparedTransfer({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage, withdrawals,
          worktree, baseCommit, topicHead, stagedTree: saved.stagedTree });
        if (!checked.ok) return failure(requestId, "AUTHORITY_RUNNER_UNAVAILABLE", "The prepared transfer can no longer be verified", { causeCode: checked.code, retryable: false });
        commit = (await mount.git.run(["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`,
          "commit-tree", saved.stagedTree, "-p", baseCommit, "-p", topicHead, "-m", saved.message], { cwd: mount.mirrorDir })).stdout.trim();
      }
      if (!/^[a-f0-9]{40,64}$/u.test(commit)) throw new Error("Invalid prepared merge commit");
      const options = { cwd: mount.mirrorDir };
      const [parent, source, tree, message, author] = await Promise.all([
        mount.git.revParse(`${commit}^1`, options), mount.git.revParse(`${commit}^2`, options), mount.git.revParse(`${commit}^{tree}`, options),
        mount.git.run(["show", "-s", "--format=%B", commit], options), mount.git.run(["show", "-s", "--format=%ae", commit], options),
      ]);
      if (parent !== baseCommit || source !== topicHead || tree !== saved.stagedTree ||
          message.stdout.trimEnd() !== saved.message.trimEnd() || author.stdout.trim() !== identity.email) {
        return failure(requestId, "BRANCH_TRANSFER_CONFLICT", "The prepared merge commit does not match its exact saved tree and parents", { retryable: false });
      }
      const worktree = await isolatedMergeWorktree({ mount, project, spec, branch: canonical, ref: canonicalRef, head: commit,
        baseHead: baseCommit, topicRef, topicHead });
      await protectTransferObject({ worktree, requestHash, kind: "commit", object: commit });
      if (!saved.worktreeCommit) {
        const digest = await protectedWorktreeDigest({ git: worktree.git, cwd: worktree.cwd, spec });
        if (!digest) return failure(requestId, "SPEC_WORKTREE_DIRTY", "The prepared transfer snapshot cannot be verified", { specSlug: spec, commit });
        const recorded = await store.compareAndSetScopedAuthority("branch-transfer", scope, requestHash, state.digest,
          { ...saved, worktreeCommit: commit, worktreeDigest: digest });
        if (!recorded.ok) return failure(requestId, "BRANCH_TRANSFER_CONFLICT", "The prepared transfer changed during recovery", { retryable: true, commit });
      }
      const args = { project, spec, topic, requestId, login, role, reviewer, transferReviews, transferCoverage, withdrawals,
        worktree, canonicalRef, topicRef, canonical, branch };
      const draft = await recoverPendingDraftTransfer(args);
      if (draft) return draft;
      const publication = await recoverReservedMerge(args);
      if (publication?.result) return publication.result;
      return failure(requestId, "AUTHORITY_RUNNER_UNAVAILABLE", "The exact prepared transfer could not be resumed", { retryable: false, commit });
    } catch (error) {
      return failure(requestId, error?.code ?? "AUTHORITY_RUNNER_UNAVAILABLE", error?.message ?? "The prepared transfer could not be resumed", { retryable: false });
    }
  }

  async function recoverIsolatedPublication({ mount, project, spec, topic, requestId, login, role, canonicalRef, topicRef, canonical, branch, baseCommit, topicHead }) {
    const protectedRef = preparedPublicationRef({ project, spec, topic, requestId, baseCommit, topicHead });
    const options = { cwd: mount.mirrorDir };
    const commit = await mount.git.revParse(protectedRef, options).catch(() => null);
    if (!commit) return null;
    try {
      const [first, second, message, author] = await Promise.all([
        mount.git.revParse(`${commit}^1`, options), mount.git.revParse(`${commit}^2`, options),
        mount.git.run(["show", "-s", "--format=%B", commit], options), mount.git.run(["show", "-s", "--format=%ae", commit], options),
      ]);
      if (first !== baseCommit || second !== topicHead || author.stdout.trim() !== identity.email ||
          !/^Spec-Migration-Merge-Version: [^\r\n]+$/mu.test(message.stdout) ||
          /^Spec-Migration-Merge-Request-Id: ([^\r\n]+)$/mu.exec(message.stdout)?.[1] !== requestId) {
        return failure(requestId, "PUBLICATION_RECOVERY_REQUIRED", "The protected publication merge does not match this request", { retryable: false, commit });
      }
      const worktree = await isolatedMergeWorktree({ mount, project, spec, branch: canonical, ref: canonicalRef, head: commit,
        baseHead: baseCommit, topicRef, topicHead });
      const recovered = await recoverReservedMerge({ project, spec, topic, requestId, login, role, reviewer: null,
        transferReviews: false, transferCoverage: false, withdrawals: [], worktree, canonicalRef, topicRef, canonical, branch });
      return recovered?.result ?? failure(requestId, "PUBLICATION_RECOVERY_REQUIRED", "The protected publication merge needs reconciliation", { retryable: false, commit });
    } catch (error) {
      return failure(requestId, "PUBLICATION_RECOVERY_REQUIRED", `The protected publication merge could not be recovered: ${String(error?.message ?? error).split("\n")[0]}`, { retryable: false, commit });
    }
  }

  async function mergeWork({ project, spec, topic, requestId, login, role = null, reviewer = null, transferReviews = false, transferCoverage = false, withdrawals = [] }) {
    if ((transferReviews || transferCoverage) && (role !== "owner" || !reviewer)) {
      return failure(requestId, "FORBIDDEN_ROLE", "Transferring approvals requires an authenticated project owner", { parameter: transferCoverage ? "transferCoverage" : "transferReviews" });
    }
    if ((transferReviews || transferCoverage) && (typeof requestId !== "string" || !requestId || requestId.length > 256 || /[\r\n\u0000]/u.test(requestId))) {
      return failure(requestId, "INVALID_REQUEST", "Review transfer requires a bounded single-line requestId", { parameter: "requestId" });
    }
    const mount = await mounts.ensureRepo(project);
    const canonical = specBranchName(spec);
    const branch = specWorkBranchName(spec, topic);
    const topicRef = `refs/remotes/origin/${branch}`;
    const canonicalRef = `refs/remotes/origin/${canonical}`;
    if (!(await mount.git.revParse(topicRef, { cwd: mount.mirrorDir }).catch(() => null))) {
      return failure(requestId, "BRANCH_NOT_FOUND", `branch ${branch} does not exist`);
    }
    if (!(await mount.git.revParse(canonicalRef, { cwd: mount.mirrorDir }).catch(() => null))) {
      return failure(requestId, "SPEC_NOT_FOUND", `spec ${spec} has no ${canonical} branch`);
    }
    const canonicalOwned = await ownedBinding({ mount, project, spec, ref: canonicalRef });
    if (canonicalOwned.error) return failure(requestId, "SPEC_BINDING_INVALID", canonicalOwned.error);
    if (canonicalOwned.binding.archive !== undefined) {
      return failure(requestId, "SPEC_ARCHIVED", `spec ${spec} is archived; its branch is read-only`, { specSlug: spec });
    }
    // The topic branch must carry the canonical metadata; a rewritten
    // `.spec-kit.json` would turn a merge into a silent re-binding.
    const raw = await readSpecBinding({ git: mount.git, cwd: mount.mirrorDir, branch: topicRef });
    const valid = validateSpecBinding(raw, { branch: canonical, repoUrl: mount.repoUrl });
    if (!valid.ok || raw.project !== project || raw.spec !== spec) {
      return failure(requestId, "SPEC_BINDING_INVALID", `branch ${branch} carries invalid metadata: ${valid.errors.join("; ") || "metadata disagrees"}`);
    }
    const sourceHead = await mount.git.revParse(topicRef, { cwd: mount.mirrorDir });
    const transferScope = authorityScope({ project, spec, topic: null, worktree: mount });
    const slot = await activeTransfer(transferScope);
    const requestedTransfer = transferReviews || transferCoverage
      ? semanticTransferRequestHash({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage, withdrawals }) : null;
    if (!slot || !["present", "missing"].includes(slot.status) ||
        (slot.status === "present" && (slot.value?.schema !== "omp-spec-kit/active-branch-transfer@1" ||
          !["active", "released"].includes(slot.value?.state)))) {
      return failure(requestId, "AUTHORITY_RUNNER_UNAVAILABLE", "The pending transfer slot cannot be verified", { retryable: true });
    }
    if (slot.status === "present" && slot.value.state === "active" && slot.value.requestHash !== requestedTransfer) {
      return failure(requestId, "CONFLICT", "Another exact transfer is pending for this specification; resume or cancel it first", { retryable: false });
    }
    if (await hasPendingRetirement({ cwd: mount.cwd, branch }) || await hasPendingRetirement({ cwd: mount.cwd, branch: canonical })) {
      return failure(requestId, "SPEC_WORKTREE_STATE_UNKNOWN", "A previous checkout move is incomplete; preserve and reconcile it before merging", { specSlug: spec });
    }
    const sourceCheckout = await inspectRetainedCheckout({ mount, branch, spec, expectedHead: sourceHead });
    if (!sourceCheckout.ok) return failure(requestId, sourceCheckout.code, `The work branch checkout for ${branch} contains local work or cannot be verified; preserve it before merging`, { specSlug: spec });
    if (transferReviews || transferCoverage) {
      const recovered = await recoverSemanticTransfer({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage, withdrawals, mount, canonical, branch, canonicalRef, topicRef });
      if (recovered) return recovered;
    }
    const canonicalHead = await mount.git.revParse(canonicalRef, { cwd: mount.mirrorDir });
    const prepared = await recoverIsolatedTransfer({ mount, project, spec, topic, requestId, login, role, reviewer, transferReviews, transferCoverage,
      withdrawals, canonicalRef, topicRef, canonical, branch, baseCommit: canonicalHead, topicHead: sourceHead });
    if (prepared) return prepared;
    if (!transferReviews && !transferCoverage) {
      const publication = await recoverIsolatedPublication({ mount, project, spec, topic, requestId, login, role, canonicalRef, topicRef, canonical, branch,
        baseCommit: canonicalHead, topicHead: sourceHead });
      if (publication) return publication;
    }
    const { stdout: changed } = await mount.git.run(["diff", "--name-only", `${canonicalRef}..${topicRef}`], { cwd: mount.mirrorDir });
    const paths = changed.split(/\r?\n/u).filter(Boolean);
    if (paths.length === 0) {
      const tip = await mount.git.revParse(canonicalRef, { cwd: mount.mirrorDir });
      const message = await mount.git.run(["show", "-s", "--format=%B", tip], { cwd: mount.mirrorDir });
      const pendingVersion = /^Spec-Migration-Merge-Version: ([^\r\n]+)$/mu.exec(message.stdout)?.[1];
      if (pendingVersion) {
        const originalRequest = /^Spec-Migration-Merge-Request-Id: ([^\r\n]+)$/mu.exec(message.stdout)?.[1];
        const originalHead = await mount.git.revParse(`${tip}^1`, { cwd: mount.mirrorDir }).catch(() => null);
        const requestHash = originalRequest && originalHead ? sha256(canonicalJson({ project, spec, topic, requestId: originalRequest, expectedHead: originalHead, version: pendingVersion })) : null;
        const confirmed = await publish?.confirmMigrationPublication?.({ project, spec, version: pendingVersion, commit: tip, requestHash });
        if (!confirmed?.ok) return failure(requestId, "PUBLISHED_LEDGER_UNCONFIRMED", "Merge reached Git, but the publication ledger is not yet confirmed; retry after recovery", { retryable: true, specSlug: spec });
        const topicHead = await mount.git.revParse(topicRef, { cwd: mount.mirrorDir });
        const alreadyMerged = await mount.git.run(["merge-base", "--is-ancestor", topicHead, tip], { cwd: mount.mirrorDir }).then(() => true, () => false);
        if (alreadyMerged) {
          await mount.git.run(["push", `--force-with-lease=refs/heads/${branch}:${topicHead}`, "origin", `:refs/heads/${branch}`], { cwd: mount.mirrorDir })
            .catch((error) => logger(`recovered merge but could not delete ${branch}: ${error.message}`));
          await mounts.refreshProject(project);
          projection?.syncNow();
        }
      }
      return serviceSuccess("specBranch", requestId, { action: "merge", kind: "work", branch, spec, topic, commit: null, noop: true });
    }
    const allowed = paths.every((entry) => entry === SPEC_BINDING_FILE || entry.startsWith(`.specs/${spec}/`));
    if (!allowed) {
      return failure(requestId, "PATH_FORBIDDEN", `merge would carry paths outside .specs/${spec}: ${paths.filter((entry) => entry !== SPEC_BINDING_FILE && !entry.startsWith(`.specs/${spec}/`)).join(", ")}`);
    }
    const canonicalCheckout = await inspectRetainedCheckout({ mount, branch: canonical, spec, expectedHead: canonicalHead });
    if (!canonicalCheckout.ok) return failure(requestId, canonicalCheckout.code, `The canonical checkout for ${canonical} contains local work or cannot be verified; preserve it before merging`, { specSlug: spec });
    const worktree = await isolatedMergeWorktree({ mount, project, spec, branch: canonical, ref: canonicalRef, head: canonicalHead,
      topicRef, topicHead: sourceHead });
    let ownedPublicationTag = null;
    let mergeCommit = null;
    let mergeWorktreeDigest = null;
    let reviewedHead = null;
    let publication = null;
    let publicationReservation = null;
    let publicationTree = null;
    let protectedTag = null;
    let preserveProtection = false;
    let publicationRequestHash = null;
    let transferredReview = false;
    let transferredCoverage = false;
    let semanticSourceGuard = null;
    let semanticExpectedDigest = null;
    let bddSourceAuthority = null;
    let bddExpectedDigest = null;
    let hasTransfer = false;
    let reviewTransferHash = null;
    const commitReservation = () => {
      if (!publicationReservation?.ok) return false;
      const reservation = publicationReservation;
      publicationReservation = null;
      try {
        reservation.commit({ digest: publicationTree, commitSha: mergeCommit, repoUrl: worktree.repoUrl, repoBranch: canonical });
        return true;
      } catch (error) {
        logger(`publication ledger commit failed for ${project}/${spec}: ${error.message}`);
        return false;
      }
    };
    try {
      // A process may stop after saving the prepared tree but before Git
      // creates its merge commit. Resume only our exact clean staged merge.
      const inProgress = await worktree.git.revParse("MERGE_HEAD", { cwd: worktree.cwd }).catch(() => null);
      if (inProgress && (transferReviews || transferCoverage)) {
        const options = { cwd: worktree.cwd };
        const head = await worktree.git.revParse("HEAD", options);
        const remoteHead = await worktree.git.revParse(canonicalRef, options);
        const sourceHead = await worktree.git.revParse(topicRef, options);
        const untracked = await worktree.git.run(["ls-files", "--others", "--exclude-standard", "-z"], options);
        const unstaged = await worktree.git.run(["diff", "--quiet"], options).then(() => false, () => true);
        if (unstaged || untracked.stdout || head !== remoteHead || inProgress !== sourceHead) {
          return failure(requestId, "SPEC_WORKTREE_DIRTY", "The prepared merge has other work or changed parents; preserve it before recovery");
        }
        const stagedTree = (await worktree.git.run(["write-tree"], options)).stdout.trim();
        const prepared = await readPreparedTransfer({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage,
          withdrawals, worktree, baseCommit: head, topicHead: sourceHead, stagedTree }).catch(() => ({ ok: false, code: "BRANCH_TRANSFER_INTENT_UNAVAILABLE" }));
        if (!prepared.ok) return failure(requestId, "AUTHORITY_RUNNER_UNAVAILABLE", "The staged merge is not the exact current owner-authorized transfer", { causeCode: prepared.code, retryable: false });
        await worktree.git.run(["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`,
          "commit", "--no-edit", "-m", prepared.value.message], options);
      }
      // `git merge` and its commit use the whole index. Refuse any pre-existing
      // worktree changes rather than including or resetting another actor's work.
      const dirty = await worktree.git.run(["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: worktree.cwd });
      if (dirty.stdout !== "") return failure(requestId, "SPEC_WORKTREE_DIRTY", "Spec branch worktree contains local changes; preserve and resolve them before merging", { specSlug: spec });
      if (!await protectedWorktreeDigest({ git: worktree.git, cwd: worktree.cwd, spec })) return failure(requestId, "SPEC_WORKTREE_DIRTY", "The complete checkout cannot be verified as safe for a merge", { specSlug: spec });
      // Both parents were pinned before creating the isolated checkout.  A
      // changed remote is rejected later by the exact push lease.
      reviewedHead = await worktree.git.revParse("HEAD", { cwd: worktree.cwd });
      if (reviewedHead !== await worktree.git.revParse(canonicalRef, { cwd: worktree.cwd })) {
        if (transferReviews || transferCoverage) {
          const pendingDraft = await recoverPendingDraftTransfer({ project, spec, topic, requestId, login, role, reviewer, transferReviews, transferCoverage, withdrawals, worktree, canonicalRef, topicRef, canonical, branch });
          if (pendingDraft) return pendingDraft;
        }
        const recovery = await recoverReservedMerge({ project, spec, topic, requestId, login, role, reviewer, transferReviews, transferCoverage, withdrawals, worktree, canonicalRef, topicRef, canonical, branch });
        if (!recovery) return failure(requestId, "SPEC_WORKTREE_AHEAD", "Canonical worktree diverged from the remote; resolve it before merging", { specSlug: spec });
        if (recovery.result) return recovery.result;
        reviewedHead = await worktree.git.revParse("HEAD", { cwd: worktree.cwd });
      }
      const criteria = `.specs/${spec}/ACCEPTANCE_CRITERIA.md`;
      const workOptions = { cwd: worktree.cwd };
      const headText = async (name) => {
        const files = await worktree.git.run(["ls-tree", "--name-only", "HEAD", "--", name], workOptions);
        return files.stdout.trim() === "" ? "" : worktree.git.show("HEAD", name, workOptions);
      };
      const indexText = async (name) => {
        const files = await worktree.git.run(["ls-files", "--stage", "--", name], workOptions);
        return files.stdout.trim() === "" ? "" : (await worktree.git.run(["show", `:${name}`], workOptions)).stdout;
      };
      const before = coverageRegion(await headText(criteria));
      const baselineRepository = await readRepositorySpecs({ root: worktree.cwd });
      if (baselineRepository.error) throw new Error("Cannot read the canonical specification before merge");
      const baseline = buildKernelGraph(baselineRepository);
      if (!await noResetObstacles({ git: worktree.git, cwd: worktree.cwd, target: topicRef })) return failure(requestId, "SPEC_WORKTREE_DIRTY", "The topic merge would overwrite a local checkout path", { specSlug: spec });
      await worktree.git.run([
        "-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`,
        "merge", "--no-ff", "--no-commit", topicRef,
      ], workOptions);
      if (!(await worktree.git.revParse("MERGE_HEAD", workOptions).catch(() => null))) {
        return serviceSuccess("specBranch", requestId, { action: "merge", kind: "work", branch, spec, topic, commit: null, noop: true });
      }
      // A merge can add or update paths outside the scratch checkout's
      // materialized document scope. Keep those paths index-only so the
      // checkout snapshot verifies them without pretending they exist on disk.
      await markIndexOnlyPaths(worktree.git, worktree.cwd, spec, false);
      await clearNonMaterializedWorktreeFiles({ git: worktree.git, cwd: worktree.cwd, spec });
      const prefix = `.specs/${spec}/`;
      const indexed = await worktree.git.run(["ls-files", "-z", "--", prefix], workOptions);
      const indexedPaths = indexed.stdout.split("\u0000").filter(Boolean);
      const legacy = indexedPaths.filter((filename) =>
        filename.startsWith(prefix) && isLegacySpecificationDocument(filename.slice(prefix.length), spec));
      const gherkinPaths = GHERKIN_DOCUMENT_KINDS.map((kind) => `.specs/${spec}/${canonicalDocumentFilename(kind, spec)}`);
      const missing = gherkinPaths.filter((filename) => !indexedPaths.includes(filename));
      if (legacy.length > 0 || missing.length > 0) {
        await worktree.git.run(["merge", "--abort"], workOptions);
        return failure(requestId, "UNSUPPORTED_DOCUMENT", "Merge must remove legacy specification documents before updating the canonical branch", {
          findings: [...legacy, ...missing].map((filename) => ({ path: filename, message: "Migrate to the canonical Gherkin pair" })),
        });
      }
      const after = coverageRegion(await indexText(criteria));
      const topicHead = await worktree.git.revParse(topicRef, workOptions);
      const canonicalBdd = await readBddCoverageAuthority({ store, project, spec, topic: null, worktree: { ...worktree, head: reviewedHead } });
      // Only an explicitly recognized legacy canonical map may bypass a
      // journal. Pending, invalid and unavailable authority must never fall
      // back to the raw, potentially unconfirmed, Markdown section.
      let effectiveCoverage = ["trusted", "legacy"].includes(canonicalBdd.status) ? canonicalBdd.map : null;
      if (transferCoverage) {
        bddSourceAuthority = await readBddCoverageAuthority({ store, project, spec, topic, worktree: { ...worktree, head: topicHead } });
        if (!["trusted", "legacy", "missing"].includes(canonicalBdd.status) || bddSourceAuthority.status !== "trusted" ||
            canonicalJson(after.map) !== canonicalJson(bddSourceAuthority.map)) {
          await worktree.git.run(["merge", "--abort"], workOptions);
          return failure(requestId, "BDD_COVERAGE_PROTECTED", "The exact owner-approved BDD coverage for this topic is unavailable or differs from the merge", { retryable: false });
        }
        bddExpectedDigest = canonicalBdd.authorityDigest ?? null;
        effectiveCoverage = bddSourceAuthority.map;
        transferredCoverage = true;
      } else if (before.material !== after.material) {
        await worktree.git.run(["merge", "--abort"], { cwd: worktree.cwd });
        return failure(requestId, "BDD_COVERAGE_PROTECTED", "Merge changes the approved BDD coverage. Approve it as project owner on the canonical branch.");
      }
      const changedGherkin = await worktree.git.run(["diff", "--cached", "--name-only", "--", ...gherkinPaths], workOptions);
      if (changedGherkin.stdout.trim() !== "") {
        const parse = async (read, filename) => {
          const text = await read(filename);
          return text ? parseGherkinDocument({ path: filename, specSlug: spec, text }) : null;
        };
        const next = await Promise.all(gherkinPaths.map((filename) => parse(indexText, filename)));
        if (next.some((doc) => !doc || doc.diagnostics.length) || gherkinPairFindings(...next).length) {
          await worktree.git.run(["merge", "--abort"], workOptions);
          return failure(requestId, "VALIDATION_FAILED", "Merge must preserve a valid story and use case Gherkin pair");
        }
      }
      const repository = await readRepositorySpecs({ root: worktree.cwd });
      if (repository.error) throw new Error("Cannot read the merged specification");
      const resulting = buildKernelGraph(repository);
      if (!resulting.graph.valid) {
        await worktree.git.run(["merge", "--abort"], workOptions);
        return failure(requestId, "VALIDATION_FAILED", "Merged specification graph is invalid", {
          findings: resulting.diagnostics.filter(({ severity }) => severity === "ERROR"),
        });
      }
      if (transferredCoverage && !currentCoverageMap(effectiveCoverage, resulting.graph, spec)) {
        await worktree.git.run(["merge", "--abort"], workOptions);
        return failure(requestId, "BDD_COVERAGE_INCOMPLETE", "The topic's approved BDD map does not match the final merged examples");
      }
      const diff = await worktree.git.run(["diff", "--cached", "--name-status", "-z", "--find-renames"], workOptions);
      const parts = diff.stdout.split("\u0000");
      const renames = new Map();
      for (let index = 0; index < parts.length && parts[index];) {
        const status = parts[index++];
        const oldPath = parts[index++];
        if (status.startsWith("R")) renames.set(parts[index++], oldPath);
      }
      const introduced = introducedDefinitionFindings(baseline.diagnostics, resulting.diagnostics, renames);
      if (introduced.length) {
        await worktree.git.run(["merge", "--abort"], workOptions);
        return failure(requestId, "VALIDATION_FAILED", "Merge introduces malformed definitions or unresolved references", { findings: introduced });
      }
      const readyFindings = changedReadyCoverageFindings({
        baseline: baseline.graph, graph: resulting.graph, spec, proposed: after.map, approved: effectiveCoverage,
      });
      const tasksPath = `.specs/${spec}/TASKS.md`;
      const staged = await worktree.git.run(["diff", "--cached", "--name-only", "--", tasksPath], workOptions);
      if (staged.stdout.trim() !== "") {
        const findings = changedTaskCoverageFindings({ baseline: baseline.graph, graph: resulting.graph, spec, proposed: after.map, approved: effectiveCoverage });
        if (findings.length) {
          await worktree.git.run(["merge", "--abort"], workOptions);
          return failure(requestId, "BDD_COVERAGE_INCOMPLETE", "Merged task scope requires approved BDD coverage", { findings });
        }
      }
      const readmePath = `.specs/${spec}/README.md`;
      const beforeReadme = await headText(readmePath);
      let afterReadme = await indexText(readmePath);
      const beforeMetadata = parseSpecMetadata(beforeReadme), afterMetadata = parseSpecMetadata(afterReadme);
      const metadataIssue = specMetadataTransitionIssue(beforeMetadata, afterMetadata,
        { ownerResolution: role === "owner" && afterReadme !== beforeReadme, allowActiveVersionBump: true });
      if (metadataIssue) {
        await worktree.git.run(["merge", "--abort"], workOptions);
        return failure(requestId, "VALIDATION_FAILED", metadataIssue.message, { causeCode: metadataIssue.code, specSlug: spec });
      }
      const canonicalWorktree = { ...worktree, head: reviewedHead };
      const canonicalAuthority = await readSemanticReviewAuthority({ store, project, spec, topic: null, worktree: canonicalWorktree });
      const canonicalApproval = canonicalAuthority.status === "trusted" ? canonicalAuthority.map : null;
      let effectiveApproval = canonicalApproval;
      try {
        if (transferReviews) {
          if (canonicalAuthority.status === "unavailable") throw new Error("Canonical semantic review authority is unavailable");
          const topicAuthority = await readSemanticReviewAuthority({ store, project, spec, topic,
            worktree: { ...worktree, head: topicHead } });
          if (topicAuthority.status !== "trusted") throw new Error("No trusted owner review exists for the selected topic");
          const transfer = transferSemanticReviews({ graph: resulting.graph, files: repository.files, spec,
            approved: topicAuthority.map, canonicalApproved: canonicalApproval,
            fromScope: { project, spec, topic }, toScope: { project, spec, topic: null }, reviewer, withdrawals });
          if (!transfer.ok) throw new Error(transfer.message);
          effectiveApproval = transfer.map;
          semanticExpectedDigest = canonicalAuthority.digest ?? null;
          semanticSourceGuard = { kind: "semantic", scope: topicAuthority.scope, key: topicAuthority.key, expectedDigest: topicAuthority.digest };
          afterReadme = replaceSemanticReviewRegion(afterReadme, transfer.map);
          transferredReview = true;
        } else {
          afterReadme = restoreCanonicalReviewBlock(afterReadme, beforeReadme);
        }
      } catch (error) {
        await worktree.git.run(["merge", "--abort"], workOptions);
        return failure(requestId, "SEMANTIC_REVIEW_REQUIRED", String(error?.message ?? error), {
          fix: { tool: "spec_patch", arguments: { intent: "reviewSemantic", project, spec, topic, dryRun: true } },
        });
      }
      if (afterReadme !== await indexText(readmePath)) {
        await writeFile(path.join(worktree.cwd, ...readmePath.split("/")), afterReadme, "utf8");
        await worktree.git.add([readmePath], workOptions);
      }
      // A verified preservation-only migration may retain existing ready or
      // ACTIVE state. The authority is the confirmed service receipt, never a
      // Git trailer: source tree, topic HEAD/tree and final staged tree must
      // all be exact, so intervening changes cannot inherit the exemption.
      let preservationOnly = false;
      if (!transferReviews && !transferCoverage) {
        const specPath = `.specs/${spec}`;
        const topicTree = await worktree.git.objectId(topicHead, specPath, workOptions).catch(() => null);
        let receipt;
        try {
          receipt = topicTree && await trustedPreservedMigration({ store, project,
            repository: repositoryBindingId(worktree.repoUrl), spec, topic, head: topicHead, tree: topicTree, strict: true });
        } catch (error) {
          await worktree.git.run(["merge", "--abort"], workOptions);
          return failure(requestId, "PRESERVATION_STORE_UNAVAILABLE", "The preservation receipt store is unavailable; retry the merge", {
            causeCode: error?.code ?? null, retryable: true, specSlug: spec,
          });
        }
        if (receipt) {
          const [sourceTree, canonicalTree, indexRoot] = await Promise.all([
            worktree.git.objectId(receipt.baseCommit, specPath, workOptions).catch(() => null),
            worktree.git.objectId(reviewedHead, specPath, workOptions).catch(() => null),
            worktree.git.run(["write-tree"], workOptions).then((result) => result.stdout.trim()).catch(() => null),
          ]);
          const mergedTree = indexRoot && await worktree.git.objectId(indexRoot, specPath, workOptions).catch(() => null);
          preservationOnly = Boolean(sourceTree && sourceTree === canonicalTree && mergedTree === topicTree);
        }
      }
      if (readyFindings.length && !preservationOnly) {
        await worktree.git.run(["merge", "--abort"], workOptions);
        return failure(requestId, "BDD_COVERAGE_INCOMPLETE", "Merged examples require current approval", { findings: readyFindings });
      }
      const files = repository.files.map((file) => file.path === readmePath ? { ...file, bytes: Buffer.from(afterReadme, "utf8") } : file);
      let previousTargets, currentTargets;
      try {
        previousTargets = semanticReviewTargets({ graph: baseline.graph, files: baselineRepository.files, spec });
        currentTargets = semanticReviewTargets({ graph: resulting.graph, files, spec });
      } catch (error) {
        await worktree.git.run(["merge", "--abort"], workOptions);
        return failure(requestId, "SEMANTIC_REVIEW_UNAVAILABLE", String(error?.message ?? error));
      }
      const previousHashes = new Map(previousTargets.map((target) => [target.id, target.sha256]));
      const currentHashes = new Map(currentTargets.map((target) => [target.id, target.sha256]));
      const oldTasks = new Map(baseline.graph.nodes.filter((node) => node.specSlug === spec && node.kind === "TASK")
        .map((node) => [node.canonicalId, node]));
      const requiredTaskTargets = new Set();
      for (const task of resulting.graph.nodes.filter((node) => node.specSlug === spec && node.kind === "TASK")) {
        const old = oldTasks.get(task.canonicalId);
        const status = task.attributes?.status;
        const active = ["ready", "in-progress"].includes(status);
        const transition = ["ready", "in-progress", "done"].includes(status) && old?.attributes?.status !== status;
        const added = !old;
        if (added && transition) {
          await worktree.git.run(["merge", "--abort"], workOptions);
          return failure(requestId, "SEMANTIC_REVIEW_REQUIRED", "Create the task as todo first, review the saved draft, then mark it ready", {
            causeCode: "REVIEW_DRAFT_FIRST", task: task.localId,
          });
        }
        const current = taskSemanticDependencies({ graph: resulting.graph, spec, task, approved: effectiveCoverage });
        const previous = old ? taskSemanticDependencies({ graph: baseline.graph, spec, task: old, approved: before.map }) : { ids: [] };
        const dependencyIds = new Set([...previous.ids, ...current.ids]);
        const changed = [...dependencyIds].some((id) => previousHashes.get(id) !== currentHashes.get(id));
        // A historical done task remains a fact. It does not block a draft
        // update merely because one of its former dependencies changed.
        if (preservationOnly || !(added || transition || (active && changed))) continue;
        const coverageFindings = taskCoverageFindings({ graph: resulting.graph, spec, requirements: current.requirements,
          scope: current.scope, proposed: after.map, approved: effectiveCoverage });
        if (coverageFindings.length) {
          await worktree.git.run(["merge", "--abort"], workOptions);
          return failure(requestId, "BDD_COVERAGE_INCOMPLETE", "The task's linked outcomes require current owner-approved BDD coverage", {
            findings: coverageFindings.map((finding) => ({ task: task.localId, ...finding })),
          });
        }
        for (const id of dependencyIds) requiredTaskTargets.add(id);
        if (added && !transition) requiredTaskTargets.delete(task.canonicalId);
      }
      if (requiredTaskTargets.size) {
        const findings = missingSemanticReviews({ graph: resulting.graph, files, spec, approved: effectiveApproval,
          scope: { project, spec, topic: null } }).filter((finding) => !finding.id || requiredTaskTargets.has(finding.id));
        if (findings.length) {
          await worktree.git.run(["merge", "--abort"], workOptions);
          return failure(requestId, "SEMANTIC_REVIEW_REQUIRED", "An owner must review the task's current linked content before merging", {
            findings, fix: { tool: "spec_patch", arguments: { intent: "reviewSemantic", project, spec, topic, dryRun: true } },
          });
        }
      }
      const readyShape = (node) => canonicalJson({ path: node.span.path, tags: node.attributes.tags, pickles: node.attributes.pickles });
      const previousReady = new Map(baseline.graph.nodes.filter((node) => node.specSlug === spec && node.kind === "SCENARIO" && node.attributes.ready)
        .map((node) => [node.localId, readyShape(node)]));
      const changedReady = resulting.graph.nodes.some((node) => node.specSlug === spec && node.kind === "SCENARIO" &&
        node.attributes.ready && previousReady.get(node.localId) !== readyShape(node));
      if (!preservationOnly && (afterMetadata.status.value === "ACTIVE" || changedReady)) {
        const findings = missingSemanticReviews({ graph: resulting.graph, files, spec, approved: effectiveApproval,
          scope: { project, spec, topic: null } });
        if (findings.length) {
          await worktree.git.run(["merge", "--abort"], workOptions);
          return failure(requestId, "SEMANTIC_REVIEW_REQUIRED", "An owner must review the merged content before it becomes ACTIVE or spec-ready", {
            findings, fix: { tool: "spec_patch", arguments: { intent: "reviewSemantic", project, spec, topic, dryRun: true } },
          });
        }
      }
      if ((beforeMetadata.status.value === "ACTIVE" || beforeMetadata.status.normalizedValue === "ACTIVE") || afterMetadata.status.value === "ACTIVE") {
        if (typeof requestId !== "string" || /[\r\n\u0000]/u.test(requestId)) {
          await worktree.git.run(["merge", "--abort"], workOptions);
          return failure(requestId, "INVALID_REQUEST", "ACTIVE merge requestId must be a single line", { parameter: "requestId" });
        }
        if (typeof publish?.inspectMigration !== "function") {
          await worktree.git.run(["merge", "--abort"], workOptions);
          return failure(requestId, "PUBLICATION_LEDGER_UNAVAILABLE", "ACTIVE merge requires an available publication ledger");
        }
        publication = await publish.inspectMigration({
          project, spec, worktree: { ...worktree, head: reviewedHead }, role, allowStatusChange: true,
          requestHash: sha256(canonicalJson({ project, spec, topic, requestId, expectedHead: reviewedHead, version: authoredField(afterReadme, "Version") })),
          operations: [{ kind: "replace_document", document: "README.md", content: afterReadme }],
        });
        if (!publication.ok) {
          await worktree.git.run(["merge", "--abort"], workOptions);
          return failure(requestId, "VALIDATION_FAILED", publication.message, { causeCode: publication.code, specSlug: spec });
        }
      }
      hasTransfer = transferredReview || transferredCoverage;
      reviewTransferHash = hasTransfer ? semanticTransferRequestHash({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage, withdrawals }) : null;
      const mergeMessage = commitMessage({ subject: `merge ${branch}`, trailers: { "Spec-Author": login ?? "service",
        ...(hasTransfer ? { "Spec-Semantic-Transfer-Reviewer": reviewer, "Spec-Semantic-Transfer-Request-Id": String(requestId ?? ""),
          "Spec-Semantic-Transfer-Request-Hash": reviewTransferHash } : {}),
        ...(publication?.active ? { "Spec-Migration-Merge-Version": publication.version, "Spec-Migration-Merge-Request-Id": String(requestId ?? "") } : {}) } });
      if (hasTransfer) {
        const scope = authorityScope({ project, spec, topic: null, worktree });
        const stagedTree = (await worktree.git.run(["write-tree"], workOptions)).stdout.trim();
        if (!await claimTransfer(scope, reviewTransferHash)) return failure(requestId, "AUTHORITY_RUNNER_UNAVAILABLE", "Another exact transfer is pending for this specification", { retryable: false });
        await protectTransferObject({ worktree, requestHash: reviewTransferHash, kind: "tree", object: stagedTree });
        const intent = { schema: "omp-spec-kit/branch-transfer@1", state: "prepared", scope, requestHash: reviewTransferHash, reviewer,
          sourceTopic: topic, baseCommit: reviewedHead, sourceCommit: topicHead, stagedTree, transferReviews, transferCoverage, withdrawals,
          semanticExpectedDigest, semanticSourceGuard, bddExpectedDigest, bddSourceDigest: bddSourceAuthority?.authorityDigest ?? null,
          publicationVersion: publication?.active ? publication.version : null, message: mergeMessage };
        const prepared = await store.compareAndSetScopedAuthority("branch-transfer", scope, reviewTransferHash, null, intent);
        if (!prepared.ok) {
          await worktree.git.run(["merge", "--abort"], workOptions);
          return failure(requestId, "AUTHORITY_RUNNER_UNAVAILABLE", "The exact transfer intent could not be saved before commit", { retryable: true });
        }
      }
      await worktree.git.run([
        "-c", `user.name=${identity.name}`,
        "-c", `user.email=${identity.email}`,
        "commit", "--no-edit", "-m", mergeMessage,
      ], { cwd: worktree.cwd });
      const commit = await worktree.git.revParse("HEAD", { cwd: worktree.cwd });
      mergeCommit = commit;
      if (hasTransfer) await protectTransferObject({ worktree, requestHash: reviewTransferHash, kind: "commit", object: commit });
      else if (publication?.active) {
        const ref = preparedPublicationRef({ project, spec, topic, requestId, baseCommit: reviewedHead, topicHead });
        await protectPublicationCommit({ worktree, ref, commit });
      }
      mergeWorktreeDigest = await protectedWorktreeDigest({ git: worktree.git, cwd: worktree.cwd, spec });
      if (!mergeWorktreeDigest) return failure(requestId, "SPEC_WORKTREE_DIRTY", "The merged checkout cannot be verified; preserve it before retrying", { specSlug: spec, commit });
      if (hasTransfer) {
        const scope = authorityScope({ project, spec, topic: null, worktree });
        const prepared = await store.getScopedAuthority("branch-transfer", scope, reviewTransferHash);
        if (prepared.status !== "present" || prepared.value?.state !== "prepared" || prepared.value?.baseCommit !== reviewedHead) {
          return failure(requestId, "AUTHORITY_RUNNER_UNAVAILABLE", "The transfer intent changed before the checkout snapshot was saved", { retryable: false, commit });
        }
        const recorded = await store.compareAndSetScopedAuthority("branch-transfer", scope, reviewTransferHash, prepared.digest,
          { ...prepared.value, worktreeCommit: commit, worktreeDigest: mergeWorktreeDigest });
        if (!recorded.ok) return failure(requestId, "AUTHORITY_RUNNER_UNAVAILABLE", "The checkout snapshot could not be saved before push", { retryable: true, commit });
      }
      if (publication?.active) {
        ownedPublicationTag = await createOwnedPublicationTag({ git: worktree.git, cwd: worktree.cwd, project, spec, version: publication.version, commit, identity });
        publicationTree = await worktree.git.objectId(commit, `.specs/${spec}`, { cwd: worktree.cwd });
        publicationRequestHash = sha256(canonicalJson({ project, spec, topic, requestId, expectedHead: reviewedHead, version: publication.version }));
        protectedTag = await protectPublicationTag({ tag: { ...ownedPublicationTag, ...mirrorRefControl(worktree) }, requestHash: publicationRequestHash });
        publicationReservation = await publish.reserveMigrationPublication({ project, spec, publication, metadata: {
          requestHash: publicationRequestHash,
          commitSha: mergeCommit, tagObject: ownedPublicationTag.object, digest: publicationTree, expectedHead: reviewedHead, repoUrl: worktree.repoUrl, repoBranch: canonical,
        } });
        if (!publicationReservation.ok) throw Object.assign(new Error(publicationReservation.message), { causeCode: publicationReservation.code });
        preserveProtection = true;
      }
      const scope = authorityScope({ project, spec, topic: null, worktree });
      const targetTree = hasTransfer ? await worktree.git.objectId(commit, `.specs/${spec}`, workOptions) : null;
      const authorityTag = hasTransfer && publication?.active ? { ref: ownedPublicationTag.ref, object: ownedPublicationTag.object } : null;
      const runPipeline = async (lease = null) => {
        let coverageReservation = null;
        if (transferredCoverage) {
          const sourceTree = await worktree.git.objectId(topicHead, `.specs/${spec}`, workOptions);
          coverageReservation = { store, worktree, lease, ...scope, requestHash: reviewTransferHash, reviewer,
            sourceTopic: topic, sourceCommit: topicHead, sourceTree, sourceAuthorityDigest: bddSourceAuthority.authorityDigest,
            baseCommit: reviewedHead, targetCommit: commit, targetTree, expectedDigest: bddExpectedDigest };
          const reserved = await reserveBddTransfer(coverageReservation);
          if (!reserved.ok) return failure(requestId, "BDD_COVERAGE_UNAVAILABLE", "The BDD transfer could not be reserved; retain the checkout and retry the same owner request", { causeCode: reserved.code, retryable: true, commit });
        }
        if (transferredReview) {
          const reserved = await reserveSemanticReview({ store, project, spec, topic: null, worktree, requestHash: reviewTransferHash,
            reviewer, baseCommit: reviewedHead, targetCommit: commit, targetTree, expectedDigest: semanticExpectedDigest,
            sourceGuard: semanticSourceGuard, sourceHead: topicHead, lease });
          if (!reserved.ok) {
            return failure(requestId, "SEMANTIC_REVIEW_UNAVAILABLE", "The merge review could not be reserved; retry the same owner transfer", {
              causeCode: reserved.code, retryable: true, commit,
            });
          }
        }
        const push = async () => {
          if (publication?.active) {
            const atomicTag = ownedPublicationTag;
            await removeOwnedPublicationTag(ownedPublicationTag);
            ownedPublicationTag = null;
            await pushBranchAndPublicationTag({ git: worktree.git, cwd: worktree.cwd, branch: canonical, expectedHead: reviewedHead, tag: atomicTag });
          } else {
            await worktree.git.run(["push", `--force-with-lease=refs/heads/${canonical}:${reviewedHead}`, "origin", `HEAD:refs/heads/${canonical}`], workOptions);
          }
        };
        if (lease) {
          if (publication?.active) {
            await removeOwnedPublicationTag(ownedPublicationTag);
            ownedPublicationTag = null;
          }
          await lease.runBoundedPush({ git: worktree.git, cwd: worktree.cwd });
        } else await push();
        if (transferredCoverage) {
          const confirmed = await confirmBddTransfer({ store, ...scope, requestHash: reviewTransferHash, reviewer, worktree, lease });
          if (!confirmed.ok) return failure(requestId, "BDD_COVERAGE_UNAVAILABLE", "Merge reached Git but its BDD authority was not confirmed; retry the same owner transfer", { causeCode: confirmed.code, retryable: true, commit });
        }
        if (transferredReview) {
          const recorded = await confirmSemanticReview({ store, project, spec, topic: null, worktree, requestHash: reviewTransferHash, reviewer, lease });
          if (!recorded.ok) return failure(requestId, "SEMANTIC_REVIEW_UNAVAILABLE", "Merge reached Git but its review authority was not confirmed; retry the same owner transfer", { causeCode: recorded.code, retryable: true, commit });
        }
        if (publication?.active) {
          if (!commitReservation()) return failure(requestId, "PUBLISHED_LEDGER_UNCONFIRMED", "Merge reached Git, but the publication ledger is not yet confirmed; retry after recovery", { retryable: true, specSlug: spec });
          const confirmed = await publish.confirmMigrationPublication({ project, spec, version: publication.version, commit, requestHash: publicationRequestHash });
          if (!confirmed.ok) return failure(requestId, "PUBLISHED_LEDGER_UNCONFIRMED", "Merge reached Git, but the publication ledger is not yet confirmed; retry after recovery", { retryable: true, specSlug: spec });
          protectedTag = null; preserveProtection = false;
        }
        if (hasTransfer && !await releaseTransfer(scope, reviewTransferHash)) {
          return failure(requestId, "BRANCH_TRANSFER_UNAVAILABLE", "Merge reached Git but its pending transfer slot could not be released", { retryable: true, commit });
        }
        return null;
      };
      const interrupted = hasTransfer
        ? await withAuthorityRunnerLease({ store, scope, requestHash: reviewTransferHash,
          ref: `refs/heads/${canonical}`, baseCommit: reviewedHead, targetCommit: commit, targetTree, worktree, tag: authorityTag }, runPipeline)
        : await runPipeline();
      if (interrupted) return interrupted;
      await worktree.git.run(["push", `--force-with-lease=refs/heads/${branch}:${topicHead}`, "origin", `:refs/heads/${branch}`], { cwd: worktree.cwd }).catch((error) => {
        logger(`merged ${branch} but could not delete the work branch: ${error.message}`);
      });
      await mounts.ensureRepo(project);
      await mounts.refreshProject(project);
      audit({ login, role, project, op: "spec-branch-merge", spec, result: `ok:${branch}:${commit.slice(0, 12)}` });
      await publish?.publishSpec(project, spec).catch((error) => logger(`publish after merge failed: ${error.message}`));
      projection?.syncNow();
      logger(`merged ${branch} into ${canonical} at ${commit.slice(0, 12)}`);
      return serviceSuccess("specBranch", requestId, { action: "merge", kind: "work", branch, spec, topic, commit });
    } catch (error) {
      if (typeof error?.code === "string" && error.code.startsWith("AUTHORITY_RUNNER_")) {
        // A pushing lease is deliberately retained for explicit reconciliation;
        // do not infer failure from a lost connection or discard the tag guard.
        if (publicationReservation?.ok) publicationReservation = null;
        preserveProtection = true;
        return failure(requestId, error.code, error.message, { retryable: false, phase: error.phase ?? null,
          host: error.host ?? null, pid: error.pid ?? null, ref: error.ref ?? null,
          baseCommit: error.baseCommit ?? null, targetCommit: error.targetCommit ?? null, action: error.action ?? null });
      }
      if (hasTransfer && mergeCommit) {
        // The prepared commit and any partially acquired authority/publication
        // reservations belong to the exact request. Never reset them merely
        // because an error occurred before the push was started.
        if (publicationReservation?.ok) publicationReservation = null;
        preserveProtection = true;
        return failure(requestId, "AUTHORITY_RUNNER_UNAVAILABLE", `The prepared transfer stopped before confirmation; retry or cancel the same owner request: ${String(error?.message ?? error).split("\n")[0]}`, {
          retryable: true, commit: mergeCommit, causeCode: error?.code ?? null,
        });
      }
      if (publicationReservation?.ok) await worktree.git.runBounded(["merge", "--abort"], { cwd: worktree.cwd, timeoutMs: 2_000 }).catch(() => {});
      else await worktree.git.run(["merge", "--abort"], { cwd: worktree.cwd }).catch(() => {});
      if (publication?.active && mergeCommit && reviewedHead) {
        if (publicationReservation?.ok) {
          let observed = null;
          try {
            const tagRef = `refs/tags/${publishTagName(project, spec, publication.version)}`;
            const probe = await worktree.git.runBounded(["ls-remote", "origin", `refs/heads/${canonical}`, `${tagRef}*`], { cwd: worktree.cwd, timeoutMs: 5_000 });
            observed = new Map(probe.stdout.split(/\r?\n/u).filter(Boolean).map((line) => { const [sha, ref] = line.split("\t"); return [ref, sha]; }));
            const remoteTag = observed.get(`${tagRef}^{}`) ?? observed.get(tagRef) ?? null;
            if (observed.get(`refs/heads/${canonical}`) === mergeCommit && remoteTag === mergeCommit) {
              if (!commitReservation()) return failure(requestId, "PUBLISHED_LEDGER_UNCONFIRMED", "Merge reached Git, but the publication ledger is not yet confirmed; retry after recovery", { retryable: true, specSlug: spec });
              const confirmed = await publish.confirmMigrationPublication({ project, spec, version: publication.version, commit: mergeCommit, requestHash: publicationRequestHash });
              if (confirmed.ok) { protectedTag = null; preserveProtection = false; return serviceSuccess("specBranch", requestId, { action: "merge", kind: "work", branch, spec, topic, commit: mergeCommit }); }
              return failure(requestId, "PUBLISHED_LEDGER_UNCONFIRMED", "Merge reached Git, but the publication ledger is not yet confirmed; retry after recovery", { retryable: true, specSlug: spec });
            }
            if (remoteTag === mergeCommit) observed = null;
          } catch {}
          if (!observed) {
            publicationReservation = null; // retain durable reservation for recovery
            return failure(requestId, "PUBLISHED_LEDGER_UNCONFIRMED", "Git outcome is unknown; retry to reconcile the publication ledger", { retryable: true, specSlug: spec });
          }
          publicationReservation.rollback();
          publicationReservation = null;
          preserveProtection = false;
          await removePublicationProtection(protectedTag);
          protectedTag = null;
        }
        const remote = await mounts.ensureRepo(project, { fetch: true, strict: true }).then(() => worktree.git.revParse(canonicalRef, { cwd: worktree.cwd })).catch(() => null);
        if (remote === mergeCommit) {
          const confirmed = await publish.confirmMigrationPublication({ project, spec, version: publication.version, commit: mergeCommit, requestHash: publicationRequestHash });
          if (confirmed.ok) { protectedTag = null; preserveProtection = false; return serviceSuccess("specBranch", requestId, { action: "merge", kind: "work", branch, spec, topic, commit: mergeCommit }); }
          return failure(requestId, "PUBLISHED_LEDGER_UNCONFIRMED", "Merge reached Git, but the publication ledger is not yet confirmed; retry after recovery", { retryable: true, specSlug: spec });
        }
        // The rejected commit is in the detached operation checkout.  Keep it
        // for reconciliation; the managed checkout was never changed.
      }
      if (/conflict|CONFLICT|Automatic merge failed/u.test(String(error?.message ?? error))) {
        return failure(requestId, "MERGE_CONFLICT", `merging ${branch} into ${canonical} conflicts; resolve it on the work branch`, { retryable: false });
      }
      return failure(requestId, "GIT_MERGE_FAILED", `merge failed: ${String(error?.message ?? error).split("\n")[0]}`, { retryable: true });
    } finally {
      try {
        if (protectedTag?.created && !preserveProtection) await removePublicationProtection(protectedTag);
      } finally {
        await removeOwnedPublicationTag(ownedPublicationTag);
      }
    }
  }

  async function cancelTransfer({ project, spec, topic, requestId, role, reviewer, transferReviews, transferCoverage, withdrawals }) {
    if (role !== "owner" || !reviewer) return failure(requestId, "FORBIDDEN_ROLE", "Only the original project owner may cancel a transfer");
    if (!topic || (!transferReviews && !transferCoverage) || typeof requestId !== "string" || !requestId ||
        requestId.length > 256 || /[\r\n\u0000]/u.test(requestId)) {
      return failure(requestId, "INVALID_REQUEST", "Provide the original topic, requestId and transfer options");
    }
    const mount = await mounts.ensureRepo(project, { fetch: true, strict: true });
    const scope = authorityScope({ project, spec, topic: null, worktree: mount });
    const requestHash = semanticTransferRequestHash({ project, spec, topic, requestId, reviewer, transferReviews, transferCoverage, withdrawals });
    let intent;
    try {
      intent = await store?.getScopedAuthority?.("branch-transfer", scope, requestHash);
    } catch {
      return failure(requestId, "BRANCH_TRANSFER_UNAVAILABLE", "The transfer store is unavailable; retry cancellation", { retryable: true });
    }
    if (!intent || !["present", "missing"].includes(intent.status)) {
      return failure(requestId, "BRANCH_TRANSFER_UNAVAILABLE", "The transfer store is unavailable; retry cancellation", { retryable: true });
    }
    const saved = intent.value;
    if (intent.status !== "present" || saved?.schema !== "omp-spec-kit/branch-transfer@1" ||
        canonicalJson(saved.scope) !== canonicalJson(scope) || saved.requestHash !== requestHash || saved.reviewer !== reviewer ||
        saved.sourceTopic !== topic || saved.transferReviews !== transferReviews || saved.transferCoverage !== transferCoverage ||
        canonicalJson(saved.withdrawals) !== canonicalJson(withdrawals) || !["prepared", "cancelling", "cancelled"].includes(saved.state)) {
      return failure(requestId, "BRANCH_TRANSFER_NOT_FOUND", "No transfer matches this owner and exact original request", { retryable: false });
    }
    const incompleteRetirement = await pendingRetirementDetails({ mount, branch: specBranchName(spec), project, spec });
    if (incompleteRetirement.pending) {
      const expectedRef = `refs/omp-spec-kit/cancelled/${requestHash}`;
      const refCommit = saved.recoveryRef === expectedRef && saved.targetCommit
        ? await mount.git.revParse(expectedRef, { cwd: mount.mirrorDir }).catch(() => null) : null;
      return incompleteRetirementFailure(requestId, spec, incompleteRetirement, {
        ...(refCommit && refCommit === saved.targetCommit ? { recoveryRef: expectedRef, commit: refCommit } : {}), expectedBase: saved.baseCommit,
        transferCancelled: saved.state === "cancelled",
      });
    }
    const worktree = await mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
    if (repositoryBindingId(worktree.repoUrl) !== scope.repository) return failure(requestId, "SPEC_WORKTREE_STATE_UNKNOWN", "The checkout repository changed; preserve it for manual reconciliation", { retryable: false });
    const { git, cwd } = worktree;
    const runner = await store.getScopedAuthority("authority-runner", scope, requestHash);
    const pending = runner.value;
    if (runner.status === "missing" && !saved.worktreeCommit && ["prepared", "cancelled"].includes(saved.state)) {
      // The process can stop after recording the reviewed staged tree but
      // before creating its commit/runner. Cancel that exact intent with an
      // atomic guard against a concurrent runner or authority reservation.
      if (saved.state === "cancelled" && saved.stagedCancellation) {
        if (!await releaseTransfer(scope, requestHash)) return failure(requestId, "BRANCH_TRANSFER_UNAVAILABLE", "The pending transfer slot could not be released", { retryable: true });
        return serviceSuccess("specBranch", requestId, { action: "cancelTransfer", spec, topic,
          commit: saved.stagedCancellation.commit, recoveryRef: saved.stagedCancellation.recoveryRef,
          ...await cancellationCheckoutDetails({ git, cwd, baseCommit: saved.baseCommit }) });
      }
      const treeRef = `refs/omp-spec-kit/prepared-transfer/${requestHash}/tree`;
      const commitRef = `refs/omp-spec-kit/prepared-transfer/${requestHash}/commit`;
      const tree = await git.revParse(treeRef, { cwd }).catch(() => null);
      const commit = await git.revParse(commitRef, { cwd }).catch(() => null);
      if (!tree || tree !== saved.stagedTree) return failure(requestId, "BRANCH_TRANSFER_CONFLICT", "The staged transfer protection is unavailable", { retryable: false });
      const refs = [`refs/heads/${specBranchName(spec)}`, `refs/heads/${specWorkBranchName(spec, topic)}`];
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const live = await git.lsRemote(refs[0], { cwd });
        const source = await git.lsRemote(refs[1], { cwd });
        if (live.get(refs[0]) !== saved.baseCommit || source.get(refs[1]) !== saved.sourceCommit) {
          return failure(requestId, "BRANCH_TRANSFER_REMOTE_CHANGED", "The staged transfer's source or canonical branch changed", { retryable: false });
        }
      }
      const stagedCancellation = { commit, recoveryRef: commit ? commitRef : treeRef };
      const stopped = await store.compareAndSetScopedAuthorityWithGuards({ kind: "branch-transfer", scope, key: requestHash,
        expectedDigest: intent.digest, value: { ...saved, state: "cancelled", stagedCancellation }, guards: [
          { kind: "authority-runner", scope, key: requestHash, expectedDigest: null },
          { kind: "semantic-transfer", scope, key: requestHash, expectedDigest: null },
          { kind: "bdd-transfer", scope, key: requestHash, expectedDigest: null },
        ] });
      if (!stopped.ok) return failure(requestId, "BRANCH_TRANSFER_CONFLICT", "A transfer runner or authority reservation appeared during cancellation", { retryable: true });
      if (!await releaseTransfer(scope, requestHash)) return failure(requestId, "BRANCH_TRANSFER_UNAVAILABLE", "Cancellation finished but its pending transfer slot could not be released", { retryable: true, recoveryRef: stagedCancellation.recoveryRef });
      return serviceSuccess("specBranch", requestId, { action: "cancelTransfer", spec, topic, ...stagedCancellation,
        ...await cancellationCheckoutDetails({ git, cwd, baseCommit: saved.baseCommit }) });
    }
    if (runner.status !== "present" || pending?.ref !== `refs/heads/${specBranchName(spec)}` || pending.baseCommit !== saved.baseCommit ||
        !pending.targetCommit || !pending.targetTree) return failure(requestId, "AUTHORITY_RUNNER_UNAVAILABLE", "The transfer runner is unavailable; keep the checkout for recovery", { retryable: false });
    if (saved.publicationVersion
      ? pending.tag?.ref !== `refs/tags/${publishTagName(project, spec, saved.publicationVersion)}`
      : pending.tag !== null) return failure(requestId, "BRANCH_TRANSFER_CONFLICT", "The transfer runner's publication tag does not match the owner intent");
    if (pending.state === "held" && pending.phase === "pushing") return failure(requestId, "AUTHORITY_RUNNER_RECONCILE_REQUIRED", "A Git push may still be in flight; do not cancel it blindly", {
      retryable: false, phase: pending.phase, host: pending.host, pid: pending.pid, ref: pending.ref, baseCommit: pending.baseCommit,
      targetCommit: pending.targetCommit, action: "Establish on the recorded host that the runner and Git push child have stopped, then reconcile the exact remote branch and tag.",
    });
    try {
      const options = { cwd };
      return await withAuthorityRunnerLease({ store, scope, requestHash, ref: pending.ref, baseCommit: pending.baseCommit,
        targetCommit: pending.targetCommit, targetTree: pending.targetTree, worktree, tag: pending.tag }, async (lease) => {
        const [parent, source, rootTree, targetTree] = await Promise.all([
          git.revParse(`${pending.targetCommit}^1`, options), git.revParse(`${pending.targetCommit}^2`, options),
          git.revParse(`${pending.targetCommit}^{tree}`, options), git.objectId(pending.targetCommit, `.specs/${spec}`, options),
        ]);
        if (parent !== saved.baseCommit || source !== saved.sourceCommit || rootTree !== saved.stagedTree || targetTree !== pending.targetTree) {
          return failure(requestId, "BRANCH_TRANSFER_CONFLICT", "The preserved merge differs from its service-owned intent", { retryable: false });
        }
        const remoteIsBase = async () => (await git.lsRemote(pending.ref, options)).get(pending.ref) === pending.baseCommit;
        if (!await remoteIsBase() || !await remoteIsBase()) return failure(requestId, "BRANCH_TRANSFER_REMOTE_CHANGED", "The canonical branch is no longer at the original base; reconcile before cancellation", { retryable: false });
        if (pending.tag) {
          const tags = await git.lsRemote(`${pending.tag.ref}*`, options);
          if (tags.has(pending.tag.ref)) return failure(requestId, "BRANCH_TRANSFER_REMOTE_CHANGED", "A publication tag already exists; reconcile before cancellation", { retryable: false });
        }
        const recoveryRef = `refs/omp-spec-kit/cancelled/${requestHash}`;
        const existing = await git.revParse(recoveryRef, options).catch(() => null);
        if (existing && existing !== pending.targetCommit) return failure(requestId, "BRANCH_TRANSFER_CONFLICT", "The recovery ref already points at another commit");
        if (!existing) await git.run(["update-ref", recoveryRef, pending.targetCommit, "0".repeat(pending.targetCommit.length)], options);
        let current = await store.getScopedAuthority("branch-transfer", scope, requestHash);
        if (current.status !== "present" || current.value?.reviewer !== reviewer) return failure(requestId, "BRANCH_TRANSFER_CONFLICT", "The owner intent changed during cancellation");
        if (current.value.state === "prepared") {
          const marked = await store.compareAndSetScopedAuthority("branch-transfer", scope, requestHash, current.digest,
            { ...current.value, state: "cancelling", recoveryRef, targetCommit: pending.targetCommit });
          if (!marked.ok) return failure(requestId, "BRANCH_TRANSFER_CONFLICT", "Could not reserve cancellation; retry the same request");
          current = await store.getScopedAuthority("branch-transfer", scope, requestHash);
        }
        if (current.value?.recoveryRef !== recoveryRef || current.value?.targetCommit !== pending.targetCommit) {
          return failure(requestId, "BRANCH_TRANSFER_CONFLICT", "The cancellation belongs to a different commit");
        }
        if (transferReviews) {
          const reservation = await readSemanticReviewReservation({ store, project, spec, topic: null, worktree, requestHash });
          if (reservation.status === "unavailable") return failure(requestId, "SEMANTIC_REVIEW_UNAVAILABLE", "Cannot inspect the semantic reservation", { retryable: true });
          if (reservation.status === "present") {
            const cancelled = await cancelSemanticReview({ store, project, spec, topic: null, worktree, requestHash, reviewer, lease });
            if (!cancelled.ok) return failure(requestId, "SEMANTIC_REVIEW_UNAVAILABLE", "The semantic reservation could not be cancelled; retry this exact request", { causeCode: cancelled.code, retryable: true, recoveryRef });
          }
        }
        if (transferCoverage) {
          const reservation = await store.getScopedAuthority("bdd-transfer", scope, requestHash);
          if (reservation.status === "unavailable") return failure(requestId, "BDD_COVERAGE_UNAVAILABLE", "Cannot inspect the BDD reservation", { retryable: true });
          if (reservation.status === "present") {
            const cancelled = await cancelBddTransfer({ ...reservation.value, store, worktree, lease });
            if (!cancelled.ok) return failure(requestId, "BDD_COVERAGE_UNAVAILABLE", "The BDD reservation could not be cancelled; retry this exact request", { causeCode: cancelled.code, retryable: true, recoveryRef });
          }
        }
        if (saved.publicationVersion && pending.tag) {
          const publicationHash = sha256(canonicalJson({ project, spec, topic, requestId, expectedHead: pending.baseCommit, version: saved.publicationVersion }));
          const publication = publish?.findMigrationReservation?.({ project, spec, requestHash: publicationHash });
          if (publication) {
            if (publication.commitSha !== pending.targetCommit || publication.expectedHead !== pending.baseCommit || publication.tagObject !== pending.tag.object ||
                publication.digest !== pending.targetTree || publication.repoUrl !== worktree.repoUrl || publication.repoBranch !== specBranchName(spec) ||
                !await remoteIsBase() || (await git.lsRemote(`${pending.tag.ref}*`, options)).has(pending.tag.ref) ||
                !store.releasePublicationReservation(`${project}/${spec}`, saved.publicationVersion, publication.token)) {
              return failure(requestId, "PUBLICATION_RECOVERY_REQUIRED", "The publication reservation changed during cancellation", { retryable: true, recoveryRef });
            }
          }
          await removePublicationProtection({ ref: publicationProtectionRef(publicationHash), object: pending.tag.object, git, cwd });
        }
        current = await store.getScopedAuthority("branch-transfer", scope, requestHash);
        if (current.value?.state !== "cancelled") {
          const finished = await store.compareAndSetScopedAuthority("branch-transfer", scope, requestHash, current.digest,
            { ...current.value, state: "cancelled" });
          if (!finished.ok) return failure(requestId, "BRANCH_TRANSFER_CONFLICT", "Cancellation could not be finalized; retry the exact request", { retryable: true, recoveryRef });
        }
        if (!await releaseTransfer(scope, requestHash)) return failure(requestId, "BRANCH_TRANSFER_UNAVAILABLE", "Cancellation finished but its pending transfer slot could not be released; retry the exact request", { retryable: true, recoveryRef });
        // Never discard a user's staged, modified or untracked files. The
        // protected ref makes the exact merge commit recoverable either way.
        let retainedCheckout = null;
        const head = await git.revParse("HEAD", options);
        const digest = await protectedWorktreeDigest({ git, cwd, spec });
        if (head === pending.targetCommit && saved.worktreeCommit === head && digest && digest === saved.worktreeDigest) {
          const restored = await restoreCheckoutWithoutReset({ mount, branch: specBranchName(spec), project, spec, target: pending.baseCommit, expectedHead: pending.targetCommit, expectedDigest: digest });
          retainedCheckout = restored.retained ?? null;
          if (!restored.ok || !restored.retirementCleared) {
            const incomplete = await pendingRetirementDetails({ mount, branch: specBranchName(spec), project, spec });
            if (incomplete.pending) return incompleteRetirementFailure(requestId, spec, incomplete, {
              recoveryRef, commit: pending.targetCommit, expectedBase: pending.baseCommit, transferCancelled: true,
            });
          }
        }
        return serviceSuccess("specBranch", requestId, { action: "cancelTransfer", spec, topic, commit: pending.targetCommit,
          recoveryRef, ...(retainedCheckout ? { retainedCheckout } : {}),
          ...await cancellationCheckoutDetails({ git, cwd, baseCommit: pending.baseCommit, targetCommit: pending.targetCommit }) });
      });
    } catch (error) {
      return failure(requestId, error?.code ?? "AUTHORITY_RUNNER_UNAVAILABLE", error?.message ?? "Transfer cancellation failed", {
        retryable: false, phase: error?.phase ?? null, host: error?.host ?? null, pid: error?.pid ?? null,
        ref: error?.ref ?? null, baseCommit: error?.baseCommit ?? null, targetCommit: error?.targetCommit ?? null, action: error?.action ?? null,
      });
    }
  }

  async function deleteWork({ project, spec, topic, requestId, login, force = false, role = null }) {
    const branch = specWorkBranchName(spec, topic);
    const canonical = specBranchName(spec);
    let mount;
    try {
      mount = await mounts.ensureRepo(project, { strict: true });
    } catch (error) {
      return failure(requestId, "REPO_UNREACHABLE", `cannot refresh the repository before delete: ${String(error?.message ?? error).split("\n")[0]}`, { retryable: true, causeCode: error?.code ?? null });
    }
    if (!(await branchExists(mount, branch))) {
      return failure(requestId, "BRANCH_NOT_FOUND", `branch ${branch} does not exist`);
    }
    const workRef = `refs/remotes/origin/${branch}`;
    const canonicalRef = `refs/remotes/origin/${canonical}`;
    const owned = await ownedBinding({ mount, project, spec, ref: workRef });
    if (owned.error) return failure(requestId, "SPEC_BINDING_INVALID", owned.error);
    const merged = await mount.git.run(["--git-dir", mount.mirrorDir, "merge-base", "--is-ancestor", workRef, canonicalRef], { cwd: mount.cwd })
      .then(() => true)
      .catch(() => false);
    if (!merged) {
      if (!force) {
        return failure(requestId, "BRANCH_NOT_MERGED", `branch ${branch} has commits not merged into ${canonical}; merge first or pass force: true as an owner`, { parameter: "force" });
      }
      if (role !== "owner") {
        return failure(requestId, "FORBIDDEN_ROLE", "force delete requires the owner role", { parameter: "force" });
      }
    }
    const tip = await mount.git.revParse(workRef, { cwd: mount.mirrorDir });
    if (tip === null) return failure(requestId, "BRANCH_NOT_FOUND", `branch ${branch} does not exist`);
    const retained = await inspectRetainedCheckout({ mount, branch, spec, expectedHead: tip });
    if (!retained.ok) return failure(requestId, retained.code, `The work branch checkout for ${branch} contains local work or cannot be verified; preserve it before deletion`, { specSlug: spec });
    await mount.git.run(
      ["--git-dir", mount.mirrorDir, "push", "-q", `--force-with-lease=refs/heads/${branch}:${tip}`, mount.repoUrl, `:refs/heads/${branch}`],
      { cwd: mount.cwd },
    );
    await mounts.ensureRepo(project);
    audit({ login, role, project, op: "spec-branch-delete", spec, result: `ok:${branch}:${tip.slice(0, 12)}` });
    logger(`deleted work branch ${branch}`);
    return serviceSuccess("specBranch", requestId, { action: "delete", kind: "work", branch, spec, topic, retainedCheckout: retained.retained });
  }

  /**
   * Explicit demo-spec deletion. Ordinary `delete` keeps the canonical-branch
   * guard; only a spec whose canonical README carries `Demo: true` may take
   * this path, and only an owner may request it. The marker is read from the
   * remote ref, never from the mutable worktree, so a local-only commit cannot
   * authorize a delete. Unmerged work and published versions block the delete:
   * they are separate evidence and must be archived/removed first.
   */
  async function deleteCanonical({ project, spec, requestId, login, role, force = false }) {
    if (role !== "owner" && role !== "writer") {
      return failure(requestId, "FORBIDDEN_ROLE", "deleting a demo spec requires the owner or writer role");
    }
    if (typeof store?.getLedger !== "function") {
      return failure(requestId, "LEDGER_UNAVAILABLE", "ledger is required to verify published versions before deletion", { retryable: false });
    }
    if (typeof dependents !== "function") {
      return failure(requestId, "DEPENDENTS_UNVERIFIED", "dependent-reference check is not configured", { retryable: false });
    }
    const branch = specBranchName(spec);
    let mount;
    try {
      mount = await mounts.ensureRepo(project, { strict: true });
    } catch (error) {
      return failure(requestId, "REPO_UNREACHABLE", `cannot refresh the repository before delete: ${String(error?.message ?? error).split("\n")[0]}`, { retryable: true, causeCode: error?.code ?? null });
    }
    const canonicalRef = `refs/remotes/origin/${branch}`;
    if (!(await branchExists(mount, branch))) {
      return failure(requestId, "SPEC_NOT_FOUND", `spec ${spec} has no ${branch} branch`);
    }
    const owned = await ownedBinding({ mount, project, spec, ref: canonicalRef });
    if (owned.error) return failure(requestId, "SPEC_BINDING_INVALID", owned.error);
    if (owned.binding.archive !== undefined) {
      return failure(requestId, "SPEC_ARCHIVED", `spec ${spec} is archived; its branch and history are retained`, { specSlug: spec });
    }

    const refs = await listSpecRefs({ git: mount.git, cwd: mount.mirrorDir });
    const workBranches = refs
      .filter(({ parsed }) => parsed?.kind === "work" && parsed.slug === spec)
      .map(({ branch: workBranch }) => workBranch);
    if (workBranches.length > 0) {
      return failure(
        requestId,
        "SPEC_HAS_WORK_BRANCHES",
        `spec ${spec} still has work branches: ${workBranches.join(", ")}; merge or delete them first`,
        { branches: workBranches },
      );
    }
    let tags;
    try {
      tags = await mount.git.lsRemote(`refs/tags/${publishTagName(project, spec, "*")}`, { cwd: mount.mirrorDir });
    } catch (error) {
      return failure(requestId, "REPO_UNREACHABLE", `cannot verify published versions for ${spec}: ${String(error?.message ?? error).split("\n")[0]}`, { retryable: true, causeCode: error?.code ?? null });
    }
    if (tags.size > 0) {
      return failure(
        requestId,
        "SPEC_HAS_PUBLISHED_VERSIONS",
        `spec ${spec} has published versions: ${[...tags.keys()].join(", ")}; archive it instead`,
        { tags: [...tags.keys()] },
      );
    }
    const ledger = store?.getLedger?.(`${project}/${spec}`) ?? [];
    if (ledger.length > 0) {
      return failure(
        requestId,
        "SPEC_HAS_PUBLISHED_VERSIONS",
        `spec ${spec} has ledger versions even without a remote tag: ${ledger.map((row) => row.version).join(", ")}; archive it instead`,
        { versions: ledger.map((row) => row.version) },
      );
    }

    if (owned.binding.demo !== true) {
      // Legacy demo branches predate the immutable metadata flag. Only an
      // owner may delete them, and only when the canonical README carries the
      // visible marker; a writer cannot obtain demo deletion by editing prose.
      if (role !== "owner") {
        return failure(requestId, "DELETE_FORBIDDEN", `spec ${spec} is not marked demo in .spec-kit.json; archive it instead`, { parameter: "spec" });
      }
      const readme = await mount.git.show(canonicalRef, `.specs/${spec}/README.md`, { cwd: mount.mirrorDir }).catch(() => "");
      if (!/^\s*>?\s*\*\*?Demo:?\*?\*?\s*true\b/imu.test(readme)) {
        return failure(requestId, "DELETE_FORBIDDEN", `spec ${spec} is not marked Demo: true; archive it instead`);
      }
    }

    let inbound;
    try {
      inbound = await dependents({ project, spec });
    } catch (error) {
      return failure(requestId, "DEPENDENTS_UNVERIFIED", `cannot verify dependent references for ${spec}: ${String(error?.message ?? error).split("\n")[0]}`, { retryable: true });
    }
    if (!Array.isArray(inbound)) {
      return failure(requestId, "DEPENDENTS_UNVERIFIED", `dependent-reference check returned an invalid result for ${spec}`, { retryable: false });
    }
    if (inbound.length > 0) {
      if (!force) {
        return failure(requestId, "SPEC_HAS_DEPENDENTS", `spec ${spec} has ${inbound.length} live inbound reference(s); pass force: true as an owner to delete anyway`, { references: inbound, parameter: "force" });
      }
      if (role !== "owner") {
        return failure(requestId, "FORBIDDEN_ROLE", "force deletion with dependents requires the owner role", { parameter: "force" });
      }
    }

    const tip = await mount.git.revParse(canonicalRef, { cwd: mount.mirrorDir });
    if (tip === null) return failure(requestId, "SPEC_NOT_FOUND", `spec ${spec} has no ${branch} branch`);

    const retained = await inspectRetainedCheckout({ mount, branch, spec, expectedHead: tip });
    if (!retained.ok) return failure(requestId, retained.code, `The checkout for ${spec} contains local work or cannot be verified; preserve it before deletion`, { specSlug: spec });
    await mount.git.run(
      ["--git-dir", mount.mirrorDir, "push", "-q", `--force-with-lease=refs/heads/${branch}:${tip}`, mount.repoUrl, `:refs/heads/${branch}`],
      { cwd: mount.cwd },
    );
    await mounts.ensureRepo(project);
    await mounts.refreshProject(project);
    audit({ login, role, project, op: "spec-branch-delete-spec", spec, result: `ok:${branch}:${tip.slice(0, 12)}${force ? ":force" : ""}`, force, dependents: inbound.length });
    try {
      if (typeof projection?.syncOnce === "function") await projection.syncOnce();
      else projection?.syncNow();
    } catch (error) {
      return failure(requestId, "PROJECTION_SYNC_FAILED", `spec ${spec} source was deleted but projection sync failed: ${String(error?.message ?? error).split("\n")[0]}`, { retryable: true, commit: tip });
    }
    logger(`deleted demo spec branch ${branch} at ${tip.slice(0, 12)}`);
    return serviceSuccess("specBranch", requestId, { action: "deleteSpec", kind: "spec", branch, spec, topic: null, commit: tip, retainedCheckout: retained.retained });
  }

  return {
    /** Used by the spec_patch write path when createSpec targets a new slug. */
    async ensureCanonical({ project, spec, requestId, login, demo = false, specFiles = null, createProof = null }) {
      return createCanonical({ project, spec, requestId, login, skeleton: false, demo, specFiles, createProof });
    },
    async run({ args, project, requestId, login, force = false, role = null, reviewer = null }) {
      const parsed = parseArgs(args);
      if (parsed.error) return failure(requestId, "INVALID_REQUEST", parsed.error[0], parsed.error[1]);
      const { action, spec, topic } = parsed;
      const request = { ...parsed, project, requestId, login, role, reviewer, force, demo: args.demo === true };
      return mounts.withProjectLock(project, async (release) => {
      try {
        // A merge/delete is a spec write: honor the same lease as spec_patch.
        // Creating a brand-new canonical spec has no prior claim to honor.
        // An owner deleting a demo spec may override another user's soft claim.
        const ownerDelete = action === "deleteSpec" && role === "owner";
        if (!ownerDelete && !(action === "create" && topic === null) && claims) {
          const held = claims.get(project, spec);
          if (held && held.holder !== login) {
            return failure(requestId, "CLAIM_HELD", `spec is claimed by ${held.holder} until ${held.expiresAt}`, {
              holder: held.holder,
              expiresAt: held.expiresAt,
            });
          }
        }
        if (action === "deleteSpec") {
          return await deleteCanonical(request);
        }
        if (action === "delete" && topic === null) {
          return failure(requestId, "BRANCH_PROTECTED", `spec ${spec} is canonical; delete a work branch or delete a Demo: true spec`, { parameter: "topic" });
        }
        if (action === "create") {
          return topic === null
            ? await createCanonical(request)
            : await createWork(request);
        }
        if (action === "merge") {
          if (topic === null) return failure(requestId, "INVALID_REQUEST", "merge needs a topic (the work branch suffix)", { parameter: "topic" });
          return await mergeWork(request);
        }
        if (action === "cancelTransfer") {
          return await cancelTransfer(request);
        }
        return await deleteWork(request);
      } catch (error) {
        const code = error?.code === "SPEC_BINDING_INVALID" ? "SPEC_BINDING_INVALID" : "INTERNAL_ERROR";
        return failure(requestId, code, String(error?.message ?? error).split("\n")[0], { causeCode: error?.code ?? null });
      } finally {
        release();
      }
      });
    },
  };
}
