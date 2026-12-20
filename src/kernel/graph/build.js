// Occurrence-first graph build: validate source documents, parse occurrences,
// group definitions with lossless duplicate election, resolve edges, prove
// conservation invariants, and freeze the immutable snapshot.

import { createHash } from "node:crypto";
import {
  ANCHOR_ALGORITHM_VERSION,
  DOCUMENT_KINDS,
  canonicalDocumentFilename,
  canonicalDocumentKind,
  GHERKIN_DOCUMENT_KINDS,
  YAML_DOCUMENT_KINDS,
  isLegacySpecificationDocument,
  NODE_KINDS,
  EDGE_TYPES,
  KERNEL_SCHEMA_VERSION,
  LINK_OUTCOMES,
} from "../types.js";
import {
  documentLocalId,
  fileLocalId,
  isValidSpecSlug,
  normalizePublicPath,
  sha256Hex,
} from "../identity.js";
import {
  canonicalJson,
  byteLength,
  compareCodePoints,
  normalizeSourceBytes,
  sha256Bytes,
} from "../normalize.js";
import { resolveLimits, canonicalLimitsJson } from "../limits.js";
import { makeDiagnostic, sortDiagnostics } from "../diagnostics.js";
import { localIdKind, splitCanonicalId, makeCanonicalId } from "../identity.js";
import { LOCAL_ID_ROLES } from "../types.js";
import { parseMarkdownDocument, resolveLinkOutcomes } from "../parsers/markdown.js";
import { gherkinPairFindings, parseGherkinDocument } from "../parsers/gherkin.js";
import { parseBpmnDocument } from "../parsers/bpmn.js";
import { parseDmnDocument } from "../parsers/dmn.js";
import { parseGlossaryDocument, parseProcessBriefDocument } from "../parsers/yaml-documents.js";
import { resolveReference, endpointAllowed } from "./resolve-edges.js";
import { checkInvariants } from "./invariants.js";

const ROLE_TO_NODE_KIND = Object.fromEntries(
  Object.entries(LOCAL_ID_ROLES).map(([role, meta]) => [role, meta.kind]),
);

