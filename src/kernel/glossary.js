// Project glossary: one authoritative YAML document per project.
//
// Pure module. It parses glossary YAML, serializes it back, and scans prose
// for the forbidden forms a glossary declares. Nothing here reads files, git
// or the registry: the service layer owns the branch, the project path and the
// write path. Keeping the rules here means the preview and the write cannot
// disagree about what a valid glossary is, the same way readiness keeps its
// rule text in one constant.
//
// Spec: `.specs/project-glossary` (FR-1, FR-3, FR-5; SCHEMA) and
// `bpmn-process-model` FR-16/SCHEMA-5. The canonical serialisation is YAML
// (`schema: omp-spec-kit/glossary@1`); there is no Markdown fallback.
import { sha256Bytes } from "./normalize.js";
import { scanBlocks } from "./parsers/md-blocks.js";
import { parseDocument, stringify } from "./vendor/yaml.js";

/** The document cap the document service already enforces for spec documents. */
export const GLOSSARY_MAX_BYTES = 2 * 1024 * 1024;
export const GLOSSARY_SCHEMA = "omp-spec-kit/glossary@1";
const TERM_FIELDS = new Set(["definition", "synonyms", "forbidden", "broader", "narrower", "related"]);
const LIST_FIELDS = ["synonyms", "forbidden", "broader", "narrower", "related"];

// Every refusal is named here once; the service renders these codes instead of
// writing its own strings.
export const GLOSSARY_ERROR_CODES = Object.freeze({
  TOO_LARGE: "GLOSSARY_TOO_LARGE",
  YAML_INVALID: "GLOSSARY_YAML_INVALID",
  SCHEMA_INVALID: "GLOSSARY_SCHEMA_INVALID",
  TERMS_INVALID: "GLOSSARY_TERMS_INVALID",
  TERM_EMPTY: "GLOSSARY_TERM_EMPTY",
  TERM_DUPLICATE: "GLOSSARY_TERM_DUPLICATE",
  DEFINITION_MISSING: "GLOSSARY_DEFINITION_MISSING",
  FIELD_INVALID: "GLOSSARY_FIELD_INVALID",
  UNKNOWN_FIELD: "GLOSSARY_UNKNOWN_FIELD",
  FORM_EQUALS_TERM: "GLOSSARY_FORM_EQUALS_TERM",
  FORM_DUPLICATE: "GLOSSARY_FORM_DUPLICATE",
  SYNONYM_DUPLICATE: "GLOSSARY_SYNONYM_DUPLICATE",
  RELATION_TARGET_MISSING: "GLOSSARY_RELATION_TARGET_MISSING",
});

/**
 * The one normalization both sides use: Unicode NFC, then `toLowerCase()`.
 * Full Unicode case folding is deliberately not applied, so `ß` differs from
 * `ss` and `İ` normalizes to `i` plus a combining dot.
 */
export function normalizeGlossaryText(value) {
  return String(value).normalize("NFC").toLowerCase();
}

function failure(code, message, line, column) {
  return { code, message, line: line ?? null, column: column ?? null };
}

function byteLength(text) {
  return Buffer.byteLength(text, "utf8");
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function lineAtOffset(text, offset) {
  if (typeof offset !== "number" || offset < 0) return null;
  const clamped = Math.min(offset, text.length);
  return text.slice(0, clamped).split("\n").length;
}

function readStringList(value, field, term, line, errors) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    errors.push(failure(GLOSSARY_ERROR_CODES.FIELD_INVALID, `term "${term}" field "${field}" must be a list of strings`, line, 1));
    return [];
  }
  const out = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") {
      errors.push(failure(GLOSSARY_ERROR_CODES.FIELD_INVALID, `term "${term}" field "${field}" has an empty or non-string entry`, line, 1));
      continue;
    }
    out.push(entry.trim());
  }
  return out;
}

/**
 * Parse glossary YAML.
 * Returns `{ ok, terms, sha256, errors }`; `sha256` is the hash of the exact
 * input bytes, so a caller can compare it with the version it read. Each term
 * is `{ id, term, definition, synonyms, forbiddenForms, broader, narrower,
 * related, line }` where `id` is the canonical term key.
 */
