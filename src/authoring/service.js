import { createHash } from "node:crypto";
import { detectSecret } from "./secrets.js";
import { error, safeErrorCode } from "./error-codes.js";
import { ProposalCompiler, publicOperationKind } from "./proposals.js";
import {
  canonicalJson,
  commitDocuments,
  MIGRATION_RECEIPT_SCHEMA,
  migrationReceiptChanges,
  migrationReceiptGenerationValid,
  readMigrationReceipt,
  readArchiveDocumentBytes,
  readDocumentBytes,
  requestIdWithinBounds,
  sha256,
  specificationDirectoryDigest,
  specificationDirectoryExists,
  withWriteLock,
} from "./transactions.js";
import {
  ELICITATION_HINT,
  ELICITATION_REQUIRED,
  ELICITATION_SKILL_URI,
  FirstWriteElicitationGuard,
} from "./elicitation-guard.js";
import { READINESS_REFUSALS } from "../kernel/readiness.js";
import {
  instructionScope, instructionSnapshot, instructionTargets, checkInstructionReceipts,
  issueInstructionPreview, checkInstructionPreview,
} from "./instruction-delivery.js";
import { semanticReviewTargets, missingSemanticReviews, localApprovedSemanticReviews } from "./semantic-review.js";
import { readRepositorySpecs } from "../kernel/adapters/fs.js";
import { checkProposedMigrationReview, issueProposedMigrationReview, migrationReviewDecisionHash,
  proposedMigrationHash } from "./proposed-migration-review.js";

export const AUTHORING_OPERATIONS = Object.freeze(["specPatch"]);

function proposedReviewPage(proposal, candidateHash, request) {
  const targetOffset = request.reviewTargetOffset ?? 0;
  const findingOffset = request.reviewFindingOffset ?? 0;
  const targets = proposal.candidateReview?.targets ?? [];
  const findings = proposal.candidateReview?.findings ?? [];
  const pageSize = 100;
  if (![targetOffset, findingOffset].every((value) => Number.isSafeInteger(value) && value >= 0) ||
      targetOffset > targets.length || findingOffset > findings.length) throw new Error("invalid proposed review page offset");
  const changes = proposal.changes.filter((change) => !change.deleteAfter);
  const documents = changes.map((change) => ({ document: change.document, sha256: change.preview.afterSha256,
    byteLength: change.afterBytes.length }));
  let documentPage;
  if (request.reviewDocument !== undefined) {
    const change = changes.find((candidate) => candidate.document === request.reviewDocument);
    if (!change) throw new Error("the requested proposed document is not part of this migration");
    const content = new TextDecoder("utf-8", { fatal: true }).decode(change.afterBytes);
    const offset = request.reviewOffset ?? 0;
    const limit = Math.min(request.reviewLimit ?? 32768, 65536);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > content.length ||
        !Number.isSafeInteger(limit) || limit < 1 ||
        (offset > 0 && offset < content.length && /[\uDC00-\uDFFF]/u.test(content[offset]) && /[\uD800-\uDBFF]/u.test(content[offset - 1]))) {
      throw new Error("invalid proposed document page offset or limit");
    }
    let end = Math.min(content.length, offset + limit);
    if (end < content.length && end > offset && /[\uD800-\uDBFF]/u.test(content[end - 1]) && /[\uDC00-\uDFFF]/u.test(content[end])) {
      end = end - 1 === offset ? end + 1 : end - 1;
    }
    documentPage = { document: change.document, sha256: change.preview.afterSha256, offset,
      content: content.slice(offset, end), nextOffset: end < content.length ? end : null, totalLength: content.length,
      offsetUnit: "utf16-code-units", appliedLimit: limit, maxLimit: 65536 };
  } else if (request.reviewOffset !== undefined || request.reviewLimit !== undefined) {
    throw new Error("reviewDocument is required to read a proposed document page");
  }
  return { candidateHash, targets: targets.slice(targetOffset, targetOffset + pageSize), targetCount: targets.length,
    nextTargetOffset: targetOffset + pageSize < targets.length ? targetOffset + pageSize : null,
    findings: findings.slice(findingOffset, findingOffset + pageSize), findingCount: findings.length,
    nextFindingOffset: findingOffset + pageSize < findings.length ? findingOffset + pageSize : null,
    documents, ...(documentPage ? { documentPage } : {}) };
}
// The refusals NFR-OBS-1 makes durable: admission verdicts from the readiness
// gate, not the transport-level answers the same path can also return.
const ADMISSION_REFUSAL_CODES = new Set(Object.keys(READINESS_REFUSALS));


