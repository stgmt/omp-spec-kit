import { buildKernelGraph } from "../kernel/index.js";
import { criterionParent, extractReferenceTarget, isValidSpecSlug, localIdKind, splitCanonicalId } from "../kernel/identity.js";
import { endpointAllowed } from "../kernel/graph/resolve-edges.js";
import { parseFields } from "../kernel/parsers/attributes.js";
import { scanBlocks } from "../kernel/parsers/md-blocks.js";
import { extractPipeTables, tokenizeTargets } from "../kernel/parsers/markdown.js";
import { REFERENCE_FIELD_EDGE_TYPES } from "../kernel/types.js";
import { coverageRegion, taskCoverageFindings, taskSemanticDependencies } from "./bdd-coverage.js";
import { missingSemanticReviews, semanticReviewTargets } from "./semantic-review.js";
import { canonicalJson, sha256 } from "./transactions.js";
import { taskReferenceLinks } from "./task-reference-links.js";

const DIGEST = /^[a-f0-9]{64}$/u;
const REVISION = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

function fail(code, message, extra = {}) {
  return { ok: false, code, message, ...extra };
}

const REQUIREMENT_KINDS = new Set(["FUNCTIONAL_REQUIREMENT", "NON_FUNCTIONAL_REQUIREMENT", "ACCEPTANCE_CRITERION"]);
const REVIEWED_FIELDS = new Set(["Requirements", "Implements", "Refs", "Related", "Depends On", "Covers"]);

function taskFieldSegments(body) {
  const blocks = scanBlocks(body);
  const segments = [];
  for (let index = 0; index < blocks.fieldLines.length; index += 1) {
    const field = blocks.fieldLines[index];
    if (!REVIEWED_FIELDS.has(field.name)) continue;
    const next = blocks.fieldLines[index + 1]?.line ?? blocks.lines.length + 1;
    const text = blocks.lines.slice(field.line - 1, next - 1).map((line) => line.text).join("\n");
    const parsed = parseFields(text).get(field.name);
    if (!parsed || parsed.value !== field.valueText.trim()) return null;
    const values = [parsed.value, ...parsed.bullets].filter((value) => value.trim());
    if (field.name === "Requirements" && !values.length) segments.push({ field: field.name, value: "" });
    for (const value of values) {
      segments.push({ field: field.name, value });
    }
  }
  for (const table of extractPipeTables(body)) {
    if (blocks.codeLineFlags[table.startLine - 1]) continue;
    for (const [column, header] of table.header.entries()) {
      const field = header.text.trim();
      if (!REVIEWED_FIELDS.has(field)) continue;
      for (const row of table.rows) {
        const value = row[column]?.text?.trim();
        if (value && !/^none$/iu.test(value)) {
          segments.push({ field, value });
        }
      }
    }
  }
  return segments;
}

