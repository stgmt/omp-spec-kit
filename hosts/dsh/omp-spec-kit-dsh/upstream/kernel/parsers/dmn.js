// DMN decisions projection through dmn-moddle: every decision table becomes
// one DECISION_TABLE definition (DMN-<n> in document order) with its hit
// policy, inputs, outputs, and ordered rows. omp:trace extension elements on a
// decision or on a single rule become trace occurrences against the table
// (row-scoped when they sit on a rule). Read-only.
import { DmnModdle } from "../vendor/moddle.js";
import { Positions } from "./markdown.js";

const MAX_ITEMS = 5000;
const ENGINE_PREFIXES = new Set(["camunda", "zeebe", "kie", "kogito", "flowable"]);
const TRACE_KINDS = new Set(["REFS", "COVERS", "TESTED_BY"]);

const moddle = new DmnModdle();

function localOf(type) {
  const text = String(type ?? "");
  const colon = text.indexOf(":");
  return colon < 0 ? text : text.slice(colon + 1);
}

function prefixOf(type) {
  const text = String(type ?? "");
  const colon = text.indexOf(":");
  return colon < 0 ? "" : text.slice(0, colon);
}

function expressionText(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") return value.text ?? value.body ?? "";
  return "";
}

function entryText(entry) {
  return expressionText(entry).trim();
}

// DMN 1.3 XML normally wraps expression bodies in a <text> child, but authored
// corpora also contain the older direct-body form <inputExpression>a</...>.
// dmn-moddle keeps the typed model only for the wrapped form, so feed it a
// normalized copy for parsing; every span still comes from the original text.
function normalizeLegacyExpressionBodies(text) {
  const pattern = /<((?:[A-Za-z_][\w.-]*:)?(inputExpression|inputEntry|outputEntry|literalExpression))((?:\s[^<>]*?)?)>(\s*)([\s\S]*?)<\/\1\s*>/gu;
  return text.replace(pattern, (whole, qname, _local, attrs, lead, body) => {
    const trimmed = body.trim();
    if (trimmed === "") return whole;
    if (trimmed.startsWith("<") && !trimmed.startsWith("<![CDATA[")) return whole;
    return `<${qname}${attrs}>${lead}<text>${trimmed}</text></${qname}>`;
  });
}

function countObjects(root) {
  const seen = new Set();
  let count = 0;
  const visit = (value) => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    count += 1;
    if (count > MAX_ITEMS) return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    for (const child of Object.values(value)) {
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child === "object") visit(child);
    }
  };
  visit(root);
  return count;
}