export function parseGlossary(text) {
  const bytes = Buffer.from(text, "utf8");
  const digest = sha256Bytes(bytes);
  if (bytes.length > GLOSSARY_MAX_BYTES) {
    return {
      ok: false,
      terms: [],
      sha256: digest,
      errors: [failure(GLOSSARY_ERROR_CODES.TOO_LARGE, `glossary exceeds ${GLOSSARY_MAX_BYTES} bytes`, null, null)],
    };
  }

  let doc;
  try {
    doc = parseDocument(text, { uniqueKeys: true });
  } catch (error) {
    return {
      ok: false,
      terms: [],
      sha256: digest,
      errors: [failure(GLOSSARY_ERROR_CODES.YAML_INVALID, `glossary is not valid YAML: ${String(error?.message ?? error).split("\n")[0]}`, null, null)],
    };
  }
  if (doc.errors.length > 0) {
    return {
      ok: false,
      terms: [],
      sha256: digest,
      errors: doc.errors.map((error) => failure(
        GLOSSARY_ERROR_CODES.YAML_INVALID,
        `glossary is not valid YAML: ${String(error.message ?? error).split("\n")[0]}`,
        error.linePos?.[0]?.line ?? null,
        error.linePos?.[0]?.col ?? null,
      )),
    };
  }

  const errors = [];
  const data = doc.toJS();
  if (!isPlainObject(data)) {
    return {
      ok: false,
      terms: [],
      sha256: digest,
      errors: [failure(GLOSSARY_ERROR_CODES.SCHEMA_INVALID, "glossary must be a YAML mapping", 1, 1)],
    };
  }
  for (const key of Object.keys(data)) {
    if (key !== "schema" && key !== "terms") {
      errors.push(failure(GLOSSARY_ERROR_CODES.SCHEMA_INVALID, `glossary has unknown top-level field "${key}"`, 1, 1));
    }
  }
  if (data.schema !== GLOSSARY_SCHEMA) {
    errors.push(failure(GLOSSARY_ERROR_CODES.SCHEMA_INVALID, `glossary schema must be "${GLOSSARY_SCHEMA}"`, 1, 1));
  }
  if (!isPlainObject(data.terms)) {
    errors.push(failure(GLOSSARY_ERROR_CODES.TERMS_INVALID, "glossary terms must be a mapping", 1, 1));
    return { ok: false, terms: [], sha256: digest, errors };
  }

  const itemLineByTerm = new Map();
  const mapItems = doc.contents?.items ?? [];
  for (const item of mapItems) {
    const key = item?.key?.value;
    if (typeof key === "string") itemLineByTerm.set(key, lineAtOffset(text, item.key.range?.[0]));
  }

  const terms = [];
  const byNormalizedTerm = new Map();
  const bySynonym = new Map();
  const byForbidden = new Map();
  const relationChecks = [];

  for (const [rawTerm, rawValue] of Object.entries(data.terms)) {
    const term = String(rawTerm).trim();
    const line = itemLineByTerm.get(rawTerm) ?? null;
    if (term === "") {
      errors.push(failure(GLOSSARY_ERROR_CODES.TERM_EMPTY, "glossary term must not be empty", line, 1));
      continue;
    }
    const normalizedTerm = normalizeGlossaryText(term);
    if (byNormalizedTerm.has(normalizedTerm)) {
      errors.push(failure(GLOSSARY_ERROR_CODES.TERM_DUPLICATE, `term "${term}" repeats a term already declared`, line, 1));
      continue;
    }
    byNormalizedTerm.set(normalizedTerm, line);
    if (!isPlainObject(rawValue)) {
      errors.push(failure(GLOSSARY_ERROR_CODES.FIELD_INVALID, `term "${term}" must be a mapping`, line, 1));
      continue;
    }
    for (const key of Object.keys(rawValue)) {
      if (!TERM_FIELDS.has(key)) {
        errors.push(failure(GLOSSARY_ERROR_CODES.UNKNOWN_FIELD, `term "${term}" has unknown field "${key}"`, line, 1));
      }
    }
    const definition = typeof rawValue.definition === "string" ? rawValue.definition.trim() : "";
    if (definition === "") {
      errors.push(failure(GLOSSARY_ERROR_CODES.DEFINITION_MISSING, `term "${term}" needs a nonempty definition`, line, 1));
      continue;
    }
    const synonyms = readStringList(rawValue.synonyms, "synonyms", term, line, errors);
    const forbiddenInput = readStringList(rawValue.forbidden, "forbidden", term, line, errors);
    const broader = readStringList(rawValue.broader, "broader", term, line, errors);
    const narrower = readStringList(rawValue.narrower, "narrower", term, line, errors);
    const related = readStringList(rawValue.related, "related", term, line, errors);

    const keptSynonyms = [];
    for (const synonym of synonyms) {
      const normalized = normalizeGlossaryText(synonym);
      if (normalized === normalizedTerm || byNormalizedTerm.has(normalized) || bySynonym.has(normalized)) {
        errors.push(failure(GLOSSARY_ERROR_CODES.SYNONYM_DUPLICATE, `synonym "${synonym}" for term "${term}" duplicates a term or synonym`, line, 1));
        continue;
      }
      bySynonym.set(normalized, term);
      keptSynonyms.push(synonym);
    }
    const forbiddenForms = [];
    for (const form of forbiddenInput) {
      const normalized = normalizeGlossaryText(form);
      if (normalized === normalizedTerm) {
        errors.push(failure(GLOSSARY_ERROR_CODES.FORM_EQUALS_TERM, `forbidden form "${form}" equals the term "${term}"`, line, 1));
        continue;
      }
      if (byForbidden.has(normalized)) {
        errors.push(failure(GLOSSARY_ERROR_CODES.FORM_DUPLICATE, `forbidden form "${form}" is already declared`, line, 1));
        continue;
      }
      byForbidden.set(normalized, term);
      forbiddenForms.push(form);
    }
    terms.push({
      id: term,
      term,
      definition,
      synonyms: keptSynonyms,
      forbiddenForms,
      broader,
      narrower,
      related,
      line,
    });
    relationChecks.push({ term, line, broader, narrower, related });
  }

  const declaredTerms = new Set(Object.keys(data.terms));
  for (const check of relationChecks) {
    for (const field of ["broader", "narrower", "related"]) {
      for (const target of check[field]) {
        if (!declaredTerms.has(target)) {
          errors.push(failure(
            GLOSSARY_ERROR_CODES.RELATION_TARGET_MISSING,
            `term "${check.term}" ${field} names unknown term "${target}"`,
            check.line,
            1,
          ));
        }
      }
    }
  }

  return { ok: errors.length === 0, terms, sha256: digest, errors };
}