function hashIdentity(value) {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function stripPrivate(record) {
  const clean = {};
  for (const key of Object.keys(record)) {
    if (!key.startsWith("_")) clean[key] = record[key];
  }
  return clean;
}

export function buildKernelGraph({ files, limits: limitsOverride, cancel } = {}) {
  const limits = resolveLimits(limitsOverride);
  const diagnostics = [];
  const checkCancelled = () => {
    if (typeof cancel === "function" && cancel()) {
      const error = new Error("build cancelled by caller");
      error.code = "CANCELLED";
      throw error;
    }
  };

  // ---- Phase 1: entry validation and document records ----
  const entries = [];
  // Keep identity and hashes for legacy sources without parsing them into the
  // canonical graph. They still affect completeness and cursor freshness.
  const legacyDocuments = [];
  let aggregateBytes = 0;
  let aggregateExceeded = false;
  const rawList = Array.isArray(files) ? files : [];
  for (const file of rawList) {
    const normalizedPath = typeof file?.path === "string" ? normalizePublicPath(file.path) : null;
    if (normalizedPath === null) {
      diagnostics.push(
        makeDiagnostic({
          code: "PATH_ESCAPE",
          message: "source path is not a safe repository-relative public path",
        }),
      );
      continue;
    }
    const bytes = file?.bytes instanceof Uint8Array ? file.bytes : null;
    if (bytes === null) {
      diagnostics.push(
        makeDiagnostic({
          code: "INVALID_UTF8",
          message: "source entry is missing Uint8Array bytes",
          span: emptySpan(normalizedPath),
        }),
      );
      continue;
    }

    // Path shape: .specs/<slug>/<canonical-name>
    const parts = normalizedPath.split("/");
    let specSlug = null;
    let filename = null;
    if (parts.length === 3 && parts[0] === ".specs") {
      if (isValidSpecSlug(parts[1])) specSlug = parts[1];
      filename = parts[2];
    }
    if (specSlug === null || !filename || filename.length === 0) {
      diagnostics.push(
        makeDiagnostic({
          code: parts.length >= 2 && !isValidSpecSlug(parts[1] ?? "") ? "INVALID_SPEC_SLUG" : "PATH_ESCAPE",
          message: `path "${boundPath(normalizedPath)}" is not a .specs/<slug>/<document> location`,
          span: emptySpan(normalizedPath),
          limitName: byteLengthOfPath(normalizedPath) > limits.maxPathBytes ? "maxPathBytes" : null,
          observedValue:
            byteLengthOfPath(normalizedPath) > limits.maxPathBytes ? byteLengthOfPath(normalizedPath) : null,
        }),
      );
      continue;
    }
    if (byteLengthOfPath(normalizedPath) > limits.maxPathBytes) {
      diagnostics.push(
        makeDiagnostic({
          code: "PATH_ESCAPE",
          message: "repository-relative path exceeds the maximum path budget",
          span: emptySpan(normalizedPath),
          limitName: "maxPathBytes",
          limitValue: limits.maxPathBytes,
          observedValue: byteLengthOfPath(normalizedPath),
        }),
      );
      continue;
    }

    if (isLegacySpecificationDocument(filename, specSlug)) {
      legacyDocuments.push({ path: normalizedPath, specSlug, sha256: sha256Bytes(bytes), byteLength: bytes.length });
      diagnostics.push(makeDiagnostic({
        code: "LEGACY_SPEC_LAYOUT",
        message: `legacy specification document ${filename} remains readable; migrate this specification before writing`,
        specSlug,
        span: emptySpan(normalizedPath),
      }));
      continue;
    }
    const documentKind = DOCUMENT_KINDS.find((kind) =>
      canonicalDocumentFilename(kind, specSlug)?.toLowerCase() === filename.toLowerCase());
    if (!documentKind) continue;
    const acceptedName = canonicalDocumentFilename(documentKind, specSlug) === filename;

    const rawSha256 = sha256Bytes(bytes);
    const rejectedRow = (code, message, extra = {}) => {
      const diagnostic = makeDiagnostic({
        code,
        message,
        span: emptySpan(normalizedPath),
        specSlug,
        ...extra,
      });
      diagnostics.push(diagnostic);
      return {
        path: normalizedPath,
        specSlug,
        documentKind,
        sha256: rawSha256,
        byteLength: bytes.length,
        accepted: false,
        diagnosticIds: [diagnostic.diagnosticId],
      };
    };

    if (!acceptedName) {
      entries.push({
        row: rejectedRow(
          "UNSUPPORTED_DOCUMENT",
          `"${boundPath(filename)}" is not the exact canonical name for this document kind`,
        ),
        skip: true,
      });
      continue;
    }
    if (bytes.length > limits.maxBytesPerDocument) {
      entries.push({
        row: rejectedRow("FILE_TOO_LARGE", "document exceeds maxBytesPerDocument", {
          limitName: "maxBytesPerDocument",
          limitValue: limits.maxBytesPerDocument,
          observedValue: bytes.length,
        }),
        skip: true,
      });
      continue;
    }
    if (typeof file?.sha256 === "string" && file.sha256.toLowerCase() !== rawSha256) {
      entries.push({ row: rejectedRow("HASH_MISMATCH", "supplied sha256 does not match source bytes"), skip: true });
      continue;
    }
    if (aggregateExceeded || aggregateBytes + bytes.length > limits.maxAggregateBytes) {
      aggregateExceeded = true;
      entries.push({
        row: rejectedRow("CORPUS_LIMIT_EXCEEDED", "aggregate corpus bytes exceed maxAggregateBytes", {
          limitName: "maxAggregateBytes",
          limitValue: limits.maxAggregateBytes,
          observedValue: aggregateBytes + bytes.length,
        }),
        skip: true,
      });
      continue;
    }
    aggregateBytes += bytes.length;

    let text;
    try {
      text = normalizeSourceBytes(bytes);
    } catch (error) {
      entries.push({
        row: rejectedRow(error?.code ?? "INVALID_UTF8", "source bytes are not valid UTF-8"),
        skip: true,
      });
      continue;
    }
    const lineCount = countLines(text);
    if (lineCount > limits.maxLinesPerDocument) {
      entries.push({
        row: rejectedRow("FILE_TOO_LARGE", "document exceeds maxLinesPerDocument", {
          limitName: "maxLinesPerDocument",
          limitValue: limits.maxLinesPerDocument,
          observedValue: lineCount,
        }),
        skip: true,
      });
      continue;
    }

    entries.push({
      row: {
        path: normalizedPath,
        specSlug,
        documentKind,
        sha256: rawSha256,
        byteLength: bytes.length,
        accepted: true,
        diagnosticIds: [],
      },
      skip: false,
      bytes,
      text,
      sdkParsed: file?.sdkParsed ?? null,
      specSlug,
      filename,
      documentKind,
    });
  }

  entries.sort((a, b) => compareCodePoints(a.row.path, b.row.path));
  legacyDocuments.sort((a, b) => compareCodePoints(a.path, b.path));
  const documents = entries.map((entry) => entry.row);
  const usableEntries = entries.filter((entry) => !entry.skip && entry.row.accepted);
  const specSlugs = [...new Set([...documents.map((row) => row.specSlug), ...legacyDocuments.map((row) => row.specSlug)])].sort(compareCodePoints);
  const specLayouts = specSlugs.map((specSlug) => {
    const own = documents.filter((row) => row.specSlug === specSlug);
    const old = legacyDocuments.filter((row) => row.specSlug === specSlug);
    const missingKinds = GHERKIN_DOCUMENT_KINDS.filter((kind) => {
      const expected = `.specs/${specSlug}/${canonicalDocumentFilename(kind, specSlug)}`;
      return !own.some((row) => row.path === expected);
    });
    const hasPair = missingKinds.length === 0;
    const hasEither = missingKinds.length !== GHERKIN_DOCUMENT_KINDS.length;
    const status = old.length ? (hasEither ? "mixed" : "legacy")
      : hasPair ? "canonical" : "incomplete";
    return { specSlug, status, missingKinds, legacyDocuments: old.map((row) => row.path) };
  });

  // ---- Phase 2: parsing ----
  const parsedByPath = new Map();
  const globalAnchorIndex = new Map();
  // Gherkin files remain link targets, without Markdown anchors.
  const acceptedPaths = new Set(usableEntries.map((e) => e.row.path));

  usableEntries.forEach((entry, index) => {
    checkCancelled();
    if ((index & 0x3ff) === 0x3ff) checkCancelled();
    if (YAML_DOCUMENT_KINDS.includes(entry.documentKind)) {
      const parsed = entry.documentKind === "GLOSSARY"
        ? parseGlossaryDocument({ path: entry.row.path, specSlug: entry.specSlug, text: entry.text })
        : parseProcessBriefDocument({ path: entry.row.path, specSlug: entry.specSlug, text: entry.text });
      parsedByPath.set(entry.row.path, { kind: "YAML", parsed });
      return;
    }
    if (GHERKIN_DOCUMENT_KINDS.includes(entry.documentKind)) {
      parsedByPath.set(entry.row.path, { kind: "GHERKIN", parsed: parseGherkinDocument({
        path: entry.row.path,
        specSlug: entry.specSlug,
        text: entry.text,
      }) });
      return;
    }
    if (entry.documentKind === "BPMN_PROCESS") {
      const parsed = entry.sdkParsed ?? {
        diagnostics: [{
          code: "BPMN_MALFORMED",
          message: "BPMN document was not parsed by bpmn-moddle; use buildKernelGraphAsync",
          specSlug: entry.specSlug,
          span: emptySpan(entry.row.path),
        }],
        elements: [], traces: [], diagramComplete: false,
      };
      parsedByPath.set(entry.row.path, { kind: "BPMN", parsed });
      return;
    }
    if (entry.documentKind === "DMN_DECISIONS") {
      const parsed = entry.sdkParsed ?? {
        diagnostics: [{
          code: "DMN_MALFORMED",
          message: "DMN document was not parsed by dmn-moddle; use buildKernelGraphAsync",
          specSlug: entry.specSlug,
          span: emptySpan(entry.row.path),
        }],
        tables: [], traces: [],
      };
      parsedByPath.set(entry.row.path, { kind: "DMN", parsed });
      return;
    }
    const parsed = parseMarkdownDocument({ path: entry.row.path, documentKind: entry.documentKind, text: entry.text });
    parsedByPath.set(entry.row.path, { kind: "MARKDOWN", parsed });
    globalAnchorIndex.set(entry.row.path, parsed.anchorIndex);
  });

  const gherkinSpecs = new Set(usableEntries.filter(({ documentKind }) => GHERKIN_DOCUMENT_KINDS.includes(documentKind)).map(({ specSlug }) => specSlug));
  for (const specSlug of gherkinSpecs) {
    const [storyPath, casePath] = GHERKIN_DOCUMENT_KINDS.map((kind) => `.specs/${specSlug}/${canonicalDocumentFilename(kind, specSlug)}`);
    const stories = parsedByPath.get(storyPath)?.parsed;
    const cases = parsedByPath.get(casePath)?.parsed;
    if (!stories || !cases) {
      diagnostics.push(makeDiagnostic({
        code: "MALFORMED_GHERKIN", message: "the story and use case Gherkin documents must exist together",
        specSlug, span: emptySpan(stories ? casePath : storyPath),
      }));
    }
    for (const { document, span, ...finding } of gherkinPairFindings(stories, cases)) {
      diagnostics.push(makeDiagnostic({ ...finding, specSlug, span: { ...span, path: document === stories ? storyPath : casePath } }));
    }
  }

  const corpus = { paths: acceptedPaths, anchorIndex: globalAnchorIndex };
  for (const [docPath, holder] of parsedByPath) {
    if (holder.kind === "MARKDOWN") resolveLinkOutcomes(holder.parsed.links, docPath, corpus);
  }

  // ---- Phase 3: definition occurrences and duplicate election ----
  const definitionOccurrences = [];
  const headingCount = { total: 0 };
  const linkRecords = [];
  const groups = new Map(); // canonicalId -> {count, candidates[]}
  const nodeCandidates = new Map(); // canonicalId -> elected candidate record

  for (const entry of usableEntries) {
    const docPath = entry.row.path;
    const holder = parsedByPath.get(docPath);
    if (holder.kind === "MARKDOWN") {
      headingCount.total += holder.parsed.headings.length;
      linkRecords.push(...holder.parsed.links);
    }
    assembleDefinitionOccurrences(entry, holder, definitionOccurrences, groups, diagnostics, hashIdentity);
  }

  // Election.
  const processedGroups = new Set();
  for (const definition of definitionOccurrences) {
    if (definition.outcome !== "PENDING") continue;
    const group = groups.get(definition.canonicalId);
    if (group.count >= 2) {
      definition.outcome = "AMBIGUOUS";
      if (processedGroups.has(definition.canonicalId)) continue;
      processedGroups.add(definition.canonicalId);
      const ordered = group.candidates.slice().sort(compareCandidateSpans);
      const primary = ordered[0];
      const diagnostic = makeDiagnostic({
        code: "DUPLICATE_DEFINITION",
        message: `canonical ID ${definition.canonicalId} has ${group.count} definition candidates; none was elected`,
        span: primary.span,
        relatedSpans: ordered.slice(1, 17).map((candidate) => candidate.span),
        specSlug: definition.specSlug,
        localId: definition.localId,
        canonicalId: definition.canonicalId,
      });
      diagnostics.push(diagnostic);
      for (const candidate of group.candidates) {
        candidate.definition.diagnosticIds.push(diagnostic.diagnosticId);
      }
    } else {
      definition.outcome = "UNIQUE";
      nodeCandidates.set(definition.canonicalId, definition);
    }
  }

  // ---- Phase 4: nodes ----
  const nodes = [];
  const nodeById = new Map();
  for (const definition of nodeCandidates.values()) {
    const node = makeNode(definition);
    nodes.push(node);
    nodeById.set(node.canonicalId, node);
  }

  // Generated DOCUMENT nodes.
  let generatedDocumentNodes = 0;
  for (const entry of usableEntries) {
    const localId = documentLocalId(entry.filename);
    const canonicalId = makeCanonicalId(entry.specSlug, localId);
    const node = {
      canonicalId,
      specSlug: entry.specSlug,
      localId,
      kind: "DOCUMENT",
      title: entry.filename,
      body: "",
      span: { ...wholeFileSpan(entry.text), path: entry.row.path },
      documentKind: entry.documentKind,
      attributes: {
        filename: entry.filename,
        byteLength: entry.row.byteLength,
        sourceSha256: entry.row.sha256,
      },
      contentHash: "",
    };
    node.contentHash = hashIdentity(nodeWithoutHash(node));
    nodes.push(node);
    nodeById.set(canonicalId, node);
    generatedDocumentNodes += 1;
  }

  // Generated FILE nodes from FILE_CHANGE candidates (lossless across duplicates).
  let generatedFileNodes = 0;
  const fileNodesBySpec = new Map();
  for (const definition of definitionOccurrences) {
    if (definition.nodeKind !== "FILE_CHANGE") continue;
    for (const pathText of definition.attributes.paths) {
      if (!fileNodesBySpec.has(definition.specSlug)) fileNodesBySpec.set(definition.specSlug, new Map());
      const perSpec = fileNodesBySpec.get(definition.specSlug);
      if (perSpec.has(pathText)) continue;
      const localId = fileLocalId(pathText);
      const canonicalId = makeCanonicalId(definition.specSlug, localId);
      const node = {
        canonicalId,
        specSlug: definition.specSlug,
        localId,
        kind: "FILE",
        title: pathText,
        body: "",
        span: definition.span,
        documentKind: definition.documentKind,
        attributes: { path: pathText, plannedAction: definition.attributes.action },
        contentHash: "",
      };
      node.contentHash = hashIdentity(nodeWithoutHash(node));
      perSpec.set(pathText, node);
      nodes.push(node);
      nodeById.set(canonicalId, node);
      generatedFileNodes += 1;
    }
  }

  // Generated ROADMAP aggregate nodes: one per ROADMAP.md canonical document
  // in a roadmap-* spec. The ROADMAP local ID is a fixed string (not
  // heading-derived), so the node is auto-declared by document existence
  // rather than parsed as a definition occurrence.
  let generatedRoadmapNodes = 0;
  for (const entry of usableEntries) {
    if (entry.documentKind !== "ROADMAP") continue;
    if (!entry.specSlug.startsWith("roadmap-")) continue;
    const localId = "ROADMAP";
    const canonicalId = makeCanonicalId(entry.specSlug, localId);
    if (nodeById.has(canonicalId)) continue; // safety: never duplicate
    const title = entry.specSlug;
    const node = {
      canonicalId,
      specSlug: entry.specSlug,
      localId,
      kind: "ROADMAP",
      title,
      body: entry.text,
      span: { ...wholeFileSpan(entry.text), path: entry.row.path },
      documentKind: "ROADMAP",
      attributes: {
        filename: entry.filename,
        sourceSha256: entry.row.sha256,
      },
      contentHash: "",
    };
    node.contentHash = hashIdentity(nodeWithoutHash(node));
    nodes.push(node);
    nodeById.set(canonicalId, node);
    generatedRoadmapNodes += 1;
  }

  // ---- Phase 4b: retired identifiers in structured reference fields ----
  // A retired identifier cannot form a reference edge, so a field such as
  // `Requirements: NFR-5` would otherwise disappear as prose. Surface it with
  // the canonical ids that may have replaced it.
  for (const entry of usableEntries) {
    const holder = parsedByPath.get(entry.row.path);
    if (holder.kind !== "MARKDOWN") continue;
    const stale = holder.parsed.staleReferences ?? [];
    if (stale.length === 0) continue;
    const docPath = entry.row.path;
    const documentCanonicalId = makeCanonicalId(entry.specSlug, documentLocalId(entry.filename));
    for (const item of stale) {
      const sourceCanonicalId = sourceForOffset(holder, definitionOccurrences, nodeById, docPath, documentCanonicalId, item.span.startOffset);
      const source = nodeById.get(sourceCanonicalId) ?? null;
      const owner = source?.localId ?? entry.filename;
      const criterion = /^AC-([1-9][0-9]*)$/u.exec(item.token);
      const kind = item.token.startsWith("NFR-")
        ? "NON_FUNCTIONAL_REQUIREMENT"
        : criterion ? "ACCEPTANCE_CRITERION" : null;
      const candidates = kind === null ? [] : nodes
        .filter((node) => node.specSlug === entry.specSlug && node.kind === kind &&
          (criterion === null || node.localId.startsWith(`AC-${criterion[1]}.`)))
        .map((node) => node.localId)
        .sort((left, right) => left.localeCompare(right))
        .slice(0, 6);
      const grammar = item.token.startsWith("NFR-")
        ? "NFR ids carry a category (NFR-<CATEGORY>-<N>)"
        : "acceptance criteria are AC-<FR>.<index>";
      const hint = candidates.length > 0 ? `; existing ids: ${candidates.join(", ")}` : "";
      diagnostics.push(makeDiagnostic({
        code: "STALE_LOCAL_ID",
        message: `${owner} field "${item.field}" names retired identifier "${item.token}"; ${grammar}${hint}`,
        span: { ...item.span, path: docPath },
        specSlug: entry.specSlug,
        localId: source?.localId ?? null,
        canonicalId: source?.canonicalId ?? null,
      }));
    }
  }

  // ---- Phase 5: reference collection ----
  const references = [];
  collectReferences(parsedByPath, usableEntries, definitionOccurrences, nodeById, references, hashIdentity);

  // Auto-generated DECLARES reference occurrences from ROADMAP.md document
  // nodes to their ROADMAP aggregate nodes. These are pre-resolved (the
  // aggregate is auto-declared by document existence, not by a parsed
  // reference field) and skipped by Phase 6 resolution.
  for (const entry of usableEntries) {
    if (entry.documentKind !== "ROADMAP") continue;
    if (!entry.specSlug.startsWith("roadmap-")) continue;
    const documentCanonicalId = makeCanonicalId(entry.specSlug, documentLocalId(entry.filename));
    const roadmapCanonicalId = makeCanonicalId(entry.specSlug, "ROADMAP");
    if (!nodeById.has(documentCanonicalId) || !nodeById.has(roadmapCanonicalId)) continue;
    const span = { ...wholeFileSpan(entry.text), path: entry.row.path };
    references.push({
      occurrenceId: hashIdentity({ path: entry.row.path, kind: "roadmap-declares", spec: entry.specSlug }),
      specSlug: entry.specSlug,
      sourceCanonicalId: documentCanonicalId,
      rawTarget: roadmapCanonicalId,
      requestedEdgeType: "DECLARES",
      span,
      outcome: "RESOLVED",
      resolvedEdgeId: hashIdentity({ path: entry.row.path, kind: "roadmap-declares", spec: entry.specSlug }),
      unresolvedReason: null,
      candidateCanonicalIds: [],
      diagnosticIds: [],
      _rank: -1,
    });
  }

  // ---- Phase 6: edge resolution ----
  const specSlugsOfLocalId = new Map();
  for (const [canonicalId, group] of groups) {
    const split = splitCanonicalId(canonicalId);
    if (!split) continue;
    const list = specSlugsOfLocalId.get(split.localId) ?? [];
    list.push(split.specSlug);
    specSlugsOfLocalId.set(split.localId, list);
  }
  const resolutionCtx = {
    groups,
    nodeById,
    specSlugsOfLocalId,
    endpointAllowed,
  };
  const resolvedEdges = [];
  const unresolvedReferences = [];
  for (const reference of references) {
    if (reference.outcome !== "PENDING") continue;
    const result = resolveReference(reference, resolutionCtx);
    if (result.outcome === "RESOLVED") {
      reference.outcome = "RESOLVED";
      reference.resolvedEdgeId = result.edge.edgeId;
      resolvedEdges.push(result.edge);
    } else {
      reference.outcome = "UNRESOLVED";
      reference.unresolvedReason = result.reason;
      reference.candidateCanonicalIds = result.candidates;
      const diagnostic = makeDiagnostic({
        code: result.diagnosticCode,
        message: `${result.message} (target "${boundPath(reference.rawTarget)}")`,
        span: reference.span,
        specSlug: reference.specSlug ?? splitCanonicalId(reference.sourceCanonicalId)?.specSlug ?? null,
        canonicalId: reference.candidateCanonicalIds[0] ?? null,
        referenceOccurrenceId: reference.occurrenceId,
        // A Gherkin trace tag is the author's explicit coverage claim: a bare
        // id that lives only in another spec must block the write. Prose and
        // task references keep the corpus-wide WARNING so an upgrade does not
        // invalidate unrelated historical documents.
        severity: reference.strictSpecScope && result.reason === "UNQUALIFIED_CROSS_SPEC" ? "ERROR" : undefined,
        expected: expectedForReason(result.reason),
      });
      diagnostics.push(diagnostic);
      reference.diagnosticIds.push(diagnostic.diagnosticId);
      unresolvedReferences.push(reference);
    }
  }

  // Auto-generated DECLARES edges from ROADMAP.md document nodes to their
  // ROADMAP aggregate nodes (the aggregate is auto-declared by document
  // existence, not by a parsed reference field). The matching reference
  // occurrences were pre-resolved in Phase 5 and skipped by Phase 6.
  for (const entry of usableEntries) {
    if (entry.documentKind !== "ROADMAP") continue;
    if (!entry.specSlug.startsWith("roadmap-")) continue;
    const documentCanonicalId = makeCanonicalId(entry.specSlug, documentLocalId(entry.filename));
    const roadmapCanonicalId = makeCanonicalId(entry.specSlug, "ROADMAP");
    if (!nodeById.has(documentCanonicalId) || !nodeById.has(roadmapCanonicalId)) continue;
    const edgeId = hashIdentity({ path: entry.row.path, kind: "roadmap-declares", spec: entry.specSlug });
    resolvedEdges.push({
      edgeId,
      from: documentCanonicalId,
      to: roadmapCanonicalId,
      type: "DECLARES",
      span: { ...wholeFileSpan(entry.text), path: entry.row.path },
    });
  }

  // ---- Phase 7: AC parent validation ----
  for (const node of nodes) {
    if (node.kind !== "ACCEPTANCE_CRITERION") continue;
    const parentCanonicalId = makeCanonicalId(node.specSlug, node.attributes.parentLocalId);
    if (!nodeById.has(parentCanonicalId)) {
      const diagnostic = makeDiagnostic({
        code: "INVALID_AC_PARENT",
        message: `acceptance criterion ${node.canonicalId} cites missing parent ${parentCanonicalId}`,
        span: node.span,
        specSlug: node.specSlug,
        localId: node.localId,
        canonicalId: node.canonicalId,
        expected: "existing FR-N or NFR-CATEGORY-N parent in the same spec",
        actual: node.attributes.parentLocalId,
      });
      diagnostics.push(diagnostic);
    }
  }

  // Markdown link diagnostics.
  const linkOutcomeCounts = { INTERNAL_HEADING: 0, INTERNAL_DOCUMENT: 0, EXTERNAL: 0, UNRESOLVED: 0 };
  for (const link of linkRecords) {
    linkOutcomeCounts[link.outcome] += 1;
    if (link.unresolvedReason !== null && link.diagnosticCode !== null) {
      diagnostics.push(
        makeDiagnostic({
          code: link.diagnosticCode,
          message: `markdown link destination "${boundPath(link.rawDestination)}" did not resolve (${link.unresolvedReason})`,
          span: link.useSpan,
          specSlug: splitSpecSlugOfPath(link.path),
          referenceOccurrenceId: null,
          expected: "existing target document or canonical anchor",
        }),
      );
    }
  }

  // ---- Phase 8: counts, fingerprint, ordering ----
  const counts = computeCounts({
    documents,
    definitionOccurrences,
    nodes,
    references,
    resolvedEdges,
    unresolvedReferences,
    headings: headingCount.total,
    links: linkRecords,
    linkOutcomeCounts,
    generatedDocumentNodes,
    generatedFileNodes,
    generatedRoadmapNodes,
    diagnostics,
  });

  const fingerprintInput = [
    KERNEL_SCHEMA_VERSION,
    canonicalLimitsJson(limits),
    ...documents.map((row) => `${row.path}:${row.sha256}`),
    ...legacyDocuments.map((row) => `${row.path}:${row.sha256}`),
  ].join("|");
  const fingerprint = sha256Hex(fingerprintInput);

  for (const layout of specLayouts) {
    const pair = documents.filter((row) => row.specSlug === layout.specSlug && GHERKIN_DOCUMENT_KINDS.includes(row.documentKind));
    layout.indexComplete = layout.status === "canonical" && pair.length === GHERKIN_DOCUMENT_KINDS.length && pair.every((row) => row.accepted)
      && !diagnostics.some((diagnostic) => diagnostic.specSlug === layout.specSlug && diagnostic.code === "MALFORMED_GHERKIN" && diagnostic.severity === "ERROR");
  }

  const sortedDiagnostics = sortDiagnostics(diagnostics);
  let finalDiagnostics = sortedDiagnostics;
  if (sortedDiagnostics.length > limits.maxDiagnostics) {
    const overflow = makeDiagnostic({
      code: "DIAGNOSTIC_LIMIT_REACHED",
      message: "diagnostic output truncated at maxDiagnostics",
      limitName: "maxDiagnostics",
      limitValue: limits.maxDiagnostics,
      observedValue: sortedDiagnostics.length,
    });
    finalDiagnostics = [...sortedDiagnostics.slice(0, limits.maxDiagnostics - 1), overflow];
  }

  const snapshot = {
    schemaVersion: KERNEL_SCHEMA_VERSION,
    anchorAlgorithmVersion: ANCHOR_ALGORITHM_VERSION,
    fingerprint,
    valid: !finalDiagnostics.some((diagnostic) => diagnostic.severity === "ERROR"),
    limits,
    counts,
    documents: documents.map((row) => row),
    specLayouts,
    definitionCandidates: definitionOccurrences
      .slice()
      .sort((a, b) =>
        compareNullable(a.canonicalId, b.canonicalId) || compareCandidateSpans(a, b) || (a.occurrenceId < b.occurrenceId ? -1 : 1),
      )
      .map(stripPrivate),
    nodes: nodes.slice().sort((a, b) => (a.canonicalId < b.canonicalId ? -1 : 1)).map((node) => Object.freeze({ ...node })),
    referenceOccurrences: references
      .slice()
      .sort(compareReferenceStable)
      .map(stripPrivate),
    markdownHeadingOccurrences: collectSortedHeadings(parsedByPath).map(stripPrivate),
    markdownLinkOccurrences: linkRecords
      .slice()
      .sort(
        (a, b) =>
          compareCodePoints(a.useSpan.path ?? a.path, b.useSpan.path ?? b.path) ||
          a.useSpan.startOffset - b.useSpan.startOffset ||
          a.linkOccurrenceId.localeCompare(b.linkOccurrenceId),
      )
      .map(stripPrivate),
    edges: resolvedEdges
      .slice()
      .sort(
        (a, b) =>
          compareCodePoints(a.from, b.from) ||
          compareCodePoints(a.to, b.to) ||
          (a.type < b.type ? -1 : 1) ||
          compareCodePoints(a.span.path, b.span.path) ||
          a.span.startOffset - b.span.startOffset ||
          a.edgeId.localeCompare(b.edgeId),
      ),
    diagnostics: Object.freeze(finalDiagnostics),
  };

  // ---- Phase 9: invariants ----
  const invariantViolations = checkInvariants({
    documents: {
      discovered: counts.discoveredDocuments,
      accepted: counts.acceptedDocuments,
      rejected: counts.rejectedDocuments,
    },
    definitionOccurrences: {
      total: counts.definitionOccurrences,
    },
    uniqueAuthoredNodes: counts.uniqueDefinitionNodes,
    ambiguousCount: counts.ambiguousDefinitionOccurrences,
    rejectedCount: counts.rejectedDefinitionOccurrences,
    referenceOccurrences: { total: counts.referenceOccurrences },
    resolvedEdges,
    unresolvedReferences,
    headings: { total: headingCount.total, array: snapshot.markdownHeadingOccurrences },
    links: snapshot.markdownLinkOccurrences,
    nodeById,
    groups,
    endpointAllowed,
  });
  if (invariantViolations.length > 0) {
    const violationDiagnostics = invariantViolations.slice(0, 32).map((message) =>
      makeDiagnostic({ code: "INVARIANT_VIOLATION", message }),
    );
    snapshot.diagnostics = Object.freeze(sortDiagnostics([...snapshot.diagnostics, ...violationDiagnostics]));
    snapshot.valid = false;
  }

  return { graph: snapshot, diagnostics: snapshot.diagnostics };
}

/**
 * Async entry point used by production paths: bpmn-moddle and dmn-moddle are
 * promise-based, while the graph core is synchronous. This wrapper parses only
 * canonical BPMN/DMN files through the SDKs and attaches the projections; the
 * synchronous builder then consumes them and refuses unprepared XML files.
 */
export async function buildKernelGraphAsync(args = {}) {
  const files = Array.isArray(args.files) ? args.files : [];
  const prepared = await Promise.all(files.map(async (file) => {
    if (!file || file.sdkParsed || !(file.bytes instanceof Uint8Array) || typeof file.path !== "string") return file;
    const normalized = normalizePublicPath(file.path);
    if (!normalized) return file;
    const parts = normalized.split("/");
    if (parts.length !== 3 || parts[0] !== ".specs" || !isValidSpecSlug(parts[1])) return file;
    const kind = canonicalDocumentKind(parts[2], parts[1]);
    if (kind !== "BPMN_PROCESS" && kind !== "DMN_DECISIONS") return file;
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
    } catch {
      return file;
    }
    const sdkParsed = kind === "BPMN_PROCESS"
      ? await parseBpmnDocument({ path: normalized, specSlug: parts[1], text })
      : await parseDmnDocument({ path: normalized, specSlug: parts[1], text });
    return { ...file, sdkParsed };
  }));
  return buildKernelGraph({ ...args, files: prepared });
}

