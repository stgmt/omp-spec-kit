import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { commitMessage } from "./git.js";
import { serviceErrorEnvelope as errorEnvelope } from "./dispatch.js";
import { reconcileClone } from "./sync.js";
import { validateSpecBinding } from "./spec-binding.js";
import { canonicalJson, commitDocuments, sha256, specificationDirectoryDigest, withWriteLock } from "../authoring/transactions.js";
import { decodeHostedSnapshot, materializeBranchRoot, materializeCreateRoot, repositoryBindingId } from "./migration-snapshot.js";
import { authorityScope } from "./authority-scope.js";
import { publishTagName, createOwnedPublicationTag, pushBranchAndPublicationTag, removeOwnedPublicationTag, protectPublicationTag, removePublicationProtection, publicationProtectionRef } from "./publish.js";
import { instructionPrincipal } from "./instruction-context.js";
import { canonicalDocumentKind, isLegacySpecificationDocument } from "../kernel/types.js";
import { parseSpecMetadata, specMetadataIssue } from "../kernel/parsers/spec-metadata.js";
import { readSemanticReviewAuthority, readSemanticReviewReservation, readReservedSemanticState, recordSemanticWorktreeReset,
  reserveSemanticReview, confirmSemanticReview, cancelSemanticReview } from "./semantic-authority.js";
import { FirstWriteElicitationGuard } from "../authoring/elicitation-guard.js";
import { createScaffoldProof, matchScaffoldProof } from "./create-recovery.js";
import { serviceSuccess } from "./dispatch.js";
import { checkInstructionPreviewOwner } from "../authoring/instruction-delivery.js";
import { readProposedMigrationReview, migrationReviewDecisionHash } from "../authoring/proposed-migration-review.js";
import { proposedMigrationReviewKey, reserveProposedMigrationReview, confirmProposedMigrationReview } from "./proposed-migration-authority.js";
import { withAuthorityRunnerLease } from "./authority-runner.js";
import { protectedWorktreeDigest, noResetObstacles, safeAbsentWorktreePath } from "./worktree-safety.js";
import { readBddCoverageAuthority, reserveBddReview, confirmBddReview } from "./bdd-authority.js";
import { reservePreservedMigration, confirmPreservedMigration } from "./migration-preservation.js";
import { cleanupIsolatedGitWorktree, createIsolatedGitWorktree, markIndexOnlyPaths } from "./isolated-git.js";
import { scratchWriteKey, openScratchWrite, readScratchCommit, recordScratchTree, recordScratchCommit, recordReconciledScratchCommit, recordReconciledBase, reconciledBindingOk, confirmScratchWrite, releaseScratchProtection } from "./write-intent.js";

function shortHash(hash) {
  return typeof hash === "string" && hash.length > 0 ? hash.slice(0, 12) : "patch";
}

async function confirmRecoveredScratchWrite({ store, project, spec, topic, requestId, args, ctx, worktree, commit }) {
  const scope = authorityScope({ project, spec, topic, worktree });
  const key = scratchWriteKey(requestId, scope);
  const saved = await store?.getScopedAuthority?.("write-intent", scope, key);
  // Pre-upgrade reservations did not have a scratch intent. Their own
  // semantic/BDD reservation remains the recovery authority.
  if (saved?.status === "missing") return;
  if (saved?.status !== "present" || !saved.value?.baseCommit || saved.value.commit !== commit) {
    throw Object.assign(new Error("The recovered write intent is unavailable or does not match Git"), { code: "WRITE_INTENT_UNAVAILABLE" });
  }
  const principal = instructionPrincipal(ctx);
  const requestHash = sha256(canonicalJson({ project, spec, topic, args: { ...args, dryRun: false }, principal }));
  const intent = await openScratchWrite({ store, scope, requestId, requestHash, principal, baseCommit: saved.value.baseCommit });
  await confirmScratchWrite({ store, scope, intent, worktree });
}

