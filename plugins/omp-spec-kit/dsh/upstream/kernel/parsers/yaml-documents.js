// Structural validators for the two canonical YAML documents. The glossary
// validator delegates to the kernel glossary parser so the graph, the project
// glossary store, and the preview cannot disagree about validity. The brief
// validator checks the schema declared in bpmn-process-model SCHEMA-6.
import { parseGlossary } from "../glossary.js";
import { parseDocument } from "../vendor/yaml.js";
import { Positions } from "./markdown.js";

export const PROCESS_BRIEF_SCHEMA = "omp-spec-kit/process-brief@1";

const BRIEF_SECTIONS = Object.freeze([
  "actors", "triggers", "outcomes", "decisions", "entities", "exceptions", "thresholdOwners",
]);
const BRIEF_ENTRY_FIELDS = Object.freeze({
  actors: new Set(["id", "answer", "source"]),
  triggers: new Set(["id", "answer", "source"]),
  outcomes: new Set(["id", "answer", "source"]),
  decisions: new Set(["id", "answer", "source", "decision"]),
  entities: new Set(["id", "answer", "source"]),
  exceptions: new Set(["id", "answer", "source"]),
  thresholdOwners: new Set(["id", "answer", "source", "decision", "owner"]),
});
const KEBAB_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const DMN_ID = /^DMN-[1-9][0-9]*$/u;

function spanForLineCol(positions, line, column) {
  if (!Number.isInteger(line) || line < 1) return positions.spanBetween(0, 0);
  const lineStart = positions.lineStarts[line - 1] ?? positions.text.length;
  const col = Number.isInteger(column) && column > 0 ? column - 1 : 0;
  return positions.spanBetween(lineStart + col, lineStart + col + 1);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseGlossaryDocument({ path, specSlug, text }) {
  const positions = new Positions(text);
  const parsed = parseGlossary(text);
  const diagnostics = parsed.errors.map((entry) => ({
    code: "GLOSSARY_INVALID",
    message: `${entry.code}: ${entry.message}`,
    specSlug,
    span: spanForLineCol(positions, entry.line, entry.column),
  }));
  return { diagnostics, terms: parsed.terms, ok: parsed.ok };
}

export function parseProcessBriefDocument({ path, specSlug, text }) {
  const positions = new Positions(text);
  const diagnostics = [];
  const issue = (message, needle) => {
    let span = positions.spanBetween(0, 0);
    if (typeof needle === "string" && needle !== "") {
      const index = text.indexOf(needle);
      if (index >= 0) span = positions.spanBetween(index, index + needle.length);
    }
    diagnostics.push({ code: "PROCESS_BRIEF_INVALID", message, specSlug, span });
  };

  let doc;
  try {
    doc = parseDocument(text, { uniqueKeys: true });
  } catch (error) {
    issue(`process brief is not valid YAML: ${String(error?.message ?? error).split("\n")[0]}`);
    return { diagnostics, brief: null, ok: false };
  }
  if (doc.errors.length > 0) {
    for (const error of doc.errors) {
      issue(`process brief is not valid YAML: ${String(error.message ?? error).split("\n")[0]}`);
    }
    return { diagnostics, brief: null, ok: false };
  }

  const data = doc.toJS();
  if (!isPlainObject(data)) {
    issue("process brief must be a YAML mapping");
    return { diagnostics, brief: null, ok: false };
  }
  for (const key of Object.keys(data)) {
    if (key !== "schema" && !BRIEF_SECTIONS.includes(key)) {
      issue(`process brief has unknown top-level field "${key}"`);
    }
  }
  if (data.schema !== PROCESS_BRIEF_SCHEMA) {
    issue(`process brief schema must be "${PROCESS_BRIEF_SCHEMA}"`);
  }

  const brief = { schema: PROCESS_BRIEF_SCHEMA, sections: {} };
  for (const section of BRIEF_SECTIONS) {
    const rawEntries = data[section];
    brief.sections[section] = [];
    if (rawEntries === undefined) continue;
    if (!Array.isArray(rawEntries)) {
      issue(`process brief section "${section}" must be a list`);
      continue;
    }
    const seenIds = new Set();
    for (const rawEntry of rawEntries) {
      if (!isPlainObject(rawEntry)) {
        issue(`process brief section "${section}" entry must be a mapping`, section);
        continue;
      }
      const id = typeof rawEntry.id === "string" ? rawEntry.id.trim() : "";
      const needle = id ? `id: ${id}` : section;
      if (!KEBAB_ID.test(id)) {
        issue(`process brief section "${section}" entry id must be kebab-case`, needle);
        continue;
      }
      if (seenIds.has(id)) {
        issue(`process brief section "${section}" repeats id "${id}"`, needle);
        continue;
      }
      seenIds.add(id);
      for (const key of Object.keys(rawEntry)) {
        if (!BRIEF_ENTRY_FIELDS[section].has(key)) {
          issue(`process brief entry "${id}" has unknown field "${key}"`, needle);
        }
      }
      const answer = typeof rawEntry.answer === "string" ? rawEntry.answer.trim() : "";
      if (answer === "") issue(`process brief entry "${id}" needs a nonempty answer`, needle);
      const source = typeof rawEntry.source === "string" ? rawEntry.source.trim() : "";
      if (source === "") issue(`process brief entry "${id}" needs a source naming its interview record`, needle);
      let decision = null;
      if (section === "decisions" || section === "thresholdOwners") {
        decision = typeof rawEntry.decision === "string" ? rawEntry.decision.trim() : "";
        if (!DMN_ID.test(decision)) {
          issue(`process brief entry "${id}" decision must be DMN-<n>`, needle);
          decision = null;
        }
      }
      let owner = null;
      if (section === "thresholdOwners") {
        owner = typeof rawEntry.owner === "string" ? rawEntry.owner.trim() : "";
        if (owner === "") {
          issue(`process brief entry "${id}" needs an owner naming the role that owns the thresholds`, needle);
          owner = null;
        }
      }
      brief.sections[section].push({ id, answer, source, ...(decision ? { decision } : {}), ...(owner ? { owner } : {}) });
    }
  }

  return { diagnostics, brief, ok: diagnostics.length === 0 };
}
