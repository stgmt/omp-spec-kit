import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { scanBlocks } from "../kernel/parsers/md-blocks.js";
import { parseSpecMetadata } from "../kernel/parsers/spec-metadata.js";
import { isValidSpecSlug } from "../kernel/identity.js";
import { canonicalJson, sha256 } from "./transactions.js";
import { getInstructionGuide } from "./instruction-guides.js";
import { parseFeature } from "../kernel/parsers/gherkin.js";
import { DEFAULT_LIMITS } from "../kernel/limits.js";
import { localGitEnvironment } from "./git-environment.js";
import { coverageRegion, validateStoredCoverageMap } from "./bdd-coverage.js";

// This is a record of an owner's decision, not an automated quality verdict.
// Authentication, owner authorization and protection against ordinary text
// edits are enforced by the hosted caller before invoking this module.
const SCHEMA = "omp-spec-kit/semantic-reviews@1";
const MATERIAL_VERSION = "semantic-review-material@1";
const DIGEST = /^[a-f0-9]{64}$/u;
const LIFECYCLE_STATUS = /^ {0,3}(?:[-*][ \t]+)?(?:\*\*)?Status\s*:(?:\*\*)?[ \t]*(?:draft|active|backlog|archived|planned|todo|ready|in-progress|blocked|done|completed|deferred|unknown|deleted)[ \t]*\r?$/iu;
const git = promisify(execFile);
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const ownKeys = (value, names) => Object.keys(value).every((key) => names.includes(key));

export function semanticReviewRegion(text) {
  // The Markdown scanner expects LF input. Replace CR and a leading BOM with
  // spaces for scanning only, retaining exact offsets into the original text.
  const scanText = text.replace(/\r(?=\n)/gu, " ");
  const { headings } = scanBlocks(scanText.startsWith("\uFEFF") ? ` ${scanText.slice(1)}` : scanText);
  const found = headings.filter((heading) => heading.level === 2 && heading.rawText.trim() === "Semantic reviews");
  if (!found.length) return { start: null, end: null, material: null, map: null };
  const start = found[0].blockLineStart;
  const end = headings.filter((heading) => heading.blockLineStart > start && heading.level <= 2)
    .reduce((current, heading) => Math.min(current, heading.blockLineStart), text.length);
  const material = text.slice(start, end).trimEnd();
  const following = material.split(/\r?\n/u).slice(1).map((line) => line.trimEnd()).filter((line) => line.trim() !== "");
  let map = null;
  if (found.length === 1 && following[0] === "```json" && following.at(-1) === "```") {
    try { map = JSON.parse(following.slice(1, -1).join("\n")); } catch { /* malformed material remains protected */ }
  }
  return { start, end, material, map };
}

export function replaceSemanticReviewRegion(text, map) {
  const region = semanticReviewRegion(text);
  if (region.start !== null && region.map === null) throw new Error("malformed semantic review section must be repaired by an owner");
  const problem = validateStored(map);
  if (problem) throw new Error(problem);
  const material = "## Semantic reviews\n\n```json\n" + JSON.stringify(map, null, 2) + "\n```";
  if (region.start !== null) {
    // Replace only the protected block. Whitespace after its closing fence,
    // including separators before the next section, belongs to the document.
    return text.slice(0, region.start) + material + text.slice(region.start + region.material.length);
  }
  // Append without trimming any authored bytes, even trailing blank lines or
  // spaces. Add only the separator necessary to begin a Markdown heading.
  const separator = !text || /\r?\n[ \t]*\r?\n$/u.test(text) ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  return text + separator + material + "\n";
}

function validScope(scope, spec) {
  return record(scope) && ownKeys(scope, ["project", "spec", "topic"]) &&
    typeof scope.project === "string" && scope.project.trim() === scope.project && scope.project.length > 0 && scope.project.length <= 256 &&
    scope.spec === spec && isValidSpecSlug(spec) &&
    (scope.topic === null || (typeof scope.topic === "string" && scope.topic.trim() === scope.topic && scope.topic.length > 0 && scope.topic.length <= 256)) &&
    !/[\x00-\x1f\x7f]/u.test(scope.project) && (scope.topic === null || !/[\x00-\x1f\x7f]/u.test(scope.topic));
}

