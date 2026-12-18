// Kind-specific closed attribute extraction for definition bodies.
// Pure text heuristics over normalized body text; unknown values remain null,
// an explicit "unknown", or empty arrays, never invented structure.

import { TASK_REVIEW_VALUES, TASK_STATUS_NORMALIZATION } from "../types.js";
import { criterionParent } from "../identity.js";

const FIELD_RE = /^[ ]{0,3}(?:\*\*)?\s*([A-Za-z][A-Za-z0-9 ]{0,40}?)\s*(?:\*\*)?\s*:\s*(?:\*\*)?(.*)$/u;
const BULLET_RE = /^[ ]{0,3}[-*][ \t]+(.*)$/u;

// One grammar for attribute extraction and indexed reference spans. Offsets
// are relative to the original line, never to a trimmed copy.
export function classifyFieldLine(line) {
  const bullet = BULLET_RE.exec(line);
  if (bullet) {
    const content = bullet[1], base = line.length - content.length;
    const leading = content.length - content.trimStart().length;
    const trimmed = content.trim();
    const field = content.trimStart().startsWith("**") ? FIELD_RE.exec(trimmed) : null;
    if (field && field[2] !== undefined) return { kind: "field", name: field[1].trim(), value: field[2],
      valueStart: base + leading + field[0].length - field[2].length };
    return { kind: "bullet", value: content, valueStart: base };
  }
  const field = FIELD_RE.exec(line);
  if (field && field[2] !== undefined) return { kind: "field", name: field[1].trim(), value: field[2],
    valueStart: field[0].length - field[2].length };
  return { kind: line.trim() === "" ? "blank" : "other" };
}

// Parse `**Field:** value` style lines plus their immediately following bullet
// lists. Keys keep authored casing; lookup is exact.
export function parseFields(bodyText) {
  const fields = new Map();
  let current = null;
  for (const line of bodyText.split("\n")) {
    const parsed = classifyFieldLine(line);
    if (parsed.kind === "field") {
      const entry = { value: parsed.value.trim(), bullets: [] };
      if (!fields.has(parsed.name)) fields.set(parsed.name, entry);
      current = entry;
    } else if (parsed.kind === "bullet" && current !== null) current.bullets.push(parsed.value.trim());
    else if (parsed.kind !== "blank") current = null;
  }
  return fields;
}

function fieldValue(fields, ...names) {
  for (const name of names) {
    const entry = fields.get(name);
    if (entry && entry.value !== "") return entry.value;
  }
  return null;
}

function fieldList(fields, ...names) {
  for (const name of names) {
    const entry = fields.get(name);
    if (!entry) continue;
    const items = [...entry.bullets];
    if (entry.value !== "") {
      for (const token of entry.value.split(/[,;]/u)) {
        const trimmed = token.trim().replace(/^[-*`]|[`]$/gu, "").trim();
        if (trimmed !== "") items.push(trimmed);
      }
    }
    if (items.length > 0) return items.map((item) => item.slice(0, 512));
  }
  return [];
}

function normativeBody(bodyText) {
  // Body text without field markup noise, trimmed and bounded.
  return bodyText.trim();
}

function fixtureHash(value) {
  if (typeof value !== "string") return null;
  const match = /\b[0-9a-f]{64}\b/iu.exec(value);
  return match ? match[0].toLowerCase() : null;
}

