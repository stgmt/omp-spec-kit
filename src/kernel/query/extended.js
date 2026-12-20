import {
  DIAGNOSTIC_SEVERITIES,
  EDGE_TYPES,
  NODE_KINDS,
  TASK_REVIEW_VALUES,
  TASK_STATUSES,
} from "../types.js";
import { isValidSpecSlug } from "../identity.js";
import { specReadiness } from "../readiness.js";
import { allSpecSlugs, completenessFor, unindexedEntity } from "./layout.js";

export const EXTENDED_OPERATIONS = Object.freeze([
  "findByTags",
  "listTasks",
  "listPhaseTasks",
  "getSpecReadiness",
  "findOrphans",
  "validateAnchor",
  "listSpecs",
  "validateRequirementMetadata",
  "policyQueryRequirements",
  "getArchivalProof",
  "getSpecStatus",
]);

const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 200;
const NON_TERMINAL_TASK_STATUSES = new Set(["planned", "todo", "ready", "in-progress", "blocked"]);
const REQUIREMENT_KINDS = new Set(["FUNCTIONAL_REQUIREMENT", "NON_FUNCTIONAL_REQUIREMENT"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function operationError(code, message, extra = {}) {
  return {
    ok: false,
    error: {
      code,
      message,
      retryable: false,
      ...extra,
    },
  };
}

function operationSuccess(data, page = null) {
  return { ok: true, data, page };
}

function specSlugs(graph) {
  return allSpecSlugs(graph);
}

function compareStrings(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function nodeSource(node) {
  return {
    path: node.span?.path ?? null,
    startLine: node.span?.startLine ?? null,
    startColumn: node.span?.startColumn ?? null,
    endLine: node.span?.endLine ?? null,
    endColumn: node.span?.endColumn ?? null,
  };
}

function nodeSummary(node, includeBody = false) {
  const result = {
    canonicalId: node.canonicalId,
    specSlug: node.specSlug,
    localId: node.localId,
    kind: node.kind,
    title: node.title,
    source: nodeSource(node),
    contentHash: node.contentHash,
  };
  if (includeBody) {
    result.body = node.body;
    result.attributes = node.attributes ?? {};
  }
  return result;
}

function taskPhase(task) {
  if (typeof task.attributes?.phase === "string" && task.attributes.phase.trim()) return task.attributes.phase.trim();
  const match = typeof task.body === "string" ? task.body.match(/\*\*Phase:\*\*\s*([^\n]+)/u) : null;
  return match?.[1]?.trim() ?? null;
}

function taskLinks(graph, canonicalId) {
  const links = new Set();
  for (const edge of graph.edges ?? []) {
    if (edge.from !== canonicalId) continue;
    if (edge.type !== "REFS" && edge.type !== "DEPENDS_ON") continue;
    const target = graph.nodes.find((node) => node.canonicalId === edge.to);
    // Canonical ids keep the spec qualifier: a bare local id would silently
    // point at this spec's own task when the link is cross-spec.
    if (target?.kind === "TASK") links.add(target.canonicalId);
  }
  return [...links].sort();
}

function taskReview(task) {
  const raw = task.attributes?.review;
  if (typeof raw !== "string") return "none";
  const normalized = raw.trim().toLowerCase();
  return TASK_REVIEW_VALUES.includes(normalized) ? normalized : "none";
}

function taskStatus(task) {
  let raw = typeof task.attributes?.status === "string" ? task.attributes.status : undefined;
  if (!raw || raw.trim().toLowerCase() === "unknown") raw = typeof task.body === "string" ? task.body.match(/\*\*Status:\*\*\s*([^\n]+)/u)?.[1] : undefined;
  if (typeof raw !== "string") return "unknown";
  const normalized = raw.trim().toLowerCase();
  if (normalized === "completed") return "done";
  return TASK_STATUSES.includes(normalized) ? normalized : "unknown";
}

function taskRequirements(graph, taskId) {
  const refs = [];
  for (const edge of graph.edges) {
    if (edge.from !== taskId || !["REFS", "COVERS", "IMPLEMENTS"].includes(edge.type)) continue;
    const target = graph.nodes.find((node) => node.canonicalId === edge.to);
    if (target && REQUIREMENT_KINDS.has(target.kind)) refs.push(target.canonicalId);
  }
  return [...new Set(refs)].sort(compareStrings);
}

const TASK_COMMENT_RE = /^\s*[-*]\s+\*\*Comment\s*\(([^,]+),\s*([^)]+)\):\*\*\s*(.*)$/u;

// Comments are authored as bullet lines inside the task block, so the task
// body is the single source. The listing exposes them structured instead of
// leaving callers to re-parse the authored markup.
function taskComments(body) {
  if (typeof body !== "string") return [];
  const comments = [];
  for (const line of body.split(/\r?\n/u)) {
    const match = TASK_COMMENT_RE.exec(line);
    if (!match) continue;
    comments.push({ actor: match[1].trim(), text: match[3].trim(), at: match[2].trim() });
  }
  return comments;
}

function taskEntry(graph, task, includeComments) {
  const entry = {
    canonicalId: task.canonicalId,
    specSlug: task.specSlug,
    localId: task.localId,
    title: task.title,
    status: taskStatus(task),
    phase: taskPhase(task),
    owner:
      typeof task.attributes?.owner === "string" && task.attributes.owner.trim() !== ""
        ? task.attributes.owner.trim()
        : null,
    source: nodeSource(task),
    requirements: taskRequirements(graph, task.canonicalId),
    links: taskLinks(graph, task.canonicalId),
    review: taskReview(task),
  };
  if (includeComments) {
    entry.body = task.body;
    entry.comments = taskComments(task.body);
  }
  return entry;
}

function decodeCursor(cursor) {
  if (cursor === null || cursor === undefined || cursor === "") return null;
  if (typeof cursor !== "string" || cursor.length > 512) return operationError("INVALID_CURSOR", "cursor must be a bounded opaque cursor");
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!isPlainObject(parsed) || !Number.isSafeInteger(parsed.index) || parsed.index < 0) {
      return operationError("INVALID_CURSOR", "cursor payload is invalid");
    }
    return parsed;
  } catch {
    return operationError("INVALID_CURSOR", "cursor payload is invalid");
  }
}