// --- helpers ---------------------------------------------------------------

function boundPath(value) {
  return value.length > 200 ? `${value.slice(0, 200)}...` : value;
}

function emptySpan(path) {
  return { path, startLine: 1, startColumn: 1, endLine: 1, endColumn: 1, startOffset: 0, endOffset: 0 };
}

function byteLengthOfPath(path) {
  let total = 0;
  for (let i = 0; i < path.length; i += 1) {
    const code = path.codePointAt(i);
    if (code > 0xffff) i += 1;
    total += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return total;
}

function countLines(text) {
  let count = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") count += 1;
  }
  return count;
}

function compareNullable(a, b) {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
}

function compareCandidateSpans(a, b) {
  const pathA = a.span?.path ?? "";
  const pathB = b.span?.path ?? "";
  if (pathA !== pathB) return compareCodePoints(pathA, pathB);
  return (a.span.startOffset ?? 0) - (b.span.startOffset ?? 0);
}

function compareReferenceStable(a, b) {
  const pathA = a.span.path ?? "";
  const pathB = b.span.path ?? "";
  if (pathA !== pathB) return compareCodePoints(pathA, pathB);
  if (a.span.startOffset !== b.span.startOffset) return a.span.startOffset - b.span.startOffset;
  return a.occurrenceId.localeCompare(b.occurrenceId);
}