function compileRefusalCode(code) {
  return code === "CONFLICT";
}

function validateActorRef(actorRef) {
  if (actorRef === undefined || actorRef === null) return { ok: true };
  if (typeof actorRef !== "string" || actorRef.length === 0 || actorRef.length > 64) {
    return { ok: false, message: "actorRef must be a string up to 64 characters" };
  }
  if (/[\x00-\x1f\x7f\\/]/u.test(actorRef)) {
    return { ok: false, message: "actorRef contains forbidden control characters or path separators" };
  }
  if (detectSecret(actorRef)) {
    return { ok: false, message: "actorRef resembles a secret credential" };
  }
  return { ok: true };
}

function appliedMigrationResponse(saved, input) {
  return {
    ok: true,
    data: {
      schemaVersion: "spec-mcp-operations-patch@1",
      requestId: saved.requestId,
      dryRun: false,
      proposalHash: saved.proposalHash,
      outcome: "APPLIED",
      receipt: {
        schemaVersion: "spec-mcp-operations-receipt@1",
        requestId: saved.requestId,
        proposalHash: saved.proposalHash,
        outcome: "APPLIED",
        reason: input.reason,
        ...(input.actorRef ? { actorRef: input.actorRef } : {}),
        changedDocuments: saved.changedDocuments,
        migration: saved.migration,
        findings: [],
      },
    },
  };
}

export class SpecPatchService {
  constructor(root, getGraph, refreshGraph, options = {}) {
    this.root = root;
    this.getGraph = getGraph;
    this.refreshGraph = refreshGraph;
    this.options = options;
    this.compiler = new ProposalCompiler(root);
    this.elicitationGuard = options.elicitationGuard ?? new FirstWriteElicitationGuard();
    this.applied = new Map();
    this.operations = AUTHORING_OPERATIONS;
  }

  // NFR-OBS-1: an operator can see a team stuck at a level without reading an
  // agent transcript. Logging never changes the refusal and never throws.
  auditRefusal(code, input, details = {}) {
    if (typeof this.options.audit !== "function") return;
    // The guard lives here so every caller is covered: only the five admission
    // refusals are durable, never a compile error or a transport answer.
    if (!ADMISSION_REFUSAL_CODES.has(code)) return;
    try {
      const blockers = Array.isArray(details?.blockers) ? details.blockers : [];
      const identities = blockers
        .map((entry) => (typeof entry === "string" ? entry : entry?.code))
        .filter((entry) => typeof entry === "string");
      // The durable access log keeps five shared columns only, and `result` is
      // the one free-text column every driver preserves and listAccess can
      // query. The slug, code, level and blocker identities therefore live in
      // that row, prefixed so an operator can select refusals alone.
      const level = typeof details?.level === "string" ? details.level : "unknown";
      this.options.audit({
        ts: new Date().toISOString(),
        op: "spec_patch",
        spec: typeof input?.spec === "string" ? input.spec : null,
        requestId: typeof input?.requestId === "string" ? input.requestId : null,
        result: `admission-refused:${code}:${level}:${identities.join(",") || "none"}`,
      });
    } catch {
      // The durable log is best-effort; a refusal must still be returned.
    }
  }