function encodeCursor(payload) {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function paginate(graph, operation, items, args) {
  const limit = args.limit === undefined ? DEFAULT_PAGE_LIMIT : args.limit;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
    return operationError("LIMIT_EXCEEDED", `limit must be an integer from 1 through ${MAX_PAGE_LIMIT}`, {
      parameter: "limit",
      limitName: "maxPageItems",
      limitValue: MAX_PAGE_LIMIT,
      observedValue: limit,
    });
  }
  const decoded = decodeCursor(args.cursor);
  if (decoded?.ok === false) return decoded;
  if (decoded && (decoded.operation !== operation || decoded.fingerprint !== graph.fingerprint)) {
    return operationError("STALE_CURSOR", "cursor does not belong to this graph and operation");
  }
  const start = decoded?.index ?? 0;
  const slice = items.slice(start, start + limit);
  const nextCursor = start + slice.length < items.length
    ? encodeCursor({ operation, fingerprint: graph.fingerprint, index: start + slice.length })
    : null;
  return {
    ok: true,
    items: slice,
    page: {
      limit,
      returned: slice.length,
      totalMatched: items.length,
      cursor: args.cursor ?? null,
      nextCursor,
      truncated: nextCursor !== null,
    },
  };
}

function resolveNode(graph, rawId, spec) {
  if (typeof rawId !== "string" || rawId.trim() === "") return { error: operationError("INVALID_PARAMETER", "node identifier is required") };
  const input = rawId.trim();
  if (input.includes(":")) {
    const node = graph.nodes.find((candidate) => candidate.canonicalId === input);
    return node ? { node } : { error: operationError("NOT_FOUND", `node not found: ${input}`, { canonicalId: input }) };
  }
  const candidates = graph.nodes.filter((candidate) => candidate.localId === input && (!spec || candidate.specSlug === spec));
  if (candidates.length === 1) return { node: candidates[0] };
  if (candidates.length > 1) {
    return {
      error: operationError("AMBIGUOUS_ID", `node identifier is ambiguous: ${input}`, {
        candidates: candidates.map((candidate) => candidate.canonicalId).sort(compareStrings),
      }),
    };
  }
  return { error: operationError("NOT_FOUND", `node not found: ${input}`, { canonicalId: input }) };
}