function cleanTargetToken(value) {
  const wrapped = /^\[([^\]]+)\]\([^)]*\)$/u.exec(value);
  return (wrapped ? wrapped[1] : value).replace(/^[`'"(]+|[`'");]+$/gu, "");
}

function rawTaskRequirements(graph, spec, task, linkAnalysis) {
  const segments = taskFieldSegments(task.body ?? "");
  if (segments === null) return fail("CROSS_SPEC_DEPENDENCY_INVALID", "A task reference field cannot be parsed consistently");
  const occurrences = graph.referenceOccurrences.filter((entry) => entry.sourceCanonicalId === task.canonicalId &&
    ["REFS", "IMPLEMENTS", "DEPENDS_ON", "COVERS"].includes(entry.requestedEdgeType));
  const unresolved = occurrences.find((entry) => entry.outcome !== "RESOLVED" && !linkAnalysis.links.some((link) =>
    entry.span?.path === task.span.path && entry.span.startOffset < link.span.endOffset && link.span.startOffset < entry.span.endOffset));
  if (unresolved) return fail("CROSS_SPEC_REFERENCE_UNRESOLVED", "A declared task reference does not resolve", {
    target: unresolved.rawTarget, reason: unresolved.unresolvedReason,
  });
  const requirements = new Set();
  for (const segment of segments) {
    let value = segment.value;
    const field = segment.field;
    const linkedTargets = new Set();
    for (const link of linkAnalysis.links.filter((entry) => entry.field === field)) {
      if (!value.includes(link.sourceText)) continue;
      value = value.split(link.sourceText).join(link.target);
      linkedTargets.add(link.target);
    }
    const items = field === "Requirements" ? value.split(/[,;]/u).filter((item) => item.trim()) : [value];
    if (field === "Requirements" && !items.length) items.push("");
    for (const value of items) {
    const tokens = tokenizeTargets(value);
    const explicit = tokens.length > 0 && tokens.every(({ text }) =>
      /^(?:(?:[A-Za-z0-9._-]+):)?[A-Z][A-Z0-9-]*-[A-Za-z0-9._-]+$/u.test(cleanTargetToken(text)));
    let validInRequirementField = false;
    for (const { text } of tokens) {
      const candidate = cleanTargetToken(text);
      const parsed = extractReferenceTarget(text)?.target ?? null;
      const colon = candidate.indexOf(":");
      const candidateOwner = colon < 0 ? spec : candidate.slice(0, colon);
      const candidateLocal = colon < 0 ? candidate : candidate.slice(colon + 1);
      const candidateKind = localIdKind(candidateLocal);
      const requirementLike = /^(?:FR|NFR|AC)-[A-Za-z0-9._-]+$/u.test(candidateLocal);
      if (requirementLike && (!isValidSpecSlug(candidateOwner) || !REQUIREMENT_KINDS.has(candidateKind)) &&
          (field === "Requirements" || explicit)) {
        return fail("CROSS_SPEC_DEPENDENCY_INVALID", "A declared requirement reference is malformed", { field, target: candidate });
      }
      if (!parsed) continue;
      const split = splitCanonicalId(parsed);
      const owner = split?.specSlug ?? spec;
      const localId = split?.localId ?? parsed;
      const kind = localIdKind(localId);
      if (field === "Requirements" && !REQUIREMENT_KINDS.has(kind)) continue;
      if (!REQUIREMENT_KINDS.has(kind)) continue;
      validInRequirementField = true;
      const edgeType = REFERENCE_FIELD_EDGE_TYPES[field];
      const matches = graph.nodes.filter((node) => node.canonicalId === `${owner}:${localId}` && node.kind === kind);
      if (matches.length !== 1 || !endpointAllowed(edgeType, "TASK", kind)) {
        return fail("CROSS_SPEC_REFERENCE_UNRESOLVED", "A declared requirement is missing, ambiguous or has an invalid endpoint", { field, target: `${owner}:${localId}` });
      }
      if (!linkedTargets.has(parsed) && !occurrences.some((entry) => entry.rawTarget === parsed && entry.requestedEdgeType === edgeType && entry.outcome === "RESOLVED")) {
        return fail("CROSS_SPEC_REFERENCE_UNINDEXED", "The parser did not index a declared task requirement", { field, target: `${owner}:${localId}` });
      }
      const parent = kind === "ACCEPTANCE_CRITERION" ? criterionParent(localId)?.parentLocalId : localId;
      if (!parent) return fail("CROSS_SPEC_DEPENDENCY_INVALID", "A criterion has no requirement parent", { field, target: parsed });
      requirements.add(owner === spec ? parent : `${owner}:${parent}`);
    }
    if (field === "Requirements" && !validInRequirementField) {
      return fail("CROSS_SPEC_DEPENDENCY_INVALID", "A Requirements field contains no valid requirement reference", { field, value });
    }
    }
  }
  return { ok: true, requirements: [...requirements] };
}

/**
 * Evaluate foreign task requirements against separately loaded owner decisions.
 *
 * `authorities` is an internal adapter input, never an MCP argument. Its
 * snapshot comes from the selected immutable Git head; `observed` is obtained
 * independently from the current ref and the materialized directory. The
 * adapter must authenticate both authority maps and prove those observations.
 * This pure check cannot contact Git, authenticate a caller, reserve authority
 * or make a push atomic. The caller must bind the returned vector to preview,
 * revalidate it before/after commit, and keep an unknown push outcome pending.
 *
 * Local task requirements and the task's own review remain the existing
 * caller's responsibility; this function checks each foreign spec separately.
 */
export function reviewForeignTaskDependencies({ graph, files, project, repository, spec, task, authorities, phase, expectedVector = null }) {
  try {
    if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges) || !Array.isArray(graph.referenceOccurrences) || !Array.isArray(files) ||
        typeof project !== "string" || !project || !DIGEST.test(repository ?? "") || !isValidSpecSlug(spec) ||
        task?.kind !== "TASK" || task.specSlug !== spec || typeof task.canonicalId !== "string" ||
        !task.canonicalId.startsWith(`${spec}:`) || !Array.isArray(authorities) || !["capture", "verify"].includes(phase) ||
        (phase === "capture" && expectedVector !== null)) {
      return fail("CROSS_SPEC_INPUT_INVALID", "A project, repository, task, graph, files and internal authorities are required");
    }
    if (phase === "verify" && !Array.isArray(expectedVector)) {
      return fail("CROSS_SPEC_SNAPSHOT_REQUIRED", "A previously captured dependency vector is required");
    }
    const sameTask = graph.nodes.filter((node) => node.canonicalId === task.canonicalId && node.kind === "TASK");
    if (sameTask.length !== 1 || task.body !== sameTask[0].body ||
        canonicalJson(task.attributes) !== canonicalJson(sameTask[0].attributes)) {
      return fail("CROSS_SPEC_INPUT_INVALID", "The task is absent, ambiguous or differs from the supplied graph");
    }
    const rebuilt = buildKernelGraph({ files, limits: graph.limits }).graph;
    if (rebuilt.fingerprint !== graph.fingerprint) {
      return fail("CROSS_SPEC_SNAPSHOT_MISMATCH", "Graph and document bytes belong to different snapshots");
    }

    const current = taskSemanticDependencies({ graph, spec, task, approved: null });
    if (current.linkFindings?.length) return fail(current.linkFindings[0].code, current.linkFindings[0].message, {
      findings: current.linkFindings,
    });
    const linkAnalysis = taskReferenceLinks({ graph, task });
    const declared = rawTaskRequirements(graph, spec, task, linkAnalysis);
    if (!declared.ok) return declared;
    const groups = new Map();
    for (const requirement of new Set([...current.requirements, ...declared.requirements])) {
      const separator = requirement.indexOf(":");
      const owner = separator < 0 ? spec : requirement.slice(0, separator);
      const localId = separator < 0 ? requirement : requirement.slice(separator + 1);
      if (!isValidSpecSlug(owner) || !localId || localId.includes(":")) {
        return fail("CROSS_SPEC_INPUT_INVALID", "A task requirement has an invalid canonical identity");
      }
      if (!groups.has(owner)) groups.set(owner, new Set());
      groups.get(owner).add(localId);
    }
    const localRequirements = [...(groups.get(spec) ?? [])].sort();
    const explicitTargets = new Map();
    const references = graph.referenceOccurrences.filter((entry) => entry.sourceCanonicalId === task.canonicalId &&
      ["REFS", "IMPLEMENTS", "DEPENDS_ON"].includes(entry.requestedEdgeType) && entry.outcome === "RESOLVED" &&
      !linkAnalysis.spans.some((span) => entry.span?.path === task.span.path &&
        entry.span.startOffset < span.endOffset && span.startOffset < entry.span.endOffset));
    const targetIds = [...linkAnalysis.links.map((link) => link.target), ...references.flatMap((entry) =>
      graph.edges.filter((edge) => edge.edgeId === entry.resolvedEdgeId && edge.from === task.canonicalId).map((edge) => edge.to))];
    for (const id of new Set(targetIds)) {
      const node = graph.nodes.find((candidate) => candidate.canonicalId === id);
      if (!node || node.specSlug === spec || REQUIREMENT_KINDS.has(node.kind)) continue;
      if (!explicitTargets.has(node.specSlug)) explicitTargets.set(node.specSlug, new Set());
      explicitTargets.get(node.specSlug).add(id);
    }
    const foreign = [...new Set([...groups.keys()].filter((owner) => owner !== spec).concat([...explicitTargets.keys()]))].sort();
    if (foreign.length && current.scope !== null && groups.size > 1) {
      return fail("CROSS_SPEC_SCOPE_AMBIGUOUS", "A named coverage scope cannot select requirements from multiple specifications");
    }
    if (authorities.length !== foreign.length) {
      return fail("CROSS_SPEC_AUTHORITY_REQUIRED", "Load exactly one current authority for each foreign specification");
    }
    const bySpec = new Map();
    for (const source of authorities) {
      const owner = source?.scope?.spec;
      if (!foreign.includes(owner) || bySpec.has(owner)) {
        return fail("CROSS_SPEC_AUTHORITY_REQUIRED", "Foreign authority scope is duplicated or does not match a task dependency");
      }
      bySpec.set(owner, source);
    }

    const vector = [];
    for (const owner of foreign) {
      const source = bySpec.get(owner);
      const scope = { project, repository, spec: owner, topic: null };
      if (!source || canonicalJson(source.scope) !== canonicalJson(scope) ||
          !REVISION.test(source.snapshot?.head ?? "") || !DIGEST.test(source.snapshot?.tree ?? "") ||
          !DIGEST.test(source.snapshot?.fingerprint ?? "") ||
          source.observed?.head !== source.snapshot.head || source.observed?.tree !== source.snapshot.tree) {
        return fail("CROSS_SPEC_SNAPSHOT_MISMATCH", "The foreign authority does not match its observed project, repository, branch or snapshot", { spec: owner });
      }
      const foreignFiles = files.filter((file) => typeof file?.path === "string" && file.path.startsWith(`.specs/${owner}/`));
      const fingerprint = buildKernelGraph({ files: foreignFiles, limits: graph.limits }).graph.fingerprint;
      if (!foreignFiles.length || source.snapshot.fingerprint !== fingerprint) {
        return fail("CROSS_SPEC_SNAPSHOT_MISMATCH", "The foreign Git snapshot does not match the graph's document bytes", { spec: owner });
      }
      const requirements = [...(groups.get(owner) ?? [])].sort();
      if ((requirements.length && (source.bdd?.status !== "trusted" || !DIGEST.test(source.bdd.authorityDigest ?? "") || !source.bdd.map)) ||
          source.semantic?.status !== "trusted" || !DIGEST.test(source.semantic.digest ?? "") || !source.semantic.map) {
        return fail("CROSS_SPEC_AUTHORITY_REQUIRED", "Current owner-approved BDD and semantic authority are required", { spec: owner });
      }
      for (const id of requirements) {
        const matches = graph.nodes.filter((node) => node.canonicalId === `${owner}:${id}` &&
          ["FUNCTIONAL_REQUIREMENT", "NON_FUNCTIONAL_REQUIREMENT"].includes(node.kind));
        if (matches.length !== 1) {
          return fail("CROSS_SPEC_REQUIREMENT_UNAVAILABLE", "A foreign requirement is missing or ambiguous", { spec: owner, id: `${owner}:${id}` });
        }
      }
      const criteriaFile = foreignFiles.find((file) => file.path === `.specs/${owner}/ACCEPTANCE_CRITERIA.md`);
      const proposed = criteriaFile ? coverageRegion(Buffer.from(criteriaFile.bytes).toString("utf8")).map : null;
      const selectedScope = current.scope;
      const bddFindings = requirements.length ? taskCoverageFindings({ graph, spec: owner, requirements, scope: selectedScope,
        proposed, approved: source.bdd.map }) : [];
      if (bddFindings.length) return fail("BDD_COVERAGE_INCOMPLETE", "Foreign task requirements need current approved BDD examples", {
        spec: owner, findings: bddFindings,
      });
      const taskForScope = { ...task, attributes: { ...task.attributes, coverageScope: selectedScope } };
      const semantic = requirements.length ? taskSemanticDependencies({ graph, spec: owner, task: taskForScope,
        approved: source.bdd.map, requirementsOverride: requirements }) : { ids: [] };
      const explicitIds = [...(explicitTargets.get(owner) ?? [])].sort();
      const semanticIds = [...new Set([...semantic.ids.filter((id) => id.startsWith(`${owner}:`)), ...explicitIds])].sort();
      if (requirements.some((id) => !semanticIds.includes(`${owner}:${id}`))) {
        return fail("CROSS_SPEC_AUTHORITY_UNAVAILABLE", "A foreign requirement has no exact semantic review target", { spec: owner });
      }
      const targetIdsAvailable = new Set(semanticReviewTargets({ graph, files, spec: owner }).map((target) => target.id));
      if (explicitIds.some((id) => !targetIdsAvailable.has(id))) {
        return fail("CROSS_SPEC_AUTHORITY_UNAVAILABLE", "An explicitly linked foreign entity has no semantic review target", { spec: owner });
      }
      const relevant = new Set(semanticIds);
      const findings = missingSemanticReviews({ graph, files, spec: owner, approved: source.semantic.map,
        scope: { project, spec: owner, topic: null } }).filter((finding) => !finding.id || relevant.has(finding.id));
      if (findings.length) return fail("SEMANTIC_REVIEW_REQUIRED", "Foreign task dependencies need current semantic review", {
        spec: owner, findings,
      });
      vector.push({ scope, head: source.snapshot.head, tree: source.snapshot.tree, fingerprint,
        requirements: requirements.map((id) => `${owner}:${id}`), semanticIds,
        bddAuthorityDigest: requirements.length ? source.bdd.authorityDigest : null,
        bddMapDigest: requirements.length ? sha256(canonicalJson(source.bdd.map)) : null,
        semanticAuthorityDigest: source.semantic.digest, semanticMapDigest: sha256(canonicalJson(source.semantic.map)) });
    }
    if (phase === "verify" && canonicalJson(expectedVector) !== canonicalJson(vector)) {
      return fail("CROSS_SPEC_SNAPSHOT_MISMATCH", "A foreign dependency or owner decision changed after preview");
    }
    return { ok: true, phase, localRequirements, vector };
  } catch {
    return fail("CROSS_SPEC_AUTHORITY_UNAVAILABLE", "Foreign dependency authority could not be checked safely");
  }
}
