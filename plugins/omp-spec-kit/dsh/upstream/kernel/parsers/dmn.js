// DMN decisions projection: every decision table becomes one DECISION_TABLE
// definition (DMN-<n> in document order) with its hit policy, inputs,
// outputs, and ordered rows. omp:trace extension elements on a decision or
// on a single rule become trace occurrences against the table (row-scoped
// when they sit on a rule). Read-only.
import { Positions } from "./markdown.js";
import { parseXmlTree, childrenByLocal, childByLocal, allText, walkTree } from "./xml-tree.js";

const MAX_ITEMS = 5000;
const ENGINE_PREFIXES = new Set(["camunda", "zeebe", "kie", "kogito", "flowable"]);
const TRACE_KINDS = new Set(["REFS", "COVERS", "TESTED_BY"]);

export function parseDmnDocument({ path, specSlug, text }) {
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
    const extensionElements = childByLocal(holder, "extensionElements");
    for (const entry of childrenByLocal(extensionElements, "trace")) {
      if (entry.prefix !== "omp") continue;
      const ref = entry.attrs.ref;
      const kind = entry.attrs.kind ?? "REFS";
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

  const doctype = /<!DOCTYPE/iu.exec(text);
  if (doctype) {
    issue("DMN_UNSAFE_XML", "DOCTYPE is forbidden in DMN documents (external entities are never expanded)", doctype.index);
    return { diagnostics, tables, traces };
  }

  const { root, error } = parseXmlTree(text);
  if (error || !root || root.local !== "definitions") {
    issue("DMN_MALFORMED", `not a well-formed DMN document: ${String(error?.message ?? "missing dmn:definitions root").slice(0, 160)}`);
    return { diagnostics, tables, traces };
  }

  const enginePrefixes = new Set();
  let nodeCount = 0;
  walkTree(root, (node) => {
    nodeCount += 1;
    if (ENGINE_PREFIXES.has(node.prefix)) enginePrefixes.add(node.prefix);
    for (const key of Object.keys(node.attrs)) {
      const colon = key.indexOf(":");
      if (colon > 0 && ENGINE_PREFIXES.has(key.slice(0, colon))) enginePrefixes.add(key.slice(0, colon));
    }
  });
  for (const prefix of [...enginePrefixes].sort()) {
    diagnostics.push({
      code: "DMN_ENGINE_EXTENSION",
      message: `engine extension namespace "${prefix}" is reported and preserved raw, not executed`,
      specSlug,
      span: spanForNeedle(`xmlns:${prefix}=`),
    });
  }
  if (nodeCount > MAX_ITEMS) {
    issue("DMN_MALFORMED", `document exceeds ${MAX_ITEMS} elements`);
    return { diagnostics, tables, traces };
  }

  let counter = 0;
  for (const decision of childrenByLocal(root, "decision")) {
    const table = childByLocal(decision, "decisionTable");
    if (!table) continue;
    counter += 1;
    const localId = `DMN-${counter}`;
    const decisionId = decision.attrs.id ?? null;
    const span = decisionId ? spanForNeedle(`id="${decisionId}"`) : positions.spanBetween(0, 0);

    const inputs = childrenByLocal(table, "input").map((input) => {
      const expression = childByLocal(input, "inputExpression");
      return expression ? allText(expression).trim() : "";
    });
    const outputs = childrenByLocal(table, "output").map((output) => output.attrs.name ?? output.attrs.id ?? "");
    const ruleNodes = childrenByLocal(table, "rule");
    const rules = ruleNodes.map((rule) => ({
      when: childrenByLocal(rule, "inputEntry").map((entry) => allText(entry).trim()),
      then: childrenByLocal(rule, "outputEntry").map((entry) => allText(entry).trim()),
    }));
    collectTraces(decision, localId, null, span);
    ruleNodes.forEach((rule, index) => collectTraces(rule, localId, index + 1, span));

    const explicitHitPolicy = table.attrs.hitPolicy ?? null;
    if (!explicitHitPolicy) {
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
      name: decision.attrs.name ?? null,
      hitPolicy: explicitHitPolicy ?? "UNIQUE",
      explicitHitPolicy: explicitHitPolicy !== null,
      inputs,
      outputs,
      rules,
      ruleCount: rules.length,
      span,
    });
  }

  return { diagnostics, tables, traces };
}