function wholeFileSpan(text) {
  // Byte-accurate document span; columns approximate the final scalar count.
  let line = 1;
  let lastLineScalars = 0;
  let currentLineScalars = 0;
  for (const ch of text) {
    if (ch === "\n") {
      line += 1;
      currentLineScalars = 0;
    } else {
      currentLineScalars += 1;
      lastLineScalars = currentLineScalars;
    }
  }
  return {
    startLine: 1,
    startColumn: 1,
    endLine: line,
    endColumn: lastLineScalars + 1,
    startOffset: 0,
    endOffset: byteLength(text),
  };
}

function nodeWithoutHash(node) {
  const copy = {};
  for (const key of Object.keys(node)) {
    if (key !== "contentHash") copy[key] = node[key];
  }
  return copy;
}

function makeNode(definition) {
  const node = {
    canonicalId: definition.canonicalId,
    specSlug: definition.specSlug,
    localId: definition.localId,
    kind: definition.nodeKind,
    title: definition.title,
    body: definition.body,
    span: definition.span,
    documentKind: definition.documentKind,
    attributes: definition.attributes,
    contentHash: "",
  };
  node.contentHash = hashIdentity(nodeWithoutHash(node));
  return node;
}

export function expectedForReason(reason) {
  switch (reason) {
    case "MALFORMED_TARGET":
      return "<local-id> or <spec-slug>:<local-id>";
    case "UNQUALIFIED_CROSS_SPEC":
      return "<spec-slug>:<local-id> for cross-spec targets";
    case "MISSING_TARGET":
      return "an existing definition";
    case "AMBIGUOUS_TARGET":
      return "exactly one definition";
    case "FORBIDDEN_ENDPOINT":
      return "endpoint kinds allowed by the matrix";
    case "REJECTED_SOURCE":
      return "an elected source node";
    default:
      return null;
  }
}