  async execute(input = {}, context = {}, internal = {}) {
    const requestId = input.requestId;
    if (input.intent === "reviewSemantic" && input.proposedMigration !== undefined) {
      return error("PATH_FORBIDDEN", "Review of an uncommitted migration requires the authenticated hosted owner workflow. For local stdio, the owner runs node <installed-plugin>/dist/mcp/review-migration-owner.js --spec <spec-slug> --proposal <migration.json> interactively from the project root, configures the returned immutable Git SHA in OMP_SPEC_KIT_APPROVED_COVERAGE_REFS, and restarts MCP.");
    }
    if (input.intent === "reviewSemantic" && ["reviewDocument", "reviewOffset", "reviewLimit", "reviewTargetOffset", "reviewFindingOffset"]
      .some((field) => input[field] !== undefined)) {
      return error("INVALID_REQUEST", "Proposed migration paging requires proposedMigration");
    }
    if (input.intent === "approveBddCoverage" && context.coverageOwner !== true) {
      return error("BDD_COVERAGE_PROTECTED", "Approval requires the hosted project owner");
    }

    const actorValidation = validateActorRef(input.actorRef);
    if (!actorValidation.ok) {
      return error("INVALID_REQUEST", actorValidation.message, { requestId });
    }

    if (input.dryRun !== undefined && typeof input.dryRun !== "boolean") {
      return error("INVALID_REQUEST", "dryRun must be a boolean when provided", {
        requestId,
        parameter: "dryRun",
        expected: "boolean",
        receivedType: typeof input.dryRun,
      });
    }

    const dryRun = input.dryRun ?? true;
    const requestKey = canonicalJson({
      input: { ...input, intent: input.intent ?? "patch", dryRun: false },
      instructionContext: { project: context.project ?? this.root, topic: context.guideTopic ?? input.topic ?? null,
        principal: context.guidePrincipal ?? null, hosted: context.hostedCoverage === true },
      ...(input.intent === "migrateSpec" ? { migrationScope: context.migrationScope ?? null } : {}),
    });

    const refusal = (code, message, findings = [], proposalHash = "", details = {}) => {
      this.auditRefusal(code, input, details);
      // The refused answer carries the same QueryError record every other
      // path builds: one builder, so a field never goes missing here.
      const built = error(code, message, {
        findings,
        requestId: typeof requestId === "string" ? requestId : "",
        proposalHash,
      });
      return {
        ok: true,
        data: {
          schemaVersion: "spec-mcp-operations-patch@1",
          requestId: typeof requestId === "string" ? requestId : "",
          dryRun: false,
          proposalHash,
          outcome: "REFUSED",
          error: built.error,
        },
      };
    };

    if (!dryRun) {
      if (this.options.authorityAllowed === false) {
        return refusal("PATH_FORBIDDEN", "untrusted caller cannot mutate specifications");
      }

      const localMigration = input.intent === "migrateSpec" && context.hostedCoverage !== true;
      if (localMigration && !requestIdWithinBounds(requestId)) return error("INVALID_REQUEST", "requestId must be a bounded non-empty string");

      // A migration receipt is durable on local roots. Its read, any stale
      // journal recovery, and a new migration all run under one write lock.
      if (localMigration && !internal.migrationLockHeld) {
        try {
          return await withWriteLock(this.root, requestId, async () => {
            const saved = await readMigrationReceipt(this.root, requestId);
            if (saved) {
              if (saved.requestKeyHash !== sha256(requestKey) || saved.spec !== input.spec ||
                  saved.snapshot !== input.snapshot || saved.proposalHash !== input.expectedProposalHash ||
                  saved.migration.sourceHash !== sha256(canonicalJson(input.mapping)) ||
                  canonicalJson(saved.migration.scope ?? null) !== canonicalJson(context.migrationScope ?? null)) {
                return refusal("CONFLICT", `requestId ${requestId} already used with different payload`);
              }
              if (!(await migrationReceiptGenerationValid(this.root, saved))) {
                return refusal("CONFLICT", "migration was recorded, but its current generation has changed; reconcile before retrying");
              }
              return appliedMigrationResponse(saved, input);
            }
            return this.execute(input, context, { migrationLockHeld: true });
          });
        } catch (caught) {
          return refusal(safeErrorCode(caught?.code ?? "INTERNAL_ERROR"), caught?.message || "migration recovery was refused");
        }
      }

      // Existing migration request IDs must not become ordinary patch IDs
      // after a process restart. Recheck once more under the commit lock below.
      if (!localMigration && context.hostedCoverage !== true && requestIdWithinBounds(requestId)) {
        try {
          if (await readMigrationReceipt(this.root, requestId)) return refusal("CONFLICT", `requestId ${requestId} already used for a migration`);
        } catch (caught) {
          return refusal(safeErrorCode(caught?.code ?? "INTERNAL_ERROR"), caught?.message || "migration receipt could not be checked");
        }
      }

      // Replay detection using canonical request key before compile.
      const prior = this.applied.get(requestId);
      if (prior && !localMigration) {
        if (prior.requestKey === requestKey) {
          return prior.response;
        }
        return refusal("CONFLICT", `requestId ${requestId} already used with different payload`);
      }
    }

    if (typeof this.refreshGraph === "function") await this.refreshGraph();
    const graph = await this.getGraph();

    if (input.intent === "reviewSemantic" && input.decisions === undefined) {
      if (!dryRun) return error("INVALID_REQUEST", "reviewSemantic requires explicit decisions to apply");
      const files = await readRepositorySpecs({ root: this.root });
      if (files.error) return error("SEMANTIC_REVIEW_UNAVAILABLE", "specification source could not be read");
      const sourceSnapshot = await specificationDirectoryDigest(this.root, input.spec);
      if (!sourceSnapshot.ok) return error("SEMANTIC_REVIEW_UNAVAILABLE", "specification snapshot could not be read");
      const scope = { project: context.project ?? this.root, spec: input.spec, topic: context.guideTopic ?? input.topic ?? null };
      try {
        const targets = semanticReviewTargets({ graph, files: files.files, spec: input.spec });
        const approved = context.hostedCoverage ? context.trustedSemanticMap ?? null : await localApprovedSemanticReviews(this.root, input.spec);
        return { ok: true, data: { schemaVersion: "spec-mcp-operations-patch@1", requestId, dryRun: true,
          outcome: "REVIEW_TARGETS", spec: input.spec, baseGenerationSha256: graph.fingerprint,
          baseSpecSnapshotSha256: sourceSnapshot.digest, scope, targets,
          ...(!context.hostedCoverage ? { localOwnerWorkflow: {
            command: `node <installed-plugin>/dist/mcp/review-owner.js --spec ${input.spec}`,
            next: "The local owner runs this interactively from the project root, commits the reviewed content and README, and configures that immutable SHA in OMP_SPEC_KIT_APPROVED_COVERAGE_REFS before restarting MCP.",
            trust: "Agents sharing the same OS account and owner-configured ref are not technically distinguishable.",
          } } : {}),
          findings: missingSemanticReviews({ graph, files: files.files, spec: input.spec, approved, scope }) } };
      } catch (caught) {
        return error("SEMANTIC_REVIEW_UNAVAILABLE", caught.message);
      }
    }

    const requestedReview = context.proposedReview ?? null;
    let reviewProof = null;
    let candidateHash = null;
    const instructionDeliveryEnabled = context.guideSecret !== undefined || context.requireInstructions === true ||
      input.instructionReceipts !== undefined || typeof input.instructionReceipt === "string" ||
      input.instructionPreview !== undefined || input.clientContext !== undefined;
    const directLocalCaller = !instructionDeliveryEnabled;
    let compileContext = directLocalCaller ? { ...context, localDirect: true } : context;
    if (requestedReview || input.semanticReviewReceipt !== undefined || input.semanticDecisions !== undefined) {
      candidateHash = proposedMigrationHash(input, graph.fingerprint, context);
      if (!candidateHash || context.coverageOwner !== true || !Buffer.isBuffer(context.guideSecret) ||
          typeof context.proposedReviewAuthority?.read !== "function" || typeof context.proposedReviewAuthority?.record !== "function") {
        return error("PATH_FORBIDDEN", "Reviewing a proposed migration requires an authenticated hosted project owner and durable authority");
      }
      if (requestedReview) {
        if (requestedReview.mode === "approve" && !Array.isArray(requestedReview.decisions)) {
          return error("INVALID_REQUEST", "Explicit semantic decisions are required to approve a proposed migration");
        }
        compileContext = { ...context, inspectProposedMigration: true,
          proposedReviewDecisions: requestedReview.decisions ?? null };
      } else {
        if (typeof input.semanticReviewReceipt !== "string" || !Array.isArray(input.semanticDecisions)) {
          return error("INVALID_REQUEST", "A proposed migration review receipt and its exact decisions must be supplied together");
        }
        const decisionsHash = migrationReviewDecisionHash(input.semanticDecisions);
        reviewProof = checkProposedMigrationReview(input.semanticReviewReceipt,
          { candidateHash, decisionsHash, principal: context.guidePrincipal }, context.guideSecret);
        if (!reviewProof) return error("CONFLICT", "The proposed migration or reviewer no longer matches its owner review", { causeCode: "PROPOSED_REVIEW_MISMATCH" });
        const authority = await context.proposedReviewAuthority.read(reviewProof);
        if (authority?.status !== "present" || !authority.value ||
            authority.value.candidateHash !== candidateHash || authority.value.decisionsHash !== decisionsHash ||
            authority.value.guideSetHash !== reviewProof.guideSetHash || authority.value.principal !== context.guidePrincipal ||
            !["reviewed", "reserved"].includes(authority.value.state)) {
          return error("SEMANTIC_REVIEW_UNAVAILABLE", "The proposed migration owner decision is missing, stale or unavailable");
        }
        compileContext = { ...context, proposedReviewDecisions: input.semanticDecisions, applyProposedMigrationReview: true };
      }
    }
    let compileRes;
    try {
      compileRes = await this.compiler.compile(input, graph, compileContext);
    } catch (caught) {
      if (caught?.code === "BDD_COVERAGE_UNAVAILABLE") return error("BDD_COVERAGE_UNAVAILABLE", caught.message);
      throw caught;
    }
    if (!compileRes.ok) {
      // Instruction delivery comes first: a caller that has not read the
      // required guides yet gets INSTRUCTION_REQUIRED (with the selectors
      // and snapshot needed to fetch them) even when its semantic-review
      // brief is also missing. The brief problem is reported once receipts
      // are satisfied, by the fallthrough to the compile error below.
      // In-process unit callers construct SpecPatchService directly without
      // the guide channel (no guideSecret and no hosted context). Transport
      // and hosted callers always carry a guideSecret and stay gated.
      if (instructionDeliveryEnabled && compileRes.error?.code === "REVIEW_BRIEF_REQUIRED") {
        const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
        const targetResult = instructionTargets(input, { kind: input.intent, spec: input.spec, instructionGraph: { before: nodes, after: nodes } });
        if (targetResult.ok && targetResult.selectors.length) {
          const snapshot = instructionSnapshot(graph.fingerprint, null, null);
          const scope = instructionScope({ project: context.project ?? this.root, spec: input.spec,
            topic: context.guideTopic ?? input.topic ?? null, snapshot,
            clientContext: input.clientContext, principal: context.guidePrincipal ?? null });
          const supplied = Array.isArray(input.instructionReceipts) ? input.instructionReceipts
            : typeof input.instructionReceipt === "string" ? [input.instructionReceipt] : input.instructionReceipts;
          const checked = scope ? checkInstructionReceipts(scope, targetResult.selectors, supplied, context.guideSecret)
            : { ok: false, code: "INSTRUCTION_REQUIRED", message: "Supply clientContext and read every required guide for this snapshot", missing: targetResult.selectors };
          if (!checked.ok) {
            return error(!dryRun && input.instructionPreview ? "CONFLICT" : checked.code,
              `${checked.message}. Send instructionReceipts as an array of receipt strings, or one receipt through instructionReceipt.`,
              {
                causeCode: checked.code,
                baseGenerationSha256: graph.fingerprint,
                instructionSnapshot: snapshot,
                requiredSelectors: targetResult.selectors,
                missingSelectors: checked.missing ?? [],
                example: {
                  clientContext: typeof input.clientContext === "string" ? input.clientContext : "<your clientContext>",
                  instructionReceipt: "<receipt returned by spec_catalog view=instruction>",
                },
                fix: (checked.missing ?? []).map((selector) => ({ tool: "spec_catalog", arguments: {
                  view: "instruction", ...selector, spec: input.spec, snapshot,
                  ...(context.guideTopic ? { topic: context.guideTopic } : {}),
                  ...(typeof input.clientContext === "string" ? { clientContext: input.clientContext } : {}),
                } })),
              });
          }
        }
      }
      if (!dryRun && compileRefusalCode(compileRes.error?.code)) {
        // The envelope refusal logs once, with the blockers and level the
        // compiler reported.
        return refusal(
          compileRes.error.code,
          compileRes.error.message,
          compileRes.error.findings,
          compileRes.error.proposalHash,
          compileRes.error,
        );
      }
      this.auditRefusal(compileRes.error?.code ?? "VALIDATION_FAILED", input, compileRes.error);
      return compileRes;
    }
    const proposal = compileRes.data;
    const proposalHash = proposal.proposalHash;
    // Preserve the established migration refusal envelope for a changed
    // proposal, before checking the newer delivery protocol.
    if (!dryRun && proposal.kind === "migration" && input.expectedProposalHash !== proposalHash) {
      return refusal("CONFLICT", "Preview migration and pass its exact proposalHash as expectedProposalHash", [], proposalHash);
    }

    const targetResult = instructionTargets(input, proposal);
    if (!targetResult.ok) return error("VALIDATION_FAILED", targetResult.message, { causeCode: "INSTRUCTION_CLASSIFICATION_FAILED" });
    const requiredSelectors = targetResult.selectors;
    const createScope = proposal.createPrecondition
      ? { ...proposal.createPrecondition, branch: context.guideCreateBranch ?? null } : null;
    let instructionPreview = null;
    let instructionVersions = [];
    if (requiredSelectors.length && instructionDeliveryEnabled) {
      const currentInstructionSnapshot = instructionSnapshot(proposal.baseSnapshotSha256,
        proposal.migration?.snapshot ?? null, createScope);
      const scope = instructionScope({ project: context.project ?? this.root, spec: proposal.spec,
        topic: context.guideTopic ?? input.topic ?? null, snapshot: currentInstructionSnapshot,
        clientContext: input.clientContext, principal: context.guidePrincipal ?? null });
      // One receipt per required selector, or a single receipt through the
      // string field: clients differ in how they encode arrays, and making the
      // caller guess the encoding is a UX defect, not a caller mistake.
      const suppliedReceipts = Array.isArray(input.instructionReceipts)
        ? input.instructionReceipts
        : typeof input.instructionReceipt === "string"
          ? [input.instructionReceipt]
          : input.instructionReceipts;
      const checked = scope ? checkInstructionReceipts(scope, requiredSelectors, suppliedReceipts, context.guideSecret)
        : { ok: false, code: "INSTRUCTION_REQUIRED", message: "Supply clientContext and read every required guide for this snapshot", missing: requiredSelectors };
      if (!checked.ok) return error(!dryRun && input.instructionPreview ? "CONFLICT" : checked.code,
        `${checked.message}. Send instructionReceipts as an array of receipt strings, or one receipt through instructionReceipt.`,
        {
          causeCode: checked.code,
          baseGenerationSha256: proposal.baseSnapshotSha256,
          instructionSnapshot: currentInstructionSnapshot,
          requiredSelectors,
          missingSelectors: checked.missing ?? [],
          example: {
            clientContext: typeof input.clientContext === "string" ? input.clientContext : "<your clientContext>",
            instructionReceipt: "<receipt returned by spec_catalog view=instruction>",
          },
          fix: (checked.missing ?? []).map((selector) => ({ tool: "spec_catalog", arguments: {
            view: "instruction", ...selector, spec: proposal.spec, snapshot: currentInstructionSnapshot,
            ...(context.guideTopic ? { topic: context.guideTopic } : {}),
            ...(typeof input.clientContext === "string" ? { clientContext: input.clientContext } : {}),
          } })),
        });
      if ((!dryRun || requestedReview?.mode === "approve") &&
          !checkInstructionPreview(input.instructionPreview, scope, proposal.proposalHash, checked.versions, context.guideSecret)) {
        return error("CONFLICT", "The instruction preview, proposal, snapshot or guide version changed; obtain current guides and preview again", {
          causeCode: "INSTRUCTION_PREVIEW_MISMATCH", baseGenerationSha256: proposal.baseSnapshotSha256, instructionSnapshot: currentInstructionSnapshot, requiredSelectors,
        });
      }
      instructionPreview = issueInstructionPreview(scope, proposal.proposalHash, checked.versions, context.guideSecret);
      instructionVersions = checked.versions;
    }

    const guideSetHash = sha256(canonicalJson(instructionVersions));
    if (reviewProof && reviewProof.guideSetHash !== guideSetHash) {
      return error("CONFLICT", "The instructions changed after this proposed migration was reviewed", { causeCode: "PROPOSED_REVIEW_MISMATCH" });
    }
    if (requestedReview?.mode === "approve") {
      if (!proposal.reviewedCandidateMap || proposal.candidateReview?.findings?.length) {
        return error("SEMANTIC_REVIEW_REQUIRED", "Accept every required target in the exact proposed migration before recording the review", {
          findings: (proposal.candidateReview?.findings ?? []).slice(0, 100),
          findingCount: proposal.candidateReview?.findings?.length ?? 0,
        });
      }
      const decisionsHash = migrationReviewDecisionHash(requestedReview.decisions);
      const recorded = await context.proposedReviewAuthority.record({ candidateHash, decisionsHash, guideSetHash, principal: context.guidePrincipal });
      if (!recorded?.ok) return error("SEMANTIC_REVIEW_UNAVAILABLE", "The proposed migration review could not be durably recorded");
      const semanticReviewReceipt = issueProposedMigrationReview({ candidateHash, decisionsHash, guideSetHash,
        principal: context.guidePrincipal }, context.guideSecret);
      return { ok: true, data: { schemaVersion: "spec-mcp-operations-patch@1", requestId, dryRun: false,
        outcome: "REVIEW_RECORDED", spec: input.spec, candidateHash, semanticReviewReceipt } };
    }

    // Mode 1: dryRun preview (no write lock, no staging, no writes)
    if (dryRun) {
      const sourceSnapshot = input.intent === "approveBddCoverage" ? await specificationDirectoryDigest(this.root, proposal.spec) : null;
      if (sourceSnapshot && !sourceSnapshot.ok) return error("BDD_COVERAGE_UNAVAILABLE", "specification snapshot could not be read");
      return {
        ok: true,
        data: {
          schemaVersion: "spec-mcp-operations-patch@1",
          requestId: requestId ?? null,
          dryRun: true,
          proposalHash: proposal.proposalHash,
          outcome: "PREVIEW",
          spec: proposal.spec,
          baseGenerationSha256: proposal.baseSnapshotSha256,
          ...(sourceSnapshot ? { baseSpecSnapshotSha256: sourceSnapshot.digest } : {}),
          instructionSnapshot: instructionSnapshot(proposal.baseSnapshotSha256, proposal.migration?.snapshot ?? null, createScope),
          requiredSelectors,
          ...(context.guideTopic ? { semanticReviewStatus: "draft_topic_requires_review" } : {}),
          ...(instructionPreview ? { instructionPreview } : {}),
          ...(requestedReview ? { candidateReview: proposedReviewPage(proposal, candidateHash, requestedReview) } : {}),
          // AC-1.1: a preview reports the level and blockers before any write.
          ...(proposal.readiness ? { readiness: proposal.readiness } : {}),
          operations: proposal.changes.map((change) => ({
            path: "." + "specs/" + change.spec + "/" + change.document,
            operation: publicOperationKind(change.operation),
            beforeSha256: change.preview.beforeSha256,
            afterSha256: change.preview.afterSha256,
            diff: change.preview.unifiedDiff,
            diffTruncated: change.preview.diffTruncated,
          })),
          findings: proposal.findings ?? [],
          ...(proposal.archive ? { archive: { ...proposal.archive } } : {}),
          ...(proposal.migration ? { migration: proposal.migration } : {}),
        },
      };
    }

    // Mode 2: dryRun: false transactional commit
    try {
      const commit = async () => {
        if (context.hostedCoverage !== true && proposal.kind !== "migration" && await readMigrationReceipt(this.root, requestId)) {
          return refusal("CONFLICT", `requestId ${requestId} already used for a migration`);
        }
        if (proposal.kind === "migration") {
          const current = await specificationDirectoryDigest(this.root, proposal.spec);
          if (!current.ok || current.digest !== proposal.migration.snapshot) {
            return refusal("CONFLICT", "specification snapshot changed after migration preview", [], proposalHash);
          }
        }
        if (proposal.createPrecondition) {
          const current = await specificationDirectoryExists(this.root, proposal.spec);
          if (!current.ok || current.exists !== proposal.createPrecondition.exists) {
            return refusal("CONFLICT", "specification existence changed after scaffold preview", [], proposalHash);
          }
          if (current.exists) {
            const directory = await specificationDirectoryDigest(this.root, proposal.spec);
            if (!directory.ok || directory.digest !== proposal.createPrecondition.digest) {
              return refusal("CONFLICT", "specification scaffold changed after preview", [], proposalHash);
            }
          }
        }
        // Under write lock, verify graph fingerprint hasn't changed
        const freshGraph = typeof this.refreshGraph === "function" ? await this.refreshGraph() : await this.getGraph();
        if (freshGraph.fingerprint !== proposal.baseSnapshotSha256) {
          return refusal("CONFLICT", "graph snapshot changed after proposal", [], proposalHash);
        }

        // Under write lock, verify each document preimage hash
        for (const change of proposal.changes) {
          const current = proposal.kind === "archive"
            ? await readArchiveDocumentBytes(this.root, proposal.spec, change.document)
            : await readDocumentBytes(this.root, proposal.spec, change.document, { allowLegacy: change.migrationLegacy === true });
          const currentHash = current.ok ? current.sha256 : sha256(Buffer.alloc(0));
          if (currentHash !== change.preview.beforeSha256) {
            return refusal("CONFLICT", "a targeted document changed after proposal creation", [], proposalHash);
          }
        }

        const guardCheck = this.elicitationGuard.checkAndRecord(proposal.spec, proposal.changes);
        if (!guardCheck.ok) {
          return {
            ok: true,
            data: {
              schemaVersion: "spec-mcp-operations-patch@1",
              requestId: typeof requestId === "string" ? requestId : "",
              dryRun: false,
              proposalHash,
              outcome: "REFUSED",
              error: {
                code: ELICITATION_REQUIRED,
                message: `${ELICITATION_HINT} (first creation of ${guardCheck.documents.join(", ")} was stopped; retry is allowed)`,
                retryable: false,
                requestId: typeof requestId === "string" ? requestId : "",
                proposalHash,
                skill: ELICITATION_SKILL_URI,
                documents: guardCheck.documents,
                changedPaths: [],
                findings: [],
              },
            },
          };
        }

        let changesToApply = proposal.changes;
        if (proposal.kind === "archive") {
          changesToApply = proposal.changes.map((c) => ({
            ...c,
            destination: "." + "specs/archive/" + proposal.spec + "/" + c.document,
          }));
        }

        const receipt = {
          schemaVersion: "spec-mcp-operations-receipt@1",
          requestId,
          proposalHash,
          outcome: "APPLIED",
          reason: input.reason,
          ...(input.actorRef ? { actorRef: input.actorRef } : {}),
          changedDocuments: proposal.changes.map((change) => ({
            path: "." + "specs/" + change.spec + "/" + change.document,
            beforeSha256: change.preview.beforeSha256,
            afterSha256: change.preview.afterSha256,
          })),
          ...(proposal.archive ? { archive: { ...proposal.archive } } : {}),
          ...(proposal.migration ? { migration: { snapshot: proposal.migration.snapshot, scope: proposal.migration.scope, sourceHash: proposal.migration.summary.sourceHash,
            preservationOnly: proposal.migration.summary.preservationOnly === true,
            ...(reviewProof ? { proposedReview: { candidateHash: reviewProof.candidateHash, decisionsHash: reviewProof.decisionsHash,
              guideSetHash: reviewProof.guideSetHash, principal: reviewProof.principal } } : {}),
            guideSetHash: sha256(canonicalJson(instructionVersions)) } } : {}),
          findings: [],
        };

        const durableMigrationReceipt = proposal.kind === "migration" && context.hostedCoverage !== true ? {
          schema: MIGRATION_RECEIPT_SCHEMA,
          requestId,
          requestKeyHash: sha256(requestKey),
          spec: proposal.spec,
          snapshot: proposal.migration.snapshot,
          proposalHash,
          changes: migrationReceiptChanges(changesToApply),
          changedDocuments: receipt.changedDocuments,
          migration: receipt.migration,
        } : null;

        await commitDocuments(this.root, requestId, changesToApply, {
          ...this.options,
          ...(proposal.createPrecondition?.exists === false ? { expectedMissingSpec: proposal.spec } : {}),
          ...(durableMigrationReceipt ? { durableMigrationReceipt } : {}),
        });
        if (typeof this.refreshGraph === "function") await this.refreshGraph();

        return {
          ok: true,
          data: {
            schemaVersion: "spec-mcp-operations-patch@1",
            requestId,
            dryRun: false,
            proposalHash,
            outcome: "APPLIED",
            receipt,
          },
        };
      };
      const result = internal.migrationLockHeld ? await commit() : await withWriteLock(this.root, requestId, commit);

      if (result.ok && result.data?.outcome === "APPLIED") {
        this.applied.set(requestId, { requestKey, response: result });
      }
      return result;
    } catch (caught) {
      const code = safeErrorCode(caught?.code ?? "INTERNAL_ERROR");
      return refusal(code, caught?.message || "specification transaction was refused", [], proposalHash);
    }
  }

  /**
   * The hosted write pipeline commits to the spec branch after the kernel
   * applies the change. When that commit fails, the memoized APPLIED response
   * describes a write that never landed; dropping it lets the same requestId
   * compile again against the restored corpus instead of replaying a lie.
   */
  forgetApplied(requestId) {
    this.applied.delete(requestId);
  }

  /** True when this requestId already produced an APPLIED response. */
  hasApplied(requestId) {
    return this.applied.has(requestId);
  }
}

export function createAuthoringService(root, getGraph, refreshGraph, options = {}) {
  return new SpecPatchService(root, getGraph, refreshGraph, options);
}