function validateStored(map) {
  if (!record(map) || map.schema !== SCHEMA || !record(map.scopes) || !ownKeys(map, ["schema", "scopes"])) return "invalid semantic review map";
  const scopes = Object.entries(map.scopes);
  if (scopes.length > 128) return "too many semantic review scopes";
  for (const [key, entry] of scopes) {
    if (!record(entry) || !ownKeys(entry, ["scope", "reviews", "migrationApprovals"]) || !validScope(entry.scope, entry.scope?.spec) ||
        key !== sha256(canonicalJson(entry.scope)) || !record(entry.reviews)) return "invalid semantic review scope";
    if (entry.migrationApprovals !== undefined && (!record(entry.migrationApprovals) ||
        Object.keys(entry.migrationApprovals).length > 1000 || Object.entries(entry.migrationApprovals).some(([hash, approval]) =>
          !DIGEST.test(hash) || !record(approval) || !ownKeys(approval, ["reviewer"]) || !DIGEST.test(approval.reviewer ?? "")))) {
      return "invalid local proposed migration review";
    }
    const reviews = Object.entries(entry.reviews);
    if (reviews.length > 10000) return "too many semantic reviews";
    for (const [id, review] of reviews) {
      if (typeof id !== "string" || !id.startsWith(`${entry.scope.spec}:`) || id.length > 512 ||
          !record(review) || !ownKeys(review, ["sha256", "decision", "reason", "reviewer", "transfer"]) ||
          !DIGEST.test(review.sha256 ?? "") || !["accept", "reject", "withdraw"].includes(review.decision) ||
          typeof review.reason !== "string" || !review.reason.trim() || Buffer.byteLength(review.reason, "utf8") > 8192 ||
          !DIGEST.test(review.reviewer ?? "")) return `invalid semantic review for ${id}`;
      if (review.transfer !== undefined && (!record(review.transfer) ||
          !ownKeys(review.transfer, ["fromScope", "reviewer"]) || !DIGEST.test(review.transfer.reviewer ?? "") ||
          !validScope(review.transfer.fromScope, entry.scope.spec) || review.transfer.fromScope.topic === null ||
          entry.scope.topic !== null || review.transfer.fromScope.project !== entry.scope.project)) {
        return `invalid semantic review transfer for ${id}`;
      }
    }
  }
  return null;
}

// Preserve code samples and fenced payloads when excluding lifecycle fields.
function withoutFirstStatus(text, pattern = LIFECYCLE_STATUS) {
  const parsed = scanBlocks(text);
  let removed = false;
  return parsed.lines.filter((line, index) => {
    if (removed || parsed.codeLineFlags[index] || !pattern.test(line.text)) return true;
    removed = true;
    return false;
  }).map((line) => line.text).join("\n");
}
function withoutDocumentStatus(text, kind) {
  if (kind === "README") {
    const status = parseSpecMetadata(text).status;
    if (status.state !== "valid" && status.state !== "unconfirmed") return text;
    // Remove exactly the recognized root lifecycle line, leaving nested and
    // business status text in the owner's reviewed material.
    const after = text.slice(status.end);
    return text.slice(0, status.start) + (after.startsWith("\n") ? after.slice(1) : after);
  }
  if (kind !== "TASKS") return text;
  const headings = scanBlocks(text).headings;
  const tasks = headings.filter((heading) => /^TASK-[1-9]\d*(?:\s|:|—|-|$)/u.test(heading.rawText.trim()));
  let result = "";
  let cursor = 0;
  for (const task of tasks) {
    const end = headings.find((heading) => heading.blockLineStart > task.blockLineStart && heading.level <= task.level)?.blockLineStart ?? text.length;
    result += text.slice(cursor, task.blockLineStart) + withoutFirstStatus(text.slice(task.blockLineStart, end));
    cursor = end;
  }
  return result + text.slice(cursor);
}