function splitSpecSlugOfPath(path) {
  const parts = path.split("/");
  return parts.length === 3 && parts[0] === ".specs" ? parts[1] : null;
}


// --- occurrence assembly ----------------------------------------------------

function assembleDefinitionOccurrences(entry, holder, definitionOccurrences, groups, diagnostics) {
  const docPath = entry.row.path;
  const specSlug = entry.specSlug;
  const withPath = (span) => ({ ...span, path: docPath });

  if (holder.kind === "YAML") {
    for (const diagnostic of holder.parsed.diagnostics) {
      diagnostics.push(makeDiagnostic({ ...diagnostic, span: withPath(diagnostic.span) }));
    }
    return;
  }

  if (holder.kind === "MARKDOWN") {
    for (const rejected of holder.parsed.rejectedDefinitions) {
      const diagnostic = makeDiagnostic({
        code: rejected.code,
        message: rejected.message,
        span: withPath(rejected.span),
        specSlug,
        expected: rejected.expected ?? null,
        actual: rejected.actual ?? null,
      });
      diagnostics.push(diagnostic);
      definitionOccurrences.push({
        occurrenceId: hashIdentity({
          path: docPath,
          startOffset: rejected.span.startOffset,
          ordinal: rejected.ordinal,
          kind: "definition",
          rawIdOrTarget: "",
        }),
        specSlug,
        localId: null,
        canonicalId: null,
        nodeKind: null,
        title: "",
        body: "",
        span: withPath(rejected.span),
        attributes: {},
        outcome: "REJECTED",
        diagnosticIds: [diagnostic.diagnosticId],
      });
    }
    for (const definition of holder.parsed.definitions) {
      const localId = definition.localId;
      const canonicalId = `${specSlug}:${localId}`;
      pushCandidate(
        definitionOccurrences,
        groups,
        {
          path: docPath,
          startOffset: definition.span.startOffset,
          ordinal: definition.ordinal,
        },
        {
          occurrenceId: "",
          specSlug,
          localId,
          canonicalId,
          nodeKind: ROLE_TO_NODE_KIND[definition.role] ?? null,
          title: definition.title,
          body: definition.bodyText,
          span: withPath(definition.span),
          attributes: definition.attributes,
          outcome: "PENDING",
          diagnosticIds: [],
          documentKind: entry.documentKind,
        },
        canonicalId,
      );
    }
    return;
  }

  if (holder.kind === "BPMN") {
    for (const diagnostic of holder.parsed.diagnostics) {
      diagnostics.push(makeDiagnostic({ ...diagnostic, span: withPath(diagnostic.span) }));
    }
    const traceCounts = new Map();
    for (const trace of holder.parsed.traces) {
      traceCounts.set(trace.elementId, (traceCounts.get(trace.elementId) ?? 0) + 1);
    }
    for (const element of holder.parsed.elements) {
      const canonicalId = `${specSlug}:${element.id}`;
      pushCandidate(
        definitionOccurrences,
        groups,
        { path: docPath, startOffset: element.span.startOffset, ordinal: definitionOccurrences.length },
        {
          occurrenceId: "",
          specSlug,
          localId: element.id,
          canonicalId,
          nodeKind: "BPMN_ELEMENT",
          title: element.name ?? element.id,
          body: "",
          span: withPath(element.span),
          attributes: {
            elementType: element.elementType,
            name: element.name,
            flowSource: element.flowSource,
            flowTarget: element.flowTarget,
            defaultFlow: element.defaultFlow ?? null,
            condition: element.condition ?? null,
            traceCount: traceCounts.get(element.id) ?? 0,
          },
          outcome: "PENDING",
          diagnosticIds: [],
          documentKind: entry.documentKind,
        },
        canonicalId,
      );
    }
    return;
  }

  if (holder.kind === "DMN") {
    for (const diagnostic of holder.parsed.diagnostics) {
      diagnostics.push(makeDiagnostic({ ...diagnostic, span: withPath(diagnostic.span) }));
    }
    for (const table of holder.parsed.tables) {
      const canonicalId = `${specSlug}:${table.localId}`;
      pushCandidate(
        definitionOccurrences,
        groups,
        { path: docPath, startOffset: table.span.startOffset, ordinal: definitionOccurrences.length },
        {
          occurrenceId: "",
          specSlug,
          localId: table.localId,
          canonicalId,
          nodeKind: "DECISION_TABLE",
          title: table.name ?? table.localId,
          body: "",
          span: withPath(table.span),
          attributes: {
            name: table.name,
            hitPolicy: table.hitPolicy,
            explicitHitPolicy: table.explicitHitPolicy,
            rules: table.ruleCount,
            ruleInputs: (table.rules ?? []).map((rule) => rule.when),
            inputs: table.inputs,
            outputs: table.outputs,
            decisionId: table.decisionId,
          },
          outcome: "PENDING",
          diagnosticIds: [],
          documentKind: entry.documentKind,
        },
        canonicalId,
      );
    }
    return;
  }

  // Gherkin Rule and Scenario definitions share the duplicate election.
  for (const scenarioDiagnostic of holder.parsed.diagnostics) {
    diagnostics.push(
      makeDiagnostic({
        ...scenarioDiagnostic,
        span: { ...scenarioDiagnostic.span, path: docPath },
      }),
    );
  }
  for (const rule of holder.parsed.rules) {
    const canonicalId = `${specSlug}:${rule.localId}`;
    pushCandidate(definitionOccurrences, groups, { path: docPath, startOffset: rule.span.startOffset, canonicalId }, {
      specSlug, localId: rule.localId, canonicalId, nodeKind: rule.kind, title: rule.name,
      body: rule.body, span: withPath(rule.span), attributes: rule.attributes,
      outcome: "PENDING", diagnosticIds: [], documentKind: entry.documentKind,
    }, canonicalId);
    if (rule.kind === "USE_CASE") {
      for (const [branchId, values] of Object.entries(rule.attributes.outcomes ?? {})) {
        const branchLocalId = `${rule.localId}#${branchId}`;
        const branchCanonicalId = `${specSlug}:${branchLocalId}`;
        pushCandidate(definitionOccurrences, groups, { path: docPath, startOffset: rule.span.startOffset, canonicalId: branchCanonicalId }, {
          specSlug, localId: branchLocalId, canonicalId: branchCanonicalId, nodeKind: "BRANCH",
          title: branchId, body: "", span: withPath(rule.span),
          attributes: {
            caseId: rule.localId,
            branchId,
            // Branch declaration order: id | decision step | condition | observed outcome | exit.
            decision: values[0] ?? null,
            condition: values[1] ?? null,
            outcome: values[2] ?? null,
            exit: values[3] ?? null,
          },
          outcome: "PENDING", diagnosticIds: [], documentKind: entry.documentKind,
        }, branchCanonicalId);
      }
    }
  }
  for (const scenario of holder.parsed.scenarios) {
    const localId = scenario.localId;
    const canonicalId = `${specSlug}:${localId}`;
    pushCandidate(
      definitionOccurrences,
      groups,
      {
        path: docPath,
        startOffset: scenario.nameSpan.startOffset,
        ordinal: definitionOccurrences.length,
      },
      {
        occurrenceId: "",
        specSlug,
        localId,
        canonicalId,
        nodeKind: "SCENARIO",
        title: scenario.name === "" ? localId : scenario.name,
        body: "",
        span: withPath(scenario.nameSpan),
        attributes: {
          featureName: scenario.featureName,
          scenarioKeyword: scenario.keyword,
          tags: scenario.tags.map((entryTag) => `@${entryTag.tag}`),
          steps: scenario.steps.map((step) => ({ keyword: step.keyword, text: step.text })),
          examples: scenario.examples.map((block) => ({
            headers: block.headers,
            rows: block.rows,
          })),
          storyId: scenario.storyId,
          caseId: scenario.caseId,
          contract: scenario.contract,
          ready: scenario.ready,
          pickles: scenario.pickles.map(({ rowId, sha256 }) => ({ rowId, sha256 })),
        },
        outcome: "PENDING",
        diagnosticIds: [],
        documentKind: entry.documentKind,
      },
      canonicalId,
    );
  }
}