// Main entry. `tablePaths` supplies FILE_CHANGE path-table rows collected by
// the Markdown scanner (optional).
export function extractAttributes(documentKind, role, localId, title, bodyText, tablePaths = []) {
  void documentKind;
  const fields = parseFields(bodyText);

  switch (role) {
    case "RESEARCH_FINDING":
      return {
        evidenceRefs: fieldList(fields, "Evidence", "Evidence Refs", "EvidenceRefs"),
        decision: fieldValue(fields, "Decision"),
      };
    case "RISK":
      return {
        likelihood: fieldValue(fields, "Likelihood"),
        impact: fieldValue(fields, "Impact"),
        mitigations: fieldList(fields, "Mitigations", "Mitigation"),
      };
    case "FUNCTIONAL_REQUIREMENT":
      return { normativeText: normativeBody(bodyText) };
    case "REQUIREMENT":
      return { normativeText: normativeBody(bodyText) };
    case "NON_FUNCTIONAL_REQUIREMENT": {
      const categoryMatch = /^NFR-([A-Z][A-Z0-9-]*)-[1-9][0-9]*$/u.exec(localId);
      return {
        category: categoryMatch ? categoryMatch[1] : "",
        normativeText: normativeBody(bodyText),
        numericBudgets: fieldList(fields, "Budgets", "Budget", "Numeric Budgets"),
      };
    }
    case "ACCEPTANCE_CRITERION": {
      const parent = criterionParent(localId);
      return {
        parentLocalId: parent?.parentLocalId ?? "",
        earsText: normativeBody(bodyText),
      };
    }
    case "DECISION":
      return {
        rationale: fieldValue(fields, "Rationale"),
        tradeoff: fieldValue(fields, "Trade-off", "Tradeoff"),
        alternatives: fieldList(fields, "Alternatives", "Alternative"),
      };
    case "TASK": {
      const rawStatus = fieldValue(fields, "Status");
      const normalizedStatus =
        rawStatus === null ? null : rawStatus.replace(/\s*\(.*?\)\s*$/u, "").trim();
      let status;
      if (normalizedStatus === null || normalizedStatus === "") status = "unknown";
      else if (Object.hasOwn(TASK_STATUS_NORMALIZATION, normalizedStatus)) {
        status = TASK_STATUS_NORMALIZATION[normalizedStatus];
      } else status = "unknown";
      const rawReview = (fieldValue(fields, "Review") ?? "").trim().toLowerCase();
      const review = TASK_REVIEW_VALUES.includes(rawReview) && rawReview !== "none" ? rawReview : "none";
      return {
        status,
        estimate: fieldValue(fields, "Estimate"),
        owner: fieldValue(fields, "Owner"),
        requirements: fieldList(fields, "Requirements"),
        coverageScope: fieldValue(fields, "Coverage scope"),
        doneWhen: fieldList(fields, "Done When", "DoneWhen"),
        review,
      };
    }
    case "FILE_CHANGE": {
      const rawAction = (fieldValue(fields, "Action") ?? "").trim().toLowerCase();
      // Historical documents also use, for example, "create (planned)".
      // Only that explicit suffix is evidence of planning; an absent or
      // unrecognised value must not become a claimed create or actual change.
      const plannedSuffix = /\(planned(?:\s+for\s+[^()]*)?\)\s*$/u.test(rawAction);
      const actionText = rawAction.replace(/\s*\(planned(?:\s+for\s+[^()]*)?\)\s*$/u, "").trim();
      const action = ["create", "edit", "delete"].includes(actionText) ? actionText : "unknown";
      const plannedExplicit = fieldValue(fields, "Planned");
      const planned = plannedExplicit === null ? (plannedSuffix ? true : null)
        : /^(true|yes|planned)$/iu.test(plannedExplicit) ? true
          : /^(false|no|actual)$/iu.test(plannedExplicit) ? false : null;
      const paths = new Set();
      for (const pathEntry of fieldList(fields, "Paths", "Path")) paths.add(pathEntry);
      for (const tablePath of tablePaths) paths.add(tablePath.pathText);
      return { action, planned, paths: [...paths].slice(0, 256) };
    }
    case "FIXTURE": {
      const rawType = (fieldValue(fields, "fixtureType", "Fixture Type", "Type") ?? "").toLowerCase();
      return {
        fixtureType: ["real", "synthetic"].includes(rawType) ? rawType : "unknown",
        provenanceRef: fieldValue(
          fields,
          "sourcePathOrUrl",
          "Provenance",
          "Source",
          "producerName",
        ),
        sha256: fixtureHash(
          fieldValue(fields, "storedSha256", "sourceSha256", "sha256", "SHA-256") ?? "",
        ),
      };
    }
    case "SCHEMA_ENTITY":
      return {
        schemaName: title,
        schemaVersion: fieldValue(fields, "Schema Version", "schemaVersion"),
      };
    default:
      return {};
  }
}
