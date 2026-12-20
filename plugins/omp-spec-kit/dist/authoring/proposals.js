import {
  canonicalJson,
  documentAbsolute,
  readDocumentBytes,
  sha256,
  requestIdWithinBounds,
  specificationDirectoryDigest,
  specificationDirectoryExists,
} from "./transactions.js";
import { buildKernelGraph } from "../kernel/index.js";
import { readRepositorySpecs } from "../kernel/adapters/fs.js";
import { detectSecret } from "./secrets.js";
import {
  canonicalDocumentFilename, canonicalDocumentKind, DOCUMENT_KINDS, FIXED_DOCUMENT_FILES, GHERKIN_DOCUMENT_KINDS,
  YAML_DOCUMENT_KINDS,
  isLegacySpecificationDocument, SPEC_STATUS_VALUES,
} from "../kernel/types.js";
import { criterionId, criterionParent, extractReferenceTarget, isValidSpecSlug, marksmanSlug } from "../kernel/identity.js";
import { bpmnCoverage, validateMetadata } from "../kernel/query/extended.js";
import {
  READINESS_LEVELS,
  READINESS_REFUSALS,
  confirmTaskStep,
  specPatchStep,
  specReadiness,
  taskAdmissionBlockers,
  taskAdmissionFixSteps,
} from "../kernel/readiness.js";
import { parseGherkinDocument } from "../kernel/parsers/gherkin.js";
import { applyTypedGherkinCreate } from "./typed-gherkin.js";
import { approveSemanticReviews, semanticReviewRegion, replaceSemanticReviewRegion, semanticReviewTargets, missingSemanticReviews, localApprovedSemanticReviews, hasLocalMigrationApproval } from "./semantic-review.js";
import { localProposedMigrationHash } from "./proposed-migration-review.js";
import { isPreservedLinkRewrite } from "./instruction-delivery.js";
import { bpmnProcessTemplate } from "./bpmn-template.js";
import { scanBlocks, splitLinesKeepEnds } from "../kernel/parsers/md-blocks.js";
import { parseSpecMetadata, specMetadataIssue } from "../kernel/parsers/spec-metadata.js";
import { assembleRoadmap as assembleRoadmapContent } from "../kernel/roadmap/assemble.js";
import { blockingGraphErrors, introducedDefinitionFindings, preservedPendingReferences } from "./definition-integrity.js";
import { validateMigration } from "./migration.js";
import { error } from "./error-codes.js";
import {
  approvedCoverageMap, changedReadyCoverageFindings, changedTaskCoverageFindings, coverageRegion, localApprovedCoverage, replaceCoverageRegion, taskSemanticDependencies,
} from "./bdd-coverage.js";

const MAX_REASON_BYTES = 512;
const MAX_DIFF_BYTES = 64 * 1024;
const STATUS_FIELD_PREFIX = /^([ ]{0,3}(?:[-*][ \t]+)?(?:\*\*)?[ \t]*Status[ \t]*(?:\*\*)?[ \t]*:(?:\*\*)?)/u;
const README_SECTION_EDITS = new Set(["replace_section", "insert_after_heading", "append_to_section", "rename_heading", "replace_in_section"]);
const README_EXACT_EDITS = new Set([...README_SECTION_EDITS, "replace_document", "insert_at_eof", "replace_marked_region"]);
const LOCAL_STATUS_NORMALIZATION = Symbol("local-owner-status-normalization");