function pushCandidate(definitionOccurrences, groups, identity, record, canonicalId) {
  record.occurrenceId = hashIdentity(identity);
  definitionOccurrences.push(record);
  const group = groups.get(canonicalId) ?? { count: 0, candidates: [] };
  group.count += 1;
  group.candidates.push({ definition: record, span: record.span });
  groups.set(canonicalId, group);
}

const ID_TOKEN_RE =
  /((?:[a-z0-9]+(?:-[a-z0-9]+)*):)?(?:US|UC|RF|RISK|FR|DEC|TASK|FC)-[1-9][0-9]*|((?:[a-z0-9]+(?:-[a-z0-9]+)*):)?AC-(?:[1-9][0-9]*|NFR-[A-Z][A-Z0-9-]*-[1-9][0-9]*)\.[1-9][0-9]*|((?:[a-z0-9]+(?:-[a-z0-9]+)*):)?NFR-[A-Z][A-Z0-9-]*-[1-9][0-9]*/gu;

export function findReferenceTargetInText(text) {
  for (const match of text.matchAll(ID_TOKEN_RE)) {
    const candidate = match[0];
    if (candidate.includes(":")) {
      if (splitCanonicalId(candidate) !== null) return candidate;
    } else if (localIdKind(candidate) !== null) {
      return candidate;
    }
  }
  return null;
}