function metadataFromNode(node) {
  if (isPlainObject(node.attributes?.metadata)) return node.attributes.metadata;
  const body = typeof node.body === "string" ? node.body : "";
  const block = body.match(/```yaml metadata\s*\n([\s\S]*?)\n```/u)?.[1] ?? "";
  if (!block) return null;
  const metadata = {};
  for (const line of block.split(/\r?\n/u)) {
    const match = line.match(/^([A-Za-z][A-Za-z0-9_]*)\s*:\s*(.+?)\s*$/u);
    if (!match) continue;
    const value = match[2].replace(/^['"]|['"]$/gu, "");
    metadata[match[1]] = value;
  }
  return Object.keys(metadata).length > 0 ? metadata : null;
}

export function validateMetadata(metadata) {
  const issues = [];
  if (!isPlainObject(metadata)) return { valid: false, issues: [{ field: "metadata", message: "metadata must be an object" }] };
  if (metadata.schemaVersion !== undefined && metadata.schemaVersion !== 1 && metadata.schemaVersion !== "1") {
    issues.push({ field: "schemaVersion", message: "schemaVersion must be 1" });
  }
  if (metadata.verificationMethod !== undefined && !["test", "analysis", "review", "inspection", "demonstration"].includes(metadata.verificationMethod)) {
    issues.push({ field: "verificationMethod", message: "verificationMethod is not supported" });
  }
  if (metadata.safetyClass !== undefined && !["critical", "major", "minor"].includes(metadata.safetyClass)) {
    issues.push({ field: "safetyClass", message: "safetyClass is not supported" });
  }
  if (metadata.contract !== undefined && !isPlainObject(metadata.contract)) {
    issues.push({ field: "contract", message: "contract must be an object" });
  }
  return { valid: issues.length === 0, issues };
}

function scenarioTags(node) {
  return Array.isArray(node.attributes?.tags) ? node.attributes.tags.filter((tag) => typeof tag === "string") : [];
}

function runFindByTags(graph, args) {
  if (!Array.isArray(args.tags) || args.tags.length === 0 || args.tags.some((tag) => typeof tag !== "string" || tag.trim() === "")) {
    return operationError("INVALID_PARAMETER", "tags must be a non-empty string array", { parameter: "tags" });
  }
  const required = new Set(args.tags.map((tag) => (tag.startsWith("@") ? tag : `@${tag}`)));
  const scenarios = graph.nodes
    .filter((node) => node.kind === "SCENARIO")
    .filter((node) => {
      const tags = new Set(scenarioTags(node));
      return [...required].every((tag) => tags.has(tag));
    })
    .sort((left, right) => compareStrings(left.canonicalId, right.canonicalId))
    .map((node) => ({ ...nodeSummary(node), tags: scenarioTags(node) }));
  return operationSuccess({ kind: "scenarios", scenarios, count: scenarios.length });
}

function runListTasks(graph, args, phaseOnly = false) {
  if (typeof args.spec !== "string" || !isValidSpecSlug(args.spec)) {
    return operationError("INVALID_PARAMETER", "spec must be a valid specification slug", { parameter: "spec" });
  }
  const requestedStatuses = args.statuses === undefined
    ? NON_TERMINAL_TASK_STATUSES
    : new Set(Array.isArray(args.statuses) ? args.statuses : []);
  if (args.statuses !== undefined && (!Array.isArray(args.statuses) || [...requestedStatuses].some((status) => !TASK_STATUSES.includes(status)))) {
    return operationError("INVALID_PARAMETER", "statuses must contain only known task statuses", { parameter: "statuses" });
  }
  if (phaseOnly && typeof args.phase !== "string" || phaseOnly && args.phase.trim() === "") {
    return operationError("INVALID_PARAMETER", "phase is required", { parameter: "phase" });
  }
  const tasks = graph.nodes
    .filter((node) => node.kind === "TASK" && node.specSlug === args.spec)
    .filter((task) => requestedStatuses.has(taskStatus(task)))
    .filter((task) => !phaseOnly || taskPhase(task) === args.phase)
    .filter((task) => !phaseOnly || taskPhase(task) !== null)
    .filter((task) => args.phase === undefined || taskPhase(task) === args.phase)
    .filter((task) => args.requirement === undefined || taskRequirements(graph, task.canonicalId).includes(args.requirement) || taskRequirements(graph, task.canonicalId).some((id) => id.endsWith(`:${args.requirement}`)))
    .sort((left, right) => compareStrings(left.canonicalId, right.canonicalId))
    .map((task) => taskEntry(graph, task, args.includeComments === true));
  if (phaseOnly && !graph.nodes.some((node) => node.kind === "TASK" && node.specSlug === args.spec && taskPhase(node) === args.phase)) {
    const phases = [...new Set(graph.nodes.filter((node) => node.kind === "TASK" && node.specSlug === args.spec).map(taskPhase).filter(Boolean))].sort(compareStrings);
    return operationError("PHASE_NOT_FOUND", `phase not found: ${args.phase}`, { spec: args.spec, phase: args.phase, candidates: phases });
  }
  const page = paginate(graph, phaseOnly ? "listPhaseTasks" : "listTasks", tasks, args);
  if (!page.ok) return page;
  return operationSuccess({ kind: "tasks", spec: args.spec, tasks: page.items, count: page.items.length }, page.page);
}

function runFindOrphans(graph) {
  const findings = [];
  for (const node of graph.nodes) {
    if (node.kind === "FUNCTIONAL_REQUIREMENT" || node.kind === "NON_FUNCTIONAL_REQUIREMENT") {
      const covered = graph.edges.some((edge) => edge.type === "COVERS" && edge.to === node.canonicalId);
      if (!covered) findings.push({ code: "UNCOVERED_FR", canonicalId: node.canonicalId, source: nodeSource(node), message: "requirement has no incoming coverage edge" });
    }
    if (node.kind === "TASK") {
      const implemented = graph.edges.some((edge) => edge.from === node.canonicalId && ["IMPLEMENTS", "REFS"].includes(edge.type));
      if (!implemented) findings.push({ code: "ORPHAN_TASK", canonicalId: node.canonicalId, source: nodeSource(node), message: "task has no requirement edge" });
    }
    if (node.kind === "SCENARIO") {
      const tested = graph.edges.some((edge) => edge.type === "TESTED_BY" && edge.to === node.canonicalId);
      if (!tested) findings.push({ code: "SCENARIO_TAG_ORPHAN", canonicalId: node.canonicalId, source: nodeSource(node), message: "scenario has no tested-by edge" });
    }
  }
  findings.sort((left, right) => compareStrings(left.canonicalId, right.canonicalId) || compareStrings(left.code, right.code));
  return operationSuccess({ kind: "orphans", findings, count: findings.length });
}

function runSpecReadiness(graph, args) {
  if (typeof args.spec !== "string" || !isValidSpecSlug(args.spec)) {
    return operationError("INVALID_PARAMETER", "spec must be a valid specification slug", { parameter: "spec" });
  }
  if (!specSlugs(graph).includes(args.spec)) {
    return operationError("NOT_FOUND", `specification not found: ${args.spec}`, { specSlug: args.spec });
  }
  return operationSuccess({ kind: "readiness", ...specReadiness(graph, args.spec) });
}

function runValidateAnchor(graph, args) {
  if (typeof args.anchor !== "string" || args.anchor.trim() === "") return operationError("INVALID_PARAMETER", "anchor is required", { parameter: "anchor" });
  const anchor = args.anchor.trim();
  const hash = anchor.indexOf("#");
  if (hash > 0) {
    const path = anchor.slice(0, hash);
    const fragment = anchor.slice(hash + 1);
    const match = graph.markdownHeadingOccurrences.find((heading) => heading.path === path && heading.canonicalAnchor === fragment);
    if (!match && (graph.specLayouts ?? []).some((layout) => layout.legacyDocuments.includes(path))) {
      return operationSuccess({ anchor, registered: null, kind: "marksman-heading-slug", presence: "unknown", sourceDocuments: [path] });
    }
    return operationSuccess({ anchor, registered: match !== undefined, kind: "marksman-heading-slug", location: match ? { path: match.path, headingOccurrenceId: match.headingOccurrenceId, source: nodeSource({ span: match.span }) } : null });
  }
  const resolved = resolveNode(graph, anchor, args.spec);
  if (resolved.node) return operationSuccess({ anchor, registered: true, kind: "spec-graph-id", location: nodeSummary(resolved.node) });
  const canonical = anchor.includes(":") ? anchor : args.spec ? `${args.spec}:${anchor}` : null;
  const unknown = canonical ? unindexedEntity(graph, canonical) : null;
  if (unknown) return operationSuccess({ anchor, registered: null, kind: "spec-graph-id", presence: "unknown", sourceDocuments: unknown.sourceDocuments });
  return resolved.error ?? operationSuccess({ anchor, registered: false, kind: "spec-graph-id" });
}

function runListSpecs(graph) {
  const specs = specSlugs(graph);
  return operationSuccess({ kind: "specs", specs, count: specs.length, layouts: graph.specLayouts ?? [] });
}

function runValidateRequirementMetadata(args) {
  const result = validateMetadata(args.metadata);
  return operationSuccess({ kind: "requirement-metadata", valid: result.valid, issues: result.issues, metadata: result.valid ? args.metadata : null });
}

function deliveryForRequirement(graph, node) {
  const scenarioIds = graph.edges.filter((edge) => edge.type === "TESTED_BY" && edge.from === node.canonicalId).map((edge) => edge.to).sort(compareStrings);
  const hasImplementation = graph.edges.some((edge) => edge.type === "IMPLEMENTS" && edge.to === node.canonicalId);
  const overall = hasImplementation && scenarioIds.length > 0 ? "DELIVERED" : "INCOMPLETE";
  return { overall, scenarioIds, hasImplementation };
}

function runPolicyQueryRequirements(graph, args) {
  const results = graph.nodes
    .filter((node) => REQUIREMENT_KINDS.has(node.kind))
    .filter((node) => args.spec === undefined || args.spec === null || node.specSlug === args.spec)
    .map((node) => ({ node, metadata: metadataFromNode(node), delivery: deliveryForRequirement(graph, node) }))
    .filter(({ metadata }) => args.verificationMethod === undefined || metadata?.verificationMethod === args.verificationMethod)
    .filter(({ metadata }) => args.safetyClass === undefined || metadata?.safetyClass === args.safetyClass)
    .filter(({ metadata }) => args.verificationMethodMissing !== true || metadata?.verificationMethod === undefined)
    .filter(({ delivery }) => args.delivery === undefined || delivery.overall === args.delivery)
    .map(({ node, metadata, delivery }) => ({ ...nodeSummary(node), metadata, delivery }));
  return operationSuccess({ kind: "requirement-policy", results, count: results.length });
}

function runArchivalProof(graph, args) {
  if (typeof args.spec !== "string" || !isValidSpecSlug(args.spec)) return operationError("INVALID_PARAMETER", "spec must be a valid specification slug", { parameter: "spec" });
  if (!specSlugs(graph).includes(args.spec)) return operationError("NOT_FOUND", `specification not found: ${args.spec}`, { specSlug: args.spec });
  const nodes = graph.nodes.filter((node) => node.specSlug === args.spec);
  const ids = new Set(nodes.map((node) => node.canonicalId));
  const references = graph.edges
    .filter((edge) => ids.has(edge.to))
    .map((edge) => graph.nodes.find((node) => node.canonicalId === edge.from))
    .filter((node) => node && node.specSlug !== args.spec)
    .map((node) => nodeSummary(node));
  const uniqueReferences = [...new Map(references.map((node) => [node.canonicalId, node])).values()].sort((left, right) => compareStrings(left.canonicalId, right.canonicalId));
  // Any unread old source can hold an incoming reference. An invalid graph is
  // likewise insufficient evidence that no references exist.
  const complete = completenessFor(graph).complete && graph.valid === true;
  const verdict = !complete ? "INCOMPLETE" : uniqueReferences.length > 0 ? "KEEP_FALSE_POSITIVE" : "ARCHIVE";
  return operationSuccess({ kind: "archival-proof", spec: args.spec, complete, verdict, incompleteReason: complete ? null : graph.valid === true ? "SPEC_LAYOUT_INCOMPLETE" : "GRAPH_INVALID", liveInboundReferences: uniqueReferences, count: uniqueReferences.length });
}

/**
 * Parse a sequence-flow condition as a conjunction of boolean literals over
 * the given DMN input names (`name`, `not name`, `name = true|false`,
 * `name != true|false`). Returns a Map name->boolean, or null when the
 * condition is not exactly that form.
 */
function parseBoolCondition(condition, inputs) {
  if (typeof condition !== "string" || condition.trim() === "") return null;
  const known = new Set(inputs);
  const assignment = new Map();
  for (const rawPart of condition.split(/\s+and\s+/iu)) {
    const part = rawPart.trim().replace(/^\(|\)$/gu, "").trim();
    let name = null;
    let value = null;
    let match = /^not\s+([A-Za-z_][\w.]*)$/u.exec(part);
    if (match) {
      name = match[1];
      value = false;
    } else if ((match = /^([A-Za-z_][\w.]*)\s*(==|!=|=)\s*(true|false)$/iu.exec(part))) {
      name = match[1];
      value = match[3].toLowerCase() === "true";
      if (match[2] === "!=") value = !value;
    } else if ((match = /^([A-Za-z_][\w.]*)$/u.exec(part))) {
      name = match[1];
      value = true;
    } else {
      return null;
    }
    if (!known.has(name)) return null;
    if (assignment.has(name) && assignment.get(name) !== value) return null;
    assignment.set(name, value);
  }
  return assignment.size > 0 ? assignment : null;
}

/**
 * Derive the DMN rule a boolean assignment selects: the first matching rule
 * under FIRST, the unique matching rule under UNIQUE, null otherwise.
 * Rule entries "-" or empty match any assignment for that input.
 */
function deriveDmnRow(table, assignment) {
  const inputs = table.attributes?.inputs ?? [];
  const ruleInputs = table.attributes?.ruleInputs ?? [];
  const matches = [];
  ruleInputs.forEach((when, index) => {
    const ok = inputs.every((input, position) => {
      if (!assignment.has(input)) return true;
      const entry = String(when?.[position] ?? "").trim().toLowerCase();
      if (entry === "" || entry === "-") return true;
      if (entry === "true") return assignment.get(input) === true;
      if (entry === "false") return assignment.get(input) === false;
      return false;
    });
    if (ok) matches.push(index + 1);
  });
  const policy = String(table.attributes?.hitPolicy ?? "UNIQUE").toUpperCase();
  if (policy === "FIRST") return matches[0] ?? null;
  if (policy === "UNIQUE") return matches.length === 1 ? matches[0] : null;
  return null;
}

/**
 * Opt-in BPMN coverage declaration check (FR-7): reads the `Process-Model:`
 * line from README text supplied by the adapter and reports declaration,
 * document, geometry, and DMN-attachment findings from the graph. This
 * check never feeds readiness or graph validation verdicts.
 */
export function bpmnCoverage(graph, spec, readmeText) {
  if (typeof spec !== "string" || !isValidSpecSlug(spec)) return operationError("INVALID_PARAMETER", "spec must be a valid specification slug", { parameter: "spec" });
  if (!specSlugs(graph).includes(spec)) return operationError("NOT_FOUND", `specification not found: ${spec}`, { specSlug: spec });

  const findings = [];
  const push = (code, severity, message, canonicalId = null) => {
    findings.push({ code, severity, message, ...(canonicalId ? { canonicalId } : {}) });
  };

  const flagLines = typeof readmeText === "string"
    ? readmeText.split(/\r?\n/u).filter((line) => /^Process-Model:/u.test(line))
    : [];
  const flagValues = flagLines.map((line) => line.replace(/^Process-Model:\s*/u, "").trim());
  if (flagValues.length === 0) {
    push("BPMN_COVERAGE_FLAG_MISSING", "warning", "no Process-Model line in README.md; the process model is not required for this specification");
  }
  if (flagValues.length > 1) {
    push("BPMN_COVERAGE_FLAG_DUPLICATED", "warning", `${flagValues.length} Process-Model lines in README.md; exactly one is expected`);
  }

  let required = false;
  let exempt = false;
  let exemptionReason = null;
  const first = flagValues[0] ?? "";
  if (first === "required") {
    required = true;
  } else if (/^exempt(?:\s*[:—-]\s*)/u.test(first)) {
    const reason = first.replace(/^exempt(?:\s*[:—-]\s*)/u, "").trim();
    if (reason) {
      exempt = true;
      exemptionReason = reason;
    } else {
      push("BPMN_COVERAGE_EXEMPTION_REASON_MISSING", "error", "Process-Model exemption requires a reason after \"exempt:\" or \"exempt —\"");
    }
  } else if (first !== "") {
    push("BPMN_COVERAGE_FLAG_MALFORMED", "error", `Process-Model value "${first.slice(0, 80)}" is neither "required" nor "exempt: <reason>"`);
  }

  const bpmnDocument = (graph.documents ?? []).find((document) => document.specSlug === spec && document.documentKind === "BPMN_PROCESS") ?? null;
  if (required && !bpmnDocument) {
    push("BPMN_COVERAGE_DOCUMENT_MISSING", "error", `specification declares Process-Model: required but ${spec}-process.bpmn is absent`);
  }

  const severity = required ? "error" : "warning";
  if (bpmnDocument) {
    const incomplete = (graph.diagnostics ?? []).some((diagnostic) =>
      diagnostic.code === "BPMN_DI_INCOMPLETE" && diagnostic.span?.path === bpmnDocument.path);
    if (incomplete) {
      push("BPMN_COVERAGE_DI_INCOMPLETE", severity, "BPMN elements or flows lack diagram entries (BPMN_DI_INCOMPLETE)");
    }

    const nodes = graph.nodes.filter((node) => node.specSlug === spec && node.kind === "BPMN_ELEMENT");
    const flows = nodes.filter((node) => node.attributes?.elementType === "sequenceFlow");
    const gateways = nodes.filter((node) => /Gateway$/u.test(node.attributes?.elementType ?? ""));
    const tableIds = new Set(graph.nodes.filter((node) => node.specSlug === spec && node.kind === "DECISION_TABLE").map((node) => node.canonicalId));
    const boundToTable = (canonicalId) => (graph.edges ?? []).some((edge) =>
      edge.type === "BPMN_TRACE" && edge.from === canonicalId && tableIds.has(edge.to));

    for (const gateway of gateways) {
      const outgoing = flows.filter((flow) => flow.attributes?.flowSource === gateway.localId);
      const conditional = outgoing.filter((flow) => typeof flow.attributes?.condition === "string" && flow.attributes.condition.trim() !== "");
      const exclusive = /exclusiveGateway$/u.test(gateway.attributes?.elementType ?? "");
      if (exclusive && outgoing.length >= 2) {
        const defaultFlow = gateway.attributes?.defaultFlow ?? null;
        const uncovered = outgoing.filter((flow) => !conditional.includes(flow) && flow.localId !== defaultFlow);
        if (uncovered.length > 0) {
          push("BPMN_GATEWAY_CONDITIONS_MISSING", severity, `gateway ${gateway.localId} has flows without conditions: ${uncovered.map((flow) => flow.localId).join(", ")}`, gateway.canonicalId);
        }
      }
      if (outgoing.length < 2 || conditional.length === 0) continue;
      const gatewayBound = boundToTable(gateway.canonicalId);
      const unbound = conditional.filter((flow) => !boundToTable(flow.canonicalId));
      if (!gatewayBound && unbound.length === conditional.length) {
        push("DMN_GATEWAY_UNATTACHED", severity, `gateway ${gateway.localId} has conditional flows but no DMN table attached (omp:trace to DMN-<n>)`, gateway.canonicalId);
      } else if (!gatewayBound || unbound.length > 0) {
        const missing = [
          ...(gatewayBound ? [] : [`gateway ${gateway.localId}`]),
          ...unbound.map((flow) => `flow ${flow.localId}`),
        ].join(", ");
        push("DMN_FLOW_UNBOUND", severity, `partial DMN attachment for gateway ${gateway.localId}: missing row trace on ${missing}`, gateway.canonicalId);
      }
    }

    // Row identity: a flow traced to DMN-<n>#R<row> must derive exactly that
    // row from its condition over the table inputs. Tables without inputs
    // carry no derivable assignment and are skipped.
    const nodeByCanonicalId = new Map((graph.nodes ?? []).map((node) => [node.canonicalId, node]));
    for (const flow of flows) {
      const rowEdges = (graph.edges ?? []).filter((edge) =>
        edge.type === "BPMN_TRACE" && edge.from === flow.canonicalId && typeof edge.dmnRow === "number");
      for (const edge of rowEdges) {
        const table = nodeByCanonicalId.get(edge.to);
        if (!table || table.kind !== "DECISION_TABLE") continue;
        const inputs = table.attributes?.inputs ?? [];
        if (inputs.length === 0) continue;
        const assignment = parseBoolCondition(flow.attributes?.condition, inputs);
        const derived = assignment === null ? null : deriveDmnRow(table, assignment);
        if (derived === null) {
          push("DMN_FLOW_CONDITION_UNVERIFIABLE", severity, `flow ${flow.localId} traces ${table.localId}#R${edge.dmnRow} but its condition is not a verifiable boolean assignment over the table inputs`, flow.canonicalId);
        } else if (derived !== edge.dmnRow) {
          push("DMN_FLOW_ROW_MISMATCH", severity, `flow ${flow.localId} traces ${table.localId}#R${edge.dmnRow} but its condition derives R${derived}`, flow.canonicalId);
        }
      }
    }
  }

  const errorCount = findings.filter((finding) => finding.severity === "error").length;
  return operationSuccess({
    kind: "bpmn-coverage",
    spec,
    status: required ? "required" : exempt ? "exempt" : "not-required",
    exemptionReason,
    document: bpmnDocument?.path ?? null,
    findings,
    errorCount,
    warningCount: findings.length - errorCount,
  });
}

function statusForSpec(graph, spec) {
  const nodes = graph.nodes.filter((node) => node.specSlug === spec);
  const tasks = nodes.filter((node) => node.kind === "TASK");
  const scenarios = nodes.filter((node) => node.kind === "SCENARIO");
  const requirements = nodes.filter((node) => REQUIREMENT_KINDS.has(node.kind));
  const taskStatuses = Object.fromEntries(TASK_STATUSES.map((status) => [status, tasks.filter((task) => taskStatus(task) === status).length]));
  const scenarioIds = scenarios.map((scenario) => scenario.canonicalId).sort(compareStrings);
  const passedScenarioCount = scenarios.filter((scenario) => scenario.attributes?.lastResult === "PASSED" || scenario.attributes?.lastResult === "passed").length;
  return {
    spec,
    counts: { nodes: nodes.length, requirements: requirements.length, tasks: tasks.length, scenarios: scenarios.length, documents: graph.documents.filter((document) => document.specSlug === spec).length },
    taskStatuses,
    scenarios: { total: scenarios.length, passed: passedScenarioCount, ids: scenarioIds },
    readiness: completenessFor(graph, [spec]).complete && findingsForSpec(graph, spec).length === 0 ? "READY_FOR_REVIEW" : "INCOMPLETE",
  };
}

function findingsForSpec(graph, spec) {
  return graph.diagnostics.filter((diagnostic) => diagnostic.span?.path?.startsWith(`.specs/${spec}/`));
}

function runSpecStatus(graph, args) {
  const view = args.view ?? "status";
  const specs = args.spec === undefined || args.spec === null ? specSlugs(graph) : [args.spec];
  if (specs.some((spec) => !specSlugs(graph).includes(spec))) return operationError("NOT_FOUND", "specification not found", { specSlug: specs.find((spec) => !specSlugs(graph).includes(spec)) });
  const rows = specs.map((spec) => statusForSpec(graph, spec));
  if (view === "counts") return operationSuccess({ kind: "counts", specs: rows.map((row) => row.counts ? { spec: row.spec, ...row.counts } : row) });
  if (view === "coverage") {
    return operationSuccess({ kind: "coverage", specs: rows.map((row) => ({ spec: row.spec, requirements: graph.nodes.filter((node) => node.specSlug === row.spec && REQUIREMENT_KINDS.has(node.kind)).map((node) => ({ ...nodeSummary(node), testedBy: graph.edges.filter((edge) => edge.type === "TESTED_BY" && edge.from === node.canonicalId).map((edge) => edge.to).sort(compareStrings) })) })) });
  }
  if (view === "summary") return operationSuccess({ kind: "summary", specs: rows.map((row) => ({ spec: row.spec, counts: row.counts, readiness: row.readiness })) });
  return operationSuccess({ kind: "status", spec: args.spec ?? null, specs: rows });
}

export function executeExtendedQuery(graph, operation, args = {}) {
  if (!EXTENDED_OPERATIONS.includes(operation)) return operationError("UNKNOWN_OPERATION", `unknown extended operation: ${operation}`);
  let result;
  switch (operation) {
    case "findByTags": result = runFindByTags(graph, args); break;
    case "listTasks": result = runListTasks(graph, args); break;
    case "listPhaseTasks": result = runListTasks(graph, args, true); break;
    case "getSpecReadiness": result = runSpecReadiness(graph, args); break;
    case "findOrphans": result = runFindOrphans(graph); break;
    case "validateAnchor": result = runValidateAnchor(graph, args); break;
    case "listSpecs": result = runListSpecs(graph); break;
    case "validateRequirementMetadata": result = runValidateRequirementMetadata(args); break;
    case "policyQueryRequirements": result = runPolicyQueryRequirements(graph, args); break;
    case "getArchivalProof": result = runArchivalProof(graph, args); break;
    case "getSpecStatus": result = runSpecStatus(graph, args); break;
    default: return operationError("UNKNOWN_OPERATION", `unknown extended operation: ${operation}`);
  }
  const global = ["findByTags", "findOrphans", "getArchivalProof", "policyQueryRequirements"].includes(operation)
    || (operation === "getSpecStatus" && args.view === "coverage");
  const scope = !global && typeof args.spec === "string" ? [args.spec] : [];
  if (result.ok && result.data && typeof result.data === "object") {
    result.data.completeness = operation === "validateRequirementMetadata"
      ? { complete: true, excludedKinds: [], excludedSpecs: [] }
      : completenessFor(graph, scope);
  }
  return result;
}