// Compare against repository objects, not a platform-dependent checkout. A
// Windows checkout may legitimately contain CRLF for an LF Git blob.
async function matchesReservedSpec({ git, cwd, revision, spec, desired }) {
  if (!desired.ok) return false;
  const prefix = `.specs/${spec}/`;
  const listing = await git.run(["ls-tree", "-r", "-z", revision, "--", prefix], { cwd });
  const objects = new Map();
  for (const record of listing.stdout.split("\u0000").filter(Boolean)) {
    const match = /^(100644|100755) blob [0-9a-f]{40,64}\t([\s\S]+)$/u.exec(record);
    if (!match || !match[2].startsWith(prefix)) return false;
    const relative = match[2].slice(prefix.length);
    if (!relative || relative.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\")) || objects.has(relative)) return false;
    objects.set(relative, match[2]);
  }
  if (objects.size !== desired.files.length) return false;
  for (const entry of desired.files) {
    const file = objects.get(entry.path);
    if (!file) return false;
    const bytes = await git.showBytes(revision, file, { cwd });
    if (bytes.length !== entry.bytes || sha256(bytes) !== entry.sha256) return false;
  }
  return true;
}

async function landedMigration({ git, cwd, ref, spec, requestId, requestHash, proposalHash, snapshot, scope }) {
  const { stdout } = await git.run(["log", "--format=%H%x00%B%x00", ref], { cwd });
  const records = stdout.split("\u0000");
  for (let index = 0; index + 1 < records.length; index += 2) {
    const commit = records[index].trim();
    const message = records[index + 1];
    const trailer = (name) => new RegExp(`^${name}: ([^\\r\\n]*)$`, "mu").exec(message)?.[1] ?? null;
    if (trailer("Spec-Request-Id") !== requestId || trailer("Spec-Migration-Request") === null) continue;
    if (trailer("Spec-Migration-Request") !== requestHash || trailer("Spec-Migration-Proposal") !== proposalHash) return { conflict: true };
    const changed = await git.run(["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", commit, "--", `.specs/${spec}/`], { cwd });
    const changedDocuments = [];
    for (const file of changed.stdout.split("\u0000").filter(Boolean)) {
      const digestAt = async (revision) => {
        const type = await git.objectType(revision, file, { cwd }).catch(() => null);
        return type === "blob" ? sha256(await git.showBytes(revision, file, { cwd })) : null;
      };
      changedDocuments.push({ path: file, beforeSha256: await digestAt(`${commit}^`), afterSha256: await digestAt(commit) });
    }
    return {
      receipt: {
        schemaVersion: "spec-mcp-operations-receipt@1", requestId, proposalHash, outcome: "APPLIED",
        changedDocuments, migration: { snapshot, scope, sourceHash: trailer("Spec-Migration-Source") }, findings: [],
      },
      commit,
      publishedVersion: trailer("Spec-Migration-Version"),
    };
  }
  return null;
}

/**
 * The kernel applies a patch to the project's materialised read root; the
 * authoritative copy is the spec branch's worktree. Replace that one spec
 * directory after a successful apply, never the whole worktree. Archival moves
 * the spec from `.specs/<spec>` to `.specs/archive/<spec>`, so both trees have
 * to change on the branch.
 */
async function syncSpecTree({ fromRoot, worktree, spec, archiveDestination = null, receipt, before, bindingBefore, holder, reason, faultInjector = null }) {
  if (!before?.ok || !Array.isArray(receipt?.changedDocuments)) throw Object.assign(new Error("checkout preimages are unavailable"), { causeCode: "SPEC_WORKTREE_DIRTY" });
  const prefix = `.specs/${spec}/`;
  const known = new Map(before.files.map((entry) => [entry.path, entry]));
  const changes = [];
  for (const entry of receipt.changedDocuments) {
    if (typeof entry.path !== "string" || !entry.path.startsWith(prefix)) throw Object.assign(new Error("receipt names an unrelated document"), { causeCode: "SPEC_WORKTREE_DIRTY" });
    const document = entry.path.slice(prefix.length);
    const segments = document.split("/");
    if (segments.some((part) => !part || part === "." || part === ".." || part.includes("\\")) ||
        (archiveDestination === null && segments.length !== 1)) {
      throw Object.assign(new Error("this archive contains a path requiring manual reconciliation"), { causeCode: "SPEC_WORKTREE_DIRTY" });
    }
    const previous = known.get(document);
    let beforeBytes = Buffer.alloc(0);
    if (previous) {
      const file = path.join(worktree.cwd, ".specs", spec, document);
      const stat = await lstat(file);
      if (stat.isSymbolicLink() || !stat.isFile()) throw Object.assign(new Error("checkout document is not a regular file"), { causeCode: "SPEC_WORKTREE_DIRTY" });
      beforeBytes = await readFile(file);
      if (beforeBytes.length !== previous.bytes || sha256(beforeBytes) !== previous.sha256) throw Object.assign(new Error("checkout document changed during preparation"), { causeCode: "SPEC_WORKTREE_DIRTY" });
    }
    let afterBytes = Buffer.alloc(0);
    let deleteAfter = false;
    if (archiveDestination !== null) {
      if (!previous) throw Object.assign(new Error("archive preimage is absent"), { causeCode: "SPEC_WORKTREE_DIRTY" });
      deleteAfter = true;
    } else if (entry.afterSha256 === null) {
      deleteAfter = true;
    } else {
      const source = path.join(fromRoot, ".specs", spec, document);
      const stat = await lstat(source);
      if (stat.isSymbolicLink() || !stat.isFile()) throw Object.assign(new Error("proposed document is not a regular file"), { causeCode: "SPEC_WORKTREE_DIRTY" });
      afterBytes = await readFile(source);
      if (sha256(afterBytes) !== entry.afterSha256) throw Object.assign(new Error("proposed document differs from its reviewed receipt"), { causeCode: "SPEC_WORKTREE_DIRTY" });
    }
    changes.push({ spec, document, beforeBytes, beforeMissing: !previous, afterBytes, deleteAfter,
      ...(deleteAfter && isLegacySpecificationDocument(document, spec) ? { migrationLegacy: true } : {}),
      ...(archiveDestination === null ? {} : { destination: `${archiveDestination}/${document}`, preview: { beforeSha256: sha256(beforeBytes) } }) });
  }
  if (archiveDestination !== null) {
    if (!Buffer.isBuffer(bindingBefore)) throw Object.assign(new Error("binding preimage is unavailable"), { causeCode: "SPEC_WORKTREE_DIRTY" });
    const binding = JSON.parse(bindingBefore.toString("utf8"));
    binding.archive = { at: new Date().toISOString(), by: String(holder || "spec-registryd").slice(0, 160), path: archiveDestination,
      ...(typeof reason === "string" && reason.trim() ? { reason: reason.trim().slice(0, 512) } : {}) };
    const checked = validateSpecBinding(binding, { branch: binding.branch, repoUrl: binding.repo });
    if (!checked.ok) throw Object.assign(new Error(`archive marker is invalid: ${checked.errors.join("; ")}`), { causeCode: "WRITE_STAGING_FAILED" });
    changes.push({ spec, document: ".spec-kit.json", binding: true, beforeBytes: bindingBefore,
      beforeMissing: false, afterBytes: Buffer.from(`${JSON.stringify(binding, null, 2)}\n`, "utf8") });
  }
  if (changes.length) {
    const syncId = `worktree-${sha256(canonicalJson({ spec, requestId: receipt.requestId, proposal: receipt.proposalHash }))}`;
    await withWriteLock(worktree.cwd, syncId, () => commitDocuments(worktree.cwd, syncId, changes, { faultInjector }));
  }
}
/**
 * The service is the only writer to the specs repository, so everything it
 * pushes must be bot-authored. A foreign author in the range means the clone's
 * context is not what we think it is (a hijacked git environment, an operator
 * committing into the clone) — pushing it would publish commits the service
 * never authored, which is exactly how test commits once reached `main`.
 */
async function foreignAuthors({ git, cwd, branch, identity, target = "HEAD" }) {
  let base = `origin/${branch}`;
  if (await git.revParse(base, { cwd }).catch(() => null) === null) base = `refs/remotes/origin/${branch}`;
  const range = `${base}..${target}`;
  let emails;
  try {
    emails = await git.commitAuthors(range, { cwd });
  } catch {
    // No remote branch yet (first push): only the tip can be judged.
    emails = await git.commitAuthors("HEAD", { cwd });
  }
  return [...new Set(emails.filter((email) => email !== identity.email))];
}

/**
 * Write path (TASK-5): claim check -> kernel apply -> git add/commit/push as
 * the bot with Spec-Author/Spec-Request-Id trailers. Success is reported to
 * the caller only after the push is confirmed (FR-5); a failed push leaves
 * the clone ahead of remote for retry/boot reconciliation.
 */
export function createWritePipeline({ mounts, claims, identity, logger = () => {}, publish = null, branchManager = null, guideSecret = null, store = null, checkoutFaultInjector = null }) {
  const createGuards = new Map();
  return {
    async specPatch({ args, ctx, project, force, requestId, schemaVersion }) {
      let proposedReview = null;
      if (args.intent === "reviewSemantic" && args.proposedMigration !== undefined) {
        if (ctx.role !== "owner") return { envelope: errorEnvelope("specPatch", requestId, "PATH_FORBIDDEN",
          "Only the authenticated project owner may review a proposed migration") };
        proposedReview = { mode: args.dryRun === false ? "approve" : "inspect", decisions: args.decisions ?? null,
          reviewDocument: args.reviewDocument, reviewOffset: args.reviewOffset, reviewLimit: args.reviewLimit,
          reviewTargetOffset: args.reviewTargetOffset, reviewFindingOffset: args.reviewFindingOffset };
        const common = { project, spec: args.spec, ...(args.topic ? { topic: args.topic } : {}),
          ...(args.clientContext !== undefined ? { clientContext: args.clientContext } : {}),
          ...(args.instructionReceipts !== undefined ? { instructionReceipts: args.instructionReceipts } : {}),
          ...(args.instructionPreview !== undefined ? { instructionPreview: args.instructionPreview } : {}) };
        args = { ...args.proposedMigration, ...common, intent: "migrateSpec", dryRun: true };
        requestId = args.requestId;
      }
      const spec = typeof args.spec === "string" ? args.spec : null;
      const topic = args.topic ?? null;
      const migration = args.intent === "migrateSpec";
      const semanticTransition = args.dryRun === false && (args.intent === "reviewSemantic" && args.decisions !== undefined ||
        migration && args.semanticReviewReceipt !== undefined);
      const bddTransition = args.dryRun === false && args.intent === "approveBddCoverage";
      const semanticRequestHash = semanticTransition ? sha256(canonicalJson({ project, topic,
        principal: instructionPrincipal(ctx), args: { ...args, dryRun: false } })) : null;
      const bddRequestHash = bddTransition ? sha256(canonicalJson({ project, topic,
        principal: instructionPrincipal(ctx), args: { ...args, dryRun: false } })) : null;
      if (migration && (typeof requestId !== "string" || /[\r\n\u0000]/u.test(requestId))) {
        return { envelope: errorEnvelope("specPatch", requestId, "INVALID_REQUEST", "migration requestId must be a single line", { parameter: "requestId", specSlug: spec }) };
      }
      if (topic !== null && ["archiveSpec", "createSpec"].includes(args.intent)) {
        return { envelope: errorEnvelope("specPatch", requestId, "INVALID_REQUEST", `${args.intent} must use the canonical branch`, { parameter: "topic", specSlug: spec }) };
      }
      const holder = ctx.identity.login;
      if ((semanticTransition || bddTransition) &&
          (typeof store?.getScopedAuthority !== "function" || typeof store?.compareAndSetScopedAuthorityWithGuards !== "function")) {
        return { envelope: errorEnvelope("specPatch", requestId, "SEMANTIC_REVIEW_UNAVAILABLE", "semantic review authority store is unavailable") };
      }
      if (migration && (typeof holder !== "string" || /[\r\n\u0000]/u.test(holder))) {
        return { envelope: errorEnvelope("specPatch", requestId, "INVALID_REQUEST", "migration author must be a single-line identity", { parameter: "identity", specSlug: spec }) };
      }
      if (args.dryRun !== true && spec) {
        const held = claims.get(project, spec);
        if (held && held.holder !== holder && force !== true) {
          return {
            envelope: errorEnvelope("specPatch", requestId, "CLAIM_HELD", `spec is claimed by ${held.holder} until ${held.expiresAt}`, {
              specSlug: spec,
              holder: held.holder,
              expiresAt: held.expiresAt,
            }),
          };
        }
        if (held && held.holder !== holder && force === true) {
          logger(`forced write over claim: project=${project} spec=${spec} holder=${held.holder} owner=${holder}`);
        }
      }

      // Mounts implementations expose withProjectLock; minimal fakes in
      // focused tests expose only acquireWriteLock. Support both shapes.
      const withProjectLock = typeof mounts.withProjectLock === "function"
        ? (op, run) => mounts.withProjectLock(op, run)
        : async (op, run) => { const unlock = await mounts.acquireWriteLock(op); try { return await run(unlock); } finally { unlock(); } };
      return withProjectLock(project, async (releaseLock) => {
      // The lock guards the working tree, not the network: a push can take
      // seconds, and readers waiting on the lock during it saw multi-second
      // boards. Release right after the commit, before the push.
      let lockReleased = false;
      const release = () => {
        if (lockReleased) return;
        lockReleased = true;
        releaseLock();
      };
      let envelope;
      let branchRoot = null;
      let publication = null;
      let ownedTag = null;
      let publicationReservation = null;
      let publicationTree = null;
      let priorReservation = null;
      let resumedCommit = null;
      let orphanTagObject = null;
      let protectedTag = null;
      let preserveProtection = false;
      let pendingSemanticRecovery = null;
      let preWriteWorktreeDigest = null;
      let preWriteSpecState = null;
      let preWriteBinding = null;
      let scratchWorktree = null;
      let mainWorktreeCwd = null;
      let scratchIntent = null;
      let scratchScope = null;
      let scratchCleanup = false;
      let scratchCleanupTag = null;
      let scratchTargetTree = null;
      let resumedPrivateTree = false;
      try {
        if (args.dryRun !== true && typeof mounts.migrating === "function" && mounts.migrating(project)) {
        return {
          envelope: errorEnvelope("specPatch", requestId, "SPEC_MIGRATING", `project ${project} is migrating to another specs repo; retry when the move lands`, {
            specSlug: spec,
            retryable: true,
            causeCode: "SPEC_MIGRATING",
          }),
        };
      }

      let worktree = null;
      let createPending = false;
      if (spec !== null) {
        try {
          worktree = await mounts.worktreeFor(project, spec, { topic, strict: migration || topic !== null, preserveChanges: true });
        } catch (error) {
          if (error?.code === "SPEC_BRANCH_MISSING" && args.intent === "createSpec" && branchManager) {
            // Apply the scaffold to the read root first; create the remote
            // branch only after a fully APPLIED result. A refused first create
            // therefore leaves no empty branch behind.
            createPending = true;
          } else {
            return {
              envelope: errorEnvelope("specPatch", requestId, error?.code ?? "INTERNAL_ERROR", String(error?.message ?? error), {
                specSlug: spec,
                causeCode: error?.code ?? null,
                retryable: false,
              }),
            };
          }
        }
      }

      if (args.intent === "createSpec" && args.dryRun === false && worktree) {
        const replay = await matchScaffoldProof({ project, spec, principal: instructionPrincipal(ctx), args, worktree, secret: guideSecret });
        if (replay) return { envelope: serviceSuccess("specPatch", requestId, {
          schemaVersion: "spec-mcp-operations-patch@1", requestId, dryRun: false, proposalHash: replay.proposalHash,
          outcome: "APPLIED", receipt: { schemaVersion: "spec-mcp-operations-receipt@1", requestId,
            proposalHash: replay.proposalHash, outcome: "APPLIED", reason: args.reason,
            ...(args.actorRef ? { actorRef: args.actorRef } : {}), changedDocuments: replay.files, findings: [] },
        }) };
        // The branch now exists but does not carry this exact request's
        // scaffold proof. A memoized local APPLIED response for the original
        // requestId would otherwise hide the forged, missing or stale remote
        // state from the conflict checks below.
        mounts.serviceFor(project).forgetApplied?.(requestId);
      }
      // The index belongs to the whole worktree, not to one specification.
      // Refuse before staging or migrating anything when tracked, staged or
      // untracked local changes are present in the managed checkout.
      if (migration && args.dryRun !== true && worktree !== null) {
        const dirty = await worktree.git.run(["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: worktree.cwd });
        if (dirty.stdout !== "") {
          return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "Spec branch worktree contains local changes; preserve and resolve them before writing", { causeCode: "SPEC_WORKTREE_DIRTY", specSlug: spec }) };
        }
      }
      if (args.dryRun === false && worktree && !migration && !semanticTransition && !bddTransition) {
        try {
          const scope = authorityScope({ project, spec, topic, worktree });
          const key = scratchWriteKey(requestId, scope);
          const saved = await store?.getScopedAuthority?.("write-intent", scope, key);
          if (!saved || saved.status === "unavailable") throw Object.assign(new Error("The write recovery journal is unavailable"), { code: "WRITE_INTENT_UNAVAILABLE" });
          if (saved.status === "present" && ["commit", "confirmed"].includes(saved.value?.state) && saved.value.commit === worktree.head) {
            const principal = instructionPrincipal(ctx);
            const requestHash = sha256(canonicalJson({ project, spec, topic, args: { ...args, dryRun: false }, principal }));
            const intent = await openScratchWrite({ store, scope, requestId, requestHash, principal, baseCommit: saved.value.baseCommit });
            const ref = `refs/heads/${worktree.branch}`;
            const remote = async () => (await worktree.git.lsRemote(ref, { cwd: worktree.cwd })).get(ref);
            const bindingOk = intent.value.reconciled === true
              ? await reconciledBindingOk(worktree.git, intent, worktree.cwd)
              : await worktree.git.revParse(`${intent.value.commit}^{tree}`, { cwd: worktree.cwd }) === intent.value.tree;
            if (await remote() !== intent.value.commit ||
                !bindingOk ||
                await remote() !== intent.value.commit) throw Object.assign(new Error("The remote no longer matches the prepared write"), { code: "WRITE_INTENT_CONFLICT" });
            if (intent.value.state !== "confirmed") {
              const runner = await store.getScopedAuthority("authority-runner", scope, key);
              if (runner.status !== "present" || runner.value?.ref !== ref || runner.value.baseCommit !== intent.value.baseCommit ||
                  runner.value.targetCommit !== intent.value.commit) throw Object.assign(new Error("The exact write runner is unavailable"), { code: "AUTHORITY_RUNNER_UNAVAILABLE" });
              await withAuthorityRunnerLease({ store, scope, requestHash: key, ref, baseCommit: intent.value.baseCommit,
                targetCommit: intent.value.commit, targetTree: runner.value.targetTree, targetKind: runner.value.targetKind ?? "spec", worktree },
              () => confirmScratchWrite({ store, scope, intent, worktree }));
            }
            await mounts.refreshProject?.(project).catch(() => {});
            return { envelope: serviceSuccess("specPatch", requestId, intent.value.response) };
          }
        } catch (caught) {
          return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", caught?.message ?? "The write recovery journal is unavailable",
            { causeCode: caught?.code ?? "WRITE_INTENT_UNAVAILABLE", retryable: true, specSlug: spec }) };
        }
      }
      // Archived specs are read-only; the exact durable write replay above is
      // the sole exception after a restart.
      if (worktree?.archived === true && mounts.serviceFor(project).hasApplied?.(requestId) !== true) {
        return {
          envelope: errorEnvelope("specPatch", requestId, "SPEC_ARCHIVED", `specification ${spec} is archived and read-only; read it with spec_catalog view: "branches" with includeArchived: true and spec_documents action: "read" with includeArchived: true`, {
            specSlug: spec,
            retryable: false,
            causeCode: "SPEC_ARCHIVED",
          }),
        };
      }
      if (semanticTransition && worktree) {
        const pending = await readSemanticReviewReservation({ store, project, spec, topic, worktree, requestHash: semanticRequestHash });
        if (pending.status === "unavailable") return { envelope: errorEnvelope("specPatch", requestId, "SEMANTIC_REVIEW_UNAVAILABLE",
          "The semantic review reservation cannot be read", { retryable: true, specSlug: spec }) };
        if (pending.status === "present") {
          if (ctx.role !== "owner" || pending.value.reviewer !== instructionPrincipal(ctx)) {
            return { envelope: errorEnvelope("specPatch", requestId, "PATH_FORBIDDEN", "Only the original owner can recover this decision") };
          }
          if (migration) {
            pendingSemanticRecovery = pending;
          } else if (worktree.head === pending.value.targetCommit) {
            const scope = authorityScope({ project, spec, topic, worktree });
            let confirmed;
            try {
              confirmed = await withAuthorityRunnerLease({ store, scope, requestHash: semanticRequestHash,
                ref: `refs/heads/${worktree.branch}`, baseCommit: pending.value.baseCommit, targetCommit: pending.value.targetCommit, worktree },
              (lease) => confirmSemanticReview({ store, project, spec, topic, worktree,
                requestHash: semanticRequestHash, reviewer: instructionPrincipal(ctx), lease }));
            } catch (caught) { confirmed = { ok: false, code: caught?.code ?? "AUTHORITY_RUNNER_UNAVAILABLE" }; }
            if (!confirmed.ok || !confirmed.response) return { envelope: errorEnvelope("specPatch", requestId, "SEMANTIC_REVIEW_UNAVAILABLE",
              "The semantic review reached Git but its authority could not be confirmed", { causeCode: confirmed.code, retryable: true, specSlug: spec }) };
            try { await confirmRecoveredScratchWrite({ store, project, spec, topic, requestId, args, ctx, worktree, commit: pending.value.targetCommit }); }
            catch (caught) { return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", caught.message, { causeCode: caught.code, retryable: true, specSlug: spec }) }; }
            return { envelope: serviceSuccess("specPatch", requestId, confirmed.response) };
          } else if (worktree.head === pending.value.baseCommit && ["pending", "locked"].includes(pending.value.state)) {
            const { git, cwd, branch } = worktree;
            const parent = await git.revParse(`${pending.value.targetCommit}^`, { cwd }).catch(() => null);
            const tree = await git.objectId(pending.value.targetCommit, `.specs/${spec}`, { cwd }).catch(() => null);
            const authors = await git.commitAuthors(`${pending.value.baseCommit}..${pending.value.targetCommit}`, { cwd }).catch(() => []);
            if (parent !== pending.value.baseCommit || tree !== pending.value.targetTree || !authors.length || authors.some((email) => email !== identity.email)) {
              return { envelope: errorEnvelope("specPatch", requestId, "SEMANTIC_REVIEW_UNAVAILABLE",
                "The reserved local review commit is unavailable or changed; reconcile without replacing user work",
                { causeCode: "SEMANTIC_REVIEW_RECOVERY_REQUIRED", retryable: true, specSlug: spec }) };
            }
            const scope = authorityScope({ project, spec, topic, worktree });
            let resumed;
            try {
              resumed = await withAuthorityRunnerLease({ store, scope, requestHash: semanticRequestHash,
                ref: `refs/heads/${branch}`, baseCommit: pending.value.baseCommit, targetCommit: pending.value.targetCommit,
                targetTree: pending.value.targetTree, worktree }, async (lease) => {
                const reserved = await reserveSemanticReview({ store, project, spec, topic, worktree,
                  requestHash: semanticRequestHash, reviewer: instructionPrincipal(ctx), baseCommit: pending.value.baseCommit,
                  targetCommit: pending.value.targetCommit, targetTree: pending.value.targetTree,
                  expectedDigest: pending.value.expectedDigest, response: pending.value.response, lease });
                if (!reserved.ok) return reserved;
                await lease.runBoundedPush({ git, cwd });
                return confirmSemanticReview({ store, project, spec, topic, worktree,
                  requestHash: semanticRequestHash, reviewer: instructionPrincipal(ctx), lease });
              });
            } catch (caught) { resumed = { ok: false, code: caught?.code ?? "AUTHORITY_RUNNER_UNAVAILABLE" }; }
            if (!resumed.ok || !resumed.response) return { envelope: errorEnvelope("specPatch", requestId, "SEMANTIC_REVIEW_UNAVAILABLE",
              "The reserved review could not be safely resumed", { causeCode: resumed.code, retryable: true, specSlug: spec }) };
            try { await confirmRecoveredScratchWrite({ store, project, spec, topic, requestId, args, ctx, worktree, commit: pending.value.targetCommit }); }
            catch (caught) { return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", caught.message, { causeCode: caught.code, retryable: true, specSlug: spec }) }; }
            await mounts.refreshProject?.(project).catch(() => {});
            return { envelope: serviceSuccess("specPatch", requestId, resumed.response) };
          } else {
            return { envelope: errorEnvelope("specPatch", requestId, "SEMANTIC_REVIEW_UNAVAILABLE",
              "A prior semantic review is pending; reconcile the recorded Git push before retrying", { causeCode: "SEMANTIC_REVIEW_RECOVERY_REQUIRED", retryable: true, specSlug: spec }) };
          }
        }
      }
      if (bddTransition && worktree) {
        const scope = authorityScope({ project, spec, topic, worktree });
        let pending;
        try { pending = await store.getScopedAuthority("bdd-review", scope, bddRequestHash); }
        catch { pending = { status: "unavailable" }; }
        if (pending?.status === "unavailable") return { envelope: errorEnvelope("specPatch", requestId, "BDD_COVERAGE_PROTECTED",
          "The BDD approval reservation cannot be read", { causeCode: "BDD_AUTHORITY_UNAVAILABLE", retryable: true, specSlug: spec }) };
        if (pending?.status === "present") {
          if (ctx.role !== "owner" || pending.value.reviewer !== instructionPrincipal(ctx)) {
            return { envelope: errorEnvelope("specPatch", requestId, "PATH_FORBIDDEN", "Only the original owner can recover this BDD approval") };
          }
          if (worktree.head === pending.value.targetCommit) {
            let confirmed;
            try {
              confirmed = await withAuthorityRunnerLease({ store, scope, requestHash: bddRequestHash,
                ref: `refs/heads/${worktree.branch}`, baseCommit: pending.value.baseCommit, targetCommit: pending.value.targetCommit, worktree },
              (lease) => confirmBddReview({ store, ...scope, requestHash: bddRequestHash,
                reviewer: instructionPrincipal(ctx), worktree, lease }));
            } catch (caught) { confirmed = { ok: false, code: caught?.code ?? "AUTHORITY_RUNNER_UNAVAILABLE" }; }
            if (!confirmed.ok || !pending.value.response) return { envelope: errorEnvelope("specPatch", requestId, "BDD_COVERAGE_PROTECTED",
              "The BDD approval reached Git but its authority could not be confirmed", { causeCode: confirmed.code, retryable: true, specSlug: spec }) };
            try { await confirmRecoveredScratchWrite({ store, project, spec, topic, requestId, args, ctx, worktree, commit: pending.value.targetCommit }); }
            catch (caught) { return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", caught.message, { causeCode: caught.code, retryable: true, specSlug: spec }) }; }
            return { envelope: serviceSuccess("specPatch", requestId, pending.value.response) };
          }
          if (worktree.head === pending.value.baseCommit && ["intent", "pending"].includes(pending.value.state)) {
            const { git, cwd, branch } = worktree;
            const parent = await git.revParse(`${pending.value.targetCommit}^`, { cwd }).catch(() => null);
            const tree = await git.objectId(pending.value.targetCommit, `.specs/${spec}`, { cwd }).catch(() => null);
            const authors = await git.commitAuthors(`${pending.value.baseCommit}..${pending.value.targetCommit}`, { cwd }).catch(() => []);
            if (parent !== pending.value.baseCommit || tree !== pending.value.targetTree || !authors.length || authors.some((email) => email !== identity.email)) {
              return { envelope: errorEnvelope("specPatch", requestId, "BDD_COVERAGE_PROTECTED",
                "The reserved local BDD commit is unavailable or changed; reconcile without replacing user work",
                { causeCode: "BDD_REVIEW_RECOVERY_REQUIRED", retryable: true, specSlug: spec }) };
            }
            let resumed;
            try {
              resumed = await withAuthorityRunnerLease({ store, scope, requestHash: bddRequestHash,
                ref: `refs/heads/${branch}`, baseCommit: pending.value.baseCommit, targetCommit: pending.value.targetCommit,
                targetTree: pending.value.targetTree, worktree }, async (lease) => {
                const saved = pending.value;
                const reserved = await reserveBddReview({ store, worktree, lease, ...scope, requestHash: bddRequestHash,
                  reviewer: instructionPrincipal(ctx), baseCommit: saved.baseCommit, targetCommit: saved.targetCommit,
                  targetTree: saved.targetTree, expectedDigest: saved.expectedDigest, response: saved.response });
                if (!reserved.ok) return reserved;
                await lease.runBoundedPush({ git, cwd });
                return confirmBddReview({ store, ...scope, requestHash: bddRequestHash,
                  reviewer: instructionPrincipal(ctx), worktree, lease });
              });
            } catch (caught) { resumed = { ok: false, code: caught?.code ?? "AUTHORITY_RUNNER_UNAVAILABLE" }; }
            if (!resumed.ok || !pending.value.response) return { envelope: errorEnvelope("specPatch", requestId, "BDD_COVERAGE_PROTECTED",
              "The reserved BDD approval could not be safely resumed", { causeCode: resumed.code, retryable: true, specSlug: spec }) };
            try { await confirmRecoveredScratchWrite({ store, project, spec, topic, requestId, args, ctx, worktree, commit: pending.value.targetCommit }); }
            catch (caught) { return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", caught.message, { causeCode: caught.code, retryable: true, specSlug: spec }) }; }
            await mounts.refreshProject?.(project).catch(() => {});
            return { envelope: serviceSuccess("specPatch", requestId, pending.value.response) };
          }
          return { envelope: errorEnvelope("specPatch", requestId, "BDD_COVERAGE_PROTECTED",
            "A prior BDD approval is pending; reconcile the recorded Git push before retrying", { causeCode: "BDD_REVIEW_RECOVERY_REQUIRED", retryable: true, specSlug: spec }) };
        }
      }
      let migrationScope = null;
      let queryArgs = args;
      if (migration) {
        const snapshot = decodeHostedSnapshot(args.snapshot, { project, spec, topic, repository: repositoryBindingId(worktree?.repoUrl) });
        if (!snapshot) {
          return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "snapshot belongs to another project or branch; obtain a new snapshot", { causeCode: "SPEC_SNAPSHOT_MISMATCH", retryable: true, specSlug: spec }) };
        }
        migrationScope = { project, spec, topic, head: snapshot.head, repository: snapshot.repository };
        if (args.dryRun === false) {
          const requestHash = sha256(canonicalJson({ project, topic, args: { ...args, dryRun: false } }));
          const replay = await landedMigration({ git: worktree.git, cwd: worktree.cwd, ref: worktree.ref, spec, requestId, requestHash, proposalHash: args.expectedProposalHash, snapshot: snapshot.tree, scope: migrationScope });
          if (replay?.conflict) return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "requestId was already used for different migration content", { causeCode: "REQUEST_ID_REUSED", specSlug: spec }) };
          if (replay?.receipt) {
            if (!checkInstructionPreviewOwner(args.instructionPreview, { project, spec, topic, clientContext: args.clientContext,
              principal: instructionPrincipal(ctx), proposalHash: args.expectedProposalHash }, guideSecret)) {
              return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "The committed migration belongs to another instruction context", { causeCode: "INSTRUCTION_PREVIEW_MISMATCH", specSlug: spec }) };
            }
            const scope = authorityScope({ project, spec, topic, worktree });
            if (args.semanticReviewReceipt !== undefined) {
              const proof = readProposedMigrationReview(args.semanticReviewReceipt, guideSecret);
              if (ctx.role !== "owner" || !proof || proof.principal !== instructionPrincipal(ctx) ||
                  proof.decisionsHash !== migrationReviewDecisionHash(args.semanticDecisions)) {
                return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "The committed migration belongs to another owner review",
                  { causeCode: "PROPOSED_REVIEW_MISMATCH", specSlug: spec }) };
              }
              const pendingSemantic = await readSemanticReviewReservation({ store, project, spec, topic, worktree, requestHash: semanticRequestHash });
              if (pendingSemantic.status !== "present") return { envelope: errorEnvelope("specPatch", requestId, "SEMANTIC_REVIEW_UNAVAILABLE",
                "The migration review reservation is missing", { retryable: true, specSlug: spec }) };
              let reviewed;
              try {
                reviewed = await withAuthorityRunnerLease({ store, scope, requestHash: semanticRequestHash,
                  ref: `refs/heads/${worktree.branch}`, baseCommit: pendingSemantic.value.baseCommit,
                  targetCommit: pendingSemantic.value.targetCommit, worktree }, async (lease) => {
                  const semantic = await confirmSemanticReview({ store, project, spec, topic, worktree,
                    requestHash: semanticRequestHash, reviewer: proof.principal, lease });
                  return semantic.ok ? confirmProposedMigrationReview({ store, scope, proof, requestHash,
                    semanticRequestHash, worktree, lease }) : semantic;
                });
              } catch (caught) { reviewed = { ok: false, code: caught?.code ?? "AUTHORITY_RUNNER_UNAVAILABLE" }; }
              if (!reviewed.ok) return { envelope: errorEnvelope("specPatch", requestId, "SEMANTIC_REVIEW_UNAVAILABLE",
                "The migration reached Git but its proposed review is not confirmed; retry or reconcile",
                { causeCode: reviewed.code, retryable: true, specSlug: spec }) };
            }
            let pending;
            try { pending = await store?.getPreservedMigration?.(scope, requestHash); }
            catch (error) { return { envelope: errorEnvelope("specPatch", requestId, "PRESERVATION_STORE_UNAVAILABLE",
              "The migration receipt store is unavailable; retry this request", { causeCode: error?.code ?? null, retryable: true, specSlug: spec }) }; }
            if (pending) {
              const confirmed = await confirmPreservedMigration({ store, ...scope, requestHash,
                principal: instructionPrincipal(ctx), worktree });
              if (!confirmed.ok) return { envelope: errorEnvelope("specPatch", requestId,
                confirmed.code === "PRESERVATION_CONFIRM_UNAVAILABLE" ? "PRESERVATION_CONFIRM_UNAVAILABLE" : "CONFLICT",
                "The preservation receipt could not be confirmed against the remote branch", { causeCode: confirmed.code, retryable: true, specSlug: spec }) };
            }
            if (replay.publishedVersion) {
              const confirmation = await publish?.confirmMigrationPublication?.({ project, spec, version: replay.publishedVersion, commit: replay.commit, requestHash });
              if (!confirmation?.ok) return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "Migration reached Git, but its publication ledger is not yet confirmed; retry this request", { causeCode: "PUBLISHED_LEDGER_UNCONFIRMED", retryable: true, specSlug: spec }) };
            }
            try { await confirmRecoveredScratchWrite({ store, project, spec, topic, requestId, args, ctx, worktree, commit: replay.commit }); }
            catch (caught) { return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", caught.message, { causeCode: caught.code, retryable: true, specSlug: spec }) }; }
            replay.receipt.reason = args.reason;
            return { envelope: {
              schemaVersion: schemaVersion ?? "spec-kernel@2", requestId, operation: "specPatch", ok: true,
              graph: null, page: null,
              data: { schemaVersion: "spec-mcp-operations-patch@1", requestId, dryRun: false, proposalHash: args.expectedProposalHash, outcome: "APPLIED", receipt: replay.receipt },
              error: null, diagnostics: [], provenance: null,
            } };
          }
        }
        if (snapshot.head !== worktree?.head) {
          return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "snapshot belongs to another project, branch, or source revision; obtain a new snapshot", { causeCode: "SPEC_SNAPSHOT_MISMATCH", retryable: true, specSlug: spec }) };
        }
        if (args.dryRun === false) {
          const localHead = await worktree.git.revParse("HEAD", { cwd: worktree.cwd });
          const requestHash = sha256(canonicalJson({ project, topic, args: { ...args, dryRun: false } }));
          priorReservation = publish?.findMigrationReservation?.({ project, spec, requestHash }) ?? null;
          if (priorReservation) {
            if (priorReservation.expectedHead !== snapshot.head || priorReservation.repoUrl !== worktree.repoUrl || priorReservation.repoBranch !== worktree.branch || !priorReservation.tagObject) {
              return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "Pending publication reservation does not match the selected branch", { causeCode: "PUBLICATION_RECOVERY_REQUIRED", specSlug: spec }) };
            }
            resumedCommit = priorReservation.commitSha;
            if (await worktree.git.revParse(`${resumedCommit}^`, { cwd: worktree.cwd }).catch(() => null) !== snapshot.head) {
              return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "Pending publication commit no longer matches its source revision", { causeCode: "PUBLICATION_RECOVERY_REQUIRED", specSlug: spec }) };
            }
          }
          if (!priorReservation && pendingSemanticRecovery?.value) {
            const object = await worktree.git.revParse(publicationProtectionRef(requestHash), { cwd: worktree.cwd }).catch(() => null);
            const target = object ? await worktree.git.revParse(`${object}^{}`, { cwd: worktree.cwd }).catch(() => null) : null;
            if (target && target === pendingSemanticRecovery.value.targetCommit &&
                await worktree.git.revParse(`${target}^`, { cwd: worktree.cwd }).catch(() => null) === snapshot.head) {
              orphanTagObject = object;
              resumedCommit = target;
            }
          }
          if (localHead !== snapshot.head && !priorReservation && !resumedCommit) {
            const parent = await worktree.git.revParse("HEAD^", { cwd: worktree.cwd }).catch(() => null);
            const message = await worktree.git.run(["show", "-s", "--format=%B", localHead], { cwd: worktree.cwd });
            const ownPending = parent === snapshot.head &&
              message.stdout.split(/\r?\n/u).includes(`Spec-Request-Id: ${requestId}`) &&
              message.stdout.split(/\r?\n/u).includes(`Spec-Migration-Request: ${requestHash}`);
            if (ownPending && !priorReservation && pendingSemanticRecovery?.value.targetCommit === localHead) {
              resumedCommit = localHead;
              const object = await worktree.git.revParse(publicationProtectionRef(requestHash), { cwd: worktree.cwd }).catch(() => null);
              if (object) {
                const peeled = await worktree.git.revParse(`${object}^{}`, { cwd: worktree.cwd }).catch(() => null);
                if (peeled !== localHead) return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "Pending publication protection belongs to a different commit", { causeCode: "PUBLICATION_PROTECTION_CONFLICT", specSlug: spec }) };
                orphanTagObject = object;
              }
            } else if (ownPending && !priorReservation) {
              const dirty = await worktree.git.run(["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: worktree.cwd });
              if (dirty.stdout.trim()) return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "Worktree has local changes; resolve them before retry", { causeCode: "SPEC_WORKTREE_DIRTY", specSlug: spec }) };
              const object = await worktree.git.revParse(publicationProtectionRef(requestHash), { cwd: worktree.cwd }).catch(() => null);
              if (object) {
                const peeled = await worktree.git.revParse(`${object}^{}`, { cwd: worktree.cwd }).catch(() => null);
                if (peeled !== localHead) return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "Pending publication protection belongs to a different commit", { causeCode: "PUBLICATION_PROTECTION_CONFLICT", specSlug: spec }) };
                orphanTagObject = object;
                resumedCommit = localHead;
              } else {
                return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT",
                  "The prior checkout has no trusted recovery snapshot; preserve its files and reconcile it before retrying",
                  { causeCode: "SPEC_WORKTREE_RECONCILE_REQUIRED", specSlug: spec }) };
              }
            }
          }
        }
        queryArgs = { ...args, snapshot: snapshot.tree };
        delete queryArgs.topic;
        if (typeof publish?.inspectMigration !== "function") {
          const readme = await worktree.git.show(worktree.head, `.specs/${spec}/README.md`, { cwd: worktree.cwd }).catch(() => null);
          const replacement = (args.operations ?? []).find((operation) => operation?.document === "README.md" && operation.kind === "replace_document");
          const sourceMetadata = readme === null ? null : parseSpecMetadata(readme);
          const targetMetadata = parseSpecMetadata(replacement?.content ?? readme ?? "");
          const issue = sourceMetadata && (specMetadataIssue(sourceMetadata) ?? specMetadataIssue(targetMetadata));
          if (issue) return { envelope: errorEnvelope("specPatch", requestId, "VALIDATION_FAILED", issue.message,
            { causeCode: issue.code, specSlug: spec }) };
          if (readme === null || sourceMetadata.status.value === "ACTIVE" || targetMetadata.status.value === "ACTIVE") {
            return { envelope: errorEnvelope("specPatch", requestId, "VALIDATION_FAILED", "ACTIVE migration requires an available publication ledger", { causeCode: "PUBLICATION_LEDGER_UNAVAILABLE", specSlug: spec }) };
          }
        } else {
          publication = await publish.inspectMigration({ project, spec, worktree, operations: args.operations, role: ctx.role,
            requestHash: args.dryRun === false ? sha256(canonicalJson({ project, topic, args: { ...args, dryRun: false } })) : null });
          if (!publication.ok) return { envelope: errorEnvelope("specPatch", requestId, "VALIDATION_FAILED", publication.message, { causeCode: publication.code, specSlug: spec, fix: [{ tool: "spec_documents", arguments: { action: "read", project, spec, doc: "README.md", ...(topic !== null ? { topic } : {}) } }] }) };
        }
      }
      if (migration || topic !== null) {
        branchRoot = await materializeBranchRoot({ mounts, project, spec, worktree });
        if (!migration) {
          queryArgs = { ...args };
          delete queryArgs.topic;
        }
      }
      const root = branchRoot?.root ?? (spec === null ? null : await mounts.projectRoot(project));
      const queryService = branchRoot?.service ?? mounts.serviceFor(project);
      const bddAuthority = worktree && spec
        ? await readBddCoverageAuthority({ store, project, spec, topic, worktree }) : { status: "missing", authorityDigest: null };
      if (bddTransition && (bddAuthority.status === "unavailable" || bddAuthority.reason === "pending")) {
        return { envelope: errorEnvelope("specPatch", requestId, "BDD_COVERAGE_PROTECTED",
          "Another BDD approval is pending or its authority is unavailable", { causeCode: "BDD_AUTHORITY_BUSY", retryable: true, specSlug: spec }) };
      }
      const trustedBddMap = ["trusted", "legacy"].includes(bddAuthority.status) ? bddAuthority.map : null;
      let semanticAuthority = worktree && spec
        ? await readSemanticReviewAuthority({ store, project, spec, topic, worktree }) : { status: "missing", digest: null };
      if (semanticAuthority.status === "pending" && pendingSemanticRecovery && migration &&
          pendingSemanticRecovery.value.state === "locked") {
        const prior = await readReservedSemanticState({ store, project, spec, topic, worktree,
          requestHash: semanticRequestHash, reviewer: instructionPrincipal(ctx), participant: "target" });
        if (prior.ok) semanticAuthority = { status: prior.map ? "trusted" : "missing", digest: prior.digest, map: prior.map };
      }
      if (semanticTransition && ["pending", "unavailable"].includes(semanticAuthority.status)) {
        return { envelope: errorEnvelope("specPatch", requestId, "SEMANTIC_REVIEW_UNAVAILABLE",
          "Another review is pending or the semantic authority is unavailable", { causeCode: "SEMANTIC_REVIEW_BUSY", retryable: true, specSlug: spec }) };
      }
      const trustedSemanticMap = semanticAuthority.status === "trusted" ? semanticAuthority.map : null;
      const reviewScope = migration && worktree ? authorityScope({ project, spec, topic, worktree }) : null;
      const proposedReviewAuthority = reviewScope ? {
        read: async (proof) => {
          try { return await store?.getScopedAuthority?.("migration-review", reviewScope, proposedMigrationReviewKey(proof)) ?? { status: "unavailable" }; }
          catch { return { status: "unavailable" }; }
        },
        record: async (proof) => {
          try {
            const value = { schema: "omp-spec-kit/proposed-migration-review@1", scope: reviewScope, ...proof,
              sourceSnapshot: queryArgs.snapshot, mappingHash: sha256(canonicalJson(queryArgs.mapping)),
              baseCommit: migrationScope.head, requestId, state: "reviewed" };
            return await store?.compareAndSetScopedAuthority?.("migration-review", reviewScope, proposedMigrationReviewKey(proof), null, value) ?? { ok: false };
          } catch { return { ok: false }; }
        },
      } : null;
      envelope = await queryService.runQuery("specPatch", queryArgs, {
        requestId, schemaVersion, hostedCoverage: true, coverageOwner: ctx.role === "owner", migrationScope, project, guideTopic: topic,
        guidePrincipal: instructionPrincipal(ctx), guideCreateBranch: args.intent === "createSpec" ? "present" : null, guideSecret, trustedSemanticMap,
        proposedReview, proposedReviewAuthority, bddAuthorityChecked: true, trustedBddMap,
        migrationPublication: migration ? publication : null,
      });
      if (envelope.ok && envelope.data?.dryRun === true) {
        const status = bddAuthority.status;
        envelope.data.bddAuthority = { status, ...(status === "legacy" ? {
          message: "This canonical BDD map predates the authority journal. It uses the legacy Git-based trust boundary and has not been cryptographically attributed to an owner.",
        } : status === "invalid" || status === "unavailable" ? {
          message: "The BDD map is not trusted for this operation; inspect or obtain a current owner approval.",
        } : {}) };
      }
      if (migration && envelope.ok && envelope.data?.outcome === "PREVIEW" && publication?.active) {
        envelope.data.migration = { ...envelope.data.migration, publication: { currentVersion: publication.oldVersion ?? null, nextVersion: publication.version, previouslyPublished: publication.published, branch: topic === null ? "canonical" : "work" } };
      }
      for (const detail of [envelope.error, envelope.data?.error]) {
        if (!Array.isArray(detail?.fix)) continue;
        detail.fix = detail.fix.map((fix) => fix?.tool === "spec_documents"
          ? { ...fix, arguments: { ...fix.arguments, project, ...(topic !== null ? { topic } : {}) } }
          : fix);
      }
      if (!(envelope.ok && envelope.data?.outcome === "APPLIED")) return { envelope };
      if (createPending) {
        const prefix = `.specs/${spec}/`;
        const entries = envelope.data.receipt?.changedDocuments;
        const specFiles = [];
        try {
          if (!Array.isArray(entries) || entries.length === 0) throw new Error("validated scaffold receipt is empty");
          for (const entry of entries) {
            if (typeof entry.path !== "string" || !entry.path.startsWith(prefix)) throw new Error("invalid scaffold receipt path");
            const document = entry.path.slice(prefix.length);
            if (!canonicalDocumentKind(document, spec)) throw new Error("invalid scaffold document");
            const bytes = await readFile(path.join(root, ".specs", spec, document));
            if (sha256(bytes) !== entry.afterSha256) throw new Error("validated scaffold changed before publication");
            specFiles.push({ document, bytes });
          }
        } catch (error) {
          queryService.forgetApplied?.(requestId);
          await mounts.refreshProject?.(project).catch((refreshError) => logger(`refresh after invalid scaffold failed for ${project}/${spec}: ${refreshError.message}`));
          return { envelope: errorEnvelope("specPatch", requestId, "INTERNAL_ERROR", `the isolated scaffold could not be published: ${error.message}`, { causeCode: "SCAFFOLD_CREATE_FAILED", retryable: true, specSlug: spec }) };
        }
        // Publishing the isolated scaffold pushes from a private temporary
        // repository. Release the project snapshot lock before that network
        // step so readers are not blocked while the candidate is still absent.
        // Drop the uncommitted local scaffold from the readable corpus first.
        let scaffoldReadRootRefreshed = false;
        await mounts.refreshProject(project).then(() => { scaffoldReadRootRefreshed = true; }).catch(() => {});
        release();
        let created;
        try {
          const createProof = createScaffoldProof({ project, spec, principal: instructionPrincipal(ctx), args,
            files: specFiles, proposalHash: envelope.data.proposalHash, secret: guideSecret });
          created = await branchManager.ensureCanonical({ project, spec, requestId, login: holder, specFiles, createProof });
        } catch (error) {
          created = { ok: false, error: { code: error?.code ?? "SCAFFOLD_PUBLISH_FAILED" } };
        }
        if (!created.ok) {
          queryService.forgetApplied?.(requestId);
          if (!scaffoldReadRootRefreshed) await mounts.refreshProject?.(project).catch((refreshError) => logger(`refresh after failed create failed for ${project}/${spec}: ${refreshError.message}`));
          return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "specification branch could not be created after the scaffold was validated", { causeCode: created.error?.code ?? null, retryable: true, specSlug: spec }) };
        }
        await mounts.refreshProject?.(project).catch((refreshError) => logger(`refresh after create failed for ${project}/${spec}: ${refreshError.message}`));
        await publish?.publishSpec?.(project, spec).catch((publishError) => logger(`publish after create failed for ${project}/${spec}: ${publishError.message}`));
        logger(`created ${project}/${spec} with ${specFiles.length} scaffold documents`);
        return { envelope };
      }
      if (worktree === null) return { envelope };
      const receipt = envelope.data.receipt ?? {};
      if (receipt.archive !== undefined && receipt.archive?.destination !== `.specs/archive/${spec}`) {
        release();
        queryService.forgetApplied?.(requestId);
        await mounts.refreshProject?.(project).catch(() => {});
        return { envelope: errorEnvelope("specPatch", requestId, "INTERNAL_ERROR", "the archive receipt names an unexpected destination",
          { retryable: false, causeCode: "ARCHIVE_DESTINATION_INVALID", specSlug: spec }) };
      }
      const writeMessage = commitMessage({
        subject: receipt.archive === undefined
          ? `spec(${project}): apply ${short(receipt.proposalHash)}`
          : `spec(${project}): archive ${short(receipt.proposalHash)}`,
        trailers: {
          "Spec-Author": holder,
          "Spec-Request-Id": String(requestId ?? ""),
          ...(migration ? {
            "Spec-Migration-Proposal": String(receipt.proposalHash ?? ""),
            "Spec-Migration-Request": sha256(canonicalJson({ project, topic, args: { ...args, dryRun: false } })),
            "Spec-Migration-Source": String(receipt.migration?.sourceHash ?? ""),
            ...(topic === null && publication?.active ? { "Spec-Migration-Version": publication.version } : {}),
          } : {}),
        },
      });
      try {
        scratchScope = authorityScope({ project, spec, topic, worktree });
        // Staged operator changes in the main checkout are never part of a
        // service write (scratch isolation would silently strand them):
        // refuse before staging anything, preserving index and bytes.
        const stagedMain = (await worktree.git.run(["diff", "--cached", "--name-only", "-z"], { cwd: worktree.cwd }).catch(() => ({ stdout: "staged" }))).stdout;
        if (stagedMain.trim()) throw Object.assign(new Error("the checkout has staged changes that are not part of this write; reconcile the checkout before retrying"), { code: "SPEC_WORKTREE_DIRTY" });
        const payloadHash = sha256(canonicalJson({ project, spec, topic, args: { ...args, dryRun: false }, principal: instructionPrincipal(ctx) }));
        // A replay-advanced intent (recordReconciledBase) is bound to the
        // replay tip, not the current remote tip; resume it from its own
        // recorded base instead of failing the baseCommit equality check.
        const priorIntent = await store?.getScopedAuthority?.("write-intent", scratchScope,
          scratchWriteKey(requestId, scratchScope)).catch(() => null);
        const intentBase = priorIntent?.status === "present" && ["preparing", "tree", "commit", "confirmed"].includes(priorIntent.value?.state)
          ? priorIntent.value.baseCommit : worktree.head;
        scratchIntent = await openScratchWrite({ store, scope: scratchScope, requestId, requestHash: payloadHash,
          principal: instructionPrincipal(ctx), baseCommit: intentBase });
        if (scratchIntent.value.state === "confirmed") {
          throw Object.assign(new Error("The previously confirmed write is no longer the exact remote tip; obtain a fresh proposal"), { code: "WRITE_INTENT_CONFLICT" });
        }
        if (scratchIntent.value.state !== "preparing") {
          const saved = scratchIntent.value.response;
          if (saved?.proposalHash !== envelope.data.proposalHash ||
              canonicalJson(saved?.receipt?.changedDocuments) !== canonicalJson(receipt.changedDocuments)) {
            throw Object.assign(new Error("The saved write differs from this proposal"), { code: "WRITE_INTENT_CONFLICT" });
          }
        }
        const protectedCommit = await readScratchCommit({ intent: scratchIntent, worktree });
        if (protectedCommit && resumedCommit && protectedCommit !== resumedCommit) {
          throw Object.assign(new Error("The protected write and publication reservations disagree"), { code: "WRITE_INTENT_CONFLICT" });
        }
        if (protectedCommit) resumedCommit = protectedCommit;
        let baseHead = worktree.head;
        const mount = { ...worktree, cwd: path.dirname(worktree.mirrorDir) };
        resumedPrivateTree = receipt.archive !== undefined && Boolean(resumedCommit);
        scratchWorktree = await createIsolatedGitWorktree({ mount, project, spec, topic, branch: worktree.branch, ref: worktree.ref,
          head: resumedPrivateTree ? baseHead : resumedCommit ?? baseHead, includeAssets: receipt.archive !== undefined });
        if (!resumedCommit && !resumedPrivateTree) {
          mainWorktreeCwd = worktree.cwd;
          // Replay commits already on the main worktree branch (e.g. an
          // earlier rejected push) onto the scratch base so they are never
          // silently dropped: foreign authors then surface in the scratch
          // range check, and a conflicting replay surfaces as a retryable
          // GIT_PUSH_FAILED with the main worktree untouched.
          const mainHead = await scratchWorktree.git.revParse("HEAD", { cwd: worktree.cwd }).catch(() => null);
          if (mainHead && mainHead !== baseHead) {
            const localCommits = (await scratchWorktree.git.run(["rev-list", "--reverse", `${baseHead}..${mainHead}`], { cwd: worktree.cwd }))
              .stdout.split(/\r?\n/u).filter(Boolean);
            for (const localCommit of localCommits) {
              const localTree = await scratchWorktree.git.revParse(`${localCommit}^{tree}`, { cwd: worktree.cwd });
              const localParent = (await scratchWorktree.git.run(["show", "-s", "--format=%P", localCommit], { cwd: worktree.cwd })).stdout.trim().split(/\s+/u)[0];
              const parentTree = localParent ? await scratchWorktree.git.revParse(`${localParent}^{tree}`, { cwd: worktree.cwd }).catch(() => null) : null;
              if (localTree === parentTree) {
                const meta = (await scratchWorktree.git.run(["show", "-s", "--format=%an%x00%ae%x00%B", localCommit], { cwd: worktree.cwd })).stdout.split("\0");
                await scratchWorktree.git.run(["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`,
                  "commit", "--quiet", "--allow-empty", `--author=${meta[0].trim()} <${meta[1].trim()}>`, "-m", meta.slice(2).join("\0").trim()], { cwd: scratchWorktree.cwd });
              } else {
                const pick = (extra) => scratchWorktree.git.run(["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`,
                  "cherry-pick", ...extra, localCommit], { cwd: scratchWorktree.cwd });
                try {
                  await pick(["--empty=keep"]);
                } catch {
                  await scratchWorktree.git.run(["cherry-pick", "--abort"], { cwd: scratchWorktree.cwd }).catch(() => {});
                  // Older Git lacks cherry-pick --empty: a pick that became
                  // empty against the new base (same content already landed
                  // there under another SHA) must replay as an empty commit,
                  // not wedge every later write as a false conflict.
                  // merge-tree exits non-zero on conflicts while still
                  // printing a tree (a modify/delete conflict can resolve
                  // to exactly HEAD's tree): only a CLEAN merge whose tree
                  // equals HEAD is a became-empty replay.
                  let mergedTree = null;
                  try {
                    const merged = await scratchWorktree.git.run(["merge-tree", "--write-tree", "HEAD", localCommit],
                      { cwd: scratchWorktree.cwd });
                    mergedTree = merged.stdout.split(/\r?\n/u)[0]?.trim() || null;
                  } catch { mergedTree = null; }
                  const headTree = await scratchWorktree.git.revParse("HEAD^{tree}", { cwd: scratchWorktree.cwd }).catch(() => null);
                  if (mergedTree && mergedTree === headTree) {
                    const meta = (await scratchWorktree.git.run(["show", "-s", "--format=%an%x00%ae%x00%B", localCommit], { cwd: worktree.cwd })).stdout.split("\0");
                    await scratchWorktree.git.run(["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`,
                      "commit", "--quiet", "--allow-empty", `--author=${meta[0].trim()} <${meta[1].trim()}>`, "-m", meta.slice(2).join("\0").trim()], { cwd: scratchWorktree.cwd });
                  } else {
                    try {
                      await pick([]);
                    } catch {
                      await scratchWorktree.git.run(["cherry-pick", "--abort"], { cwd: scratchWorktree.cwd }).catch(() => {});
                      throw Object.assign(new Error("local commit conflicts with the moved remote; preserved on the clone for reconciliation"), { code: "GIT_PUSH_FAILED" });
                    }
                  }
                }
              }
            }
            if (localCommits.length) {
              const replayTip = await scratchWorktree.git.revParse("HEAD", { cwd: scratchWorktree.cwd });
              if (replayTip !== baseHead) {
                scratchIntent = await recordReconciledBase({ store, scope: scratchScope, intent: scratchIntent, worktree: scratchWorktree, commit: replayTip });
                baseHead = replayTip;
                scratchWorktree.head = replayTip;
              }
              await markIndexOnlyPaths(scratchWorktree.git, scratchWorktree.cwd, spec, receipt.archive !== undefined);
            }
          }
        }
        if (!resumedCommit && receipt.archive !== undefined && scratchIntent.value.state === "tree") {
          scratchIntent = await recordScratchTree({ store, scope: scratchScope, intent: scratchIntent, worktree: scratchWorktree,
            tree: scratchIntent.value.tree, response: scratchIntent.value.response });
          const baseTree = await scratchWorktree.git.revParse(`${baseHead}^{tree}`, { cwd: scratchWorktree.cwd });
          resumedCommit = baseTree === scratchIntent.value.tree ? baseHead :
            (await scratchWorktree.git.run(["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`,
              "-c", "commit.gpgsign=false", "commit-tree", scratchIntent.value.tree, "-p", baseHead, "-m", writeMessage],
            { cwd: scratchWorktree.cwd })).stdout.trim();
          scratchIntent = await recordScratchCommit({ store, scope: scratchScope, intent: scratchIntent, worktree: scratchWorktree, commit: resumedCommit });
          resumedPrivateTree = true;
        }
        if (resumedCommit && !resumedPrivateTree) {
          await scratchWorktree.git.run(["update-ref", scratchWorktree.ref, baseHead, resumedCommit], { cwd: scratchWorktree.cwd });
          scratchWorktree.head = baseHead;
        }
        worktree = scratchWorktree;
        preWriteWorktreeDigest = await protectedWorktreeDigest({ git: worktree.git, cwd: worktree.cwd, spec });
        if (!preWriteWorktreeDigest) throw Object.assign(new Error("The private checkout cannot be inspected"), { code: "SPEC_WORKTREE_DIRTY" });
        preWriteSpecState = await specificationDirectoryDigest(worktree.cwd, spec, { maxFileBytes: 32 * 1024 * 1024 });
        if (!preWriteSpecState.ok) throw Object.assign(new Error("The private checkout preimages cannot be inspected"), { code: "SPEC_WORKTREE_DIRTY" });
        if (receipt.archive !== undefined) preWriteBinding = await readFile(path.join(worktree.cwd, ".spec-kit.json"));
      } catch (caught) {
        queryService.forgetApplied?.(requestId);
        await mounts.refreshProject?.(project).catch(() => {});
        return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", caught?.message ?? "The private write could not be prepared",
          { causeCode: caught?.code ?? "WRITE_INTENT_UNAVAILABLE", retryable: true, specSlug: spec }) };
      }
      const { git, cwd, branch } = worktree;
      let committedHead = null;
      let committedWorktreeDigest = null;

      let preservationScope = null;
      let semanticScope = null;
      let proposedMigrationScope = null;
      let bddScope = null;
      let authorityLease = null;
      // Archival removes the live spec tree and installs it under
      // `.specs/archive/<spec>`. Mirror that exact move on the branch; copying
      // the source tree would read a directory the kernel already removed.
      const archiveDestination = receipt.archive === undefined ? null : `.specs/archive/${spec}`;
      // A replay of an archive that already landed has nothing left in the
      // read root to copy: the branch holds the archive and the live tree is
      // gone. Check the branch before syncSpecTree reads a missing directory.
      const archiveLanded = async () => {
        if (archiveDestination === null) return false;
        for (const ref of ["HEAD", `origin/${branch}`]) {
          const archived = await git.objectType(ref, archiveDestination, { cwd }).catch(() => null);
          if (archived !== "tree") continue;
          const live = await git.objectType(ref, `.specs/${spec}`, { cwd }).catch(() => null);
          if (live === null) return true;
        }
        return false;
      };
      const forgetApplied = () => {
        if (typeof requestId !== "string" || requestId.length === 0) return;
        try {
          queryService.forgetApplied?.(requestId);
        } catch (error) {
          logger(`could not clear the applied memo for ${project}/${spec}: ${error.message}`);
        }
      };
      if (receipt.archive !== undefined && receipt.archive?.destination !== archiveDestination) {
        forgetApplied();
        await mounts.refreshProject?.(project).catch((refreshError) => logger(`refresh after invalid archive receipt failed for ${project}/${spec}: ${refreshError.message}`));
        release();
        return {
          envelope: errorEnvelope("specPatch", requestId, "INTERNAL_ERROR", "the archive receipt names an unexpected destination", {
            retryable: false,
            causeCode: "ARCHIVE_DESTINATION_INVALID",
            specSlug: spec,
          }),
        };
      }
      const pushBotCommits = async (lease = null) => {
        const foreign = await foreignAuthors({ git, cwd, branch, identity, target: committedHead ?? "HEAD" });
        if (foreign.length > 0) {
          const refusal = new Error(`the clone carries commits authored by ${foreign.join(", ")}`);
          refusal.causeCode = "FOREIGN_COMMITS";
          throw refusal;
        }
        if (lease) {
          const ref = `refs/heads/${branch}`;
          const refs = await git.lsRemote(ref, { cwd });
          if (!(refs instanceof Map) || refs.get(ref) !== worktree.head) {
            throw Object.assign(new Error("The remote branch changed after the reviewed snapshot"), { causeCode: "SPEC_SNAPSHOT_MISMATCH" });
          }
        }
        if (branchRoot && migration && topic === null && publication?.active) {
          const tagRef = `refs/tags/${publishTagName(project, spec, publication.version)}`;
          let tag;
          if (priorReservation || orphanTagObject) {
            const object = priorReservation?.tagObject ?? orphanTagObject;
            const peeled = await git.revParse(`${object}^{}`, { cwd }).catch(() => null);
            const tagText = await git.run(["cat-file", "-p", object], { cwd }).then((result) => result.stdout).catch(() => "");
            // The protected object is pushed by object ID; an unrelated local
            // tag is neither used nor deleted during this exact recovery.
            if (peeled !== committedHead || !tagText.split(/\r?\n/u).includes(`tag ${publishTagName(project, spec, publication.version)}`)) throw Object.assign(new Error("Reserved tag object is missing or does not match recovery"), { causeCode: "PUBLICATION_RECOVERY_REQUIRED" });
            tag = { ref: tagRef, object, git, cwd };
          } else {
            ownedTag = await createOwnedPublicationTag({ git, cwd, project, spec, version: publication.version, commit: committedHead, identity });
            tag = ownedTag;
          }
          publicationTree = await git.objectId(committedHead, `.specs/${spec}`, { cwd });
          const requestHash = sha256(canonicalJson({ project, topic, args: { ...args, dryRun: false } }));
          const refGit = Object.create(git);
          refGit.run = (gitArgs, options) => git.run(["-c", `core.hooksPath=${path.join(worktree.scratchRoot, "empty-hooks")}`, ...gitArgs], options);
          protectedTag = await protectPublicationTag({ tag: { ...tag, git: refGit, cwd: worktree.mirrorDir }, requestHash });
          publicationReservation = await publish.reserveMigrationPublication({ project, spec, publication, metadata: {
            requestHash,
            commitSha: committedHead, tagObject: tag.object, digest: publicationTree, expectedHead: worktree.head, repoUrl: worktree.repoUrl, repoBranch: branch,
          } });
          if (!publicationReservation.ok) throw Object.assign(new Error(publicationReservation.message), { causeCode: publicationReservation.code });
          preserveProtection = true;
          if (ownedTag) { await removeOwnedPublicationTag(ownedTag); ownedTag = null; }
          const push = () => pushBranchAndPublicationTag({ git, cwd, branch, expectedHead: worktree.head, tag });
          if (lease) await lease.runPublicationPush({ git, cwd, tag }); else await push();
          scratchCleanupTag = { ref: tag.ref, object: tag.object };
        } else if (branchRoot || lease) {
          // A normal fast-forward push can still succeed after the remote was
          // rewound. The explicit lease pins the exact tip used for preview.
          const push = () => git.run(["push", `--force-with-lease=refs/heads/${branch}:${worktree.head}`, "origin", `${committedHead}:refs/heads/${branch}`], { cwd });
          if (lease && scratchTargetTree) await lease.runBoundedPush({ git, cwd });
          else if (lease) await lease.runPush(push);
          else await push();
        } else {
          const push = () => git.push({ refspec: `HEAD:refs/heads/${branch}` }, { cwd });
          if (lease) await lease.runPush(push); else await push();
        }
      };
      const afterPush = async () => {
        await mounts.refreshProject?.(project).catch((refreshError) => logger(`refresh after write failed for ${project}/${spec}: ${refreshError.message}`));
        if (topic !== null) return;
        // Publish is post-confirmation work (FR-11): the write already
        // succeeded, so a publish failure is logged, never reported as a
        // failed write.
        await publish?.publishSpec(project, spec).then((result) => {
          if (result?.outcome === "published" || result?.outcome === "adopted") logger(`published ${result.spec}@${result.version}`);
          if (result?.outcome === "rejected") logger(`publish rejected ${result.spec}: ${result.code}`);
          if (result?.outcome === "skipped") logger(`publish skipped ${result.spec}: ${result.reason}`);
        }).catch((publishError) => logger(`publish after write failed for ${project}/${spec}: ${publishError.message}`));
      };
      const confirmAfterPush = async () => {
        if (preservationScope) {
          const confirmed = await confirmPreservedMigration({ store, ...preservationScope,
            principal: instructionPrincipal(ctx), worktree });
          if (!confirmed.ok) return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT",
            "The migration reached Git but its preservation receipt is not confirmed; retry the same request",
            { causeCode: confirmed.code, retryable: true, specSlug: spec }) };
        }
        if (semanticScope) {
          const confirmed = await confirmSemanticReview({ store, project, spec, topic, worktree,
            requestHash: semanticRequestHash, reviewer: instructionPrincipal(ctx), lease: authorityLease });
          if (!confirmed.ok) return { envelope: errorEnvelope("specPatch", requestId, "SEMANTIC_REVIEW_UNAVAILABLE",
            "The change reached Git but its semantic authority was not confirmed; retry or reconcile", { causeCode: confirmed.code, retryable: true }) };
        }
        if (proposedMigrationScope) {
          const confirmed = await confirmProposedMigrationReview({ store, ...proposedMigrationScope, worktree, lease: authorityLease });
          if (!confirmed.ok) return { envelope: errorEnvelope("specPatch", requestId, "SEMANTIC_REVIEW_UNAVAILABLE",
            "The migration reached Git but its proposed review was not confirmed; retry or reconcile", { causeCode: confirmed.code, retryable: true }) };
        }
        if (bddScope) {
          const confirmed = await confirmBddReview({ store, ...bddScope, worktree, lease: authorityLease });
          if (!confirmed.ok) return { envelope: errorEnvelope("specPatch", requestId, "BDD_COVERAGE_PROTECTED",
            "The change reached Git but its BDD authority was not confirmed; retry or reconcile", { causeCode: confirmed.code, retryable: true }) };
        }
        await afterPush().catch((postError) => logger(`post-write work failed for ${project}/${spec}: ${postError.message}`));
        try {
          scratchIntent = await confirmScratchWrite({ store, scope: scratchScope, intent: scratchIntent, worktree });
          scratchCleanup = true;
        } catch (caught) {
          return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "The write reached Git but its exact recovery record could not be confirmed",
            { causeCode: caught?.code ?? "WRITE_INTENT_UNAVAILABLE", retryable: true, specSlug: spec }) };
        }
        return null;
      };
      const commitPublicationReservation = () => {
        if (!publicationReservation?.ok) return false;
        const reservation = publicationReservation;
        publicationReservation = null;
        try {
          reservation.commit({ digest: publicationTree, commitSha: committedHead, repoUrl: worktree.repoUrl, repoBranch: branch });
          return true;
        } catch (error) {
          logger(`publication ledger commit failed for ${project}/${spec}: ${error.message}`);
          return false;
        }
      };
      let stage = "sync";
      try {
        let resuming = resumedPrivateTree;
        if (resumedPrivateTree) committedHead = resumedCommit;
        if (!resumedPrivateTree && (branchRoot || semanticTransition || bddTransition)) {
          const localHead = await git.revParse("HEAD", { cwd });
          if (await protectedWorktreeDigest({ git, cwd, spec }) !== preWriteWorktreeDigest) {
            throw Object.assign(new Error("checkout bytes changed while the proposal was prepared"), { causeCode: "SPEC_WORKTREE_DIRTY" });
          }
          if (resumedCommit) {
            const expectedBase = scratchIntent?.value?.baseCommit ?? worktree.head;
            if (resumedCommit !== expectedBase && await git.revParse(`${resumedCommit}^`, { cwd }).catch(() => null) !== expectedBase) throw new Error("reserved commit no longer has the reviewed parent");
            if (await git.revParse("HEAD", { cwd }) !== resumedCommit) throw new Error("reserved commit is unavailable in this worktree");
            const desired = migration ? await specificationDirectoryDigest(root, spec) : null;
            if (migration && !await matchesReservedSpec({ git, cwd, revision: resumedCommit, spec, desired })) {
              throw new Error("reserved commit differs from the reviewed migration result");
            }
            committedHead = resumedCommit;
            resuming = true;
          } else if (localHead !== worktree.head) {
            throw Object.assign(new Error("the private checkout differs from the selected remote tip"), { causeCode: "SPEC_WORKTREE_RECONCILE_REQUIRED" });
          }
        }
        const alreadyArchived = await archiveLanded();
        if (!alreadyArchived && !resuming) {
          if (await protectedWorktreeDigest({ git, cwd, spec }) !== preWriteWorktreeDigest) {
            throw Object.assign(new Error("checkout bytes changed while the proposal was prepared"), { causeCode: "SPEC_WORKTREE_DIRTY" });
          }
          if (archiveDestination !== null) {
            if (!await safeAbsentWorktreePath({ cwd, relative: archiveDestination })) {
              throw Object.assign(new Error("archive destination already exists; its contents were preserved"), { causeCode: "SPEC_WORKTREE_DIRTY" });
            }
          }
          await syncSpecTree({ fromRoot: root, worktree, spec, archiveDestination, receipt,
            before: preWriteSpecState, bindingBefore: preWriteBinding, holder, reason: args.reason,
            faultInjector: checkoutFaultInjector ? (point) => checkoutFaultInjector(point, { project, spec, cwd }) : null });
        }
        const changed = alreadyArchived || resuming
          ? []
          : archiveDestination === null
            ? [`.specs/${spec}`]
            : [".spec-kit.json", `.specs/${spec}`, archiveDestination];
        stage = "add";
        if (changed.length) await git.add(changed, { cwd });
        const stagedTree = resumedPrivateTree ? scratchIntent.value.tree : (await git.run(["write-tree"], { cwd })).stdout.trim();
        scratchIntent = await recordScratchTree({ store, scope: scratchScope, intent: scratchIntent, worktree,
          tree: stagedTree, response: scratchIntent.value.response ?? envelope.data,
          faultInjector: checkoutFaultInjector ? (point) => checkoutFaultInjector(point, { project, spec, cwd }) : null });
        checkoutFaultInjector?.("after-scratch-tree", { project, spec, cwd });
        stage = "commit";
        if (!resuming && await git.hasStagedChanges({ cwd })) {
          const staged = await git.run(["diff", "--cached", "--name-only", "-z", "--"], { cwd });
          const allowed = (name) => changed.some((target) => name === target || name.startsWith(`${target}/`));
          if (staged.stdout.split("\u0000").filter(Boolean).some((name) => !allowed(name))) {
            throw Object.assign(new Error("Worktree index contains changes outside the requested specification"), { causeCode: "SPEC_WORKTREE_DIRTY" });
          }
          await git.commit({
            message: writeMessage,
            authorName: identity.name,
            authorEmail: identity.email,
            cwd,
            paths: changed,
          });
          committedHead = await git.revParse("HEAD", { cwd });
        } else {
          // A replay (or a no-op write): the branch already carries the
          // change, so pushing below is a no-op. Creating an empty commit
          // would rewrite the same content under a new SHA.
          logger(`nothing to commit for ${project}/${spec}; the write is already on the branch`);
        }
        committedHead ??= await git.revParse("HEAD", { cwd });
        scratchIntent = await recordScratchCommit({ store, scope: scratchScope, intent: scratchIntent, worktree, commit: committedHead,
          faultInjector: checkoutFaultInjector ? (point) => checkoutFaultInjector(point, { project, spec, cwd }) : null });
        checkoutFaultInjector?.("after-scratch-commit", { project, spec, cwd });
        if (migration && semanticTransition) {
          committedWorktreeDigest = await protectedWorktreeDigest({ git, cwd, spec });
          if (!committedWorktreeDigest) throw Object.assign(new Error("cannot protect the exact checkout bytes for migration recovery"), { causeCode: "SPEC_WORKTREE_DIRTY" });
        }
        // Commit is the last step that needs the write lock: everything below
        // is remote work (push, publish) and must not block reads.
        if (!branchRoot) release();
      } catch (error) {
        // The kernel already applied the change to the read root, but the
        // branch never received it. Drop the APPLIED memo (otherwise the same
        // requestId replays a write that never landed), rebuild the
        // materialised root from the committed branches, and report the
        // failure — never let a failed commit masquerade as a successful push
        // of an empty range.
        forgetApplied();
        await mounts.refreshProject?.(project).catch((refreshError) => logger(`refresh after failed commit failed for ${project}/${spec}: ${refreshError.message}`));
        release();
        return {
          envelope: errorEnvelope("specPatch", requestId, error?.causeCode ? "CONFLICT" : "INTERNAL_ERROR", `write applied locally but the ${stage} step on the specs branch failed: ${error.message}`, {
            retryable: true,
            causeCode: error?.causeCode ?? (stage === "commit" ? "GIT_COMMIT_FAILED" : "WRITE_STAGING_FAILED"),
            stage,
            specSlug: spec,
          }),
        };
      }
      const finishWrite = async (lease = null) => {
      authorityLease = lease;
      if (bddTransition) {
        const targetCommit = committedHead ?? await git.revParse("HEAD", { cwd });
        const targetTree = await git.objectId(targetCommit, `.specs/${spec}`, { cwd });
        const repository = repositoryBindingId(worktree.repoUrl);
        const reserved = await reserveBddReview({ store, worktree, lease, project, repository, spec, topic,
          requestHash: bddRequestHash, reviewer: instructionPrincipal(ctx), baseCommit: worktree.head,
          targetCommit, targetTree, expectedDigest: bddAuthority.authorityDigest ?? null, response: envelope.data });
        if (!reserved.ok) {
          forgetApplied();
          return { envelope: errorEnvelope("specPatch", requestId, "BDD_COVERAGE_PROTECTED",
            "The BDD authority could not be reserved before push", { causeCode: reserved.code, retryable: true, specSlug: spec }) };
        }
        bddScope = { project, repository, spec, topic, requestHash: bddRequestHash, reviewer: instructionPrincipal(ctx) };
      }
      if (semanticTransition) {
        const targetCommit = committedHead ?? await git.revParse("HEAD", { cwd });
        const targetTree = await git.objectId(targetCommit, `.specs/${spec}`, { cwd });
        const reserved = await reserveSemanticReview({ store, project, spec, topic, worktree,
          requestHash: semanticRequestHash, reviewer: instructionPrincipal(ctx), baseCommit: worktree.head,
          targetCommit, targetTree, expectedDigest: semanticAuthority.digest ?? null, response: envelope.data,
          worktreeDigest: committedWorktreeDigest, lease });
        if (!reserved.ok) {
          forgetApplied();
          return { envelope: errorEnvelope("specPatch", requestId, "SEMANTIC_REVIEW_UNAVAILABLE",
            "The review authority could not be reserved before push; the operation remains pending for reconciliation",
            { causeCode: reserved.code, retryable: true, specSlug: spec }) };
        }
        semanticScope = { project, spec, topic, requestHash: semanticRequestHash };
        if (migration) {
          const proof = receipt.migration?.proposedReview;
          if (!proof || proof.principal !== instructionPrincipal(ctx)) return { envelope: errorEnvelope("specPatch", requestId,
            "SEMANTIC_REVIEW_UNAVAILABLE", "The verified proposed migration review is missing", { causeCode: "PROPOSED_REVIEW_MISMATCH" }) };
          const scope = authorityScope({ project, spec, topic, worktree });
          const requestHash = sha256(canonicalJson({ project, topic, args: { ...args, dryRun: false } }));
          const reservedReview = await reserveProposedMigrationReview({ store, scope, proof, requestHash, semanticRequestHash,
            sourceSnapshot: receipt.migration.snapshot, mappingHash: receipt.migration.sourceHash,
            baseCommit: worktree.head, targetCommit, targetTree, lease });
          if (!reservedReview.ok) {
            forgetApplied();
            return { envelope: errorEnvelope("specPatch", requestId, "SEMANTIC_REVIEW_UNAVAILABLE",
              "The proposed migration review could not be reserved before push", { causeCode: reservedReview.code, retryable: true, specSlug: spec }) };
          }
          proposedMigrationScope = { scope, proof, requestHash, semanticRequestHash };
        }
      }
      if (migration && receipt.migration?.preservationOnly === true) {
        const requestHash = sha256(canonicalJson({ project, topic, args: { ...args, dryRun: false } }));
        const repository = repositoryBindingId(worktree.repoUrl);
        const targetCommit = committedHead ?? await git.revParse("HEAD", { cwd });
        const targetTree = await git.objectId(targetCommit, `.specs/${spec}`, { cwd });
        const reserved = await reservePreservedMigration({ store, project, repository, spec, topic, requestHash,
          sourceSnapshot: receipt.migration.snapshot, mappingHash: receipt.migration.sourceHash,
          baseCommit: worktree.head, targetCommit, targetTree, guideSetHash: receipt.migration.guideSetHash,
          principal: instructionPrincipal(ctx) });
        if (!reserved.ok) {
          forgetApplied();
          await mounts.refreshProject?.(project).catch(() => {});
          return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT",
            "The preservation receipt could not be reserved; no migration was pushed",
            { causeCode: reserved.code, retryable: true, specSlug: spec }) };
        }
        preservationScope = { project, repository, spec, topic, requestHash };
      }
      try {
        await pushBotCommits(lease);
      } catch (error) {
        if (publicationReservation?.ok) {
          const tagRef = `refs/tags/${publishTagName(project, spec, publication.version)}`;
          let observed = null;
          try {
            const probe = await git.runBounded(["ls-remote", "origin", `refs/heads/${branch}`, `${tagRef}*`], { cwd, timeoutMs: 5_000 });
            observed = new Map(probe.stdout.split(/\r?\n/u).filter(Boolean).map((line) => { const [sha, ref] = line.split("\t"); return [ref, sha]; }));
          } catch {}
          const remoteBranch = observed?.get(`refs/heads/${branch}`) ?? null;
          const remoteTag = observed?.get(`${tagRef}^{}`) ?? observed?.get(tagRef) ?? null;
          if (remoteBranch === committedHead && remoteTag === committedHead) {
            if (!commitPublicationReservation()) return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "Migration reached Git, but its publication ledger is not yet confirmed; retry this request", { causeCode: "PUBLISHED_LEDGER_UNCONFIRMED", retryable: true, specSlug: spec }) };
            const confirmation = await publish.confirmMigrationPublication({ project, spec, version: publication.version, commit: committedHead, requestHash: sha256(canonicalJson({ project, topic, args: { ...args, dryRun: false } })) });
            if (!confirmation.ok) return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "Migration reached Git, but its publication ledger is not yet confirmed; retry this request", { causeCode: "PUBLISHED_LEDGER_UNCONFIRMED", retryable: true, specSlug: spec }) };
            protectedTag = null; preserveProtection = false;
            const failed = await confirmAfterPush();
            if (failed) return failed;
            return { envelope };
          }
          if (!observed || remoteTag === committedHead) {
            publicationReservation = null; // durable reservation remains for verified recovery
            return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "Git outcome is unknown; retry to reconcile the publication ledger", { causeCode: "PUBLISHED_LEDGER_UNCONFIRMED", retryable: true, specSlug: spec }) };
          }
          publicationReservation.rollback();
          publicationReservation = null;
          if (error?.verifiedAtomicRejection !== true && error?.verifiedNoPush !== true) {
            preserveProtection = false;
            await removePublicationProtection(protectedTag);
            protectedTag = null;
          }
        }
        if ((error?.verifiedAtomicRejection === true || error?.verifiedNoPush === true) && semanticScope && lease) {
          const cancelled = await cancelSemanticReview({ store, ...semanticScope, worktree,
            reviewer: instructionPrincipal(ctx), lease });
          if (!cancelled.ok) return { envelope: errorEnvelope("specPatch", requestId, "SEMANTIC_REVIEW_UNAVAILABLE",
            "The rejected push was confirmed, but its review reservation could not be released; reconcile it before retrying",
            { causeCode: cancelled.code, retryable: true, specSlug: spec }) };
          if (committedHead && await git.revParse("HEAD", { cwd }) === committedHead) {
            const current = await protectedWorktreeDigest({ git, cwd, spec });
            if (!committedWorktreeDigest || current !== committedWorktreeDigest || !await noResetObstacles({ git, cwd, target: worktree.head })) {
              return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT",
                "The rejected push left local files or index flags that must be preserved; reconcile the checkout before retrying",
                { causeCode: "SPEC_WORKTREE_DIRTY", retryable: true, specSlug: spec }) };
            }
            await git.run(["reset", "--hard", worktree.head], { cwd });
            const restored = await protectedWorktreeDigest({ git, cwd, spec });
            const saved = restored && await recordSemanticWorktreeReset({ store, ...semanticScope, worktree,
              reviewer: instructionPrincipal(ctx), priorWorktreeDigest: committedWorktreeDigest, restoredWorktreeDigest: restored, lease });
            if (!saved?.ok) return { envelope: errorEnvelope("specPatch", requestId, "SEMANTIC_REVIEW_UNAVAILABLE",
              "The checkout was restored, but its recovery snapshot could not be recorded; reconcile before retrying",
              { causeCode: saved?.code ?? "SPEC_WORKTREE_RECONCILE_REQUIRED", retryable: true, specSlug: spec }) };
          }
        }
        const foreignRefusal = (caught) =>
          caught?.causeCode === "FOREIGN_COMMITS"
            ? {
                envelope: errorEnvelope("specPatch", requestId, "INTERNAL_ERROR", `refusing to publish: ${caught.message}`, {
                  retryable: false,
                  causeCode: "FOREIGN_COMMITS",
                  specSlug: spec,
                }),
              }
            : null;
        // Never publish commits the service did not author: a foreign author
        // means the clone's git context is not what we think it is.
        const direct = foreignRefusal(error);
        if (direct) return direct;
        if (migration || topic !== null || semanticTransition || bddTransition) {
          // Never rebase a proposal that was approved against a particular tip.
          forgetApplied();
          let remoteHead = null;
          try {
            await mounts.ensureRepo(project, { fetch: true, strict: true });
            remoteHead = await git.revParse(worktree.ref, { cwd });
          } catch {}
          if (committedHead && remoteHead === committedHead) {
            if (publication?.active && topic === null) {
              if (!commitPublicationReservation()) return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "Migration reached Git, but its publication ledger is not yet confirmed; retry this request", { causeCode: "PUBLISHED_LEDGER_UNCONFIRMED", retryable: true, specSlug: spec }) };
              const confirmation = await publish?.confirmMigrationPublication?.({ project, spec, version: publication.version, commit: committedHead, requestHash: sha256(canonicalJson({ project, topic, args: { ...args, dryRun: false } })) });
              if (!confirmation?.ok) return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "Migration reached Git, but its publication ledger is not yet confirmed; retry this request", { causeCode: "PUBLISHED_LEDGER_UNCONFIRMED", retryable: true, specSlug: spec }) };
              protectedTag = null; preserveProtection = false;
            }
            const failed = await confirmAfterPush();
            if (failed) return failed;
            return { envelope };
          }
          let causeCode = error?.causeCode ?? (remoteHead ? "GIT_PUSH_FAILED" : "GIT_PUSH_UNCONFIRMED");
          if (publication?.active && topic === null && remoteHead) {
            const tagRef = `refs/tags/${publishTagName(project, spec, publication.version)}`;
            const refs = await git.lsRemote(`${tagRef}*`, { cwd }).catch(() => null);
            if (refs && (refs.has(tagRef) || refs.has(`${tagRef}^{}`))) causeCode = "VERSION_EXISTS";
          }
          return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", `could not confirm push to ${branch}; obtain a fresh branch snapshot`, {
            retryable: causeCode !== "VERSION_EXISTS", causeCode, specSlug: spec,
          }) };
        }
        // A rejected push means the remote moved (break-glass, another
        // writer): replay the local commits on top of it and retry once, so
        // the write is never silently dropped. Reviewed migration/topic and
        // semantic/BDD transitions above never reach this path.
        let reconciledBase = null;
        const recovered = await reconcileClone({ git, cwd, branch, identity, logger })
          .then(async () => {
            // The lease precheck compares the remote tip with the captured
            // worktree.head; after a rebase that capture is stale by
            // definition, so refresh it to the reconciled remote tip
            // before the retry push re-checks it.
            reconciledBase = await git.revParse(`origin/${branch}`, { cwd }).catch(() => null);
            worktree.head = reconciledBase ?? worktree.head;
            // An uncertain (timed-out) first push keeps the durable
            // "pushing" barrier: never reset/retry over a possibly
            // in-flight child. Settled rejections (exitCode present and
            // not TIMEOUT, or snapshot refusals before spawn) are proven.
            const uncertainOutcome = error?.exitCode === "TIMEOUT";
            if (lease && !uncertainOutcome && typeof lease.resetPushForReconcile === "function" && reconciledBase) {
              const rebasedNow = await git.revParse("HEAD", { cwd });
              const treePath = receipt.archive === undefined ? `.specs/${spec}` : `.specs/archive/${spec}`;
              const tree = await git.objectId(rebasedNow, treePath, { cwd }).catch(() => null);
              await lease.resetPushForReconcile({ rebasedOnto: reconciledBase, targetCommit: rebasedNow, targetTree: tree });
            }
            return pushBotCommits(lease);
          })
          .then(() => true)
          .catch((retryError) => {
            logger(`push retry after reconcile failed: ${retryError.message}`);
            return retryError;
          });
        if (recovered === true) {
          logger(`pushed ${project} ${short(receipt.proposalHash)} after reconcile`);
          const rebasedHead = await git.revParse("HEAD", { cwd });
          if (scratchIntent && rebasedHead !== committedHead) {
            // Prove HEAD is this request's bot commit (or its rebase) by
            // patch-id: a fast-forwarded foreign tip that merely contains
            // committedHead as an ancestor must never be recorded as the
            // reviewed write.
            const patchIdOf = async (sha) => {
              const show = await git.run(["show", sha], { cwd }).catch(() => null);
              if (!show) return null;
              const identified = await git.runBounded(["patch-id", "--stable"], { cwd, input: show.stdout, timeoutMs: 10_000 }).catch(() => null);
              return identified?.stdout.trim().split(/\s+/u)[0] ?? null;
            };
            const botPatchId = await patchIdOf(committedHead);
            let isOwnCommit = rebasedHead === committedHead;
            if (!isOwnCommit && botPatchId) {
              const chain = (await git.run(["rev-list", `${reconciledBase}..${rebasedHead}`], { cwd }).catch(() => ({ stdout: "" })))
                .stdout.split(/\r?\n/u).filter(Boolean);
              for (const candidate of chain) {
                if (await patchIdOf(candidate) === botPatchId) { isOwnCommit = true; break; }
              }
              if (!isOwnCommit) {
                // Became-empty replay: the bot patch already landed upstream
                // under another SHA, so the rebased bot commit is empty and
                // has no patch-id to match. Prove containment instead: a
                // CLEAN merge-tree of the bot commit onto the reconciled
                // base that changes nothing means the patch is upstream.
                const merged = await git.run(["merge-tree", "--write-tree", reconciledBase, committedHead], { cwd }).catch(() => null);
                const mergedTree = merged?.stdout.split(/\r?\n/u)[0]?.trim();
                const baseTree = await git.revParse(`${reconciledBase}^{tree}`, { cwd }).catch(() => null);
                if (merged && mergedTree && mergedTree === baseTree) {
                  for (const candidate of chain) {
                    const candidateTree = await git.revParse(`${candidate}^{tree}`, { cwd }).catch(() => null);
                    const parentTree = await git.revParse(`${candidate}~1^{tree}`, { cwd }).catch(() => null);
                    if (candidateTree && candidateTree === parentTree) { isOwnCommit = true; break; }
                  }
                }
              }
            }
            if (!isOwnCommit) {
              return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT",
                "write reached Git but the reconciled tip is not this request's commit; reconcile the journal before retrying",
                { causeCode: "WRITE_INTENT_CONFLICT", retryable: true, specSlug: spec }) };
            }
            try {
              scratchIntent = await recordReconciledScratchCommit({ store, scope: scratchScope, intent: scratchIntent, worktree, commit: rebasedHead,
                rebasedOnto: reconciledBase,
                allowedPaths: [...(receipt.changedDocuments ?? []).map((entry) => entry.path),
                  ...(archiveDestination ? [`${archiveDestination}/`, ".spec-kit.json"] : [])] });
            } catch (recordError) {
              return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT",
                `write reached Git but its reconciled commit could not be recorded: ${recordError.message}`,
                { causeCode: recordError.code ?? "WRITE_INTENT_CONFLICT", retryable: true, specSlug: spec }) };
            }
            committedHead = rebasedHead;
          }
          const failed = await confirmAfterPush();
          if (failed) return failed;
          return { envelope };
        }
        const afterReconcile = foreignRefusal(recovered);
        if (afterReconcile) return afterReconcile;
        // Keep the bot commit reachable from the clone branch on failure:
        // mirror the scratch commit into the main worktree (best-effort,
        // conflicts leave the clone untouched for manual reconciliation).
        if (mainWorktreeCwd && committedHead) {
          let mirrorReconcileFailure = null;
          await git.run(["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`,
                "cherry-pick", committedHead], { cwd: mainWorktreeCwd }).catch(async () => {
            await git.run(["cherry-pick", "--abort"], { cwd: mainWorktreeCwd }).catch(() => {});
            // The clone worktree may carry sync-written spec files (and any
            // operator edits) that block cherry-pick. Landing the branch on
            // the bot commit with a SOFT reset never touches worktree or
            // index bytes, so uncommitted edits survive byte-for-byte; it
            // is only taken when the bot commit descends from the current
            // clone HEAD (fast-forward, nothing is dropped) and the
            // repository's own reset guards pass.
            const isAncestor = await git.run(["merge-base", "--is-ancestor", "HEAD", committedHead], { cwd: mainWorktreeCwd })
              .then(() => true).catch(() => false);
                // `git` is the private scratch client here. Obstacle checks
                // against the shared clone must not treat it as sparse.
                const mainGit = Object.assign(Object.create(git), { scratchScope: null });
                const obstacleFree = await noResetObstacles({ git: mainGit, cwd: mainWorktreeCwd, target: committedHead }).catch(() => false);
                if (isAncestor && obstacleFree) {
              let preLandingHead;
              try {
                preLandingHead = await git.revParse("HEAD", { cwd: mainWorktreeCwd });
              } catch (headError) {
                mirrorReconcileFailure = `pre-landing HEAD read failed: ${headError.message}`;
                return;
              }
              try {
                await git.run(["reset", "--soft", committedHead], { cwd: mainWorktreeCwd });
              } catch (resetError) {
                mirrorReconcileFailure = `soft reset failed: ${resetError.message}`;
                return;
              }
              // Soft reset leaves the pre-landing index staged against the
              // new HEAD; reconcile ONLY service-owned index entries (index
              // blob already equals the landed bot blob, or the path was
              // deleted by the bot commit) back to HEAD. Operator staging
              // on those paths is left untouched for the next write guard.
              const reconcilePaths = [`.specs/${spec}`, ".spec-kit.json",
                ...(receipt.archive === undefined ? [] : [`.specs/archive/${spec}`])];
              let indexEntries;
              try {
                indexEntries = (await git.run(["ls-files", "--stage", "-z", "--", ...reconcilePaths], { cwd: mainWorktreeCwd }))
                  .stdout.split("\0").filter(Boolean);
              } catch (indexError) {
                mirrorReconcileFailure = `index enumeration failed: ${indexError.message}`;
                return;
              }
              const indexByPath = new Map();
              for (const entry of indexEntries) {
                const match = /^(\d{6}) ([0-9a-f]{40,64}) \d\t([\s\S]+)$/u.exec(entry);
                if (match) indexByPath.set(match[3], { mode: match[1], oid: match[2] });
              }
              // Paths added by the bot commit (archive destinations, new
              // documents) have no index entry yet; enumerate the bot tree
              // too so their staged deletions reconcile as well. Modes are
              // compared as well as oids: a mode-only delta is not the
              // service delta and must stay staged for the guard.
              const treeByPath = async (ref) => {
                let entries;
                try {
                  entries = (await git.run(["ls-tree", "-r", "-z", ref, "--", ...reconcilePaths], { cwd: mainWorktreeCwd }))
                    .stdout.split("\0").filter(Boolean);
                } catch (treeError) {
                  throw new Error(`tree enumeration failed for ${ref}: ${treeError.message}`);
                }
                const byPath = new Map();
                for (const entry of entries) {
                  const match = /^(\d{6}) blob ([0-9a-f]{40,64})\t([\s\S]+)$/u.exec(entry);
                  if (match) byPath.set(match[3], { mode: match[1], oid: match[2] });
                }
                return byPath;
              };
              let botByPath, preByPath;
              try {
                botByPath = await treeByPath(committedHead);
                preByPath = await treeByPath(preLandingHead);
              } catch (treeError) {
                mirrorReconcileFailure = treeError.message;
                return;
              }
              const safePaths = [];
              const modeRestores = [];
              for (const entryPath of new Set([...indexByPath.keys(), ...botByPath.keys()])) {
                const indexEntry = indexByPath.get(entryPath) ?? null;
                const botEntry = botByPath.get(entryPath) ?? null;
                const preEntry = preByPath.get(entryPath) ?? null;
                if ((botEntry !== null && indexEntry !== null && indexEntry.oid === botEntry.oid && indexEntry.mode === botEntry.mode) ||
                    (preEntry !== null && indexEntry !== null && indexEntry.oid === preEntry.oid &&
                      ((botEntry !== null && botEntry.oid !== preEntry.oid) || indexEntry.mode === preEntry.mode)) ||
                    (indexEntry === null && botEntry !== null && preEntry === null)) {
                  safePaths.push(entryPath);
                  // Content reconciles to the bot entry, but an operator
                  // mode-only stage on this path is operator intent, not
                  // service delta: restore it after the reset so only the
                  // deliberate mode delta remains staged.
                  if (indexEntry !== null && botEntry !== null && preEntry !== null &&
                      indexEntry.oid === preEntry.oid && indexEntry.mode !== preEntry.mode) {
                    modeRestores.push({ entryPath, mode: indexEntry.mode, oid: botEntry.oid });
                  }
                }
              }
              for (const safePath of safePaths) {
                try {
                  await git.run(["reset", "-q", "--", safePath], { cwd: mainWorktreeCwd });
                } catch (resetError) {
                  mirrorReconcileFailure = `index reset failed for ${safePath}: ${resetError.message}`;
                  return;
                }
              }
              for (const { entryPath, mode, oid } of modeRestores) {
                try {
                  await git.run(["update-index", "--add", "--cacheinfo", `${mode},${oid},${entryPath}`], { cwd: mainWorktreeCwd });
                } catch (restoreError) {
                  mirrorReconcileFailure = `operator mode restore failed for ${entryPath}: ${restoreError.message}`;
                  return;
                }
              }
            }
          });
          if (mirrorReconcileFailure) {
            return { envelope: errorEnvelope("specPatch", requestId, "INTERNAL_ERROR",
              `write applied locally but the mirror landing could not reconcile the clone index: ${mirrorReconcileFailure}`,
              { retryable: true, causeCode: "GIT_PUSH_FAILED", specSlug: spec }) };
          }
        }
        return {
          envelope: errorEnvelope("specPatch", requestId, "INTERNAL_ERROR", `write applied locally but the push to the specs repo failed: ${error.message}`, {
            retryable: true,
            causeCode: "GIT_PUSH_FAILED",
            specSlug: spec,
          }),
        };
      }
      if (migration && topic === null && publication?.active) {
        if (!commitPublicationReservation()) return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "Migration reached Git, but its publication ledger is not yet confirmed; retry this request", { causeCode: "PUBLISHED_LEDGER_UNCONFIRMED", retryable: true, specSlug: spec }) };
        const confirmation = await publish?.confirmMigrationPublication?.({ project, spec, version: publication.version, commit: committedHead, requestHash: sha256(canonicalJson({ project, topic, args: { ...args, dryRun: false } })) });
        if (!confirmation?.ok) return { envelope: errorEnvelope("specPatch", requestId, "CONFLICT", "Migration reached Git, but its publication ledger is not yet confirmed; retry this request", { causeCode: "PUBLISHED_LEDGER_UNCONFIRMED", retryable: true, specSlug: spec }) };
        protectedTag = null; preserveProtection = false;
      }
      logger(`pushed ${project} ${short(receipt.proposalHash)}`);
      const failed = await confirmAfterPush();
      if (failed) return failed;
      return { envelope };
      };
      if (scratchIntent) {
        const scope = authorityScope({ project, spec, topic, worktree });
        const targetCommit = committedHead ?? await git.revParse("HEAD", { cwd });
        const targetKind = receipt.archive === undefined ? "spec" : "archive";
        scratchTargetTree = await git.objectId(targetCommit, targetKind === "archive" ? `.specs/archive/${spec}` : `.specs/${spec}`, { cwd }).catch(() => null);
        try {
          return await withAuthorityRunnerLease({ store, scope, requestHash: semanticRequestHash ?? bddRequestHash ?? scratchIntent.key,
            ref: `refs/heads/${branch}`, baseCommit: worktree.head, targetCommit,
            targetTree: migration && topic === null && publication?.active ? null : scratchTargetTree, targetKind, worktree }, finishWrite);
        } catch (caught) {
          return { envelope: errorEnvelope("specPatch", requestId, bddTransition ? "BDD_COVERAGE_PROTECTED" : "SEMANTIC_REVIEW_UNAVAILABLE",
            caught?.message ?? "The authority runner could not be acquired", { causeCode: caught?.code ?? "AUTHORITY_RUNNER_UNAVAILABLE",
              retryable: true, specSlug: spec }) };
        }
      }
      return await finishWrite();
      } finally {
        // An unresolved push keeps its durable reservation until Git proves
        // the outcome; it must not expire while a remote push may be alive.
        try {
          if (protectedTag?.created && !preserveProtection) await removePublicationProtection(protectedTag);
        } finally {
          try { await removeOwnedPublicationTag(ownedTag); } finally {
            try {
              if (scratchCleanup && scratchWorktree && scratchIntent?.value?.commit) {
                await releaseScratchProtection({ store, scope: scratchScope, intent: scratchIntent, worktree: scratchWorktree })
                  .catch((caught) => logger(`private write protection retained for ${project}/${spec}: ${caught.message}`));
                const local = await scratchWorktree.git.revParse(scratchWorktree.ref, { cwd: scratchWorktree.cwd }).catch(() => null);
                const expectedRefs = local === scratchIntent.value.commit ? { [scratchWorktree.ref]: local } : {};
                const cleaned = await cleanupIsolatedGitWorktree({ worktree: scratchWorktree, commit: scratchIntent.value.commit,
                  checkoutCommit: resumedPrivateTree ? scratchWorktree.scratchMarker.head : scratchIntent.value.commit,
                  expectedRefs, tag: scratchCleanupTag, verifyDurable: async () => {
                    const saved = await store.getScopedAuthority("write-intent", scratchScope, scratchIntent.key);
                    return saved?.status === "present" && saved.value?.state === "confirmed" && saved.value.commit === scratchIntent.value.commit;
                  } });
                if (!cleaned.ok) logger(`private write checkout retained for ${project}/${spec}: ${cleaned.code}`);
              }
            } finally { try { await branchRoot?.cleanup(); } finally { release(); } }
          }
        }
      }
      return { envelope };
      });
    },
  };
}

function short(hash) {
  return typeof hash === "string" && hash.length > 0 ? hash.slice(0, 12) : "patch";
}