function collectReferences(parsedByPath, usableEntries, definitionOccurrences, nodeById, references) {
  for (const entry of usableEntries) {
    const docPath = entry.row.path;
    const holder = parsedByPath.get(docPath);
    const documentCanonicalId = makeCanonicalId(entry.specSlug, documentLocalId(entry.filename));
    const pending = [];

    if (holder.kind === "MARKDOWN") {
      // DECLARES edges to every elected authored definition of this document.
      const uniqueDefs = holder.parsed.definitions
        .map((def) => ({ def, record: findDefinitionRecord(definitionOccurrences, docPath, def.span.startOffset) }))
        .filter((item) => item.record !== null && item.record.outcome !== "REJECTED");
      const electedDefs = new Map();
      for (const item of uniqueDefs) {
        if (!electedDefs.has(item.def.localId)) electedDefs.set(item.def.localId, item);
      }
      for (const item of electedDefs.values()) {
        if (!nodeById.has(item.record.canonicalId)) continue;
        pending.push({
          rank: 0,
          startOffset: item.record.span.startOffset,
          sourceCanonicalId: documentCanonicalId,
          rawTarget: item.record.canonicalId,
          requestedEdgeType: "DECLARES",
          span: item.record.span,
          specSlug: entry.specSlug,
        });
      }
      for (const ref of holder.parsed.fieldReferences) {
        pending.push({ rank: 1, startOffset: ref.span.startOffset, sourceCanonicalId: sourceForOffset(holder, definitionOccurrences, nodeById, docPath, documentCanonicalId, ref.span.startOffset), rawTarget: ref.rawTarget, requestedEdgeType: ref.edgeType, span: ref.span, specSlug: entry.specSlug });
      }
      for (const ref of holder.parsed.tableReferences) {
        pending.push({ rank: 2, startOffset: ref.span.startOffset, sourceCanonicalId: sourceForOffset(holder, definitionOccurrences, nodeById, docPath, documentCanonicalId, ref.span.startOffset), rawTarget: ref.rawTarget, requestedEdgeType: ref.edgeType, span: ref.span, specSlug: entry.specSlug });
      }
      for (const link of holder.parsed.links) {
        const target =
          findReferenceTargetInText(link.labelText) ??
          (typeof link.targetAnchor === "string" ? findReferenceTargetInText(link.targetAnchor) : null);
        if (target === null) continue;
        pending.push({
          rank: 3,
          startOffset: link.useSpan.startOffset,
          sourceCanonicalId: sourceForOffset(holder, definitionOccurrences, nodeById, docPath, documentCanonicalId, link.useSpan.startOffset),
          rawTarget: target,
          requestedEdgeType: "REFS",
          span: link.useSpan,
          specSlug: entry.specSlug,
        });
      }
    } else if (holder.kind === "GHERKIN") {
      const reference = (record, rawTarget, requestedEdgeType, span) => pending.push({
        rank: 4, startOffset: span.startOffset, sourceCanonicalId: record, rawTarget,
        requestedEdgeType, span, specSlug: entry.specSlug,
      });
      for (const rule of holder.parsed.rules) {
        const id = `${entry.specSlug}:${rule.localId}`;
        if (!nodeById.has(id)) continue;
        reference(documentCanonicalId, id, "DECLARES", rule.span);
        if (rule.kind === "USE_CASE") reference(id, rule.attributes.storyId, "REFS", rule.span);
        for (const target of rule.attributes.covers) reference(id, target, "COVERS", rule.span);
        for (const target of rule.attributes.directRefs) reference(id, target, "REFS", rule.span);
        for (const target of Object.values(rule.attributes.refs)) reference(id, target.split("#")[0], "REFS", rule.span);
      }
      for (const scenario of holder.parsed.scenarios) {
        const scenarioRecord = findDefinitionRecord(definitionOccurrences, docPath, scenario.nameSpan.startOffset);
        if (scenarioRecord === null) continue;
        const sourceCanonicalId = scenarioRecord.canonicalId ?? documentCanonicalId;
        for (const ref of [...scenario.traceRefs, ...scenario.refs]) {
          pending.push({
            rank: 4,
            startOffset: ref.span.startOffset,
            sourceCanonicalId,
            rawTarget: ref.rawTarget,
            requestedEdgeType: ref.requestedEdgeType,
            strictSpecScope: ref.requestedEdgeType === "TESTED_BY",
            span: ref.span,
            specSlug: entry.specSlug,
          });
        }
      }
    } else if (holder.kind === "BPMN") {
      for (const element of holder.parsed.elements) {
        const canonicalId = `${entry.specSlug}:${element.id}`;
        if (!nodeById.has(canonicalId)) continue;
        pending.push({
          rank: 0,
          startOffset: element.span.startOffset,
          sourceCanonicalId: documentCanonicalId,
          rawTarget: canonicalId,
          requestedEdgeType: "DECLARES",
          span: element.span,
          specSlug: entry.specSlug,
        });
      }
      for (const trace of holder.parsed.traces) {
        const sourceCanonicalId = `${entry.specSlug}:${trace.elementId}`;
        if (!nodeById.has(sourceCanonicalId)) continue;
        let rawTarget = trace.ref;
        let dmnRow = null;
        const rowMatch = /^([a-z0-9]+(?:-[a-z0-9]+)*):(DMN-[1-9][0-9]*)#R([1-9][0-9]*)$/u.exec(rawTarget);
        if (rowMatch) {
          const tableCanonicalId = `${rowMatch[1]}:${rowMatch[2]}`;
          const tableNode = nodeById.get(tableCanonicalId);
          const rowNumber = Number(rowMatch[3]);
          if (tableNode && rowNumber >= 1 && rowNumber <= (tableNode.attributes.rules ?? 0)) {
            rawTarget = tableCanonicalId;
            dmnRow = rowNumber;
          }
        }
        pending.push({
          rank: 4,
          startOffset: trace.span.startOffset,
          sourceCanonicalId,
          rawTarget,
          dmnRow,
          requestedEdgeType: "BPMN_TRACE",
          span: trace.span,
          specSlug: entry.specSlug,
        });
      }
    } else if (holder.kind === "DMN") {
      for (const table of holder.parsed.tables) {
        const canonicalId = `${entry.specSlug}:${table.localId}`;
        if (!nodeById.has(canonicalId)) continue;
        pending.push({
          rank: 0,
          startOffset: table.span.startOffset,
          sourceCanonicalId: documentCanonicalId,
          rawTarget: canonicalId,
          requestedEdgeType: "DECLARES",
          span: table.span,
          specSlug: entry.specSlug,
        });
      }
      for (const trace of holder.parsed.traces ?? []) {
        const sourceCanonicalId = `${entry.specSlug}:${trace.tableLocalId}`;
        if (!nodeById.has(sourceCanonicalId)) continue;
        let rawTarget = trace.ref;
        let dmnRow = trace.rowNumber ?? null;
        const rowMatch = /^([a-z0-9]+(?:-[a-z0-9]+)*):(DMN-[1-9][0-9]*)#R([1-9][0-9]*)$/u.exec(rawTarget);
        if (rowMatch) {
          const tableCanonicalId = `${rowMatch[1]}:${rowMatch[2]}`;
          const tableNode = nodeById.get(tableCanonicalId);
          const rowNumber = Number(rowMatch[3]);
          if (tableNode && rowNumber >= 1 && rowNumber <= (tableNode.attributes.rules ?? 0)) {
            rawTarget = tableCanonicalId;
            dmnRow = rowNumber;
          }
        }
        pending.push({
          rank: 4,
          startOffset: trace.span.startOffset,
          sourceCanonicalId,
          rawTarget,
          dmnRow,
          requestedEdgeType: "BPMN_TRACE",
          span: trace.span,
          specSlug: entry.specSlug,
        });
      }
    }

    pending.sort((a, b) => a.startOffset - b.startOffset || a.rank - b.rank);
    pending.forEach((ref, ordinal) => {
      references.push({
        occurrenceId: hashIdentity({
          path: docPath,
          startOffset: ref.startOffset,
          ordinal,
          kind: "reference",
          rawIdOrTarget: ref.rawTarget,
        }),
        specSlug: ref.specSlug,
        sourceCanonicalId: ref.sourceCanonicalId,
        rawTarget: boundPath(ref.rawTarget),
        requestedEdgeType: ref.requestedEdgeType,
        strictSpecScope: ref.strictSpecScope === true,
        span: { ...ref.span, path: docPath },
        outcome: "PENDING",
        resolvedEdgeId: null,
        unresolvedReason: null,
        candidateCanonicalIds: [],
        diagnosticIds: [],
        dmnRow: ref.dmnRow ?? null,
        _rank: ref.rank,
      });
    });
  }
}

