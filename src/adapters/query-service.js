// Shared read-only service composition used by both transports (the OMP
// extension tools and the stdio MCP server). Resolves ONE explicit repository
// root, lazily builds the kernel graph once per service from
// readRepositorySpecs({ root }), and projects every answer through the pure
// kernel query() so each caller receives exactly one canonical QueryEnvelope.
// This module adds no parsing, filtering, or resolution semantics.

import path from "node:path";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { KERNEL_SCHEMA_VERSION, buildKernelGraph, query } from "../kernel/index.js";
import { ENTITY_TYPE_DESCRIPTORS, EDGE_TYPE_DESCRIPTORS } from "../kernel/types.js";
import { readRepositorySpecs } from "../kernel/adapters/fs.js";
import { EXTENDED_OPERATIONS, executeExtendedQuery, bpmnCoverage } from "../kernel/query/extended.js";
import { allSpecSlugs, completenessFor } from "../kernel/query/layout.js";
import { DOCUMENT_OPERATIONS, executeDocumentOperation } from "./document-service.js";
import { createAuthoringService } from "../authoring/service.js";
import { getInstructionGuide, listInstructionGuideSelectors } from "../authoring/instruction-guides.js";
import { instructionScope, instructionSnapshot, issueInstructionReceipt } from "../authoring/instruction-delivery.js";
import { isValidSpecSlug } from "../kernel/identity.js";
import { readConsistentRepositorySpecs, withWriteLock } from "../authoring/transactions.js";
import { addedLines } from "../kernel/proposal-review.js";
import { createProposalReviewService, findDraftDraft } from "../service/proposal-review.js";
import { createDecisionsReviewer, createEmbeddingsEmbedder, readReviewerConfig } from "./openai-decisions.js";

export { KERNEL_SCHEMA_VERSION };

