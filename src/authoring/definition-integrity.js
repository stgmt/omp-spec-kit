// Compare diagnostics by the offending definition, preserving pre-existing
// violations while rejecting new ones. A rename retains the old identity.
const DEFINITION_INTEGRITY_CODES = new Set([
  "MALFORMED_GHERKIN",
  "UNSUPPORTED_GHERKIN_DIALECT",
  "MISSING_SCENARIO_ID",
  "DUPLICATE_SCENARIO_ID_TAG",
  "INVALID_LOCAL_ID",
  "STALE_LOCAL_ID",
  "MALFORMED_HEADING",
  "FORBIDDEN_EDGE_ENDPOINT",
  "DUPLICATE_DEFINITION",
  "BROKEN_REFERENCE",
  "MALFORMED_REFERENCE",
  "AMBIGUOUS_REFERENCE",
]);

// A broken, untouched neighbor must not prevent work on another specification.
// Errors in the selected spec, reachable foreign dependencies, newly introduced
// errors anywhere, and diagnostics without a trustworthy scope remain blockers.
export function blockingGraphErrors(before, after, spec) {
  // A truncated diagnostic list can hide an error in the selected spec or a
  // dependency. Never infer isolation from an incomplete before/after view.
  const incomplete = [...before.diagnostics, ...after.diagnostics].find((item) =>
    ["DIAGNOSTIC_LIMIT_REACHED", "CORPUS_LIMIT_EXCEEDED"].includes(item.code));
  if (incomplete) return [incomplete];
  const layouts = new Set((after.graph.specLayouts ?? []).map((entry) => entry.specSlug));
  const relevant = new Set([spec]);
  const outgoing = new Map();
  const addEdge = (from, to) => {
    if (!from || !layouts.has(to)) return;
    const targets = outgoing.get(from) ?? new Set();
    targets.add(to);
    outgoing.set(from, targets);
  };
  for (const ref of after.graph.referenceOccurrences ?? []) {
    const from = typeof ref.sourceCanonicalId === "string" ? ref.sourceCanonicalId.split(":", 1)[0]
      : /^\.specs\/([^/]+)\//u.exec(ref.span?.path ?? "")?.[1];
    const to = /^([^:]+):/u.exec(ref.rawTarget ?? "")?.[1];
    addEdge(from, to);
  }
  // Markdown labels can look local while their resolved path names a foreign
  // spec. Follow the kernel's target path, including for transitive links.
  for (const link of after.graph.markdownLinkOccurrences ?? []) {
    const from = /^\.specs\/([^/]+)\//u.exec(link.path ?? "")?.[1];
    const to = /^\.specs\/([^/]+)\//u.exec(link.targetPath ?? "")?.[1];
    addEdge(from, to);
  }
  const queue = [spec];
  for (let index = 0; index < queue.length; index += 1) {
    for (const target of outgoing.get(queue[index]) ?? []) {
      if (relevant.has(target)) continue;
      relevant.add(target);
      queue.push(target);
    }
  }

  const key = (item) => JSON.stringify([item.diagnosticId ?? null, item.code ?? null, item.specSlug ?? null,
    item.span ?? null, item.relatedSpans ?? null, item.canonicalId ?? null, item.details ?? null, item.message ?? null]);
  const previous = new Map();
  for (const item of before.diagnostics.filter((entry) => entry.severity === "ERROR")) {
    const id = key(item);
    previous.set(id, (previous.get(id) ?? 0) + 1);
  }
  return after.diagnostics.filter((item) => {
    if (item.severity !== "ERROR") return false;
    const id = key(item), count = previous.get(id) ?? 0;
    if (count > 0) previous.set(id, count - 1);
    const declared = typeof item.specSlug === "string" ? item.specSlug : null;
    const fromPath = /^\.specs\/([^/]+)\//u.exec(item.span?.path ?? "")?.[1] ?? null;
    const scope = declared && fromPath && declared !== fromPath ? null : declared ?? fromPath;
    return !scope || relevant.has(scope) || count === 0;
  });
}

// Permit only references proven to have belonged to the same original
// scenario, and only while their explicitly named destination still has
// legacy documents. These are unresolved warnings, never resolved edges.
export function preservedPendingReferences(graph, preserved = []) {
  const available = new Map();
  for (const item of preserved) {
    const key = `${item.sourceCanonicalId}\u0000${item.target}`;
    const items = available.get(key) ?? [];
    items.push(item);
    available.set(key, items);
  }
  const skippedDiagnosticIds = new Set();
  const pending = [];
  for (const ref of graph.referenceOccurrences ?? []) {
    if (ref.outcome !== "UNRESOLVED" || ref.unresolvedReason !== "MISSING_TARGET" || ref.requestedEdgeType !== "REFS") continue;
    const separator = ref.rawTarget.indexOf(":");
    if (separator < 1) continue;
    const targetSlug = ref.rawTarget.slice(0, separator);
    const layout = (graph.specLayouts ?? []).find((entry) => entry.specSlug === targetSlug);
    if (!layout || !["legacy", "mixed"].includes(layout.status) || !layout.legacyDocuments?.length) continue;
    const originals = available.get(`${ref.sourceCanonicalId}\u0000${ref.rawTarget}`);
    if (!originals?.length) continue;
    const original = originals.shift();
    for (const id of ref.diagnosticIds ?? []) skippedDiagnosticIds.add(id);
    pending.push({
      code: "PENDING_LEGACY_REFERENCE",
      severity: "WARNING",
      sourceCanonicalId: ref.sourceCanonicalId,
      target: ref.rawTarget,
      sourceDocument: original.sourceDocument,
      sourceStartLine: original.sourceStartLine,
      sourceEndLine: original.sourceEndLine,
      path: ref.span?.path ?? null,
      line: ref.span?.startLine ?? null,
      message: `Existing reference ${ref.rawTarget} cannot be verified until its target specification is migrated`,
    });
  }
  return { skippedDiagnosticIds, pending };
}

export function introducedDefinitionFindings(before, after, renamePairs = new Map()) {
  const identity = (diagnostic) => {
    const rawPath = diagnostic.span?.path ?? "";
    const path = renamePairs.get(rawPath) ?? rawPath;
    const content = diagnostic.canonicalId ?? diagnostic.actual ?? diagnostic.message ?? "";
    return `${diagnostic.code}\u0000${path}\u0000${content}`;
  };
  const counts = (diagnostics) => {
    const result = new Map();
    for (const diagnostic of diagnostics) {
      if (!DEFINITION_INTEGRITY_CODES.has(diagnostic.code)) continue;
      const key = identity(diagnostic);
      result.set(key, (result.get(key) ?? 0) + 1);
    }
    return result;
  };
  const beforeCounts = counts(before);
  const afterCounts = counts(after);
  const findings = new Map();
  for (const diagnostic of after) {
    if (!DEFINITION_INTEGRITY_CODES.has(diagnostic.code)) continue;
    const key = identity(diagnostic);
    if (findings.has(key) || (afterCounts.get(key) ?? 0) <= (beforeCounts.get(key) ?? 0)) continue;
    findings.set(key, {
      code: diagnostic.code,
      ...(diagnostic.span?.path ? { path: diagnostic.span.path } : {}),
      ...(diagnostic.span?.startLine ? { line: diagnostic.span.startLine } : {}),
      message: diagnostic.message ?? diagnostic.code,
    });
  }
  return [...findings.values()].sort((a, b) => (a.path ?? "").localeCompare(b.path ?? "") || a.code.localeCompare(b.code));
}