function success(data) {
  return { ok: true, data };
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPublishedVersionBump(change, context) {
  const publication = context.migrationPublication;
  if (context.hostedCoverage !== true || context.coverageOwner !== true || publication?.active !== true ||
      publication.published !== true || typeof publication.oldVersion !== "string" || typeof publication.version !== "string" ||
      publication.oldVersion === publication.version || change.document !== "README.md" || change.beforeMissing || change.deleteAfter) return false;
  try {
    // TextDecoder normally removes a leading UTF-8 BOM. It is still part of
    // the document bytes and cannot be added or removed as a version bump.
    const hasBom = (bytes) => bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    if (hasBom(change.beforeBytes) !== hasBom(change.afterBytes)) return false;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const before = decoder.decode(change.beforeBytes), after = decoder.decode(change.afterBytes);
    const matches = (text) => [...text.matchAll(/^Version:[ \t]*([^\r\n]*?)[ \t]*\r?$/dgmu)];
    const oldFields = matches(before), newFields = matches(after);
    if (oldFields.length !== 1 || newFields.length !== 1 || oldFields[0][1] !== publication.oldVersion ||
        newFields[0][1] !== publication.version) return false;
    // Only a root metadata field immediately following the title and ACTIVE
    // status qualifies. A field in prose, another section, or a code fence is
    // never treated as publication-only metadata.
    const prefix = before.slice(0, oldFields[0].index).split(/\r?\n/u).filter((line) => line.trim() !== "");
    if (prefix.length !== 2 || !/^#\s+[^\r\n]+$/u.test(prefix[0]) || !/^Status:[ \t]*ACTIVE[ \t]*$/u.test(prefix[1])) return false;
    const [valueStart, valueEnd] = oldFields[0].indices[1];
    return before.slice(0, valueStart) + newFields[0][1] + before.slice(valueEnd) === after;
  } catch { return false; }
}

function reasonValid(reason) {
  return (
    typeof reason === "string" &&
    reason.trim().length > 0 &&
    Buffer.byteLength(reason, "utf8") <= MAX_REASON_BYTES
  );
}

function normalizeOperation(operation) {
  if (!isObject(operation) || typeof operation.kind !== "string") return null;
  const kind = operation.kind.replace(/([A-Z])/gu, (match) => `_${match.toLowerCase()}`);
  return { ...operation, kind };
}

// Every operation kind that may touch a task definition. Anything else that
// writes one through TASKS.md is the raw bypass FR-3 closes.
const CANONICAL_TASK_OPERATION_KINDS = new Set([
  "create_task",
  "update_task",
  "replace_task_status",
  "replace_task_owner",
  "replace_task_links",
  "append_task_comment",
]);

// Level-two headings as the kernel reads them: ATX and Setext are the same
// definition to the parser, so a gate that matched only `## ` would miss the
// underline form entirely. Fenced and indented lines are code, never headings.
function levelTwoHeadings(text) {
  // The kernel normalizes CRLF/CR to LF before it parses (normalize.js), so the
  // gate must read the same text: an unnormalized `\r` makes every anchored
  // heading pattern miss, which would blind the gate on a CRLF document.
  const { lines, headings } = scanBlocks(String(text ?? "").replace(/\r\n?/gu, "\n"));
  const lineIndex = new Map(lines.map((line, index) => [line.start, index]));
  return headings
    .filter((heading) => heading.level === 2)
    .map((heading) => ({ heading, index: lineIndex.get(heading.blockLineStart) }))
    .filter((entry) => entry.index !== undefined)
    .sort((left, right) => left.index - right.index);
}

function introducedTaskIds(operation, knownTaskIds) {
  const text = [operation.text, operation.content, operation.newText]
    .filter((value) => typeof value === "string")
    .join("\n");
  const introduced = [];
  for (const { heading } of levelTwoHeadings(text)) {
    const id = /^([^\s:]+)/u.exec(heading.rawText ?? "")?.[1];
    if (!id || !/^TASK-[0-9]+$/u.test(id)) continue;
    if (knownTaskIds.has(id)) continue;
    introduced.push(id);
  }
  return introduced;
}

// Task definitions inside TASKS.md, keyed by local id and reduced to their
// body (heading excluded). The admission gate compares these maps before and
// after a raw document operation, so an annotation inside an existing
// definition is allowed and an introduced definition is refused.
function taskBlocks(text) {
  const blocks = new Map();
  // One normalized stream for headings and bodies: the parser's line indices and
  // the lines sliced here must come from the same text, or a lone CR (which the
  // kernel also collapses) would shift every body off its definition.
  const source = String(text ?? "").replace(/\r\n?/gu, "\n");
  const { lines } = scanBlocks(source);
  const lineText = (index) => (index < lines.length ? lines[index].text : "");
  const headings = levelTwoHeadings(source);
  for (let n = 0; n < headings.length; n += 1) {
    const { heading, index } = headings[n];
    const id = /^([^\s:]+)/u.exec(heading.rawText ?? "")?.[1];
    if (!id || !/^TASK-[0-9]+$/u.test(id)) continue;
    const end = n + 1 < headings.length ? headings[n + 1].index : lines.length;
    const body = [];
    for (let line = index + 1; line < end; line += 1) body.push(lineText(line));
    blocks.set(id, body.join("\n"));
  }
  return blocks;
}

// Scenarios declared by a .feature document, keyed by local id. Rejected
// scenarios (missing or malformed id tags) are handled by the kernel parser and
// never reach the traceability gate.
function headingRange(text, selector) {
  if (Array.isArray(selector)) {
    for (const s of selector) {
      const found = headingRange(text, s);
      if (found) return found;
    }
    return null;
  }
  if (typeof selector !== "string" || selector.trim() === "") return null;
  const lines = text.split(/\r?\n/u);
  const wanted = selector.trim().replace(/^#+\s*/u, "");
  const slug = marksmanSlug(wanted);
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^(#{1,6})\s+(.+?)\s*#*\s*$/u);
    if (
      !match ||
      (match[2].trim() !== wanted &&
        !match[2].trim().startsWith(`${wanted} `) &&
        marksmanSlug(match[2]) !== slug &&
        !marksmanSlug(match[2]).startsWith(`${slug}-`))
    )
      continue;
    const level = match[1].length;
    let end = lines.length;
    for (let deeper = index + 1; deeper < lines.length; deeper += 1) {
      const nextMatch = lines[deeper].match(/^(#{1,6})\s+/u);
      if (nextMatch && nextMatch[1].length <= level) {
        end = deeper;
        break;
      }
    }
    return { start: index, end, lines };
  }
  return null;
}

function replaceOnce(text, oldText, newText, replaceAll) {
  if (typeof oldText !== "string" || oldText.length === 0)
    return { ok: false, code: "INVALID_REQUEST", message: "oldText must be non-empty" };
  const occurrences = text.split(oldText).length - 1;
  if (occurrences === 0)
    return { ok: false, code: "VALIDATION_FAILED", message: "oldText was not found in the selected section" };
  if (!replaceAll && occurrences > 1)
    return { ok: false, code: "CONFLICT", message: "oldText occurs more than once; set replaceAll or narrow the section" };
  return { ok: true, text: replaceAll ? text.split(oldText).join(newText) : text.replace(oldText, newText) };
}

// Section selectors historically compare LF-normalized lines. Keep that
// matching behavior while mapping matches back to exact source offsets, so a
// local edit cannot rewrite unrelated mixed line endings or a review record.
function replaceInRawSection(text, oldText, newText, replaceAll) {
  if (typeof oldText !== "string" || oldText.length === 0)
    return { ok: false, code: "INVALID_REQUEST", message: "oldText must be non-empty" };
  const normalized = text.replace(/\r\n/gu, "\n");
  const wanted = oldText.replace(/\r\n/gu, "\n");
  let match = normalized.indexOf(wanted);
  if (match < 0) return { ok: false, code: "VALIDATION_FAILED", message: "oldText was not found in the selected section" };
  if (!replaceAll && normalized.indexOf(wanted, match + wanted.length) >= 0)
    return { ok: false, code: "CONFLICT", message: "oldText occurs more than once; set replaceAll or narrow the section" };
  let result = "";
  let normalizedCursor = 0;
  let rawCursor = 0;
  let copiedUntil = 0;
  const advance = (position) => {
    while (normalizedCursor < position) {
      rawCursor += text[rawCursor] === "\r" && text[rawCursor + 1] === "\n" ? 2 : 1;
      normalizedCursor += 1;
    }
    return rawCursor;
  };
  while (match >= 0) {
    const start = advance(match);
    const end = advance(match + wanted.length);
    result += text.slice(copiedUntil, start) + newText;
    copiedUntil = end;
    match = replaceAll ? normalized.indexOf(wanted, match + wanted.length) : -1;
  }
  return { ok: true, text: result + text.slice(copiedUntil) };
}

function applyReadmeSectionEdit(text, operation) {
  const selected = headingRange(text.startsWith("\uFEFF") ? text.slice(1) : text, operation.heading ?? operation.section);
  if (!selected) return { ok: false, code: "VALIDATION_FAILED", message: `heading not found: ${operation.heading ?? operation.section ?? "<missing>"}` };
  const { lines } = scanBlocks(text);
  const start = lines[selected.start].start;
  const contentStart = lines[selected.start + 1]?.start ?? text.length;
  const end = lines[selected.end]?.start ?? text.length;
  const headingLine = lines[selected.start];
  const newline = headingLine.text.endsWith("\r") ? "\r\n" : "\n";
  if (operation.kind === "replace_in_section") {
    const changed = replaceInRawSection(text.slice(start, end), operation.oldText, operation.newText ?? "", operation.replaceAll === true);
    return changed.ok ? { ok: true, text: text.slice(0, start) + changed.text + text.slice(end) } : changed;
  }
  if (operation.kind === "rename_heading") {
    if (typeof operation.newHeading !== "string" || operation.newHeading.trim() === "")
      return { ok: false, code: "INVALID_REQUEST", message: "newHeading must be non-empty" };
    const prefix = selected.lines[selected.start].match(/^(#{1,6})\s+/u)?.[1] ?? "##";
    const begin = start + (start === 0 && text.startsWith("\uFEFF") ? 1 : 0);
    const finish = headingLine.endExcludingNewline - (headingLine.text.endsWith("\r") ? 1 : 0);
    return { ok: true, text: text.slice(0, begin) + `${prefix} ${operation.newHeading.trim()}` + text.slice(finish) };
  }
  if (operation.kind === "replace_section") {
    if (typeof operation.content !== "string")
      return { ok: false, code: "INVALID_REQUEST", message: "replace_section.content must be text" };
    const before = text.slice(0, contentStart);
    const after = text.slice(end);
    const leading = operation.content && before && !before.endsWith("\n") ? newline : "";
    const trailing = after && !operation.content.endsWith("\n") ? newline : "";
    return { ok: true, text: before + leading + operation.content + trailing + after };
  }
  if (typeof operation.text !== "string")
    return { ok: false, code: "INVALID_REQUEST", message: `${operation.kind}.text must be text` };
  const offset = operation.kind === "insert_after_heading" ? contentStart : end;
  const before = text.slice(0, offset);
  const after = text.slice(offset);
  const leading = before && !before.endsWith("\n") ? newline : "";
  const trailing = after && !operation.text.endsWith("\n") ? newline : "";
  return { ok: true, text: before + leading + operation.text + trailing + after };
}

function insertRootMetadata(text, name, value) {
  const hasBom = text.startsWith("\uFEFF");
  const scanText = text.replace(/\r(?=\n)/gu, " ").replace(/\r(?!\n)/gu, "\n");
  const lines = splitLinesKeepEnds(hasBom ? ` ${scanText.slice(1)}` : scanText);
  const metadata = parseSpecMetadata(text);
  const heading = metadata.rootTitle?.endLine ?? -1;
  const fallback = text.includes("\r\n") ? "\r\n" : text.includes("\n") ? "\n" : text.includes("\r") ? "\r" : "\n";
  if (heading < 0) return text.slice(0, hasBom ? 1 : 0) + `${name}: ${value}${fallback}` + text.slice(hasBom ? 1 : 0);
  const line = lines[heading], boundary = text[line.endExcludingNewline];
  const hasNewline = boundary === "\n" || boundary === "\r";
  const newline = boundary === "\r" ? "\r" : boundary === "\n" && text[line.endExcludingNewline - 1] === "\r" ? "\r\n" : boundary === "\n" ? "\n" : fallback;
  const offset = line.endExcludingNewline + (hasNewline ? 1 : 0);
  return text.slice(0, offset) + (hasNewline ? "" : newline) + `${name}: ${value}` + (hasNewline ? newline : "") + text.slice(offset);
}

export function normalizeLegacySpecVersion(text) {
  const field = parseSpecMetadata(text).version;
  if (field.state !== "unconfirmed") return { ok: false, code: "VALIDATION_FAILED", message: "README has no single recognized legacy Version to normalize" };
  let result;
  if (/^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/u.test(field.prefix)) {
    const scanText = text.replace(/\r(?=\n)/gu, " ").replace(/\r(?!\n)/gu, "\n");
    const lines = splitLinesKeepEnds(scanText);
    if (lines.slice(field.line, field.listEndLine ?? field.line).some((line) => line.text.trim() !== "")) {
      return { ok: false, code: "VALIDATION_FAILED", message: "root Version list item has additional content; move it to a separate item first" };
    }
    const ending = text[field.end] === "\n" || text[field.end] === "\r" ? 1 : 0;
    result = insertRootMetadata(text.slice(0, field.start) + text.slice(field.end + ending), "Version", field.normalizedValue);
  } else result = text.slice(0, field.start) + "Version:" + field.raw.slice(field.prefix.length) + text.slice(field.end);
  const after = parseSpecMetadata(result).version;
  if (after.state !== "valid" || after.value !== field.normalizedValue) return { ok: false, code: "VALIDATION_FAILED", message: "normalized Version did not remain at the README root" };
  return { ok: true, text: result };
}

export function normalizeLegacySpecStatus(text) {
  const status = parseSpecMetadata(text).status;
  if (status.state !== "unconfirmed") return { ok: false, code: "VALIDATION_FAILED", message: "README has no single recognized legacy Status to normalize" };
  return applyOperation(text, { kind: "replace_spec_status", status: status.normalizedValue.toLowerCase(), [LOCAL_STATUS_NORMALIZATION]: true });
}

// One request's comment timestamp stays stable between its preview and apply,
// so the reviewed proposalHash is not invalidated by crossing a minute boundary.
const commentStamps = new Map();
function commentStamp(requestId) {
  const key = typeof requestId === "string" && requestId !== "" ? requestId : null;
  if (key !== null && commentStamps.has(key)) return commentStamps.get(key);
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  if (key !== null) {
    commentStamps.set(key, stamp);
    if (commentStamps.size > 1000) commentStamps.delete(commentStamps.keys().next().value);
  }
  return stamp;
}

export function applyOperation(text, operation, options = {}) {
  const kind = operation.kind;
  if (kind === "replace_document") {
    if (typeof operation.content !== "string")
      return { ok: false, code: "INVALID_REQUEST", message: "replace_document.content must be text" };
    return { ok: true, text: operation.content };
  }
  if (kind === "delete_document") return { ok: true, text: "", delete: true };
  if (kind === "replace_spec_status") {
    if (!SPEC_STATUS_VALUES.includes(operation.status) && !(operation[LOCAL_STATUS_NORMALIZATION] === true && operation.status === "draft"))
      return { ok: false, code: "INVALID_REQUEST", message: "specification status must be active or backlog" };
    // The scanner expects LF input. Substitute BOM and CR with spaces only
    // for scanning, keeping all offsets aligned with the original document.
    const hasBom = text.startsWith("\uFEFF");
    const scanText = text.replace(/\r(?=\n)/gu, " ").replace(/\r(?!\n)/gu, "\n");
    const lines = splitLinesKeepEnds(hasBom ? ` ${scanText.slice(1)}` : scanText);
    const metadata = parseSpecMetadata(text);
    const field = metadata.status;
    if (field.state === "duplicate") return { ok: false, code: "VALIDATION_FAILED", message: "specification has multiple lifecycle status fields" };
    if (field.state === "invalid") return { ok: false, code: "VALIDATION_FAILED",
      message: "root Status is not a recognized lifecycle value; move the business status into a section before setting the spec lifecycle" };
    if (field.state !== "missing") {
      if (/^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/u.test(field.prefix)) {
        const continuation = lines.slice(field.line, field.listEndLine ?? field.line).some((line) => line.text.trim() !== "");
        if (continuation) return { ok: false, code: "VALIDATION_FAILED",
          message: "root Status list item has additional content; move that content to a separate item before normalizing the lifecycle" };
        // Move a legacy list field to root prose. Replacing the marker in
        // place could turn it into a lazy continuation of a neighboring item.
        const ending = text[field.end] === "\n" || text[field.end] === "\r" ? 1 : 0;
        return applyOperation(text.slice(0, field.start) + text.slice(field.end + ending), operation, options);
      }
      const [, leading, trailing, carriageReturn] = /^([ \t]*).*?([ \t]*)(\r?)$/u.exec(field.raw.slice(field.prefix.length));
      return { ok: true, text: text.slice(0, field.start) + "Status:" + leading + operation.status.toUpperCase() + trailing + carriageReturn +
        text.slice(field.end) };
    }
    // Keep every existing byte outside the inserted lifecycle field.
    return { ok: true, text: insertRootMetadata(text, "Status", operation.status.toUpperCase()) };
  }
  if (kind === "replace_task_status") {
    if (typeof operation.entity !== "string" || typeof operation.status !== "string")
      return { ok: false, code: "INVALID_REQUEST", message: "replace_task_status needs entity and status" };
    const lines = text.split(/\r?\n/u);
    // Exact local-id match on the first heading token: a substring match lets
    // "TASK-1" silently resolve to a "## TASK-10" section.
    const heading = lines.findIndex((line) => {
      const match = line.match(/^##\s+([^\s:]+)/);
      return match !== null && match[1] === operation.entity;
    });
    if (heading < 0)
      return { ok: false, code: "VALIDATION_FAILED", message: `task heading not found: ${operation.entity}` };
    let end = lines.length;
    for (let index = heading + 1; index < lines.length; index += 1) {
      if (/^##\s+/.test(lines[index])) {
        end = index;
        break;
      }
    }
    // The kernel field parser accepts `Status:`, `**Status:**`, and their
    // bulleted forms; matching only `- **Status:**` would fail to patch the
    // corpus's dominant plain/bold forms. The matched prefix is preserved so
    // the task keeps its authored field shape.
    const status = lines.slice(heading + 1, end).findIndex((line) => STATUS_FIELD_PREFIX.test(line));
    if (status < 0)
      return { ok: false, code: "VALIDATION_FAILED", message: `task status field not found: ${operation.entity}` };
    const index = heading + 1 + status;
    lines[index] = `${lines[index].match(STATUS_FIELD_PREFIX)[1]} ${operation.status}`;
    return { ok: true, text: lines.join("\n") };
  }
  if (kind === "create_task") {
    if (typeof operation.entity !== "string" || typeof operation.subject !== "string")
      return { ok: false, code: "INVALID_REQUEST", message: "create_task needs entity and subject" };
    const entity = operation.entity.trim();
    if (!/^TASK-[0-9]+$/u.test(entity))
      return {
        ok: false,
        code: "INVALID_REQUEST",
        message: "create_task entity must look like TASK-<number>",
      };
    const lines = text.split(/\r?\n/u);
    const exists = lines.some((line) => {
      const match = line.match(/^##\s+([^\s:]+)/u);
      return match !== null && match[1] === entity;
    });
    // Creating the same task twice is a refusal, not a silent duplicate.
    if (exists) return { ok: false, code: "CONFLICT", message: `task already exists: ${entity}` };
    const fields = [`- **Status:** ${operation.status ?? "todo"}`];
    if (Array.isArray(operation.requirements) && operation.requirements.length > 0)
      fields.push(`- **Requirements:** ${[...new Set(operation.requirements)].sort().join(", ")}`);
    if (typeof operation.coverageScope === "string") fields.push(`- **Coverage scope:** ${operation.coverageScope}`);
    if (typeof operation.owner === "string" && operation.owner.trim())
      fields.push(`- **Owner:** ${operation.owner.trim()}`);
    if (typeof operation.description === "string" && operation.description.trim())
      fields.push(`- **Done When:** ${operation.description.trim()}`);
    const block = `## ${entity} — ${operation.subject.trim()}\n\n${fields.join("\n")}\n`;
    const body = text.length === 0 || text.endsWith("\n") ? text : `${text}\n`;
    return { ok: true, text: `${body}${body.length === 0 ? "" : "\n"}${block}` };
  }

  // The application writes owner and link replacements as their own operation
  // kinds; they land in the same canonical fields, so they share one writer.
  if (kind === "replace_task_owner" || kind === "replace_task_links") {
    return applyOperation(text, {
      ...operation,
      kind: "update_task",
      clearOwner: kind === "replace_task_owner" && operation.owner === null ? true : operation.clearOwner,
    });
  }
  if (kind === "update_task") {
    if (typeof operation.entity !== "string")
      return { ok: false, code: "INVALID_REQUEST", message: "update_task needs entity" };
    const lines = text.split(/\r?\n/u);
    const heading = lines.findIndex((line) => {
      const match = line.match(/^##\s+([^\s:]+)/u);
      return match !== null && match[1] === operation.entity;
    });
    if (heading < 0)
      return { ok: false, code: "VALIDATION_FAILED", message: `task heading not found: ${operation.entity}` };
    let end = lines.length;
    for (let index = heading + 1; index < lines.length; index += 1) {
      if (/^##\s+/u.test(lines[index])) {
        end = index;
        break;
      }
    }
    const FIELD_PREFIX = (name) =>
      new RegExp(`^([ ]{0,3}(?:[-*][ \t]+)?(?:\\*\\*)?[ \t]*${name}[ \t]*(?:\\*\\*)?[ \t]*:(?:\\*\\*)?)`, "u");
    const currentStatus = lines
      .slice(heading + 1, end)
      .map((line) => line.match(FIELD_PREFIX("Status")))
      .find((match) => match !== null);
    const current = currentStatus
      ? lines[heading + 1 + lines.slice(heading + 1, end).findIndex((line) => FIELD_PREFIX("Status").test(line))]
          .replace(FIELD_PREFIX("Status"), "")
          .replace(/[*\s]/gu, "")
      : null;
    if (
      typeof operation.expectedStatus === "string" &&
      current !== null &&
      current !== operation.expectedStatus
    )
      return {
        ok: false,
        code: "CONFLICT",
        message: `task status is ${current}, expected ${operation.expectedStatus}`,
      };
    const writeField = (name, value) => {
      const pattern = FIELD_PREFIX(name);
      const index = lines
        .slice(heading + 1, end)
        .findIndex((line) => pattern.test(line));
      if (index >= 0) {
        const at = heading + 1 + index;
        lines[at] = `${lines[at].match(pattern)[1]} ${value}`;
        return;
      }
      // Missing field: append after the whole task body (including multiline
      // Done When bullets) and before the trailing blank line, so the new
      // field does not become part of the Done When list.
      let at = end;
      while (at > heading + 1 && lines[at - 1].trim() === "") at -= 1;
      lines.splice(at, 0, `- **${name}:** ${value}`);
      end += 1;
    };
    if (typeof operation.status === "string") writeField("Status", operation.status);
    if (operation.clearOwner === true) writeField("Owner", "");
    else if (typeof operation.owner === "string") writeField("Owner", operation.owner.trim());
    if (typeof operation.description === "string") writeField("Done When", operation.description.trim());
    if (typeof operation.review === "string") writeField("Review", operation.review);
    if (Array.isArray(operation.refs))
      writeField("Refs", [...new Set(operation.refs.map((ref) => String(ref).trim()))].filter(Boolean).join(", "));
    if (Array.isArray(operation.dependsOn))
      writeField(
        "Depends On",
        [...new Set(operation.dependsOn.map((ref) => String(ref).trim()))].filter(Boolean).join(", ")
      );
    if (Array.isArray(operation.requirements))
      writeField(
        "Requirements",
        [...new Set(operation.requirements.map((ref) => String(ref).trim()))].filter(Boolean).join(", ")
      );
    if (Object.hasOwn(operation, "coverageScope")) writeField("Coverage scope", operation.coverageScope ?? "");
    return { ok: true, text: lines.join("\n") };
  }

  if (kind === "append_task_comment") {
    if (typeof operation.entity !== "string" || typeof operation.text !== "string")
      return { ok: false, code: "INVALID_REQUEST", message: "append_task_comment needs entity and text" };
    const body = operation.text.trim();
    if (!body) return { ok: false, code: "INVALID_REQUEST", message: "append_task_comment needs text" };
    const lines = text.split(/\r?\n/u);
    const heading = lines.findIndex((line) => {
      const match = line.match(/^##\s+([^\s:]+)/u);
      return match !== null && match[1] === operation.entity;
    });
    if (heading < 0)
      return { ok: false, code: "VALIDATION_FAILED", message: `task heading not found: ${operation.entity}` };
    let end = lines.length;
    for (let index = heading + 1; index < lines.length; index += 1) {
      if (/^##\s+/u.test(lines[index])) {
        end = index;
        break;
      }
    }
    const actor = typeof operation.actor === "string" && operation.actor.trim() ? operation.actor.trim() : "agent";
    const stamp = commentStamp(options.requestId);
    // The comment lives in the task block, so the registry stays the single store.
    let insertAt = end;
    while (insertAt > heading + 1 && lines[insertAt - 1].trim() === "") insertAt -= 1;
    lines.splice(insertAt, 0, "", `- **Comment (${actor}, ${stamp}):** ${body}`);
    return { ok: true, text: lines.join("\n") };
  }

  if (kind === "insert_at_eof") {
    if (typeof operation.text !== "string")
      return { ok: false, code: "INVALID_REQUEST", message: "insert_at_eof.text must be text" };
    return { ok: true, text: `${text}${text.length > 0 && !text.endsWith("\n") ? "\n" : ""}${operation.text}` };
  }
  if (kind === "replace_marked_region") {
    if (typeof operation.startMarker !== "string" || typeof operation.endMarker !== "string")
      return { ok: false, code: "INVALID_REQUEST", message: "replace_marked_region needs startMarker and endMarker" };
    if (typeof operation.content !== "string")
      return { ok: false, code: "INVALID_REQUEST", message: "replace_marked_region.content must be text" };
    const startIdx = text.indexOf(operation.startMarker);
    if (startIdx < 0)
      return { ok: false, code: "VALIDATION_FAILED", message: `start marker not found: ${operation.startMarker}` };
    const endIdx = text.indexOf(operation.endMarker, startIdx + operation.startMarker.length);
    if (endIdx < 0)
      return { ok: false, code: "VALIDATION_FAILED", message: `end marker not found: ${operation.endMarker}` };
    if (text.indexOf(operation.startMarker, startIdx + operation.startMarker.length) >= 0)
      return { ok: false, code: "CONFLICT", message: `duplicate start marker: ${operation.startMarker}` };
    const before = text.slice(0, startIdx + operation.startMarker.length);
    const after = text.slice(endIdx);
    return { ok: true, text: before + "\n" + operation.content + after };
  }
  if (kind === "replace_in_document") {
    const replacement = replaceOnce(text, operation.oldText, operation.newText ?? "", operation.replaceAll === true);
    if (!replacement.ok) return replacement;
    return { ok: true, text: replacement.text };
  }
  if (README_SECTION_EDITS.has(kind)) return applyReadmeSectionEdit(text, operation);
  const selector = operation.heading ?? operation.section;
  const selected = headingRange(text, selector);
  if (!selected) return { ok: false, code: "VALIDATION_FAILED", message: `heading not found: ${selector ?? "<missing>"}` };
  const sectionLines = selected.lines.slice(selected.start, selected.end);
  if (kind === "replace_section") {
    if (typeof operation.content !== "string")
      return { ok: false, code: "INVALID_REQUEST", message: "replace_section.content must be text" };
    const replacement = [selected.lines[selected.start], operation.content].filter((line) => line.length > 0).join("\n");
    return { ok: true, text: [...selected.lines.slice(0, selected.start), replacement, ...selected.lines.slice(selected.end)].join("\n") };
  }
  if (kind === "insert_after_heading" || kind === "append_to_section") {
    if (typeof operation.text !== "string")
      return { ok: false, code: "INVALID_REQUEST", message: `${kind}.text must be text` };
    const next = selected.lines.slice(selected.start, selected.end);
    const insertionIndex = kind === "insert_after_heading" ? 1 : next.length;
    next.splice(insertionIndex, 0, operation.text);
    return { ok: true, text: [...selected.lines.slice(0, selected.start), ...next, ...selected.lines.slice(selected.end)].join("\n") };
  }
  if (kind === "rename_heading") {
    if (typeof operation.newHeading !== "string" || operation.newHeading.trim() === "")
      return { ok: false, code: "INVALID_REQUEST", message: "newHeading must be non-empty" };
    const next = selected.lines.slice(selected.start, selected.end);
    const prefix = next[0].match(/^(#{1,6})\s+/u)?.[1] ?? "##";
    next[0] = `${prefix} ${operation.newHeading.trim()}`;
    return { ok: true, text: [...selected.lines.slice(0, selected.start), ...next, ...selected.lines.slice(selected.end)].join("\n") };
  }
  if (kind === "replace_in_section") {
    const replacement = replaceOnce(sectionLines.join("\n"), operation.oldText, operation.newText ?? "", operation.replaceAll === true);
    if (!replacement.ok) return replacement;
    return { ok: true, text: [...selected.lines.slice(0, selected.start), replacement.text, ...selected.lines.slice(selected.end)].join("\n") };
  }
  return { ok: false, code: "INVALID_REQUEST", message: `unsupported edit operation: ${operation.kind}` };
}

function diffPreview(before, after) {
  const beforeLines = before.toString("utf8").split(/\r?\n/u);
  const afterLines = after.toString("utf8").split(/\r?\n/u);
  const lines = ["--- before", "+++ after"];
  const max = Math.max(beforeLines.length, afterLines.length);
  for (let index = 0; index < max; index += 1) {
    const left = beforeLines[index];
    const right = afterLines[index];
    if (left === right) continue;
    if (left !== undefined) lines.push(`-${left}`);
    if (right !== undefined) lines.push(`+${right}`);
  }
  const raw = lines.join("\n");
  if (Buffer.byteLength(raw, "utf8") <= MAX_DIFF_BYTES) return { text: raw, truncated: false };
  return { text: raw.slice(0, MAX_DIFF_BYTES - 3) + "...", truncated: true };
}

export async function loadDocument(root, spec, document, allowMissing) {
  const resolved = documentAbsolute(root, spec, document);
  if (!resolved.ok) return resolved;
  const current = await readDocumentBytes(root, spec, document);
  if (!current.ok) {
    if (allowMissing && current.code === "DOC_NOT_FOUND")
      return { ...resolved, bytes: Buffer.alloc(0), sha256: sha256(Buffer.alloc(0)), missing: true };
    return current;
  }
  return { ...current, missing: false };
}

function markdownLinkTargets(text) {
  const links = [];
  const pattern = /\]\(\s*<?([^>\s)]+)(?:\s+[^)]*)?>?\s*\)/gu;
  for (const match of text.matchAll(pattern)) {
    const target = match[1];
    if (typeof target === "string" && target.length > 0)
      links.push({ target, line: text.slice(0, match.index).split(/\r?\n/u).length });
  }
  return links;
}

async function inboundDocumentLinks(root, spec, targetDocument) {
  const documents = DOCUMENT_KINDS.map((kind) => canonicalDocumentFilename(kind, spec)).filter(Boolean);
  const links = [];
  for (const document of documents) {
    const current = await loadDocument(root, spec, document, true);
    if (!current.ok) return current;
    if (current.bytes.length === 0) continue;
    for (const link of markdownLinkTargets(current.bytes.toString("utf8"))) {
      const targetPath = link.target.split("#", 1)[0].replace(/^\.\/+/u, "");
      if (targetPath === targetDocument) links.push({ document, target: link.target, line: link.line });
    }
  }
  return { ok: true, links };
}

function archivalReferences(graph, spec) {
  const nodeIds = new Set(graph.nodes.filter((node) => node.specSlug === spec).map((node) => node.canonicalId));
  return [
    ...new Set(
      graph.edges
        .filter((edge) => nodeIds.has(edge.to))
        .map((edge) => graph.nodes.find((node) => node.canonicalId === edge.from))
        .filter((node) => node && node.specSlug !== spec)
        .map((node) => node.canonicalId),
    ),
  ].sort();
}

export function publicOperationKind(operation) {
  switch (operation?.kind) {
    case "insert_at_eof":
    case "insert_after_heading":
    case "append_to_section":
      return "insert";
    case "replace_section":
    case "replace_in_section":
    case "replace_task_status":
    case "replace_document":
    case "replace_marked_region":
      return "replace";
    case "delete_document":
      return "delete";
    case "rename_document":
      return "rename";
    case "assemble_roadmap":
      return "replace";
    default:
      return "replace";
  }
}

function removeEntityBlock(text, node) {
  const lines = text.split(/\r?\n/u);
  const start = Math.max(0, (node.span?.startLine ?? 1) - 1);
  let end = start + 1;
  while (end < lines.length && !/^#{1,2}\s/u.test(lines[end])) end += 1;
  return [...lines.slice(0, start), ...lines.slice(end)].join("\n");
}

async function compileDeleteEntity({ graph, root, spec, input }) {
  const entity = typeof input.entity === "string" ? input.entity : "";
  const node = graph.nodes.find(
    (candidate) => candidate.specSlug === spec && (candidate.canonicalId === entity || candidate.localId === entity),
  );
  if (!node) return error("ENTITY_NOT_FOUND", `entity not found in ${spec}: ${entity}`);
  if (["DOCUMENT", "ROADMAP", "FILE"].includes(node.kind)) {
    return error("ENTITY_NOT_DELETABLE", `entity kind ${node.kind} cannot be deleted directly`);
  }
  const incident = graph.edges.filter((edge) =>
    (edge.from === node.canonicalId || edge.to === node.canonicalId) && edge.type !== "DECLARES");
  if (incident.length > 0 && input.forceDelete !== true) {
    return error("ENTITY_HAS_DEPENDENTS", `entity ${node.canonicalId} has ${incident.length} graph reference(s); pass forceDelete: true to remove it anyway`);
  }
  const document = String(node.span?.path ?? "").replace(`.specs/${spec}/`, "");
  if (document === "") return error("ENTITY_NOT_FOUND", `entity ${node.canonicalId} has no owning document`);
  const current = await loadDocument(root, spec, document, false);
  if (!current.ok) return error(current.code, current.message);
  let content;
  if (GHERKIN_DOCUMENT_KINDS.includes(node.documentKind)) {
    const parsed = parseGherkinDocument({ path: document, specSlug: spec, text: current.bytes.toString("utf8") });
    const target = node.kind === "SCENARIO"
      ? parsed.scenarios.find(({ localId }) => localId === node.localId)?.nameSpan
      : parsed.rules.find(({ localId }) => localId === node.localId)?.span;
    if (parsed.diagnostics.length || !target) return error("VALIDATION_FAILED", `cannot locate a valid range for ${entity}`);
    content = Buffer.concat([current.bytes.subarray(0, target.startOffset), current.bytes.subarray(target.endOffset)]).toString("utf8");
  } else {
    content = removeEntityBlock(current.bytes.toString("utf8"), node);
  }
  return { ok: true, operations: [{ kind: "replace_document", document, content }] };
}

export function operationForFacade(name, input, context = {}) {
  const spec = input.spec;
  if (typeof spec !== "string" || !isValidSpecSlug(spec))
    return error("PATH_FORBIDDEN", "spec must be a valid specification slug");
  const reason = typeof input.reason === "string" && input.reason.trim() ? input.reason : `spec_patch ${name}`;
  const document = input.doc ?? input.document;

  if (name === "amendRequirement") {
    if (typeof input.requirement !== "string" || typeof input.body !== "string")
      return error("INVALID_REQUEST", "amendRequirement requires requirement and body");
    return {
      spec,
      reason,
      operations: [
        {
          kind: "append_to_section",
          document: "FR.md",
          heading: input.requirement,
          text: input.body,
          expectedSha: typeof input.expectedSha === "string" ? input.expectedSha : undefined,
        },
      ],
    };
  }
  if (name === "setSpecStatus") {
    return {
      spec,
      reason,
      operations: [{ kind: "replace_spec_status", document: "README.md", status: input.status }],
    };
  }

  if (name === "deleteSpecDoc") {
    if (typeof document !== "string") return error("INVALID_REQUEST", "deleteSpecDoc requires doc");
    return {
      spec,
      reason,
      operations: [
        {
          kind: "delete_document",
          document,
          expectedSha: typeof input.expectedSha === "string" ? input.expectedSha : undefined,
        },
      ],
    };
  }
  if (name === "renameSpecDoc") {
    if (typeof document !== "string" || typeof input.newDoc !== "string")
      return error("INVALID_REQUEST", "renameSpecDoc requires doc and newDoc");
    return {
      spec,
      reason,
      operations: [{ kind: "rename_document", document, newDocument: input.newDoc }],
    };
  }

  if (name === "confirmTaskCreation") {
    if (typeof input.entity !== "string" || typeof input.subject !== "string")
      return error("INVALID_REQUEST", "confirmTaskCreation requires entity and subject");
    if (!Array.isArray(input.requirements) || input.requirements.length === 0)
      return error("INVALID_REQUEST", "confirmTaskCreation requires requirements");
    return {
      spec,
      reason,
      operations: [
        {
          kind: "create_task",
          document: "TASKS.md",
          entity: input.entity,
          subject: input.subject,
          requirements: input.requirements,
          coverageScope: input.coverageScope,
          owner: input.owner ?? null,
          description: input.description,
          status: input.status,
        },
      ],
    };
  }

  if (name === "addTaskComment") {
    if (typeof input.entity !== "string" || typeof input.text !== "string")
      return error("INVALID_REQUEST", "addTaskComment requires entity and text");
    if (!input.text.trim())
      return error("INVALID_REQUEST", "addTaskComment requires non-empty text");
    return {
      spec,
      reason,
      operations: [
        {
          kind: "append_task_comment",
          document: "TASKS.md",
          entity: input.entity,
          text: input.text,
          actor: input.actor,
        },
      ],
    };
  }

  if (name === "updateTask") {
    if (typeof input.entity !== "string")
      return error("INVALID_REQUEST", "updateTask requires entity");
    if (
      input.status === undefined &&
      input.owner === undefined &&
      input.description === undefined &&
      input.clearOwner !== true &&
      input.review === undefined &&
      input.refs === undefined &&
      input.dependsOn === undefined
    )
      return error("INVALID_REQUEST", "updateTask requires status, owner, description, review or links");
    return {
      spec,
      reason,
      operations: [
        {
          kind: "update_task",
          document: "TASKS.md",
          entity: input.entity,
          status: input.status,
          owner: input.owner,
          description: input.description,
          expectedStatus: input.expectedStatus,
          clearOwner: input.clearOwner,
          review: input.review,
          refs: input.refs,
          dependsOn: input.dependsOn,
        },
      ],
    };
  }

  if (name === "setEntityStatus") {
    if (typeof input.entity !== "string" || typeof input.status !== "string")
      return error("INVALID_REQUEST", "setEntityStatus requires entity and status");
    return {
      spec,
      reason,
      operations: [
        {
          kind: "replace_task_status",
          document: "TASKS.md",
          entity: input.entity,
          status: input.status,
        },
      ],
    };
  }

  if (name === "setRequirementMetadata") {
    const payload = input.metadata ?? input.contract;
    if (!isObject(payload) || typeof input.requirement !== "string")
      return error("INVALID_REQUEST", `${name} requires requirement and an object payload`);
    const validation = validateMetadata(payload);
    if (!validation.valid) {
      return error(
        "VALIDATION_FAILED",
        `invalid requirement metadata: ${validation.issues.map((i) => i.message).join(", ")}`,
        { findings: validation.issues },
      );
    }
    const rendered = "\n\nMetadata for " + input.requirement + ":\n\n```json\n" + JSON.stringify(payload, null, 2) + "\n```\n";
    return {
      spec,
      reason,
      operations: [
        {
          kind: "append_to_section",
          document: "FR.md",
          heading: input.requirement,
          text: rendered,
        },
      ],
    };
  }

  if (name === "addAcceptanceCriterion") {
    if (typeof input.requirement !== "string" || typeof input.criterion !== "string")
      return error("INVALID_REQUEST", "addAcceptanceCriterion requires requirement and criterion");
    if (criterionId(input.requirement, 1) === null)
      return error("INVALID_REQUEST", "addAcceptanceCriterion requires an existing FR-N or NFR-CATEGORY-N requirement");
    const taken = new Set(
      (context.criterionIds ?? [])
        .map((existing) => criterionParent(existing))
        .filter((parent) => parent?.parentLocalId === input.requirement)
        .map((parent) => parent.index),
    );
    let index = 1;
    while (taken.has(index)) index += 1;
    return {
      spec,
      reason,
      operations: [
        {
          kind: "insert_at_eof",
          document: "ACCEPTANCE_CRITERIA.md",
          text: `\n## ${criterionId(input.requirement, index)} — ${input.requirement}\n\n${input.criterion}\n`,
        },
      ],
    };
  }

  if (name === "addPhase") {
    if (typeof input.title !== "string" || input.title.trim() === "")
      return error("INVALID_REQUEST", "addPhase requires title");
    return {
      spec,
      reason,
      operations: [
        {
          kind: "insert_at_eof",
          document: "TASKS.md",
          text: `\n## Phase — ${input.title.trim()}\n`,
        },
      ],
    };
  }

  if (name === "addBacklogTask" || name === "registerIncidentBacklog") {
    // A task that cannot be traced is not created at all: an untraced
    // backlog entry is the bypass this gate exists to close. The plan names the
    // requirement the corpus has and a free task id, so replaying it succeeds;
    // on a scaffold it starts with the readiness steps instead.
    const subject = typeof (input.title ?? input.summary) === "string" ? input.title ?? input.summary : "Task";
    // A traced task is only an applicable plan once the ladder lets one exist;
    // below that the plan has to clear the rungs first, or replaying it would
    // only earn a different refusal.
    const admitsTask = context.readiness ? taskAdmissionBlockers(context.readiness).length === 0 : false;
    const fix =
      context.requirementId && admitsTask
        ? [
            confirmTaskStep(spec, {
              entity: context.taskId ?? "TASK-1",
              subject,
              requirements: [context.requirementId],
              reason: "create a traced task instead of a backlog entry",
            }),
          ]
        : context.readiness
          ? taskAdmissionFixSteps(spec, context.readiness)
          : [];
    return error("BACKLOG_FORBIDDEN", READINESS_REFUSALS.BACKLOG_FORBIDDEN, { intent: name, fix });
  }

  if (name === "createSpec") {
    if (typeof input.title === "string" && (/[\x00-\x1f\x7f]/u.test(input.title) || input.title.length > 200)) {
      return error("INVALID_REQUEST", "createSpec title must be a single line of at most 200 characters");
    }
    const title = typeof input.title === "string" && input.title.trim() ? input.title.trim() : spec;
    const docs = [];
    for (const kind of DOCUMENT_KINDS) {
      // DMN decisions have no scaffold template: a heading body is not a DMN
      // document, so the kind is skipped until an authored template lands.
      // BPMN receives a real XML template below.
      if (kind === "DMN_DECISIONS") continue;
      const document = canonicalDocumentFilename(kind, spec);
      if (!document) continue;
      const content = kind === "BPMN_PROCESS"
        ? bpmnProcessTemplate(spec)
        : GHERKIN_DOCUMENT_KINDS.includes(kind)
          ? `Feature: ${title.replace(/\s+/gu, " ")}\n`
          : YAML_DOCUMENT_KINDS.includes(kind)
            ? kind === "GLOSSARY"
              ? "schema: omp-spec-kit/glossary@1\nterms: {}\n"
              : "schema: omp-spec-kit/process-brief@1\n"
            : `# ${title}${kind === "SCHEMA" ? " Schema" : ""}\n\nStatus: DRAFT\n`;
      docs.push({ kind: "replace_document", document, content });
    }
    return { spec, reason, operations: docs };
  }

  if (name === "createRoadmap") {
    if (!spec.startsWith("roadmap-"))
      return error("INVALID_REQUEST", "createRoadmap requires a roadmap-* spec slug");
    const title = typeof input.title === "string" && input.title.trim() ? input.title.trim() : spec;
    const skeleton = `# ${title}\n\n> **Profile: roadmap**\n\n## Auto-assembled items\n\n<!-- roadmap:auto:start -->\n<!-- roadmap:auto:end -->\n`;
    return {
      spec,
      reason,
      operations: [{ kind: "replace_document", document: FIXED_DOCUMENT_FILES.ROADMAP, content: skeleton }],
    };
  }

  if (name === "assembleRoadmap") {
    if (!spec.startsWith("roadmap-"))
      return error("INVALID_REQUEST", "assembleRoadmap requires a roadmap-* spec slug");
    // The actual assembly happens in the compile method where the graph is
    // available; here we just signal the intent.
    return { spec, reason, operations: [{ kind: "assemble_roadmap", document: FIXED_DOCUMENT_FILES.ROADMAP }] };
  }

  return error("INVALID_REQUEST", `no operation compiler for ${name}`);
}

export class ProposalCompiler {
  constructor(root) {
    this.root = root;
  }

  async compile(input = {}, graph, context = {}) {
    const requestId = input.requestId;
    const spec = input.spec;
    const reason = input.reason;

    if (
      !requestIdWithinBounds(requestId) ||
      !reasonValid(reason) ||
      typeof spec !== "string" ||
      !isValidSpecSlug(spec)
    ) {
      return error("INVALID_REQUEST", "requestId, valid spec slug, and reason are required");
    }

    const intent = input.intent ?? "patch";

    // A layout transition is a write boundary, never a prerequisite to read.
    // Inspect the complete directory rather than the graph, which deliberately
    // does not parse old stories or use cases as active entities.
    const existingDirectory = await specificationDirectoryExists(this.root, spec);
    if (!existingDirectory.ok) return error(existingDirectory.code, existingDirectory.message);
    let sourceDirectory = null;
    let legacyFiles = [];
    let localizedFiles = [];
    let needsMigration = false;
    let scaffold = false;
    if (existingDirectory.exists) {
      sourceDirectory = await specificationDirectoryDigest(this.root, spec);
      if (!sourceDirectory.ok) return error(sourceDirectory.code, sourceDirectory.message);
      const paths = new Set(sourceDirectory.files.map(({ path }) => path));
      legacyFiles = sourceDirectory.files.filter(({ path }) => isLegacySpecificationDocument(path, spec));
      const storyPath = canonicalDocumentFilename("USER_STORIES", spec);
      const casePath = canonicalDocumentFilename("USE_CASES", spec);
      const canonicalPaths = new Set([storyPath, casePath].map((name) => `.specs/${spec}/${name}`));
      localizedFiles = [...new Set((graph.diagnostics ?? [])
        .filter((diagnostic) => diagnostic.code === "UNSUPPORTED_GHERKIN_DIALECT" && canonicalPaths.has(diagnostic.span?.path))
        .map((diagnostic) => diagnostic.span.path.slice(`.specs/${spec}/`.length)))];
      needsMigration = legacyFiles.length > 0 || !paths.has(storyPath) || !paths.has(casePath) || localizedFiles.length > 0;
      if (sourceDirectory.files.length === 0) scaffold = true;
      if (sourceDirectory.files.length === 1 && paths.has("README.md")) {
        const readme = await readDocumentBytes(this.root, spec, "README.md");
        scaffold = readme.ok && readme.bytes.toString("utf8") === `# ${spec}\n\nStatus: DRAFT\n`;
      }
    }
    if (intent !== "migrateSpec" && intent !== "archiveSpec" && needsMigration && !(intent === "createSpec" && scaffold)) {
      return error("VALIDATION_FAILED", "Migrate this specification through spec_patch intent migrateSpec before writing", {
        causeCode: legacyFiles.length ? "LEGACY_SPEC_LAYOUT" : localizedFiles.length ? "UNSUPPORTED_GHERKIN_DIALECT" : "INCOMPLETE_GHERKIN_PAIR",
        spec,
        paths: [...legacyFiles.map(({ path }) => path), ...localizedFiles],
        fix: [{ tool: "spec_documents", arguments: { action: "list", spec, includeSnapshot: true } }],
      });
    }
    if (intent === "migrateSpec") {
      if (!sourceDirectory || !needsMigration) return error("VALIDATION_FAILED", "specification does not need layout migration");
      if (typeof input.snapshot !== "string" || !/^[0-9a-f]{64}$/u.test(input.snapshot)) {
        return error("INVALID_REQUEST", "migration requires the specification snapshot from spec_documents list");
      }
      if (input.snapshot !== sourceDirectory.digest) return error("CONFLICT", "specification snapshot changed before migration");
      if (!Array.isArray(input.operations) || !input.operations.length ||
          input.operations.some((op) => op?.kind !== "replace_document")) {
        return error("INVALID_REQUEST", "migration requires replace_document operations");
      }
      if (Array.isArray(input.decisions) && input.decisions.length && context.hostedCoverage && !context.coverageOwner) {
        return error("PATH_FORBIDDEN", "migration decisions require the hosted project owner");
      }
      if (Array.isArray(input.repairs) && input.repairs.length && context.hostedCoverage && !context.coverageOwner) {
        return error("PATH_FORBIDDEN", "migration repairs require the hosted project owner");
      }
      if (Array.isArray(input.fieldDecisions) && input.fieldDecisions.length && context.hostedCoverage && !context.coverageOwner) {
        return error("PATH_FORBIDDEN", "migration field decisions require the hosted project owner");
      }
    }

    if (intent === "archiveSpec") {
      if (typeof input.repositoryRootFingerprint === "string" && input.repositoryRootFingerprint !== graph.fingerprint) {
        return error("CONFLICT", "repositoryRootFingerprint does not match the current graph snapshot", {
          causeCode: "REPOSITORY_ROOT_FINGERPRINT_MISMATCH",
        });
      }
      if (!graph.nodes.some((node) => node.specSlug === spec)) {
        return error("NOT_FOUND", `specification not found: ${spec}`);
      }
      const incomplete = (graph.specLayouts ?? []).filter((layout) => layout.indexComplete !== true);
      const incompleteSpecs = incomplete.map((layout) => layout.specSlug);
      const forced = input.force === true;
      if (incomplete.length && !forced) {
        return error("VALIDATION_FAILED", "cannot prove absence of inbound links while the specification graph is incomplete; pass force: true to archive with an explicit warning", {
          causeCode: "INCOMPLETE_SPEC_GRAPH",
          specs: incompleteSpecs,
          fix: [{
            tool: "spec_patch",
            arguments: {
              ...(typeof input.project === "string" && input.project.trim() !== "" ? { project: input.project } : {}),
              intent: "archiveSpec",
              spec,
              force: true,
              reason,
              requestId,
              dryRun: false,
            },
          }],
        });
      }
      const references = archivalReferences(graph, spec);
      if (references.length > 0) {
        return error("CONFLICT", `archival is blocked by ${references.length} live inbound reference(s)`, { references });
      }
      const source = await specificationDirectoryDigest(this.root, spec);
      if (!source.ok) return error(source.code, source.message);
      const normalizedOperations = [{ kind: "archive_spec", spec }];
      const warning = incomplete.length
        ? {
            code: "INCOMPLETE_SPEC_GRAPH",
            message: "The graph is incomplete; inbound references from incomplete specifications are unverified. The archive was forced by the owner.",
            specs: incompleteSpecs,
          }
        : null;
      const archive = {
        spec,
        sourceDigest: source.digest,
        fileCount: source.files.length,
        destination: `.${'specs'}/archive/${spec}`,
        ...(warning ? { warning } : {}),
      };
      const changes = source.files.map((file) => ({
        spec,
        document: file.path,
        migrationLegacy: isLegacySpecificationDocument(file.path, spec),
        beforeBytes: Buffer.alloc(0),
        afterBytes: Buffer.alloc(0),
        operation: { kind: "archive_document", document: file.path, spec },
        deleteAfter: true,
        destination: `.${'specs'}/archive/${spec}/${file.path}`,
        preview: {
          document: file.path,
          beforeSha256: file.sha256,
          afterSha256: null,
          unifiedDiff: `--- .${'specs'}/${spec}/${file.path}\n+++ .${'specs'}/archive/${spec}/${file.path}`,
          diffTruncated: false,
        },
      }));
      const proposalMaterial = {
        kind: "archive_spec",
        requestId,
        repositoryRootFingerprint: graph.fingerprint,
        spec,
        reason,
        normalizedOperations,
        archive,
      };
      const proposalSha256 = sha256(canonicalJson(proposalMaterial));
      return success({
        proposalHash: proposalSha256,
        spec,
        baseSnapshotSha256: graph.fingerprint,
        normalizedOperations,
        documents: changes.map((c) => c.preview),
        affectedNodeIds: graph.nodes
          .filter((node) => node.specSlug === spec)
          .map((node) => node.canonicalId)
          .sort(),
        findings: warning ? [{ ...warning, severity: "warning" }] : [],
        complete: true,
        changes,
        archive,
        kind: "archive",
      });
    }

    // The facade refusals name real ids: the requirement this corpus has and a
    // task id that is still free, so replaying a fix plan succeeds.
    const specNodes = graph.nodes.filter((node) => node.specSlug === spec);
    // Both requirement kinds are traceable, so a fix plan on an NFR-only corpus
    // names the requirement the specification actually has instead of nothing.
    const requirementNodes = specNodes.filter(
      (node) => node.kind === "FUNCTIONAL_REQUIREMENT" || node.kind === "NON_FUNCTIONAL_REQUIREMENT",
    );
    const firstRequirementId =
      (requirementNodes.find((node) => node.kind === "FUNCTIONAL_REQUIREMENT") ?? requirementNodes[0])?.localId ?? null;
    const usedTaskNumbers = new Set(
      specNodes.filter((node) => node.kind === "TASK").map((node) => Number(String(node.localId).slice("TASK-".length))),
    );
    let freeTaskNumber = 1;
    while (usedTaskNumbers.has(freeTaskNumber)) freeTaskNumber += 1;
    const facadeContext = {
      requirementId: firstRequirementId,
      taskId: `TASK-${freeTaskNumber}`,
      criterionIds: specNodes.filter((node) => node.kind === "ACCEPTANCE_CRITERION").map((node) => node.localId),
      readiness: specReadiness(graph, spec),
    };

    // An owner cannot confirm identifiers alone: every decision must carry a
    // plain-language line stating what the target says and what changes.
    function reviewBriefFinding(decisions, brief) {
      const ids = decisions.map((decision) => decision?.id).filter((id) => typeof id === "string");
      if (!Array.isArray(brief) || brief.length === 0) {
        return { message: "Every semantic decision needs a plain-language reviewBrief line per target", missing: ids };
      }
      const lines = new Map();
      for (const entry of brief) {
        if (!entry || typeof entry.id !== "string" || typeof entry.line !== "string") {
          return { message: "reviewBrief entries must be objects of {id, line}" };
        }
        lines.set(entry.id, entry.line.trim());
      }
      const missing = [];
      const shallow = [];
      for (const id of ids) {
        const line = lines.get(id) ?? "";
        if (line === "") { missing.push(id); continue; }
        const words = line.split(/\s+/u).filter((word) => /\p{L}{3,}/u.test(word));
        if (line === id || words.length < 3) shallow.push(id);
      }
      if (missing.length) return { message: "reviewBrief is missing a line for these targets", missing };
      if (shallow.length) return { message: "reviewBrief lines must explain the target, not restate its identifier", shallow };
      return null;
    }

    let rawOperations;
    if (intent === "reviewSemantic") {
      if (Array.isArray(input.decisions) && input.decisions.length) {
        const briefProblem = reviewBriefFinding(input.decisions, input.reviewBrief);
        if (briefProblem) {
          return error("REVIEW_BRIEF_REQUIRED", briefProblem.message, {
            causeCode: "REVIEW_BRIEF_REQUIRED",
            missing: briefProblem.missing ?? [],
            shallow: briefProblem.shallow ?? [],
          });
        }
      }
      if (!context.hostedCoverage || !context.coverageOwner || !context.guidePrincipal) {
        return error("PATH_FORBIDDEN", "Semantic review decisions require an authenticated hosted project owner");
      }
      const readme = await readDocumentBytes(this.root, spec, "README.md");
      if (!readme.ok) return error("PATH_FORBIDDEN", "The specification README is required to record semantic review");
      const files = await readRepositorySpecs({ root: this.root });
      if (files.error) return error("SEMANTIC_REVIEW_UNAVAILABLE", "specification source could not be read");
      const scope = { project: context.project, spec, topic: context.guideTopic ?? null };
      const reviewed = approveSemanticReviews({ graph, files: files.files, spec, previous: context.trustedSemanticMap ?? null,
        decisions: input.decisions, scope, reviewer: context.guidePrincipal });
      if (!reviewed.ok) return error("VALIDATION_FAILED", reviewed.message);
      let content;
      try { content = replaceSemanticReviewRegion(readme.bytes.toString("utf8"), reviewed.map); }
      catch (caught) { return error("SEMANTIC_REVIEW_PROTECTED", caught.message); }
      rawOperations = [{ kind: "replace_document", document: "README.md", content }];
    } else if (intent === "approveBddCoverage") {
      if (!context.coverageOwner) return error("BDD_COVERAGE_PROTECTED", "Approval requires the hosted project owner");
      if ((input.dryRun === false || input.repositoryRootFingerprint !== undefined) &&
          input.repositoryRootFingerprint !== graph.fingerprint) {
        return error("CONFLICT", "Preview coverage approval and pass its current baseGenerationSha256 as repositoryRootFingerprint");
      }
      const approved = approvedCoverageMap(input.map, graph, spec);
      if (approved.problem) return error("VALIDATION_FAILED", approved.problem);
      const current = await readDocumentBytes(this.root, spec, FIXED_DOCUMENT_FILES.ACCEPTANCE_CRITERIA);
      if (!current.ok) return error(current.code, current.message);
      rawOperations = [{
        kind: "replace_document", document: FIXED_DOCUMENT_FILES.ACCEPTANCE_CRITERIA,
        expectedSha: current.sha256,
        content: replaceCoverageRegion(current.bytes.toString("utf8"), approved.map),
      }];
    } else if (intent === "deleteEntity") {
      const compiled = await compileDeleteEntity({ graph, root: this.root, spec, input });
      if (compiled.ok === false) return compiled;
      rawOperations = compiled.operations;
    } else if (intent === "patch" || intent === "migrateSpec") {
      if (typeof input.repositoryRootFingerprint === "string" && input.repositoryRootFingerprint !== graph.fingerprint) {
        return error("CONFLICT", "repositoryRootFingerprint does not match the current graph snapshot", {
          causeCode: "REPOSITORY_ROOT_FINGERPRINT_MISMATCH",
        });
      }
      if (!Array.isArray(input.operations) || input.operations.length === 0) {
        return error("INVALID_REQUEST", "operations array is required and must not be empty");
      }
      rawOperations = input.operations;
    } else if (intent === "createSpec") {
      const existing = await specificationDirectoryExists(this.root, spec);
      if (!existing.ok) return error(existing.code, existing.message);
      if (existing.exists && !scaffold) return error("CONFLICT", `specification already exists: ${spec}`);
      const compiled = operationForFacade("createSpec", input);
      if (compiled.ok === false) return compiled;
      rawOperations = existing.exists && sourceDirectory.files.some(({ path }) => path === "README.md")
        ? compiled.operations.filter((operation) => operation.document !== "README.md")
        : compiled.operations;
    } else {
      const compiled = operationForFacade(intent, input, facadeContext);
      if (compiled.ok === false) return compiled;
      rawOperations = compiled.operations;
    }

    // ---- Task admission (compiler stage) ----
    // A task exists only inside a specification that is actually assembled. The
    // verdict and both refusals come from the kernel readiness function, so the
    // preview, the write and every transport answer with the same plan.
    const readiness = specReadiness(graph, spec);
    const readinessIndex = READINESS_LEVELS.indexOf(readiness.level);
    const requirementIds = new Set(
      graph.nodes
        .filter(
          (node) =>
            node.specSlug === spec &&
            (node.kind === "FUNCTIONAL_REQUIREMENT" || node.kind === "NON_FUNCTIONAL_REQUIREMENT"),
        )
        .map((node) => node.localId)
        .filter((id) => typeof id === "string" && id !== ""),
    );
    // A proposal may define what it references in the same call (add an FR and
    // the task that implements it); those ids are not in the snapshot yet.
    const proposalDefinedIds = new Set();
    for (const rawOperation of rawOperations) {
      if (!rawOperation) continue;
      if (typeof rawOperation.entity === "string" && rawOperation.entity.trim() !== "")
        proposalDefinedIds.add(rawOperation.entity.trim());
      // The kernel accepts ATX and Setext level-two headings alike, so a
      // requirement defined in the same proposal is a definition in either form.
      for (const field of [rawOperation.text, rawOperation.content, rawOperation.newText]) {
        if (typeof field !== "string") continue;
        for (const { heading } of levelTwoHeadings(field)) {
          const id = /^([^\s:]+)/u.exec(heading.rawText ?? "")?.[1];
          if (id) proposalDefinedIds.add(id);
        }
      }
    }
    const taskCreations = rawOperations
      .map((rawOperation) => normalizeOperation(rawOperation))
      .filter(
        (operation) =>
          operation?.kind === "create_task" &&
          typeof operation.entity === "string" &&
          operation.entity.trim() !== "",
      );
    const writesFunctionalRequirements = rawOperations
      .map((rawOperation) => normalizeOperation(rawOperation))
      .some(
        (operation) =>
          operation !== null &&
          operation.document === "FR.md" &&
          [operation.text, operation.content, operation.newText].some(
            (field) => typeof field === "string" && /^#{2}\s*FR-/mu.test(field),
          ),
      );
    if (
      writesFunctionalRequirements &&
      readiness.blockers.some((entry) => entry.code === "NO_REQUIREMENTS_DOC")
    ) {
      return error("REQUIREMENTS_DOC_REQUIRED", READINESS_REFUSALS.REQUIREMENTS_DOC_REQUIRED, {
        spec,
        blockers: readiness.blockers,
        fix: taskAdmissionFixSteps(spec, readiness),
      });
    }
    if (taskCreations.length > 0) {
      if (taskAdmissionBlockers(readiness).length > 0 || readinessIndex < READINESS_LEVELS.indexOf("L3")) {
        return error("SPEC_NOT_READY", READINESS_REFUSALS.SPEC_NOT_READY, {
          spec,
          level: readiness.level,
          blockers: taskAdmissionBlockers(readiness),
          fix: taskAdmissionFixSteps(spec, readiness),
        });
      }
      for (const operation of taskCreations) {
        const declared = Array.isArray(operation.requirements)
          ? operation.requirements.filter((requirement) => typeof requirement === "string" && requirement.trim() !== "")
          : [];
        const traced = declared.some(
          (requirement) =>
            requirementIds.has(requirement) ||
            proposalDefinedIds.has(requirement) ||
            (requirement.startsWith(`${spec}:`) && requirementIds.has(requirement.slice(spec.length + 1))),
        );
        if (!traced) {
          const firstRequirement = [...requirementIds].sort()[0] ?? "FR-1";
          return error("TASK_NOT_TRACEABLE", READINESS_REFUSALS.TASK_NOT_TRACEABLE, {
            spec,
            entity: operation.entity,
            blockers: [],
            fix: [
              confirmTaskStep(spec, {
                entity: operation.entity,
                subject: operation.subject,
                requirements: [firstRequirement],
                reason: `trace ${operation.entity} to an existing requirement`,
              }),
            ],
          });
        }
      }
    }

    // A raw operation may not introduce a task definition: the canonical
    // intent is the only writer. This runs before reference resolution so the
    // caller sees the bypass code, not a downstream dangling-reference failure.
    const knownTaskIds = new Set(
      graph.nodes.filter((node) => node.specSlug === spec && node.kind === "TASK").map((node) => node.localId),
    );
    const rawTaskIntroductions = [];
    for (const rawOperation of rawOperations) {
      const operation = normalizeOperation(rawOperation);
      if (!operation || operation.document !== "TASKS.md") continue;
      if (CANONICAL_TASK_OPERATION_KINDS.has(operation.kind)) continue;
      rawTaskIntroductions.push(...introducedTaskIds(operation, knownTaskIds));
    }
    if (rawTaskIntroductions.length > 0) {
      return error("TASK_DOCUMENT_BYPASS", READINESS_REFUSALS.TASK_DOCUMENT_BYPASS, {
        spec,
        document: "TASKS.md",
        tasks: [...new Set(rawTaskIntroductions)].sort(),
        // AC-3.1: the fix names the canonical create_task operation.
        fix: [
          specPatchStep(spec, "create the task through the canonical operation", [
            {
              kind: "create_task",
              document: "TASKS.md",
              entity: [...new Set(rawTaskIntroductions)].sort()[0],
              subject: "Task subject",
              requirements: [[...requirementIds].sort()[0] ?? "FR-1"],
            },
          ]),
        ],
      });
    }

    // Every reference field a proposal writes must point at an entity the
    // corpus actually has. The kernel would otherwise store the id as prose,
    // and the dangling edge would surface only later — or never, for fields
    // whose edges nobody reads. Task links, requirement links and design-level
    // references (AC, DECISION, USER_STORY, SCENARIO, USE_CASE, ...) all pass
    // through the same resolution.
    const canonicalIds = new Set(graph.nodes.map((node) => node.canonicalId));
    const localIdsBySpec = new Map();
    const specsByLocalId = new Map();
    for (const node of graph.nodes) {
      if (typeof node.localId !== "string" || node.localId === "") continue;
      let localSet = localIdsBySpec.get(node.specSlug);
      if (!localSet) {
        localSet = new Set();
        localIdsBySpec.set(node.specSlug, localSet);
      }
      localSet.add(node.localId);
      let slugSet = specsByLocalId.get(node.localId);
      if (!slugSet) {
        slugSet = new Set();
        specsByLocalId.set(node.localId, slugSet);
      }
      slugSet.add(node.specSlug);
    }
    const LINK_ARRAY_FIELDS = ["requirements", "refs", "dependsOn", "implements", "covers", "related"];
    // Same allowlist the kernel parser uses for structured reference fields,
    // so the guard and the edge builder cannot disagree about what a link is.
    const REFERENCE_FIELD_LINE =
      /^ {0,3}(?:[-*][ \t]+)?(?:\*\*)?(Refs|Related|Covers|Implements|Depends On|Requirements)(?:\*\*)?[ \t]*:[ \t]*(?:\*\*)?(.+)$/u;
    const ownLocalIds = new Set(localIdsBySpec.get(spec) ?? []);
    // A proposal may define what it references in the same call (add an FR and
    // a task that implements it). Those ids are not in the pre-write snapshot,
    // so they are collected from the operations themselves.
    for (const rawOperation of rawOperations) {
      if (!rawOperation) continue;
      if (typeof rawOperation.entity === "string" && rawOperation.entity.trim() !== "")
        ownLocalIds.add(rawOperation.entity.trim());
      // The kernel treats ATX and Setext level-two headings as the same
      // definition, so a proposal that defines its own reference in either
      // form must resolve here.
      for (const field of [rawOperation.text, rawOperation.content, rawOperation.newText]) {
        if (typeof field !== "string") continue;
        for (const { heading } of levelTwoHeadings(field)) {
          const id = /^([^\s:]+)/u.exec(heading.rawText ?? "")?.[1];
          if (id) ownLocalIds.add(id);
        }
      }
    }
    // Lines already present in the document are not this write's business: an
    // old dangling reference must not block an unrelated edit of the same file.
    const currentDocumentLines = new Map();
    const existingLinesOf = async (document) => {
      if (typeof document !== "string" || document === "") return null;
      if (currentDocumentLines.has(document)) return currentDocumentLines.get(document);
      const read = await readDocumentBytes(this.root, spec, document);
      const lines =
        read && read.ok !== false && read.bytes
          ? new Set(Buffer.from(read.bytes).toString("utf8").split(/\r?\n/u))
          : null;
      currentDocumentLines.set(document, lines);
      return lines;
    };
    const writtenTargets = new Set();
    const addTarget = (value) => {
      if (typeof value !== "string") return;
      for (const token of value.split(/[,;\s]+/u)) {
        const cleaned = token.replace(/[*`]/gu, "").replace(/[.,;:)\]]+$/u, "").trim();
        if (cleaned === "" || /^none$/iu.test(cleaned)) continue;
        const target = extractReferenceTarget(cleaned);
        if (target === null) continue;
        writtenTargets.add(target.target);
      }
    };
    for (const rawOperation of rawOperations) {
      if (!rawOperation) continue;
      for (const field of LINK_ARRAY_FIELDS) {
        const value = rawOperation[field];
        if (Array.isArray(value)) for (const entry of value) addTarget(entry);
        else if (typeof value === "string") addTarget(value);
      }
      const existingLines = await existingLinesOf(rawOperation.document);
      for (const field of [rawOperation.text, rawOperation.content, rawOperation.newText]) {
        if (typeof field !== "string") continue;
        // Fenced content is sample code and documentation, not corpus edges:
        // the kernel skips it when it builds references, and a guard that read
        // it would refuse legitimate examples. Fences close only with the same
        // character, at least as long as the opener.
        let fence = null;
        for (const line of field.split(/\r?\n/u)) {
          const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line);
          if (fence === null) {
            if (marker) {
              fence = { char: marker[1][0], length: marker[1].length };
              continue;
            }
            if (existingLines?.has(line)) continue;
            const match = line.match(REFERENCE_FIELD_LINE);
            if (match) addTarget(match[2]);
            continue;
          }
          if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length) fence = null;
        }
      }
    }
    // Intents that name one entity directly (amend requirement, acceptance
    // criterion, metadata) must name one that exists even when the id never
    // reaches a reference line.
    if (typeof input.requirement === "string" && input.requirement.trim())
      addTarget(input.requirement.trim());
    const dangling = [];
    for (const target of writtenTargets) {
      if (canonicalIds.has(target) || ownLocalIds.has(target)) continue;
      if (target.includes(":")) {
        const [targetSpec, targetLocalId] = target.split(":", 2);
        if (targetSpec === spec && ownLocalIds.has(targetLocalId)) continue;
        dangling.push({ target, reason: "MISSING" });
        continue;
      }
      const otherSpecs = [...(specsByLocalId.get(target) ?? [])].sort();
      dangling.push({ target, reason: otherSpecs.length > 0 ? "CROSS_SPEC" : "MISSING", candidates: otherSpecs });
    }
    if (dangling.length > 0) {
      const findingFor = (entry) => {
        if (/^(?:FR(?:-[A-Z0-9]+)?|NFR(?:-[A-Z0-9]+)?)-\d+$/u.test(entry.target))
          return {
            code: "REQUIREMENT_NOT_FOUND",
            message: `requirement ${entry.target} does not exist in this specification`,
            requirement: entry.target,
          };
        if (/^TASK-\d+$/u.test(entry.target))
          return {
            code: "TASK_NOT_FOUND",
            message: `task ${entry.target} does not exist in this specification`,
            task: entry.target,
          };
        if (entry.reason === "CROSS_SPEC")
          return {
            code: "UNQUALIFIED_CROSS_SPEC_REFERENCE",
            message: `${entry.target} exists only in another specification; qualify it as <spec-slug>:${entry.target}`,
            reference: entry.target,
            candidates: entry.candidates.slice(0, 16).map((slug) => `${slug}:${entry.target}`),
          };
        return {
          code: "REFERENCE_NOT_FOUND",
          message: `reference ${entry.target} does not exist anywhere in the corpus`,
          reference: entry.target,
        };
      };
      const unknown = dangling.map((entry) => entry.target);
      const known = [...(localIdsBySpec.get(spec) ?? [])].sort().slice(0, 20);
      return error(
        "VALIDATION_FAILED",
        `unknown reference ids: ${[...new Set(unknown)].join(", ")}; read the corpus first ` +
          `(spec_entities) and reference ids that exist${known.length > 0 ? `, for example ${known.join(", ")}` : ""}`,
        { findings: dangling.map(findingFor) }
      );
    }

    const normalizedOperations = [];
    const documents = new Map();
    const addChange = (document, beforeBytes, afterBytes, operation, deleteAfter = false, beforeMissing = false) => {
      const diff = diffPreview(beforeBytes, afterBytes);
      const preview = {
        document,
        beforeSha256: sha256(beforeBytes),
        afterSha256: deleteAfter ? null : sha256(afterBytes),
        unifiedDiff: diff.text,
        diffTruncated: diff.truncated,
      };
      normalizedOperations.push({ ...operation });
      documents.set(document, { spec, document, beforeBytes, afterBytes, operation, deleteAfter, beforeMissing, preview });
    };

    for (const rawOperation of rawOperations) {
      const operation = normalizeOperation(rawOperation);
      if (!operation || typeof operation.document !== "string")
        return error("INVALID_REQUEST", "every operation needs a document");
      if (operation.spec !== undefined && operation.spec !== spec)
        return error("INVALID_REQUEST", "mixed-spec operations are forbidden");
      const typed = operation.kind === "create_user_story" || operation.kind === "create_use_case";
      const priorChange = documents.get(operation.document);
      const priorTyped = priorChange && ["create_user_story", "create_use_case"].includes(priorChange.operation.kind);
      // A single text edit may precede typed creations in the same feature
      // file. Keeping that order prevents text from rewriting a newly created
      // entity after its typed payload was validated.
      const priorTextEdit = priorChange && ["replace_document", "replace_marked_region", "insert_at_eof",
        "replace_section", "insert_after_heading", "append_to_section", "replace_in_section", "rename_heading"]
        .includes(priorChange.operation.kind);
      if (priorTyped && !typed)
        return error("INVALID_REQUEST", "text edits to a feature document must precede typed creations in the same proposal");
      if (priorChange && !(typed && (priorTyped || priorTextEdit)))
        return error("INVALID_REQUEST", "duplicate document target: " + operation.document);
      const secretCategory = detectSecret(operation.content) ?? detectSecret(operation.text) ?? detectSecret(operation.newText) ??
        (typed ? detectSecret(JSON.stringify({ entity: operation.entity, featureBackground: operation.featureBackground })) : null);
      if (secretCategory) {
        return error("VALIDATION_FAILED", `proposed edit contains secret-like content: ${secretCategory}`);
      }
      if (operation.kind === "rename_document") {
        if (
          typeof operation.newDocument !== "string" ||
          operation.newDocument === operation.document ||
          documents.has(operation.newDocument)
        )
          return error("INVALID_REQUEST", "rename_document needs a distinct newDocument");
        const current = await loadDocument(this.root, spec, operation.document, false);
        if (!current.ok) return error(current.code, current.message);
        const expectedSha = operation.expectedDocumentSha256 ?? operation.expectedSha;
        if (typeof expectedSha === "string" && expectedSha.length > 0 && current.sha256 !== expectedSha) {
          return error("CONFLICT", `document ${operation.document} hash ${current.sha256} does not match expectedSha ${expectedSha}`);
        }
        const target = await loadDocument(this.root, spec, operation.newDocument, true);
        if (!target.ok) return error(target.code, target.message);
        if (target.bytes.length > 0)
          return error("CONFLICT", `rename target already exists: ${operation.newDocument}`);
        const inbound = await inboundDocumentLinks(this.root, spec, operation.document);
        if (!inbound.ok) return error(inbound.code, inbound.message);
        if (inbound.links.length > 0)
          return error("CONFLICT", "rename would break inbound Markdown links", { inboundLinks: inbound.links });
        addChange(operation.document, current.bytes, Buffer.alloc(0), operation, true, false);
        addChange(operation.newDocument, Buffer.alloc(0), current.bytes, {
          kind: "replace_document",
          document: operation.newDocument,
          content: current.bytes.toString("utf8"),
        }, false, target.missing === true);
        continue;
      }
      if (operation.kind === "assemble_roadmap") {
        // Graph-derived assembly: load current ROADMAP.md, run the pure
        // assembler, and use the merged content directly.
        const current = await loadDocument(this.root, spec, operation.document, true);
        if (!current.ok) return error(current.code, current.message);
        const docText = current.bytes.toString("utf8");
        const assembled = assembleRoadmapContent(graph, spec, docText);
        if (!assembled.ok) return error(assembled.code, assembled.message);
        const newline = docText.includes("\r\n") ? "\r\n" : "\n";
        const transformedText = newline === "\n" ? assembled.content : assembled.content.replace(/\r?\n/gu, newline);
        addChange(operation.document, current.bytes, Buffer.from(transformedText, "utf8"), operation, false, current.missing === true);
        continue;
      }
      const current = await loadDocument(this.root, spec, operation.document, operation.kind === "replace_document");
      if (!current.ok) return error(current.code, current.message);
      const expectedSha = operation.expectedDocumentSha256 ?? operation.expectedSha;
      if (typeof expectedSha === "string" && expectedSha.length > 0 && current.sha256 !== expectedSha) {
        return error("CONFLICT", `document ${operation.document} hash ${current.sha256} does not match expectedSha ${expectedSha}`);
      }
      const intermediateBytes = priorChange?.afterBytes ?? current.bytes;
      const transformed = typed
        ? applyTypedGherkinCreate({ operation, currentText: intermediateBytes.toString("utf8"), spec })
        : applyOperation(intermediateBytes.toString("utf8"), operation, { requestId: input.requestId });
      if (!transformed.ok) return error(transformed.code, transformed.message, { document: operation.document });
      const newline = current.bytes.toString("utf8").includes("\r\n") ? "\r\n" : "\n";
      // README replacement supplies exact bytes. Rewriting its newlines would
      // also rewrite the protected review section and reject an innocent edit.
      const transformedText = typed || operation.kind === "replace_spec_status" ||
        (operation.document === "README.md" && README_EXACT_EDITS.has(operation.kind)) || newline === "\n"
        ? transformed.text : transformed.text.replace(/\r?\n/gu, newline);
      addChange(operation.document, current.bytes, Buffer.from(transformedText, "utf8"), operation, transformed.delete === true, current.missing === true);
    }

    let migration = null;
    let repositorySnapshot = null;
    if (intent === "migrateSpec") {
      const storyPath = canonicalDocumentFilename("USER_STORIES", spec);
      const casePath = canonicalDocumentFilename("USE_CASES", spec);
      if (!documents.has(storyPath) || !documents.has(casePath)) {
        return error("INVALID_REQUEST", "migration must supply both canonical Gherkin documents");
      }
      const sources = [];
      const requiredNames = new Set([...legacyFiles.map(({ path }) => path), storyPath, casePath]);
      const requestedNames = new Set((Array.isArray(input.mapping) ? input.mapping : []).map((entry) => entry?.sourceDocument));
      for (const file of sourceDirectory.files) {
        if (!requiredNames.has(file.path) && !requestedNames.has(file.path)) continue;
        const legacy = isLegacySpecificationDocument(file.path, spec);
        const current = await readDocumentBytes(this.root, spec, file.path, { allowLegacy: legacy });
        if (!current.ok) return error(current.code, current.message);
        let text;
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(current.bytes); }
        catch { return error("VALIDATION_FAILED", `migration source is not UTF-8: ${file.path}`); }
        sources.push({ document: file.path, sha256: current.sha256, text, required: requiredNames.has(file.path) });
        if (legacy) {
          addChange(file.path, current.bytes, Buffer.alloc(0), { kind: "delete_document", document: file.path }, true, false);
          documents.get(file.path).migrationLegacy = true;
          documents.get(file.path).preview.afterSha256 = null;
        }
      }
      const targets = [storyPath, casePath].map((document) => ({
        document, text: documents.get(document).afterBytes.toString("utf8"),
      }));
      repositorySnapshot = await readRepositorySpecs({ root: this.root });
      if (repositorySnapshot.error) return error("PATH_FORBIDDEN", "specification repository could not be read");
      migration = validateMigration({ spec, sources, targets, mapping: input.mapping, decisions: input.decisions, fieldDecisions: input.fieldDecisions, repairs: input.repairs, repositoryFiles: repositorySnapshot.files });
      if (!migration.ok) return error("VALIDATION_FAILED", migration.message, { causeCode: "MIGRATION_MAPPING_INVALID" });
      // A durable preservation receipt is only issued after provenance for
      // every target has been proven. Until that proof is available, refuse
      // the exemption rather than trusting a caller-supplied flag.
      migration.preservationOnly = false;
    }

    // ---- Raw-path gates (compiler stage) ----
    // DEC-2: one place decides. Both transports reach this method, so a hook
    // never needs a second implementation of the cycle.
    const tasksDocument = documents.get("TASKS.md");
    if (tasksDocument) {
      const operation = tasksDocument.operation;
      const allowedEntity = CANONICAL_TASK_OPERATION_KINDS.has(operation?.kind) ? operation.entity ?? null : null;
      const beforeTasks = taskBlocks(tasksDocument.beforeBytes.toString("utf8"));
      const afterTasks = taskBlocks(tasksDocument.afterBytes.toString("utf8"));
      // AC-3.1 refuses an inserted task heading, not an annotation written
      // inside an existing definition: only ids absent from the snapshot count.
      const touched = new Set([...afterTasks.keys()].filter((id) => !beforeTasks.has(id)));
      if (allowedEntity !== null) touched.delete(allowedEntity);
      if (touched.size > 0) {
        return error("TASK_DOCUMENT_BYPASS", READINESS_REFUSALS.TASK_DOCUMENT_BYPASS, {
          spec,
          document: "TASKS.md",
          tasks: [...touched].sort(),
          fix: [
            specPatchStep(spec, "create the task through the canonical operation", [
              {
                kind: "create_task",
                document: "TASKS.md",
                entity: [...touched].sort()[0],
                subject: "Task subject",
                requirements: [requirementIds.values().next().value ?? "FR-1"],
              },
            ]),
          ],
        });
      }
    }

    const snapshot = repositorySnapshot ?? await readRepositorySpecs({ root: this.root });
    if (snapshot.error) return error("PATH_FORBIDDEN", "specification repository could not be read");
    const prefix = `.specs/${spec}/`;
    const replacements = new Map();
    for (const change of documents.values()) {
      const key = `.${'specs'}/${change.spec}/${change.document}`;
      replacements.set(key, change.deleteAfter ? null : change.afterBytes);
    }
    let resultingFiles = snapshot.files
      .filter((file) => !replacements.has(file.path))
      .concat([...replacements.entries()].filter(([, bytes]) => bytes !== null).map(([path, bytes]) => ({ path, bytes })))
      .sort((left, right) => left.path.localeCompare(right.path));
    const readmePath = `${prefix}README.md`;
    const reviewSection = (files) => semanticReviewRegion(Buffer.from(files.find((file) => file.path === readmePath)?.bytes ?? "").toString("utf8")).material;
    if (intent !== "reviewSemantic" && reviewSection(snapshot.files) !== reviewSection(resultingFiles)) {
      return error("SEMANTIC_REVIEW_PROTECTED", "Only an authenticated owner may change the semantic review record");
    }
    if (!resultingFiles.some(({ path }) => path === `${prefix}${canonicalDocumentFilename("USER_STORIES", spec)}`) ||
        !resultingFiles.some(({ path }) => path === `${prefix}${canonicalDocumentFilename("USE_CASES", spec)}`) ||
        resultingFiles.some(({ path }) => path.startsWith(prefix) && isLegacySpecificationDocument(path.slice(prefix.length), spec))) {
      return error("VALIDATION_FAILED", "the resulting specification must contain exactly the canonical Gherkin pair", { causeCode: "INCOMPLETE_GHERKIN_PAIR" });
    }
    const criteriaPath = `${prefix}${FIXED_DOCUMENT_FILES.ACCEPTANCE_CRITERIA}`;
    const coverage = (files) => coverageRegion(Buffer.from(files.find(({ path }) => path === criteriaPath)?.bytes ?? "").toString("utf8"));
    const beforeCoverage = coverage(snapshot.files);
    const afterCoverage = coverage(resultingFiles);
    if (intent !== "approveBddCoverage" && beforeCoverage.material !== afterCoverage.material) {
      return error("BDD_COVERAGE_PROTECTED", "Only approveBddCoverage can change the approved coverage section");
    }
    const baseline = buildKernelGraph({ files: snapshot.files });
    let resulting = buildKernelGraph({ files: resultingFiles });
    const graphErrors = blockingGraphErrors(baseline, resulting, spec);
    if (graphErrors.length) {
      const findings = graphErrors
        .map((diagnostic) => ({
          code: diagnostic.code,
          ...(diagnostic.span?.path ? { path: diagnostic.span.path } : {}),
          message: diagnostic.message ?? diagnostic.code,
        }))
        .sort((left, right) => (left.path ?? "").localeCompare(right.path ?? "") || left.code.localeCompare(right.code));
      return error("VALIDATION_FAILED", "resulting specification graph is invalid", { findings });
    }

    // Diagnostics are compared by identity (code + offending content), not by
    // count: repairing N violations while introducing N different ones must
    // still fail. Rename pairs are normalized so a pure rename does not re-key
    // pre-existing diagnostics onto the new path.
    const renamePairs = new Map();
    for (const change of documents.values()) {
      if (change.operation?.kind === "rename_document" && typeof change.operation.newDocument === "string") {
        const oldKey = `.${'specs'}/${change.spec}/${change.operation.document}`;
        const newKey = `.${'specs'}/${change.spec}/${change.operation.newDocument}`;
        renamePairs.set(newKey, oldKey);
      }
    }
    const currentApprovedCoverage = async () => context.hostedCoverage
      ? (context.bddAuthorityChecked === true ? context.trustedBddMap ?? null : beforeCoverage.map)
      : await localApprovedCoverage(this.root, spec);
    if (intent !== "createSpec" && intent !== "migrateSpec") {
      const before = new Set(baseline.graph.nodes.filter((node) => node.specSlug === spec &&
        (node.kind === "USER_STORY" || node.kind === "USE_CASE")).map((node) => node.canonicalId));
      const typedCreations = new Set(rawOperations.filter((op) =>
        op?.kind === "create_user_story" || op?.kind === "create_use_case")
        .map((op) => `${op.kind === "create_user_story" ? "USER_STORY" : "USE_CASE"}:${op.entity?.id}`));
      const bypass = resulting.graph.nodes.filter((node) => node.specSlug === spec &&
        (node.kind === "USER_STORY" || node.kind === "USE_CASE") && !before.has(node.canonicalId) &&
        !typedCreations.has(`${node.kind}:${node.localId}`));
      if (bypass.length) return error("VALIDATION_FAILED",
        "New user stories and use cases require typed create_user_story or create_use_case operations", {
          causeCode: "TYPED_GHERKIN_CREATE_REQUIRED", entities: bypass.map((node) => node.canonicalId).sort(),
        });
    }
    let candidateReview = null;
    let reviewedCandidateMap = null;
    if (intent !== "reviewSemantic") {
      const beforeNodes = baseline.graph.nodes.filter((node) => node.specSlug === spec);
      const afterNodes = resulting.graph.nodes.filter((node) => node.specSlug === spec);
      const oldById = new Map(beforeNodes.map((node) => [node.canonicalId, node]));
      const addedTasks = afterNodes.filter((node) => node.kind === "TASK" && !oldById.has(node.canonicalId));
      let beforeTargets, afterTargets;
      try {
        beforeTargets = semanticReviewTargets({ graph: baseline.graph, files: snapshot.files, spec });
        afterTargets = semanticReviewTargets({ graph: resulting.graph, files: resultingFiles, spec });
      } catch (caught) { return error("SEMANTIC_REVIEW_UNAVAILABLE", caught.message); }
      if (context.inspectProposedMigration === true) candidateReview = { targets: afterTargets, findings: [] };
      if (Array.isArray(context.proposedReviewDecisions)) {
        if (intent !== "migrateSpec" || context.hostedCoverage !== true || context.coverageOwner !== true || !context.guidePrincipal) {
          return error("PATH_FORBIDDEN", "A proposed migration can be reviewed only by the authenticated project owner");
        }
        const reviewed = approveSemanticReviews({ graph: resulting.graph, files: resultingFiles, spec,
          previous: context.trustedSemanticMap ?? null, decisions: context.proposedReviewDecisions,
          scope: { project: context.project, spec, topic: context.guideTopic ?? null }, reviewer: context.guidePrincipal });
        if (!reviewed.ok) return error("VALIDATION_FAILED", reviewed.message);
        reviewedCandidateMap = reviewed.map;
      }
      const beforeHashes = new Map(beforeTargets.map((target) => [target.id, target.sha256]));
      const changedTargets = afterTargets.filter((target) => beforeHashes.get(target.id) !== target.sha256);
      const afterIds = new Set(afterTargets.map((target) => target.id));
      const removedTargets = beforeTargets.filter((target) => !afterIds.has(target.id));
      const changedTargetIds = new Set(changedTargets.map((target) => target.id));
      const draftBranch = context.hostedCoverage === true && context.guideTopic !== null && context.guideTopic !== undefined;
      const readyTasks = afterNodes.filter((node) => node.kind === "TASK" &&
        ["ready", "in-progress", "done"].includes(node.attributes?.status) &&
        (oldById.get(node.canonicalId)?.attributes?.status !== node.attributes?.status ||
          (!draftBranch && changedTargetIds.has(node.canonicalId))));
      const readyScenarios = afterNodes.filter((node) => {
        if (node.kind !== "SCENARIO" || node.attributes?.ready !== true) return false;
        const old = oldById.get(node.canonicalId);
        return !old?.attributes?.ready || (!draftBranch && changedTargetIds.has(node.canonicalId));
      });
      const metadata = (files) => {
        const text = Buffer.from(files.find((file) => file.path === readmePath)?.bytes ?? "").toString("utf8");
        return parseSpecMetadata(text);
      };
      const beforeMetadata = metadata(snapshot.files), afterMetadata = metadata(resultingFiles);
      const oldStatus = beforeMetadata.status.state === "valid" ? beforeMetadata.status.value : null;
      const newStatus = afterMetadata.status.state === "valid" ? afterMetadata.status.value : null;
      const changedField = (name) => beforeMetadata[name].state !== afterMetadata[name].state ||
        beforeMetadata[name].raw !== afterMetadata[name].raw;
      const changedLegacy = ["status", "version"].find((name) => ["unconfirmed", "invalid", "duplicate"].includes(beforeMetadata[name].state) &&
        afterMetadata[name].state === "valid" && changedField(name));
      if (changedLegacy && !(context.hostedCoverage === true && context.coverageOwner === true)) {
        let localOwnerReview = context.hostedCoverage !== true && intent === "migrateSpec" && context.inspectProposedMigration === true;
        if (!localOwnerReview && context.hostedCoverage !== true && intent === "migrateSpec") {
          try {
            const scope = { project: context.project ?? this.root, spec, topic: null };
            const approved = await localApprovedSemanticReviews(this.root, spec);
            localOwnerReview = hasLocalMigrationApproval(approved, scope, localProposedMigrationHash(input, graph.fingerprint, scope.project));
          } catch (caught) { return error("SEMANTIC_REVIEW_UNAVAILABLE", caught.message); }
        }
        if (!localOwnerReview) return error("PATH_FORBIDDEN", `Only an authenticated owner can normalize legacy README ${changedLegacy}. ` +
          "For local migration, the owner reviews the exact proposal using review-migration-owner.js; for a saved specification use review-owner.js --normalize-metadata.",
          { causeCode: "SPEC_METADATA_OWNER_REQUIRED", document: "README.md" });
      }
      // A lifecycle decision must not use an ambiguous field, including one
      // that is accidentally introduced by a raw README replacement.
      if ((afterMetadata.status.state === "duplicate" && changedField("status")) || oldStatus === "ACTIVE" ||
          newStatus === "ACTIVE" || intent === "setSpecStatus" || intent === "migrateSpec") {
        const afterIssue = specMetadataIssue(afterMetadata, ["status"]);
        if (afterIssue) return error("VALIDATION_FAILED", afterIssue.message, { causeCode: afterIssue.code, document: "README.md" });
      }
      const activeTransition = newStatus === "ACTIVE" && (oldStatus !== "ACTIVE" ||
        (intent === "migrateSpec" && beforeMetadata.version.state === "unconfirmed"));
      // Keep the preservation exemption closed until every target construct,
      // including Examples prose and DocString metadata, has source proof.
      const pureMigration = intent === "migrateSpec" && migration?.completeTargetProvenance === true && migration?.provenPreserved === true &&
        !(input.decisions?.length || input.fieldDecisions?.length || input.repairs?.length) &&
        [...documents.values()].every((change) => {
          if (isLegacySpecificationDocument(change.document, spec) ||
              GHERKIN_DOCUMENT_KINDS.some((kind) => change.document === canonicalDocumentFilename(kind, spec))) return true;
          const kind = canonicalDocumentKind(change.document, spec);
          return kind && (change.beforeBytes.equals(change.afterBytes) || isPreservedLinkRewrite(change, spec, kind) ||
            isPublishedVersionBump(change, context));
        });
      if (migration) migration.preservationOnly = pureMigration;
      const activeContentChanged = oldStatus === "ACTIVE" && newStatus === "ACTIVE" && !draftBranch && !pureMigration &&
        (changedTargets.length > 0 || removedTargets.length > 0);
      if (activeContentChanged && intent !== "migrateSpec") return error("SEMANTIC_REVIEW_REQUIRED",
        "Save the change on a work topic, review it there and merge it, or move the specification to backlog before editing.", {
          causeCode: "ACTIVE_CONTENT_REVIEW_REQUIRED", document: "README.md",
          fix: context.hostedCoverage ? [{ tool: "spec_branch", arguments: {
            action: "create", project: context.project, spec, topic: "review-draft",
          } }] : [{ tool: "spec_patch", arguments: { intent: "setSpecStatus", spec, status: "backlog",
            reason: "Return the specification to draft before revising it", dryRun: true } }],
        });
      const existingReady = afterNodes.filter((node) => node.kind === "SCENARIO" && node.attributes?.ready === true);
      const existingActiveTasks = afterNodes.filter((node) => node.kind === "TASK" &&
        ["ready", "in-progress", "done"].includes(node.attributes?.status));
      const referenced = new Set(existingReady.flatMap((node) => {
        const tags = node.attributes?.tags ?? [];
        const fromTags = tags.flatMap((tag) => /^@feature([1-9]\d*)$/u.test(tag) ? [`FR-${tag.slice(8)}`]
          : /^@AC-/u.test(tag) ? [tag.slice(1)] : []);
        const edges = (resulting.graph.referenceOccurrences ?? []).filter((entry) => entry.sourceCanonicalId === node.canonicalId)
          .map((entry) => String(entry.rawTarget ?? "").split(":").at(-1));
        const cases = afterNodes.filter((candidate) => candidate.kind === "USE_CASE" &&
          Object.values(candidate.attributes?.refs ?? {}).some((ref) => String(ref).split("#")[0] === node.localId))
          .map((candidate) => candidate.localId);
        return [...fromTags, ...edges, node.attributes?.storyId, node.attributes?.caseId, ...cases].filter(Boolean);
      }));
      const approvedBdd = await currentApprovedCoverage();
      const taskDependencies = new Map();
      for (const task of [...existingActiveTasks, ...addedTasks]) {
        const old = oldById.get(task.canonicalId);
        const dependencies = taskSemanticDependencies({ graph: old ? baseline.graph : resulting.graph, spec,
          task: old ?? task, approved: approvedBdd });
        taskDependencies.set(task.canonicalId, new Set(dependencies.ids));
        for (const id of dependencies.ids) referenced.add(id.split(":").at(-1));
      }
      for (const node of afterNodes) {
        if (node.kind === "ACCEPTANCE_CRITERION" && referenced.has(node.attributes?.parentLocalId)) referenced.add(node.localId);
      }
      const dependentChanges = !pureMigration && !draftBranch && (existingReady.length || existingActiveTasks.length) ? changedTargets.filter((target) =>
        ((target.entityKind === "FUNCTIONAL_REQUIREMENT" || target.entityKind === "NON_FUNCTIONAL_REQUIREMENT" ||
          target.entityKind === "ACCEPTANCE_CRITERION" || target.entityKind === "USER_STORY" ||
          target.entityKind === "USE_CASE" || target.entityKind === "SCENARIO") &&
          referenced.has(target.id.split(":").at(-1))) ||
        target.documentKind === "DESIGN") : [];
      const directReadyCreation = readyTasks.find((task) => !oldById.has(task.canonicalId));
      if (directReadyCreation) return error("SEMANTIC_REVIEW_REQUIRED",
        "Create the task as todo first, review its saved draft, then move it to ready or in-progress", {
          causeCode: "REVIEW_DRAFT_FIRST", task: directReadyCreation.localId,
          fix: [{ tool: "spec_patch", arguments: { intent: "reviewSemantic", spec, dryRun: true,
            requestId: "inspect-semantic-review", reason: "Inspect the saved draft for owner review" } }],
        });
      const needsReview = addedTasks.length || readyTasks.length || activeTransition || activeContentChanged ||
        (readyScenarios.length && !pureMigration) || dependentChanges.length;
      if (needsReview) {
        const scope = { project: context.project ?? this.root, spec, topic: context.guideTopic ?? null };
        let approved = reviewedCandidateMap ?? (context.hostedCoverage ? context.trustedSemanticMap ?? null : await localApprovedSemanticReviews(this.root, spec));
        if (intent === "migrateSpec" && context.hostedCoverage !== true &&
            !hasLocalMigrationApproval(approved, scope, localProposedMigrationHash(input, graph.fingerprint, scope.project))) approved = null;
        let findings = missingSemanticReviews({ graph: resulting.graph, files: resultingFiles, spec, approved, scope });
        // The new task is still a draft when it is first created. Its own
        // review happens when that task is marked ready/done.
        if (!activeTransition && !activeContentChanged && !readyScenarios.length && !dependentChanges.length && (addedTasks.length || readyTasks.length)) {
          const relevant = new Set();
          for (const task of [...addedTasks, ...readyTasks]) {
            for (const id of taskDependencies.get(task.canonicalId) ?? []) relevant.add(id);
          }
          for (const task of addedTasks) if (!readyTasks.includes(task)) relevant.delete(task.canonicalId);
          findings = findings.filter((finding) => relevant.has(finding.id));
        } else if (readyScenarios.length && !activeTransition && !activeContentChanged && !addedTasks.length && !readyTasks.length) {
          const relevant = new Set([...readyScenarios.map((node) => node.canonicalId), ...dependentChanges.map((target) => target.id)]);
          for (const node of afterNodes) {
            if (referenced.has(node.localId) || (node.kind === "DOCUMENT" && node.documentKind === "DESIGN")) relevant.add(node.canonicalId);
          }
          findings = findings.filter((finding) => relevant.has(finding.id));
        } else if (dependentChanges.length && !addedTasks.length && !readyTasks.length && !activeTransition && !activeContentChanged && !readyScenarios.length) {
          const relevant = new Set([...dependentChanges.map((target) => target.id), ...existingReady.map((node) => node.canonicalId),
            ...existingActiveTasks.map((node) => node.canonicalId)]);
          findings = findings.filter((finding) => relevant.has(finding.id));
        }
        if (candidateReview) candidateReview.findings = findings;
        if (findings.length && context.inspectProposedMigration !== true) return error("SEMANTIC_REVIEW_REQUIRED",
          "Current owner review is required. Create a work topic to save a draft without changing completed work, or move affected active tasks to todo and remove @spec-ready before revising the canonical version.", {
            findings, fix: [
              ...(context.hostedCoverage ? [{ tool: "spec_branch", arguments: {
                action: "create", project: context.project, spec, topic: "review-draft",
              } }] : []),
              ...existingActiveTasks.filter((task) => task.attributes?.status !== "done").slice(0, 20).map((task) => ({ tool: "spec_patch", arguments: {
                intent: "setEntityStatus", spec, entity: task.localId, status: "todo",
                requestId: `draft-${task.localId}`, reason: "Return work to draft before revising it", dryRun: true,
              } })),
              { tool: "spec_patch", arguments: { intent: "reviewSemantic", spec,
                dryRun: true, reason: "Inspect content awaiting semantic review", requestId: "inspect-semantic-review" } },
            ],
          });
      }
    }
    if (context.applyProposedMigrationReview === true && reviewedCandidateMap) {
      // This block is generated solely from the server-verified owner
      // decisions. The caller's migration was checked above before any
      // protected section was introduced.
      const prior = documents.get("README.md");
      const original = snapshot.files.find((file) => file.path === readmePath)?.bytes;
      if (!original) return error("SEMANTIC_REVIEW_UNAVAILABLE", "The migrated README is required for owner review");
      const authored = prior?.afterBytes ?? Buffer.from(original);
      let reviewedText;
      try { reviewedText = replaceSemanticReviewRegion(authored.toString("utf8"), reviewedCandidateMap); }
      catch (caught) { return error("SEMANTIC_REVIEW_PROTECTED", caught.message); }
      addChange("README.md", prior?.beforeBytes ?? Buffer.from(original), Buffer.from(reviewedText),
        { kind: "replace_document", document: "README.md", content: reviewedText }, false, prior?.beforeMissing ?? false);
      documents.get("README.md").authoredAfterBytes = authored;
      const updated = documents.get("README.md").afterBytes;
      resultingFiles = resultingFiles.filter((file) => file.path !== readmePath).concat([{ path: readmePath, bytes: updated }])
        .sort((left, right) => left.path.localeCompare(right.path));
      resulting = buildKernelGraph({ files: resultingFiles });
      if (blockingGraphErrors(baseline, resulting, spec).length) return error("VALIDATION_FAILED", "The reviewed migration graph is invalid");
    }
    if (tasksDocument) {
      const approved = await currentApprovedCoverage();
      const findings = changedTaskCoverageFindings({
        baseline: baseline.graph, graph: resulting.graph, spec, proposed: afterCoverage.map, approved,
      });
      if (findings.length) return error("BDD_COVERAGE_INCOMPLETE", "Task scope requires current approved BDD examples", { spec, findings });
    }
    const preserved = migration ? preservedPendingReferences(resulting.graph, migration.preservedReferences) : { skippedDiagnosticIds: new Set(), pending: [] };
    if (migration) migration.pendingReferences = preserved.pending;
    const introducedFindings = introducedDefinitionFindings(baseline.diagnostics,
      resulting.diagnostics.filter((diagnostic) => !preserved.skippedDiagnosticIds.has(diagnostic.diagnosticId)), renamePairs);
    if (introducedFindings.length > 0) {
      return error("VALIDATION_FAILED", "proposal introduces malformed definitions or references that do not resolve", {
        findings: introducedFindings,
      });
    }

    const approved = await currentApprovedCoverage();
    const readyFindings = changedReadyCoverageFindings({ baseline: baseline.graph, graph: resulting.graph, spec,
      proposed: afterCoverage.map, approved,
      preservedScenarioIds: migration?.preservedReadyScenarios ?? [],
      draftTopic: context.hostedCoverage === true && context.guideTopic !== null && context.guideTopic !== undefined });
    if (readyFindings.length) return error("BDD_COVERAGE_INCOMPLETE", "Examples require current approval", { spec, findings: readyFindings });
    // Preview visibility: a patch touching BPMN/DMN (or the README that
    // declares Process-Model: required) reports the same coverage findings
    // spec_inspect would, so a preview never looks clean while the process
    // model is broken.
    const readmeText = Buffer.from(resultingFiles.find(({ path }) => path === `${prefix}README.md`)?.bytes ?? "").toString("utf8");
    const touchesProcessModel = [...documents.values()].some((change) =>
      /\.(?:bpmn|dmn)$/iu.test(change.document) || change.document === "README.md");
    let coverageFindings = [];
    if (touchesProcessModel && /^Process-Model:/mu.test(readmeText)) {
      const coverageCheck = bpmnCoverage(resulting.graph, spec, readmeText);
      if (coverageCheck.ok) coverageFindings = coverageCheck.data.findings ?? [];
    }
    const previews = [...documents.values()].map((entry) => entry.preview).sort((left, right) => left.document.localeCompare(right.document));
    const proposalMaterial = {
      requestId,
      repositoryRootFingerprint: graph.fingerprint,
      spec,
      reason,
      normalizedOperations,
      previews,
      ...(intent === "createSpec" ? { createPrecondition: { exists: existingDirectory.exists, digest: sourceDirectory?.digest ?? null } } : {}),
      ...(migration ? { migration: { snapshot: input.snapshot, mapping: input.mapping, decisions: input.decisions ?? [], fieldDecisions: input.fieldDecisions ?? [], repairs: input.repairs ?? [], scope: context.migrationScope ?? null, summary: migration } } : {}),
    };
    const proposalSha256 = sha256(canonicalJson(proposalMaterial));

    return success({
      proposalHash: proposalSha256,
      spec,
      baseSnapshotSha256: graph.fingerprint,
      readiness,
      normalizedOperations,
      documents: previews,
      affectedNodeIds: [],
      findings: [...(preserved.pending ?? []), ...coverageFindings],
      complete: true,
      changes: [...documents.values()],
      instructionGraph: { before: baseline.graph.nodes, after: resulting.graph.nodes },
      ...(candidateReview ? { candidateReview } : {}),
      ...(reviewedCandidateMap ? { reviewedCandidateMap } : {}),
      ...(intent === "createSpec" ? { createPrecondition: { exists: existingDirectory.exists, digest: sourceDirectory?.digest ?? null } } : {}),
      previews,
      ...(migration ? { migration: { snapshot: input.snapshot, mapping: input.mapping, decisions: input.decisions ?? [], fieldDecisions: input.fieldDecisions ?? [], repairs: input.repairs ?? [], scope: context.migrationScope ?? null, summary: migration } } : {}),
      kind: migration ? "migration" : "patch",
    });
  }
}