// Optional root override for explicit diagnostics and controlled integration.
// Normal installed MCP execution relies on OMP's active project cwd. An absent
// legacy name-indirection literal, a placeholder, or a relative value must not
// redirect a server toward package-local data.
function canonicalPhysicalPath(value) {
  const resolved = path.resolve(value);
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function physicalPathKey(value) {
  const canonical = canonicalPhysicalPath(value);
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

const ROOT_ID_NAMESPACE = "omp-spec-kit-root-provenance-v1";

function rootIdentity(root) {
  return createHash("sha256")
    .update(`${ROOT_ID_NAMESPACE}\u0000${physicalPathKey(root)}`)
    .digest("hex");
}

export function createResponseProvenance({
  resolvedRoot,
  activeProjectRoot = resolvedRoot,
  rootMode = "active-project",
} = {}) {
  if (typeof resolvedRoot !== "string" || resolvedRoot.length === 0) {
    throw new Error("createResponseProvenance requires a resolved repository root");
  }
  if (typeof activeProjectRoot !== "string" || activeProjectRoot.length === 0) {
    throw new Error("createResponseProvenance requires an active project root");
  }
  const resolvedKey = physicalPathKey(resolvedRoot);
  const activeKey = physicalPathKey(activeProjectRoot);
  const matchesActiveProject = resolvedKey === activeKey;
  return Object.freeze({
    serverName: "omp-spec-kit",
    resolvedRootId: rootIdentity(resolvedRoot),
    activeProjectRootId: rootIdentity(activeProjectRoot),
    rootMode: !matchesActiveProject ? "explicit-absolute-override" : "active-project",
    matchesActiveProject,
  });
}

/**
 * The one place the served registry project joins the response provenance
 * contract. Every transport that resolves a project (hosted dispatch, preflight)
 * uses this rather than carrying a second, parallel representation.
 */
export function withServedProject(provenance, project) {
  const served = typeof project === "string" && project.length > 0 ? project : null;
  if (!provenance || typeof provenance !== "object" || Array.isArray(provenance)) {
    return Object.freeze({ project: served });
  }
  if (provenance.project === served) return provenance;
  return Object.freeze({ ...provenance, project: served });
}

export const PACKAGE_ROOT_REFUSED = "PACKAGE_ROOT_REFUSED";

// A cwd that equals OMP_SPEC_KIT_PACKAGE_ROOT is reported as `refused` with no
// resolvedRoot, never thrown: the stdio server stays alive and refuses tool
// calls itself, so the host sees a readable error instead of a crashed process.
export function resolveRepositoryContext(env = process.env, cwd = process.cwd()) {
  const fallback = canonicalPhysicalPath(cwd);
  const packageRoot =
    typeof env?.OMP_SPEC_KIT_PACKAGE_ROOT === "string" &&
    path.isAbsolute(env.OMP_SPEC_KIT_PACKAGE_ROOT)
      ? canonicalPhysicalPath(env.OMP_SPEC_KIT_PACKAGE_ROOT)
      : null;
  if (packageRoot !== null && physicalPathKey(fallback) === physicalPathKey(packageRoot)) {
    return {
      resolvedRoot: null,
      activeProjectRoot: fallback,
      rootMode: "refused",
      refused: PACKAGE_ROOT_REFUSED,
    };
  }
  const raw = env?.OMP_SPEC_KIT_ROOT;
  if (
    typeof raw === "string" &&
    raw.length > 0 &&
    !raw.includes("${") &&
    raw !== "OMP_SPEC_KIT_ROOT" &&
    path.isAbsolute(raw)
  ) {
    const candidate = canonicalPhysicalPath(raw);
    if (packageRoot !== null && physicalPathKey(candidate) === physicalPathKey(packageRoot)) {
      return {
        resolvedRoot: fallback,
        activeProjectRoot: fallback,
        rootMode: "active-project",
      };
    }
    return {
      resolvedRoot: candidate,
      activeProjectRoot: fallback,
      rootMode:
        physicalPathKey(candidate) === physicalPathKey(fallback)
          ? "active-project"
          : "explicit-absolute-override",
    };
  }
  return {
    resolvedRoot: fallback,
    activeProjectRoot: fallback,
    rootMode: "active-project",
  };
}

export function resolveRepositoryRoot(env = process.env, cwd = process.cwd()) {
  const context = resolveRepositoryContext(env, cwd);
  if (context.refused) throw new Error(context.refused);
  return context.resolvedRoot;
}

function adapterDiagnosticSummaries(readerError) {
  const diagnostics = Array.isArray(readerError?.diagnostics) ? readerError.diagnostics : [];
  return diagnostics.slice(0, 8).map((diagnostic) => {
    const code = typeof diagnostic?.code === "string" ? diagnostic.code : "IO_READ_FAILED";
    const relativePath = typeof diagnostic?.path === "string" ? diagnostic.path : null;
    return {
      diagnosticId: createHash("sha256").update(`${code}\u0000${relativePath ?? ""}`).digest("hex"),
      code,
      severity: "ERROR",
      message: code,
      remediation: "check-repository-root-and-specs-layout",
      source: null,
      canonicalId: null,
    };
  });
}

const ERROR_RECOVERY = Object.freeze({
  STALE_CURSOR: "Recovery: retry the same list operation without cursor to obtain a fresh page, then continue with the returned nextCursor.",
  CONFLICT: "Recovery: refresh spec_catalog with overview view, resolve the reported conflict, review a fresh preview with dryRun: true, then call spec_patch with dryRun: false and a new requestId.",
});

function rootFingerprintRecoveryMessage(provenance) {
  return "repositoryRootFingerprint may be from another project or stale snapshot. activeProjectRootId=" + provenance.activeProjectRootId + " resolvedRootId=" + provenance.resolvedRootId + ". Run mcp_preflight to read the served project, repository binding and corpus availability; select the intended project explicitly instead of retrying the stale fingerprint. Otherwise refresh spec_catalog with overview view and create a new proposal.";
}

function actionableErrorMessage(code, message) {
  const recovery = ERROR_RECOVERY[code];
  if (!recovery || message.includes(recovery)) return message;
  return message + " " + recovery;
}

// Full SCHEMA-10 QueryError shape; every field is always present.
function makeErrorEnvelope({ operation, requestId, code, message, extra = {}, summaries = [] }) {
  return {
    schemaVersion: KERNEL_SCHEMA_VERSION,
    requestId: requestId ?? null,
    operation,
    ok: false,
    graph: null,
    page: null,
    data: null,
    error: {
      code,
      message: actionableErrorMessage(code, message),
      operation,
      parameter: null,
      receivedType: null,
      receivedSummary: null,
      expected: null,
      limitName: null,
      limitValue: null,
      observedValue: null,
      specSlug: null,
      localId: null,
      canonicalId: null,
      path: null,
      anchor: null,
      headingOccurrenceId: null,
      linkOccurrenceId: null,
      rewriteKey: null,
      candidates: [],
      diagnosticIds: [],
      retryable: false,
      causeCode: null,
      ...extra,
    },
    diagnostics: summaries,
  };
}

function graphSummary(graph) {
  return {
    schemaVersion: graph.schemaVersion,
    fingerprint: graph.fingerprint,
    valid: graph.valid,
    complete: completenessFor(graph).complete,
    specCount: allSpecSlugs(graph).length,
    documentCount: graph.counts.discoveredDocuments,
    nodeCount: graph.nodes.length,
    edgeOccurrenceCount: graph.edges.length,
    unresolvedReferenceCount: graph.counts.unresolvedReferenceOccurrences,
    markdownHeadingOccurrenceCount: graph.counts.markdownHeadingOccurrences,
    markdownLinkOccurrenceCount: graph.counts.markdownLinkOccurrences,
    diagnosticCount: graph.diagnostics.length,
  };
}

function makeSuccessEnvelope({ graph, operation, requestId, data, page = null }) {
  return {
    schemaVersion: KERNEL_SCHEMA_VERSION,
    requestId: requestId ?? null,
    operation,
    ok: true,
    graph: graphSummary(graph),
    page,
    data,
    error: null,
    diagnostics: [],
  };
}

function makeAdapterSuccessEnvelope({ operation, requestId, data }) {
  return {
    schemaVersion: KERNEL_SCHEMA_VERSION,
    requestId: requestId ?? null,
    operation,
    ok: true,
    graph: null,
    page: null,
    data,
    error: null,
    diagnostics: [],
  };
}

/**
 * Multi-root dispatch: one stdio server can serve agents working across
 * several git worktrees. `declaredWorktree` on a call selects the corpus
 * root; each distinct root gets its own lazily-built service (its own graph
 * cache and its own .specs write lock — concurrency between worktrees is
 * per-root by construction).
 */
export function createRootedServices(defaultRoot, context = {}) {
  const services = new Map();
  const MAX_ROOTS = 64;
  return (requestedRoot = null) => {
    const root = canonicalPhysicalPath(requestedRoot ?? defaultRoot);
    const key = physicalPathKey(root);
    if (!services.has(key)) {
      if (services.size >= MAX_ROOTS) {
        throw new Error(`too many distinct worktree roots in one session (>${MAX_ROOTS})`);
      }
      // Only defaultRoot carries the launcher's root context; a declared
      // worktree service must report itself, not the launch root.
      const rootContext = key === physicalPathKey(defaultRoot)
        ? context
        : { rootMode: "declared-worktree" };
      services.set(key, createSpecService(root, rootContext));
    }
    return services.get(key);
  };
}

export function createSpecService(root, context = {}) {
  if (typeof root !== "string" || root.length === 0) {
    throw new Error("createSpecService requires an explicit repository root");
  }
  const resolvedRoot = canonicalPhysicalPath(root);
  const provenance = createResponseProvenance({
    resolvedRoot,
    activeProjectRoot: context.activeProjectRoot ?? resolvedRoot,
    rootMode: context.rootMode,
  });
  const stage = "single-surface";
  let settled = null;

  function withProvenance(envelope) {
    if (!envelope.ok && envelope.error && typeof envelope.error.message === "string") {
      const message = envelope.error.causeCode === "REPOSITORY_ROOT_FINGERPRINT_MISMATCH" ? rootFingerprintRecoveryMessage(provenance) : actionableErrorMessage(envelope.error.code, envelope.error.message);
      return { ...envelope, error: { ...envelope.error, message }, provenance };
    }
    if (envelope.data?.outcome === "REFUSED" && envelope.data.error && typeof envelope.data.error.message === "string") {
      const message = envelope.data.error.causeCode === "REPOSITORY_ROOT_FINGERPRINT_MISMATCH" ? rootFingerprintRecoveryMessage(provenance) : actionableErrorMessage(envelope.data.error.code, envelope.data.error.message);
      return { ...envelope, data: { ...envelope.data, error: { ...envelope.data.error, message } }, provenance };
    }
    return { ...envelope, provenance };
  }

  // Once per service (per process/session per root context): reader failure
  // and graph alike are cached so repeated queries never re-read the
  // repository.
  async function ensure() {
    if (settled === null) {
      settled = (async () => {
        let read;
        try {
          read = await readConsistentRepositorySpecs({ root: resolvedRoot });
        } catch {
          read = {
            error: {
              code: "ADAPTER_READ_ERROR",
              diagnostics: [{ code: "IO_READ_FAILED", path: "" }],
            },
          };
        }
        if (read.error) return { status: "error", readerError: read.error };
        try {
          const built = buildKernelGraph({ files: read.files });
          return { status: "ready", graph: built.graph };
        } catch {
          return {
            status: "error",
            readerError: {
              code: "INTERNAL_INVARIANT_ERROR",
              diagnostics: [{ code: "INVARIANT_VIOLATION", path: "" }],
            },
          };
        }
      })();
    }
    return settled;
  }
  let authoring;
  let proposalReview;
  let proposalReviewReady = false;

  /**
   * The reviewer is built once per service and only when the deployment opted
   * in: external evaluation is off by default. A missing key with the flag on
   * is not a crash — the service reports REVIEWER_NOT_CONFIGURED instead.
   */
  function getProposalReview() {
    if (proposalReviewReady) return proposalReview;
    proposalReviewReady = true;
    const config = readReviewerConfig(context.env ?? process.env);
    if (!config.enabled) {
      proposalReview = null;
      return null;
    }
    const reviewer = config.configured
      ? createDecisionsReviewer({
          apiKey: config.apiKey,
          model: config.model,
          endpoint: config.endpoint,
          fetchImpl: context.fetchImpl,
          timeoutMs: context.reviewTimeoutMs,
        })
      : null;
    const embedder = config.configured
      ? createEmbeddingsEmbedder({
          apiKey: config.apiKey,
          endpoint: config.endpoint,
          fetchImpl: context.fetchImpl,
          timeoutMs: context.reviewTimeoutMs,
        })
      : null;
    proposalReview = createProposalReviewService({
      root: resolvedRoot,
      readCorpus: () => readConsistentRepositorySpecs({ root: resolvedRoot }),
      reviewer,
      embedder,
      model: config.model,
    });
    return proposalReview;
  }

  /**
   * H2: on a read, notice the newest plan draft and attach its review to the
   * same envelope. Cheap after the first call — results are cached by proposal
   * hash, so repeated reads cost nothing.
   */
  async function attachDraftReview(operation, envelope) {
    if (operation !== "catalog" && operation !== "inspect") return envelope;
    const service = getProposalReview();
    if (!service || envelope?.ok !== true || !envelope.data) return envelope;
    try {
      const draft = await findDraftDraft(resolvedRoot);
      if (!draft) return envelope;
      const reviewed = await service.reviewDraft({ draft: draft.text, scope: [draft.path], kind: `auto:${operation}` });
      if (!reviewed.ok) return envelope;
      return { ...envelope, data: { ...envelope.data, review: { ...reviewed.data, draftPath: draft.path } } };
    } catch {
      return envelope;
    }
  }

  function refresh() {
    settled = null;
  }
  function getAuthoring() {
    if (authoring) return authoring;
    authoring = createAuthoringService(
      resolvedRoot,
      async () => {
        refresh();
        const state = await ensure();
        if (state.status === "error") throw Object.assign(new Error(state.readerError.message || state.readerError.code), { code: state.readerError.code });
        return state.graph;
      },
      async () => {
        refresh();
        const state = await ensure();
        if (state.status === "error") throw Object.assign(new Error(state.readerError.message || state.readerError.code), { code: state.readerError.code });
        return state.graph;
      },
      // NFR-OBS-1: the durable log belongs to the host, not the kernel; the
      // adapter forwards it when the transport supplies one.
      { ...(typeof context.audit === "function" ? { audit: context.audit } : {}),
        ...(context.elicitationGuard ? { elicitationGuard: context.elicitationGuard } : {}) },
    );
    return authoring;
  }

  function handleReaderError(readerError, op, reqId, localRecovery = false) {
    const summaries = adapterDiagnosticSummaries(readerError);
    const firstCode = typeof readerError?.diagnostics?.[0]?.code === "string" ? readerError.diagnostics[0].code : null;
    const recoveryPath = localRecovery && readerError.code === "RECOVERY_REQUIRED" && typeof readerError.path === "string"
      ? readerError.path : null;
    return withProvenance(
      makeErrorEnvelope({
        operation: op,
        requestId: reqId,
        code: readerError.code,
        message: recoveryPath ? readerError.message : `spec repository is unavailable at the resolved root (${readerError.code})`,
        extra: {
          causeCode: firstCode,
          retryable: true,
          diagnosticIds: summaries.map((summary) => summary.diagnosticId),
          ...(recoveryPath ? { recoveryPath, recoveryAction: "Inspect and preserve or move its contents; remove the directory only when safe, then retry the exact request." } : {}),
        },
        summaries,
      }),
    );
  }

  // spec-kernel@2 accepts @1 callers unchanged (shape-compatible; the new
  // optional `project` scope rule is transport-level), so both are legal here.
  async function runQueryInner(operation, args, {
    requestId = null, schemaVersion, project = null, projectSource = null, transport = null, bindingStatus = null,
    hostedCoverage = false, coverageOwner = false, migrationScope = null, guideTopic = null, guidePrincipal = null, guideCreateBranch = null, guideSecret = null, trustedSemanticMap = null,
    proposedReview = null, proposedReviewAuthority = null, bddAuthorityChecked = false, trustedBddMap = null, migrationPublication = null,
  } = {}) {
    if (schemaVersion !== undefined && schemaVersion !== "spec-kernel@1" && schemaVersion !== KERNEL_SCHEMA_VERSION) {
      return withProvenance(
        makeErrorEnvelope({
          operation,
          requestId,
          code: "UNSUPPORTED_SCHEMA_VERSION",
          message: "unsupported or missing schemaVersion",
          extra: { parameter: "schemaVersion", expected: KERNEL_SCHEMA_VERSION },
        }),
      );
    }
    if (requestId !== null && typeof requestId !== "string") {
      return withProvenance(
        makeErrorEnvelope({
          operation,
          requestId: null,
          code: "INVALID_REQUEST",
          message: "requestId must be a string or null",
          extra: { parameter: "requestId", expected: "string|null", receivedType: typeof requestId },
        }),
      );
    }

    const effectiveArgs = args && typeof args === "object" && !Array.isArray(args) ? args : {};

    // 1. mcpPreflight
    if (operation === "mcpPreflight") {
      try {
        const docRes = await executeDocumentOperation(resolvedRoot, "mcpPreflight", effectiveArgs, {
          stage,
          provenance,
          project: typeof project === "string" && project.length > 0 ? project : null,
          projectSource,
          transport,
          bindingStatus,
        });
        return withProvenance(
          docRes.ok
            ? makeAdapterSuccessEnvelope({ operation: "mcpPreflight", requestId, data: docRes.data })
            : makeErrorEnvelope({ operation: "mcpPreflight", requestId, code: docRes.error.code, message: docRes.error.message, extra: docRes.error })
        );
      } catch (err) {
        return withProvenance(
          makeErrorEnvelope({ operation: "mcpPreflight", requestId, code: "INTERNAL_INVARIANT_ERROR", message: err?.message ?? "preflight failed" })
        );
      }
    }

    // 2. catalog
    if (operation === "catalog") {
      const view = effectiveArgs.view ?? "specs";
      if (view === "instructions") {
        return withProvenance(makeAdapterSuccessEnvelope({ operation: "catalog", requestId,
          data: { kind: "instructions", selectors: listInstructionGuideSelectors() } }));
      }
      if (view === "instruction") {
        if (project !== null && guidePrincipal === null) return withProvenance(makeErrorEnvelope({
          operation: "catalog", requestId, code: "PATH_FORBIDDEN", message: "an authenticated hosted identity is required for instruction delivery" }));
        const selected = getInstructionGuide({ documentKind: effectiveArgs.documentKind,
          entityKind: effectiveArgs.entityKind, action: effectiveArgs.action });
        if (!selected.ok) return withProvenance(makeErrorEnvelope({ operation: "catalog", requestId,
          code: selected.error.code, message: selected.error.message }));
        if (!isValidSpecSlug(effectiveArgs.spec)) return withProvenance(makeErrorEnvelope({
          operation: "catalog", requestId, code: "INVALID_REQUEST", message: "spec must be a valid specification slug" }));
        let snapshot = effectiveArgs.snapshot;
        if (snapshot === undefined) {
          if (effectiveArgs.topic !== undefined) {
            // Guide text is independent of branch state and is useful before
            // the caller can compose a preview. Do not issue a receipt until
            // that preview supplies the branch-bound snapshot.
            const unbound = instructionScope({ project: project ?? provenance.resolvedRootId,
              spec: effectiveArgs.spec, topic: effectiveArgs.topic, snapshot: "unbound",
              clientContext: effectiveArgs.clientContext, principal: guidePrincipal });
            if (!unbound) return withProvenance(makeErrorEnvelope({ operation: "catalog", requestId,
              code: "INVALID_REQUEST", message: "clientContext and topic must be bounded non-empty strings" }));
            return withProvenance(makeAdapterSuccessEnvelope({ operation: "catalog", requestId,
              data: { kind: "instruction", guide: selected.guide, snapshot: null, receipt: null } }));
          }
          const state = await ensure();
          if (state.status === "error") return handleReaderError(state.readerError, "catalog", requestId);
          snapshot = instructionSnapshot(state.graph.fingerprint);
        }
        const scope = instructionScope({ project: project ?? provenance.resolvedRootId,
          spec: effectiveArgs.spec, topic: effectiveArgs.topic ?? null, snapshot,
          clientContext: effectiveArgs.clientContext, principal: guidePrincipal });
        if (!scope) return withProvenance(makeErrorEnvelope({ operation: "catalog", requestId,
          code: "INVALID_REQUEST", message: "clientContext, snapshot and topic must be bounded non-empty strings" }));
        return withProvenance(makeAdapterSuccessEnvelope({ operation: "catalog", requestId,
          data: { kind: "instruction", guide: selected.guide, snapshot, receipt: issueInstructionReceipt(scope, selected.guide, guideSecret) } }));
      }
      if (view === "types") {
        return withProvenance(
          makeAdapterSuccessEnvelope({
            operation: "catalog",
            requestId,
            data: {
              kind: "types",
              entityKinds: ENTITY_TYPE_DESCRIPTORS,
              edgeTypes: EDGE_TYPE_DESCRIPTORS,
              count: ENTITY_TYPE_DESCRIPTORS.length + EDGE_TYPE_DESCRIPTORS.length,
            },
          })
        );
      }
      const state = await ensure();
      if (state.status === "error") return handleReaderError(state.readerError, "catalog", requestId);

      if (view === "specs") {
        const ext = executeExtendedQuery(state.graph, "listSpecs", {});
        return withProvenance(
          ext.ok
            ? makeSuccessEnvelope({ graph: state.graph, operation: "catalog", requestId, data: ext.data })
            : makeErrorEnvelope({ operation: "catalog", requestId, code: ext.error.code, message: ext.error.message, extra: ext.error })
        );
      }
      if (view === "inventory") {
        const q = query(state.graph, "inventory", {
          specSlugs: effectiveArgs.specSlugs ?? [],
          includeDocuments: effectiveArgs.includeDocuments ?? false,
          limit: effectiveArgs.limit ?? 50,
          cursor: effectiveArgs.cursor ?? null,
        });
        return withProvenance({ ...q, operation: "catalog", requestId });
      }
      if (view === "overview") {
        const q = query(state.graph, "overview", {
          specSlugs: effectiveArgs.specSlugs ?? [],
        });
        return withProvenance({ ...q, operation: "catalog", requestId });
      }
      if (view === "status") {
        const ext = executeExtendedQuery(state.graph, "getSpecStatus", {
          spec: effectiveArgs.spec,
          view: effectiveArgs.statusView,
        });
        return withProvenance(
          ext.ok
            ? makeSuccessEnvelope({ graph: state.graph, operation: "catalog", requestId, data: ext.data })
            : makeErrorEnvelope({ operation: "catalog", requestId, code: ext.error.code, message: ext.error.message, extra: ext.error })
        );
      }
    }

    // 3. entities
    if (operation === "entities") {
      const state = await ensure();
      if (state.status === "error") return handleReaderError(state.readerError, "entities", requestId);

      const mode = effectiveArgs.mode ?? "get";
      if (mode === "get") {
        const q = query(state.graph, "getNode", {
          canonicalId: effectiveArgs.canonicalId,
          projection: effectiveArgs.projection ?? "summary",
          includeIncidentCounts: effectiveArgs.includeIncidentCounts ?? false,
        });
        return withProvenance({ ...q, operation: "entities", requestId });
      }
      if (mode === "find") {
        const q = query(state.graph, "findNodes", {
          specSlugs: effectiveArgs.specSlugs ?? [],
          kinds: effectiveArgs.kinds ?? [],
          canonicalIds: effectiveArgs.canonicalIds ?? [],
          text: effectiveArgs.text ?? null,
          projection: effectiveArgs.projection ?? "summary",
          limit: effectiveArgs.limit ?? 50,
          cursor: effectiveArgs.cursor ?? null,
        });
        return withProvenance({ ...q, operation: "entities", requestId });
      }
    }

    // 4. graph
    if (operation === "graph") {
      const state = await ensure();
      if (state.status === "error") return handleReaderError(state.readerError, "graph", requestId);

      const view = effectiveArgs.view ?? "edges";
      if (view === "edges") {
        const q = query(state.graph, "getEdges", {
          canonicalId: effectiveArgs.canonicalId,
          direction: effectiveArgs.direction ?? "both",
          types: effectiveArgs.types ?? [],
          aggregate: effectiveArgs.aggregate ?? false,
          limit: effectiveArgs.limit ?? 50,
          cursor: effectiveArgs.cursor ?? null,
        });
        return withProvenance({ ...q, operation: "graph", requestId });
      }
      if (view === "trace") {
        const q = query(state.graph, "trace", {
          canonicalId: effectiveArgs.canonicalId,
          direction: effectiveArgs.direction ?? "both",
          types: effectiveArgs.types ?? [],
          maxDepth: effectiveArgs.maxDepth ?? 5,
          maxVisited: effectiveArgs.maxVisited ?? 200,
          projection: effectiveArgs.projection ?? "summary",
          limit: effectiveArgs.limit ?? 50,
          cursor: effectiveArgs.cursor ?? null,
        });
        return withProvenance({ ...q, operation: "graph", requestId });
      }
      if (view === "board") {
        const q = query(state.graph, "board", {
          specSlugs: effectiveArgs.specSlugs ?? [],
        });
        return withProvenance({ ...q, operation: "graph", requestId });
      }
    }

    // 5. documents
    if (operation === "documents") {
      const action = effectiveArgs.action ?? "list";
      if (action === "glossaryStatus" || action === "glossaryRead" || action === "glossarySearch") {
        // The glossary belongs to a registered project and is read from its own
        // branch. Only the service that resolves projects through the registry
        // passes the provider; a corpus-only transport refuses instead of
        // pretending the file is missing.
        const glossary = context.glossary;
        if (!glossary) {
          return withProvenance(
            makeErrorEnvelope({
              operation: "documents",
              requestId,
              code: "GLOSSARY_PROJECT_REQUIRED",
              message:
                "the project glossary belongs to a registered project and is served by the hosted transport; this local stdio server reads one corpus folder and has no registry. Call the hosted server with project instead.",
            })
          );
        }
        try {
          const glossaryRes =
            action === "glossaryStatus"
              ? await glossary.status()
              : action === "glossaryRead"
                ? await glossary.read()
                : await glossary.search({ query: effectiveArgs.query, limit: effectiveArgs.limit });
          return withProvenance(
            glossaryRes.ok
              ? makeAdapterSuccessEnvelope({ operation: "documents", requestId, data: glossaryRes.data })
              : makeErrorEnvelope({
                  operation: "documents",
                  requestId,
                  code: glossaryRes.error.code,
                  message: glossaryRes.error.message,
                  extra: glossaryRes.error,
                })
          );
        } catch (err) {
          return withProvenance(
            makeErrorEnvelope({ operation: "documents", requestId, code: "ADAPTER_READ_ERROR", message: err?.message ?? "glossary read failed" })
          );
        }
      }
      let docOp = "listSpecDocs";
      if (action === "read") docOp = "readSpecDoc";
      else if (action === "attachment") docOp = "readAttachment";

      try {
        const docRes = await executeDocumentOperation(resolvedRoot, docOp, effectiveArgs, { stage, provenance });
        return withProvenance(
          docRes.ok
            ? makeAdapterSuccessEnvelope({ operation: "documents", requestId, data: docRes.data })
            : makeErrorEnvelope({ operation: "documents", requestId, code: docRes.error.code, message: docRes.error.message, extra: docRes.error })
        );
      } catch (err) {
        return withProvenance(
          makeErrorEnvelope({ operation: "documents", requestId, code: "ADAPTER_READ_ERROR", message: err?.message ?? "document operation failed" })
        );
      }
    }

    // 6. inspect
    if (operation === "inspect") {
      const check = effectiveArgs.check;
      const state = await ensure();
      if (state.status === "error") return handleReaderError(state.readerError, "inspect", requestId);

      if (check === "validation") {
        const q = query(state.graph, "validation", {
          severities: effectiveArgs.severities ?? [],
          codes: effectiveArgs.codes ?? [],
          specSlugs: effectiveArgs.specSlugs ?? [],
          paths: effectiveArgs.paths ?? [],
          limit: effectiveArgs.limit ?? 100,
          cursor: effectiveArgs.cursor ?? null,
        });
        return withProvenance({ ...q, operation: "inspect", requestId });
      }

      if (check === "bpmnCoverage") {
        // The Process-Model declaration lives in README text, which the graph
        // does not carry; the adapter supplies it, the kernel judges. Pages
        // through the whole file: readSpecDoc refuses an unpaged read over
        // 500 lines, and the declaration may sit below that boundary.
        const pageSize = 500;
        const pages = [];
        let offset = 1;
        let totalLines = 0;
        for (;;) {
          const docRes = await executeDocumentOperation(resolvedRoot, "readSpecDoc", {
            spec: effectiveArgs.spec, doc: "README.md", offset, limit: pageSize,
          }, { stage, provenance });
          if (!docRes.ok) break;
          pages.push(docRes.data.content ?? "");
          totalLines = docRes.data.totalLines ?? pages.length * pageSize;
          if (docRes.data.startLine - 1 + (docRes.data.lines ?? 0) >= totalLines) break;
          if (pages.length >= 20) break;
          offset = docRes.data.startLine + (docRes.data.lines ?? 0);
        }
        const readmeText = pages.length > 0 ? pages.join("\n") : null;
        const coverage = bpmnCoverage(state.graph, effectiveArgs.spec, readmeText);
        return withProvenance(
          coverage.ok
            ? makeSuccessEnvelope({ graph: state.graph, operation: "inspect", requestId, data: coverage.data })
            : makeErrorEnvelope({ operation: "inspect", requestId, code: coverage.error.code, message: coverage.error.message, extra: coverage.error })
        );
      }

      let extOp = check;
      if (check === "scenariosByTags") extOp = "findByTags";
      else if (check === "readiness") extOp = "getSpecReadiness";
      else if (check === "orphans") extOp = "findOrphans";
      else if (check === "anchor") extOp = "validateAnchor";
      else if (check === "requirementMetadata") extOp = "validateRequirementMetadata";
      else if (check === "requirementsPolicy") extOp = "policyQueryRequirements";
      else if (check === "archivalProof") extOp = "getArchivalProof";

      const ext = executeExtendedQuery(state.graph, extOp, effectiveArgs);
      if (ext.ok && check === "readiness") {
        ext.data = { ...ext.data, structuralOnly: true, semanticReview: {
          status: "not_checked", message: "Structural readiness is not semantic acceptance. Use spec_patch reviewSemantic to inspect current review targets.",
        } };
      }
      return withProvenance(
        ext.ok
          ? makeSuccessEnvelope({ graph: state.graph, operation: "inspect", requestId, data: ext.data })
          : makeErrorEnvelope({ operation: "inspect", requestId, code: ext.error.code, message: ext.error.message, extra: ext.error })
      );
    }

    // 7. tasks
    if (operation === "tasks") {
      const state = await ensure();
      if (state.status === "error") return handleReaderError(state.readerError, "tasks", requestId);

      const ext = executeExtendedQuery(state.graph, "listTasks", {
        spec: effectiveArgs.spec,
        statuses: effectiveArgs.statuses,
        phase: effectiveArgs.phase,
        requirement: effectiveArgs.requirement,
        includeComments: effectiveArgs.includeComments,
        limit: effectiveArgs.limit,
        cursor: effectiveArgs.cursor,
      });
      return withProvenance(
        ext.ok
          ? makeSuccessEnvelope({ graph: state.graph, operation: "tasks", requestId, data: ext.data, page: ext.page })
          : makeErrorEnvelope({ operation: "tasks", requestId, code: ext.error.code, message: ext.error.message, extra: ext.error })
      );
    }

    // 9. markdown
    if (operation === "markdown") {
      const state = await ensure();
      if (state.status === "error") return handleReaderError(state.readerError, "markdown", requestId);

      const q = query(state.graph, "markdownInventory", {
        specSlugs: effectiveArgs.specSlugs ?? [],
        mode: effectiveArgs.mode ?? "all",
        focusPath: effectiveArgs.focusPath ?? null,
        focusAnchor: effectiveArgs.focusAnchor ?? null,
        direction: effectiveArgs.direction ?? "both",
        outcomes: effectiveArgs.outcomes ?? [],
        includeHeadings: effectiveArgs.includeHeadings ?? true,
        includeLinks: effectiveArgs.includeLinks ?? true,
        limit: effectiveArgs.limit ?? 50,
        cursor: effectiveArgs.cursor ?? null,
      });
      return withProvenance({ ...q, operation: "markdown", requestId });
    }

    // 10. specPatch
    if (operation === "specPatch") {
      refresh();
      let freshState = await ensure();
      const recoveryId = effectiveArgs.requestId ?? requestId;
      if (!hostedCoverage && effectiveArgs.dryRun === false && effectiveArgs.intent === "createSpec" && freshState.status === "error" &&
          freshState.readerError?.code === "RECOVERY_REQUIRED" && freshState.readerError.recoverySpec === effectiveArgs.spec &&
          freshState.readerError.recoveryRequestId === recoveryId) {
        try {
          await withWriteLock(resolvedRoot, recoveryId, async () => {});
          refresh();
          freshState = await ensure();
        } catch (error) { return handleReaderError(error, "specPatch", requestId, true); }
      }
      if (freshState.status === "error") return handleReaderError(freshState.readerError, "specPatch", requestId, !hostedCoverage);

      const authoredInput = { ...effectiveArgs };
      if (requestId !== null && authoredInput.requestId === undefined) authoredInput.requestId = requestId;

      try {
        // H1: the text this patch would write is reviewed before it lands. A
        // preview compile gives the proposed lines without touching disk; a
        // conflict refuses the commit. Infrastructure failures never block.
        const reviewService = getProposalReview();
        let review = null;
        if (reviewService) {
          try {
            const preview = await getAuthoring().execute({ ...authoredInput, dryRun: true }, { hostedCoverage, coverageOwner, migrationScope, project: project ?? provenance.resolvedRootId, guideTopic, guidePrincipal, guideCreateBranch, guideSecret, trustedSemanticMap });
            const proposed = preview.ok
              ? (preview.data?.operations ?? []).map((entry) => addedLines(entry.diff)).filter(Boolean).join("\n\n")
              : "";
            if (proposed !== "") {
              const reviewed = await reviewService.reviewDraft({ draft: proposed, scope: [String(effectiveArgs.spec ?? "")], kind: "spec-patch" });
              if (reviewed.ok) {
                review = reviewed.data;
                if (review.verdict === "conflict" && effectiveArgs.dryRun === false) {
                  return withProvenance(
                    makeErrorEnvelope({
                      operation: "specPatch",
                      requestId,
                      code: "PROPOSAL_CONFLICT",
                      message: "the proposed specification change contradicts an accepted decision; nothing was written",
                      extra: { review },
                    }),
                  );
                }
              }
            }
          } catch {
            review = null;
          }
        }

        const authored = await getAuthoring().execute(authoredInput, { hostedCoverage, coverageOwner, migrationScope, project: project ?? provenance.resolvedRootId, guideTopic, guidePrincipal, guideCreateBranch, guideSecret, trustedSemanticMap, proposedReview, proposedReviewAuthority, bddAuthorityChecked, trustedBddMap, migrationPublication });
        const envelope = authored.ok
          ? makeSuccessEnvelope({
              graph: freshState.graph,
              operation: "specPatch",
              requestId,
              data: review ? { ...authored.data, review } : authored.data,
            })
          : makeErrorEnvelope({
              operation: "specPatch",
              requestId,
              code: authored.error.code,
              message: authored.error.message,
              extra: authored.error,
            });
        return withProvenance({ ...envelope, requestId: requestId ?? null });
      } catch (err) {
        return withProvenance(
          makeErrorEnvelope({
            operation: "specPatch",
            requestId,
            code: err?.code ?? "INTERNAL_INVARIANT_ERROR",
            message: err?.message ?? "spec patch failed",
          })
        );
      }
    }

    // -----------------------------------------------------------------------
    // Internal primitive fallback for internal scripts and test fixtures
    // -----------------------------------------------------------------------
    if (DOCUMENT_OPERATIONS.includes(operation)) {
      try {
        const documentResult = await executeDocumentOperation(resolvedRoot, operation, effectiveArgs, { stage, provenance });
        return withProvenance(
          documentResult.ok
            ? makeAdapterSuccessEnvelope({ operation, requestId, data: documentResult.data })
            : makeErrorEnvelope({ operation, requestId, code: documentResult.error.code, message: documentResult.error.message, extra: documentResult.error })
        );
      } catch {
        return withProvenance(
          makeErrorEnvelope({ operation, requestId, code: "ADAPTER_READ_ERROR", message: "specification document adapter failed" })
        );
      }
    }

    const state = await ensure();
    if (state.status === "error") return handleReaderError(state.readerError, operation, requestId);

    try {
      if (EXTENDED_OPERATIONS.includes(operation)) {
        const extended = executeExtendedQuery(state.graph, operation, effectiveArgs);
        const envelope = extended.ok
          ? makeSuccessEnvelope({ graph: state.graph, operation, requestId, data: extended.data, page: extended.page })
          : makeErrorEnvelope({ operation, requestId, code: extended.error.code, message: extended.error.message, extra: extended.error });
        return withProvenance({ ...envelope, requestId: requestId ?? null });
      }
      const envelope = query(state.graph, operation, effectiveArgs);
      return withProvenance({ ...envelope, requestId: requestId ?? null });
    } catch {
      return withProvenance(
        makeErrorEnvelope({ operation, requestId, code: "INTERNAL_INVARIANT_ERROR", message: "unexpected adapter failure while executing the query" })
      );
    }
  }

  async function runQuery(operation, args, options) {
    const envelope = await runQueryInner(operation, args, options);
    return attachDraftReview(operation, envelope);
  }

  /**
   * Hosted write path: a failed branch commit invalidates the APPLIED memo,
   * because the change exists only in the materialised root that is about to
   * be rebuilt from the branches.
   */
  function forgetApplied(requestId) {
    if (authoring && typeof requestId === "string" && requestId.length > 0) authoring.forgetApplied(requestId);
  }

  /** Hosted write path: a requestId with a recorded APPLIED response may replay. */
  function hasApplied(requestId) {
    return Boolean(authoring && typeof requestId === "string" && requestId.length > 0 && authoring.hasApplied(requestId));
  }

  return { root: resolvedRoot, provenance, ensure, runQuery, refresh, forgetApplied, hasApplied };
}