/**
 * Serialize terms back to the canonical YAML document. Order is stable (by
 * normalized term) so a no-op write produces identical bytes and cannot
 * create a new version.
 */
export function serializeGlossary(terms) {
  const rows = [...terms].sort((a, b) => {
    const left = normalizeGlossaryText(a.term ?? a.id ?? "");
    const right = normalizeGlossaryText(b.term ?? b.id ?? "");
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const mapping = {};
  for (const term of rows) {
    const key = String(term.term ?? term.id ?? "").trim();
    if (key === "") continue;
    const value = { definition: String(term.definition ?? "").trim() };
    const synonyms = term.synonyms ?? [];
    if (synonyms.length) value.synonyms = synonyms;
    const forbidden = term.forbiddenForms ?? term.forbidden ?? [];
    if (forbidden.length) value.forbidden = forbidden;
    if ((term.broader ?? []).length) value.broader = term.broader;
    if ((term.narrower ?? []).length) value.narrower = term.narrower;
    if ((term.related ?? []).length) value.related = term.related;
    mapping[key] = value;
  }
  const text = stringify({ schema: GLOSSARY_SCHEMA, terms: mapping }, { lineWidth: 0 });
  return text.endsWith("\n") ? text : `${text}\n`;
}

const BOUNDARY = /[\p{L}\p{M}\p{N}_]/u;

/**
 * Mask inline code spans and link destinations with spaces, keeping every other
 * character in place so reported columns stay those of the original text.
 */
export function maskNonProse(text) {
  const chars = [...text];
  const masked = [...text];
  const blank = (from, to) => {
    for (let i = from; i < to; i += 1) masked[i] = " ";
  };
  // Inline code spans: a run of backticks closes on the next run of equal length.
  for (let i = 0; i < chars.length; i += 1) {
    if (chars[i] !== "`") continue;
    let run = 1;
    while (i + run < chars.length && chars[i + run] === "`") run += 1;
    let close = -1;
    for (let j = i + run; j < chars.length; j += 1) {
      if (chars[j] !== "`") continue;
      let other = 1;
      while (j + other < chars.length && chars[j + other] === "`") other += 1;
      if (other === run) {
        close = j;
        break;
      }
      j += other - 1;
    }
    if (close >= 0) {
      blank(i, close + run);
      i = close + run - 1;
    }
  }
  // Link and image destinations: `](`...`)`.
  for (let i = 0; i < chars.length; i += 1) {
    if (chars[i] !== "]" || chars[i + 1] !== "(") continue;
    let depth = 1;
    let j = i + 2;
    for (; j < chars.length && depth > 0; j += 1) {
      if (chars[j] === "(") depth += 1;
      else if (chars[j] === ")") depth -= 1;
    }
    if (depth === 0) blank(i + 1, j);
  }
  return masked.join("");
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Build a normalized copy of one segment with an index map back to the original
 * characters, so a match in the normalized text keeps its original position.
 * Normalization runs per grapheme cluster, not per code point: NFC cannot compose
 * a base letter and a combining mark that were split apart, so per-code-point
 * normalization would miss decomposed prose that the whole-string rule matches.
 */
function normalizeWithMap(text) {
  let normalized = "";
  const map = [];
  for (const { segment, index } of GRAPHEMES.segment(text)) {
    const unit = segment.normalize("NFC").toLowerCase();
    // One map entry per UTF-16 unit, so `indexOf` offsets index the map directly
    // even when a cluster normalizes to a surrogate pair.
    for (let k = 0; k < unit.length; k += 1) {
      normalized += unit[k];
      map.push(index);
    }
  }
  return { normalized, map };
}

/**
 * Find declared forbidden forms in Markdown prose.
 * Code blocks, inline code and link destinations are not prose and are skipped.
 * Returns findings with 1-based line and column in the original text.
 */
export function findForbiddenForms(text, terms) {
  const { scanSegments, lines, codeLineFlags } = scanBlocks(text);
  const findings = [];
  const rules = [];
  for (const term of terms) {
    for (const form of term.forbiddenForms ?? []) {
      const normalized = normalizeGlossaryText(form);
      if (normalized !== "") rules.push({ term, form, normalized });
    }
  }
  if (rules.length === 0) return findings;
  for (const segment of scanSegments) {
    if (codeLineFlags[segment.line - 1] === true) continue;
    const masked = maskNonProse(segment.text);
    const { normalized, map } = normalizeWithMap(masked);
    for (const rule of rules) {
      let from = 0;
      for (;;) {
        const at = normalized.indexOf(rule.normalized, from);
        if (at < 0) break;
        const end = at + rule.normalized.length;
        const before = at > 0 ? normalized[at - 1] : "";
        const after = end < normalized.length ? normalized[end] : "";
        if ((before === "" || !BOUNDARY.test(before)) && (after === "" || !BOUNDARY.test(after))) {
          // `segment.base` is the absolute offset of the segment text: a whole
          // line for prose, the value after the colon for `Covers:`-style
          // fields. The column is counted in code points from the line start.
          const lineStart = lines[segment.line - 1]?.start ?? 0;
          const absolute = segment.base + map[at];
          findings.push({
            code: "GLOSSARY_FORBIDDEN_FORM",
            termId: rule.term.id,
            term: rule.term.term,
            form: rule.form,
            line: segment.line,
            column: [...text.slice(lineStart, absolute)].length + 1,
          });
        }
        from = at + 1;
      }
    }
  }
  return findings;
}