function withoutReadyTag(text) {
  let fence = null;
  return text.split(/\r?\n/u).flatMap((line) => {
    const marker = /^\s*("""|```)/u.exec(line)?.[1];
    if (marker) { fence = fence === marker ? null : fence ?? marker; return [line]; }
    if (fence || !/^\s*@\S+(?:\s+@\S+)*\s*$/u.test(line)) return [line];
    const tags = line.trim().split(/\s+/u);
    if (!tags.includes("@spec-ready")) return [line];
    const remaining = tags.filter((tag) => tag !== "@spec-ready");
    return remaining.length ? [`${/^\s*/u.exec(line)[0]}${remaining.join(" ")}`] : [];
  }).join("\n");
}

function documentText(node, files) {
  const path = node.span?.path;
  const file = files.find((candidate) => candidate.path === path);
  if (!file || (typeof file.bytes !== "string" && !Buffer.isBuffer(file.bytes) && !(file.bytes instanceof Uint8Array))) {
    throw new Error(`missing source bytes for semantic review: ${path ?? node.canonicalId}`);
  }
  let text = new TextDecoder("utf-8", { fatal: true }).decode(typeof file.bytes === "string" ? Buffer.from(file.bytes) : file.bytes);
  // Git checkout may change line endings on Windows without changing the
  // content under review; never rewrite the original bytes.
  text = text.replace(/\r\n?/gu, "\n");
  if (node.documentKind === "README") {
    const region = semanticReviewRegion(text);
    if (region.start !== null && region.map === null) throw new Error("malformed semantic review section");
    if (region.start !== null) {
      const after = text.slice(region.end);
      text = text.slice(0, region.start).trimEnd() + (after ? "\n\n" + after : "\n");
    }
  }
  if (node.documentKind === "ACCEPTANCE_CRITERIA") {
    const region = coverageRegion(text);
    if (region.start !== null) {
      if (!region.map || validateStoredCoverageMap(region.map)) throw new Error("malformed BDD coverage section");
      text = text.slice(0, region.start);
    }
    // BDD coverage is a separately authorized owner decision, not authored
    // criteria text. Its protected block must not invalidate its own review.
    text = `${text.trimEnd()}\n`;
  }
  if (path.endsWith(".md")) text = withoutDocumentStatus(text, node.documentKind);
  if (path.endsWith(".feature")) text = withoutReadyTag(text);
  if (node.documentKind === "README") text = `${text.trimEnd()}\n`;
  return text;
}

function references(graph, id) {
  const occurrences = Array.isArray(graph.referenceOccurrences) ? graph.referenceOccurrences : [];
  return occurrences.filter((item) => item.sourceCanonicalId === id && item.requestedEdgeType !== "DECLARES")
    .map(({ rawTarget, requestedEdgeType }) => ({ rawTarget, requestedEdgeType }))
    .sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)));
}

function scenarioProse(node, files) {
  const file = files.find((candidate) => candidate.path === node.span?.path);
  if (!file) throw new Error(`missing scenario source for ${node.canonicalId}`);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(file.bytes));
  const ast = parseFeature(text, node.span.path).ast;
  const children = ast.feature?.children ?? [];
  const scenarios = children.flatMap((child) => child.scenario ? [child.scenario]
    : child.rule ? child.rule.children.filter((entry) => entry.scenario).map((entry) => entry.scenario) : []);
  const id = node.localId ?? node.canonicalId.split(":").at(-1);
  const matching = scenarios.filter((scenario) => scenario.tags?.some((tag) => tag.name === `@id:${id}`));
  if (matching.length !== 1) throw new Error(`cannot uniquely identify scenario source for ${node.canonicalId}`);
  const scenario = matching[0];
  return { featureDescription: ast.feature?.description ?? "", description: scenario.description ?? "",
    examples: (scenario.examples ?? []).map((example) => ({ name: example.name ?? "", description: example.description ?? "",
      tags: (example.tags ?? []).map((tag) => tag.name) })) };
}
function nodeMaterial(node, graph, files) {
  const attrs = { ...(node.attributes ?? {}) };
  if (node.kind === "ROADMAP") delete attrs.sourceSha256;
  if (node.kind === "TASK") { delete attrs.status; delete attrs.lastResult; }
  if (node.kind === "SCENARIO") delete attrs.ready;
  if (Array.isArray(attrs.tags)) attrs.tags = attrs.tags.filter((tag) => tag !== "@spec-ready");
  const normalizedBody = (node.body ?? "").replace(/\r\n/gu, "\n");
  const body = node.kind === "TASK" ? withoutFirstStatus(normalizedBody) : normalizedBody;
  return { id: node.canonicalId, title: node.title ?? "", body: body.trimEnd(),
    ...(node.kind === "SCENARIO" ? { prose: scenarioProse(node, files) } : {}),
    attributes: attrs, references: references(graph, node.canonicalId) };
}

// Mirror the existing BDD trust boundary: local callers may read decisions
// only from an owner-configured immutable Git commit, never from the worktree.
export async function localApprovedSemanticReviews(root, spec) {
  if (!isValidSpecSlug(spec)) return null;
  try {
    const refs = JSON.parse(process.env.OMP_SPEC_KIT_APPROVED_COVERAGE_REFS ?? "{}");
    const commit = Object.hasOwn(refs, spec) ? refs[spec] : null;
    if (typeof commit !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(commit)) return null;
    const { stdout } = await git("git", ["show", `${commit}:./.specs/${spec}/README.md`], {
      cwd: root, env: localGitEnvironment(), timeout: 5_000, maxBuffer: DEFAULT_LIMITS.maxBytesPerDocument + 1, windowsHide: true,
    });
    if (Buffer.byteLength(stdout, "utf8") > DEFAULT_LIMITS.maxBytesPerDocument) {
      throw Object.assign(new Error("The committed README exceeds the supported semantic review document limit"),
        { code: "SEMANTIC_REVIEW_UNAVAILABLE" });
    }
    const map = semanticReviewRegion(stdout).map;
    return validateStored(map) ? null : map;
  } catch (caught) {
    if (caught?.code === "SEMANTIC_REVIEW_UNAVAILABLE" || caught?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      throw Object.assign(new Error("The committed README exceeds the supported semantic review document limit"),
        { code: "SEMANTIC_REVIEW_UNAVAILABLE" });
    }
    return null;
  }
}

export function semanticReviewTargets({ graph, files, spec }) {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(files) || !isValidSpecSlug(spec)) throw new Error("invalid semantic review graph or files");
  const targets = [];
  const seen = new Set();
  const emptyScaffolds = new Set();
  for (const document of graph.nodes.filter((node) => node.specSlug === spec && node.kind === "DOCUMENT")) {
    const file = files.find((entry) => entry.path === document.span?.path);
    if (!file) continue;
    let text = Buffer.from(file.bytes).toString("utf8");
    if (document.documentKind === "README") {
      const region = semanticReviewRegion(text);
      if (region.start !== null) text = text.slice(0, region.start).trimEnd() +
        (region.end < text.length ? "\n\n" + text.slice(region.end) : "\n");
    }
    if (/^# [^\r\n]+\r?\n\r?\nStatus: DRAFT\r?\n$/u.test(text) ||
        /^Feature: [^\r\n]+\r?\n$/u.test(text) ||
        /^schema: omp-spec-kit\/(?:glossary|process-brief)@1\r?\n(?:terms: \{\}\r?\n)?$/u.test(text)) emptyScaffolds.add(document.span.path);
  }
  for (const node of graph.nodes) {
    if (node.specSlug !== spec || node.kind === "FILE") continue;
    if ((node.kind === "ROADMAP" || (node.kind === "DOCUMENT" && node.documentKind !== "README")) &&
        emptyScaffolds.has(node.span?.path)) continue;
    const id = node.canonicalId;
    if (typeof id !== "string" || !id.startsWith(`${spec}:`) || seen.has(id)) throw new Error("ambiguous semantic review target");
    seen.add(id);
    const selected = getInstructionGuide({ documentKind: node.documentKind, entityKind: node.kind, action: "update" });
    if (!selected.ok) throw new Error(`semantic review guide unavailable for ${id}: ${selected.error.message}`);
    const material = node.kind === "DOCUMENT" ? { id, text: documentText(node, files) } : nodeMaterial(node, graph, files);
    targets.push({ id, documentKind: node.documentKind, entityKind: node.kind,
      sha256: sha256(canonicalJson({ version: MATERIAL_VERSION, guideVersion: selected.guide.version,
        guideSha256: selected.guide.sha256, material })) });
  }
  return targets.sort((a, b) => a.id.localeCompare(b.id));
}

export function approveSemanticReviews({ graph, files, spec, previous = null, decisions, scope, reviewer }) {
  if (!validScope(scope, spec) || !DIGEST.test(reviewer ?? "")) return { ok: false, message: "trusted reviewer and exact project/spec/topic scope are required" };
  if (previous !== null) {
    const problem = validateStored(previous);
    if (problem) return { ok: false, message: problem };
  }
  if (!Array.isArray(decisions) || !decisions.length || decisions.length > 10000) return { ok: false, message: "nonempty bounded semantic review decisions are required" };
  let targets;
  try { targets = semanticReviewTargets({ graph, files, spec }); } catch (error) { return { ok: false, message: error.message }; }
  const byId = new Map(targets.map((target) => [target.id, target]));
  const seen = new Set();
  for (const decision of decisions) {
    const target = byId.get(decision?.id);
    if (!record(decision) || !ownKeys(decision, ["id", "sha256", "decision", "reason"]) ||
        !target || seen.has(decision.id) || target.sha256 !== decision.sha256 ||
        !["accept", "reject"].includes(decision.decision) || typeof decision.reason !== "string" ||
        !decision.reason.trim() || Buffer.byteLength(decision.reason, "utf8") > 8192) {
      return { ok: false, message: "invalid, duplicate or stale semantic review decision" };
    }
    seen.add(decision.id);
  }
  const map = previous === null ? { schema: SCHEMA, scopes: {} } : JSON.parse(JSON.stringify(previous));
  const key = sha256(canonicalJson(scope));
  const entry = map.scopes[key] ?? { scope: { ...scope }, reviews: {} };
  for (const { id, sha256: hash, decision, reason } of decisions) entry.reviews[id] = { sha256: hash, decision, reason, reviewer };
  map.scopes[key] = entry;
  const problem = validateStored(map);
  return problem ? { ok: false, message: problem } : { ok: true, map, targets };
}

export function addLocalMigrationApproval({ map, scope, candidateHash, reviewer }) {
  if (validateStored(map) || !validScope(scope, scope?.spec) || scope.topic !== null ||
      !DIGEST.test(candidateHash ?? "") || !DIGEST.test(reviewer ?? "")) return { ok: false, message: "invalid local migration approval" };
  const copy = JSON.parse(JSON.stringify(map));
  const entry = copy.scopes[sha256(canonicalJson(scope))];
  if (!entry) return { ok: false, message: "review the proposed target before approving its migration" };
  entry.migrationApprovals ??= {};
  entry.migrationApprovals[candidateHash] = { reviewer };
  const problem = validateStored(copy);
  return problem ? { ok: false, message: problem } : { ok: true, map: copy };
}

export function hasLocalMigrationApproval(map, scope, candidateHash) {
  if (!map || validateStored(map) || !validScope(scope, scope?.spec) || !DIGEST.test(candidateHash ?? "")) return false;
  return !!map.scopes[sha256(canonicalJson(scope))]?.migrationApprovals?.[candidateHash];
}

export function missingSemanticReviews({ graph, files, spec, approved, scope }) {
  if (!validScope(scope, spec)) return [{ code: "SEMANTIC_REVIEW_SCOPE_INVALID", message: "project/spec/topic scope is required" }];
  const problem = approved === null || approved === undefined ? null : validateStored(approved);
  if (problem) return [{ code: "SEMANTIC_REVIEW_RECORD_INVALID", message: problem }];
  let targets;
  try { targets = semanticReviewTargets({ graph, files, spec }); }
  catch (error) { return [{ code: "SEMANTIC_REVIEW_UNAVAILABLE", message: error.message }]; }
  const entry = approved?.scopes?.[sha256(canonicalJson(scope))];
  return targets.flatMap((target) => {
    const review = entry?.reviews?.[target.id];
    if (review?.sha256 === target.sha256 && review.decision === "accept") return [];
    const reason = !review ? "missing" : review.sha256 !== target.sha256 ? "stale" : "rejected";
    return [{ code: "SEMANTIC_REVIEW_REQUIRED", ...target, reason }];
  });
}

// Promotion is an explicit hosted-owner operation. It never trusts another
// topic as the requested source, nor silently carries reviews into canonical.
// The caller must load the topic map from protected Git state, authenticate the
// owner, and atomically commit this returned map with the exact merged content.
export function transferSemanticReviews({ graph, files, spec, approved, canonicalApproved = null, fromScope, toScope, reviewer, withdrawals = [] }) {
  if (!validScope(fromScope, spec) || !validScope(toScope, spec) || fromScope.topic === null || toScope.topic !== null ||
      fromScope.project !== toScope.project || !DIGEST.test(reviewer ?? "")) {
    return { ok: false, message: "an owner and exact source topic and canonical scope are required" };
  }
  const problem = validateStored(approved);
  if (problem) return { ok: false, message: problem };
  if (canonicalApproved !== null) {
    const canonicalProblem = validateStored(canonicalApproved);
    if (canonicalProblem) return { ok: false, message: canonicalProblem };
  }
  const source = approved.scopes[sha256(canonicalJson(fromScope))];
  if (!source || !Object.keys(source.reviews).length) return { ok: false, message: "no protected semantic reviews exist for the selected topic" };
  let targets;
  try { targets = semanticReviewTargets({ graph, files, spec }); } catch (error) { return { ok: false, message: error.message }; }
  const byId = new Map(targets.map((target) => [target.id, target]));
  if (!Array.isArray(withdrawals) || withdrawals.length > 10000) return { ok: false, message: "invalid review withdrawals" };
  const removed = new Map();
  for (const withdrawal of withdrawals) {
    const original = source.reviews[withdrawal?.id];
    if (!record(withdrawal) || !ownKeys(withdrawal, ["id", "sha256", "reason"]) ||
        Object.keys(withdrawal).length !== 3 || !original || byId.has(withdrawal.id) ||
        removed.has(withdrawal.id) || original.sha256 !== withdrawal.sha256 ||
        typeof withdrawal.reason !== "string" || !withdrawal.reason.trim() ||
        Buffer.byteLength(withdrawal.reason, "utf8") > 8192) {
      return { ok: false, message: "invalid, duplicate or stale withdrawal of a deleted target" };
    }
    removed.set(withdrawal.id, withdrawal);
  }
  for (const [id, review] of Object.entries(source.reviews)) {
    if (!removed.has(id) && byId.get(id)?.sha256 !== review.sha256) return { ok: false, message: `semantic review for ${id} does not match the merged snapshot` };
  }
  // The topic's copy of canonical may be stale. Start with the actual protected
  // canonical map, then copy only the explicitly selected source topic.
  const map = canonicalApproved === null ? { schema: SCHEMA, scopes: {} } : JSON.parse(JSON.stringify(canonicalApproved));
  map.scopes[sha256(canonicalJson(fromScope))] = JSON.parse(JSON.stringify(source));
  const key = sha256(canonicalJson(toScope));
  const destination = map.scopes[key] ?? { scope: { ...toScope }, reviews: {} };
  for (const [id, review] of Object.entries(source.reviews)) {
    const withdrawal = removed.get(id);
    destination.reviews[id] = withdrawal
      ? { sha256: review.sha256, decision: "withdraw", reason: withdrawal.reason, reviewer,
        transfer: { fromScope: { ...fromScope }, reviewer } }
      : { sha256: review.sha256, decision: review.decision, reason: review.reason,
        reviewer: review.reviewer, transfer: { fromScope: { ...fromScope }, reviewer } };
  }
  map.scopes[key] = destination;
  const invalid = validateStored(map);
  return invalid ? { ok: false, message: invalid } : { ok: true, map, targets };
}