export async function parseDmnDocument({ path, specSlug, text }) {
  const positions = new Positions(text);
  const diagnostics = [];
  const tables = [];
  const traces = [];
  const issue = (code, message, offset = 0) => {
    diagnostics.push({ code, message: message.slice(0, 512), specSlug, span: positions.spanBetween(offset, offset) });
  };
  const spanForNeedle = (needle) => {
    const index = text.indexOf(needle);
    return index < 0 ? positions.spanBetween(0, 0) : positions.spanBetween(index, index + needle.length);
  };
  const empty = { diagnostics, tables, traces };

  const doctype = /<!DOCTYPE/iu.exec(text);
  if (doctype) {
    issue("DMN_UNSAFE_XML", "DOCTYPE is forbidden in DMN documents (external entities are never expanded)", doctype.index);
    return empty;
  }

  let rootElement;
  try {
    ({ rootElement } = await moddle.fromXML(normalizeLegacyExpressionBodies(text)));
  } catch (error) {
    issue("DMN_MALFORMED", `not a well-formed DMN document: ${String(error?.message ?? "missing dmn:Definitions root").slice(0, 160)}`);
    return empty;
  }
  if (!rootElement || rootElement.$type !== "dmn:Definitions") {
    issue("DMN_MALFORMED", "not a well-formed DMN document: missing dmn:Definitions root");
    return empty;
  }

  const enginePrefixes = new Set();
  for (const match of text.matchAll(/xmlns:([A-Za-z_][\w.-]*)=/gu)) {
    if (ENGINE_PREFIXES.has(match[1])) enginePrefixes.add(match[1]);
  }
  const seen = new Set();
  const visitTypes = (value) => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    const prefix = prefixOf(value.$type);
    if (ENGINE_PREFIXES.has(prefix)) enginePrefixes.add(prefix);
    if (Array.isArray(value)) {
      value.forEach(visitTypes);
      return;
    }
    for (const child of Object.values(value)) {
      if (Array.isArray(child)) child.forEach(visitTypes);
      else if (child && typeof child === "object") visitTypes(child);
    }
  };
  visitTypes(rootElement);
  for (const prefix of [...enginePrefixes].sort()) {
    diagnostics.push({
      code: "DMN_ENGINE_EXTENSION",
      message: `engine extension namespace "${prefix}" is reported and preserved raw, not executed`,
      specSlug,
      span: spanForNeedle(`xmlns:${prefix}=`),
    });
  }

  const elementCount = countObjects(rootElement);
  if (elementCount > MAX_ITEMS) {
    issue("DMN_MALFORMED", `document exceeds ${MAX_ITEMS} elements`);
    return empty;
  }

  const refCursors = new Map();
  const traceSpanFor = (ref, fallback) => {
    const needle = `ref="${ref}"`;
    const from = refCursors.get(ref) ?? 0;
    const index = text.indexOf(needle, from);
    if (index < 0) return fallback;
    refCursors.set(ref, index + needle.length);
    return positions.spanBetween(index, index + needle.length);
  };
  const seenTraceKeys = new Set();
  const collectTraces = (holder, tableLocalId, rowNumber, fallbackSpan) => {
    for (const entry of holder?.extensionElements?.values ?? []) {
      if (prefixOf(entry?.$type) !== "omp") continue;
      if (localOf(entry.$type).toLowerCase() !== "trace") continue;
      const ref = entry.ref ?? entry["omp:ref"] ?? null;
      const kind = entry.kind ?? entry["omp:kind"] ?? "REFS";
      const traceSpan = ref ? traceSpanFor(ref, fallbackSpan) : fallbackSpan;
      const where = rowNumber === null ? tableLocalId : `${tableLocalId}#R${rowNumber}`;
      if (typeof ref !== "string" || ref === "") {
        diagnostics.push({ code: "MALFORMED_REFERENCE", message: `omp:trace on ${where} has no ref attribute`, specSlug, span: traceSpan });
        continue;
      }
      if (!TRACE_KINDS.has(kind)) {
        diagnostics.push({ code: "MALFORMED_REFERENCE", message: `omp:trace on ${where} uses unknown kind "${kind}"`, specSlug, span: traceSpan });
        continue;
      }
      if (!ref.includes(":")) {
        diagnostics.push({
          code: "UNQUALIFIED_CROSS_SPEC_REFERENCE",
          message: `omp:trace on ${where} targets "${ref}" without a spec qualifier; use <spec-slug>:<ID>`,
          specSlug,
          span: traceSpan,
        });
        continue;
      }
      const key = `${where}|${ref}|${kind}`;
      if (seenTraceKeys.has(key)) {
        diagnostics.push({ code: "DUPLICATE_DEFINITION", message: `duplicate omp:trace ${kind} -> ${ref} on ${where}`, specSlug, span: traceSpan });
        continue;
      }
      seenTraceKeys.add(key);
      traces.push({ tableLocalId, rowNumber, ref, kind, span: traceSpan });
    }
  };

  // dmn-moddle supplies the inherited UNIQUE default, so an absent hitPolicy
  // attribute is indistinguishable from an explicit one in the object model.
  // Detect explicitness from the decisionTable start tags in document order.
  const explicitHitPolicyByIndex = [...text.matchAll(/<(?:\w+:)?decisionTable\b[^>]*>/gu)]
    .map((match) => /\bhitPolicy\s*=/u.test(match[0]));

  let counter = 0;
  for (const decision of rootElement.drgElement ?? []) {
    if (decision.$type !== "dmn:Decision") continue;
    const table = decision.decisionTable ?? decision.expression ?? decision.decisionLogic;
    if (!table || table.$type !== "dmn:DecisionTable") continue;
    counter += 1;
    const localId = `DMN-${counter}`;
    const decisionId = decision.id ?? null;
    const span = decisionId ? spanForNeedle(`id="${decisionId}"`) : positions.spanBetween(0, 0);

    const inputs = (table.input ?? []).map((input) => expressionText(input.inputExpression).trim());
    const outputs = (table.output ?? []).map((output) => output.name ?? output.id ?? "");
    const rules = (table.rule ?? []).map((rule) => ({
      when: (rule.inputEntry ?? []).map(entryText),
      then: (rule.outputEntry ?? []).map(entryText),
    }));
    collectTraces(decision, localId, null, span);
    (table.rule ?? []).forEach((rule, index) => collectTraces(rule, localId, index + 1, span));

    const declared = explicitHitPolicyByIndex[counter - 1];
    const explicit = declared ?? (table.hitPolicy !== undefined && table.hitPolicy !== null);
    const explicitHitPolicy = explicit ? (table.hitPolicy ?? "UNIQUE") : null;
    if (!explicit) {
      diagnostics.push({
        code: "DMN_HIT_POLICY_MISSING",
        message: `decision table ${localId} has no explicit hitPolicy; the inherited default UNIQUE applies and should be declared`,
        specSlug,
        span,
      });
    }

    tables.push({
      localId,
      decisionId,
      name: decision.name ?? null,
      hitPolicy: explicitHitPolicy ?? "UNIQUE",
      explicitHitPolicy: explicit,
      inputs,
      outputs,
      rules,
      ruleCount: rules.length,
      span,
    });
  }

  return { diagnostics, tables, traces };
}