// Innermost enclosing elected definition at an offset; falls back to the DOC node.
function sourceForOffset(holder, definitionOccurrences, nodeById, docPath, documentCanonicalId, offset) {
  let best = null;
  for (const definition of holder.parsed.definitions) {
    const record = findDefinitionRecord(definitionOccurrences, docPath, definition.span.startOffset);
    if (record === null || record.outcome === "REJECTED") continue;
    if (definition.span.startOffset <= offset && (best === null || definition.span.startOffset >= best.span.startOffset)) {
      best = record;
    }
  }
  if (best !== null && nodeById.has(best.canonicalId)) return best.canonicalId;
  return documentCanonicalId;
}

function findDefinitionRecord(definitionOccurrences, docPath, startOffset) {
  return (
    definitionOccurrences.find(
      (record) =>
        record.span.path === docPath &&
        record.span.startOffset === startOffset &&
        record.localId !== null,
    ) ?? null
  );
}

function collectSortedHeadings(parsedByPath) {
  const headings = [];
  for (const holder of parsedByPath.values()) {
    if (holder.kind === "MARKDOWN") headings.push(...holder.parsed.headings);
  }
  headings.sort(
    (a, b) =>
      compareCodePoints(a.path, b.path) ||
      a.span.startOffset - b.span.startOffset ||
      a.headingOccurrenceId.localeCompare(b.headingOccurrenceId),
  );
  return headings;
}

function computeCounts(input) {
  const {
    documents,
    definitionOccurrences,
    nodes,
    references,
    resolvedEdges,
    unresolvedReferences,
    headings,
    links,
    linkOutcomeCounts,
    generatedDocumentNodes,
    generatedFileNodes,
    generatedRoadmapNodes,
    diagnostics,
  } = input;
  let uniqueDefinitionNodes = 0;
  for (const node of nodes) {
    if (node.kind !== "DOCUMENT" && node.kind !== "FILE" && node.kind !== "ROADMAP") uniqueDefinitionNodes += 1;
  }
  const ambiguous = definitionOccurrences.filter((record) => record.outcome === "AMBIGUOUS").length;
  const rejected = definitionOccurrences.filter((record) => record.outcome === "REJECTED").length;
  const rewriteKeys = new Set();
  for (const link of links) rewriteKeys.add(link.rewriteKey);
  const severityCounts = { ERROR: 0, WARNING: 0, INFO: 0 };
  for (const diagnostic of diagnostics) severityCounts[diagnostic.severity] += 1;
  return {
    discoveredDocuments: documents.length,
    acceptedDocuments: documents.filter((row) => row.accepted).length,
    rejectedDocuments: documents.filter((row) => !row.accepted).length,
    definitionOccurrences: definitionOccurrences.length,
    uniqueDefinitionNodes,
    ambiguousDefinitionOccurrences: ambiguous,
    rejectedDefinitionOccurrences: rejected,
    referenceOccurrences: references.length,
    resolvedEdgeOccurrences: resolvedEdges.length,
    unresolvedReferenceOccurrences: unresolvedReferences.length,
    markdownHeadingOccurrences: headings,
    markdownLinkOccurrences: links.length,
    markdownInternalHeadingLinks: linkOutcomeCounts.INTERNAL_HEADING,
    markdownInternalDocumentLinks: linkOutcomeCounts.INTERNAL_DOCUMENT,
    markdownExternalLinks: linkOutcomeCounts.EXTERNAL,
    markdownUnresolvedLinks: linkOutcomeCounts.UNRESOLVED,
    markdownRewriteSites: rewriteKeys.size,
    generatedDocumentNodes,
    generatedFileNodes,
    generatedRoadmapNodes,
    diagnosticsError: severityCounts.ERROR,
    diagnosticsWarning: severityCounts.WARNING,
    diagnosticsInfo: severityCounts.INFO,
  };
}
