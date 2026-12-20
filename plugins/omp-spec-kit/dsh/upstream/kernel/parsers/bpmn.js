// BPMN process projection: flow nodes and sequence flows become elements,
// omp:trace extension elements become trace occurrences, and diagram
// interchange completeness is reported. Read-only: nothing here writes XML.
import { Positions } from "./markdown.js";
import { parseXmlTree, childrenByLocal, childByLocal, allText, walkTree } from "./xml-tree.js";

const MAX_ELEMENTS = 5000;
const SUBPROCESS_LOCALS = new Set(["subProcess", "transaction", "adHocSubProcess"]);
// Only flow elements become graph elements. Container-level children
// (documentation, incoming/outgoing, extensionElements, laneSet, artifacts,
// loop characteristics, ...) are skipped, never projected as id-less nodes.
const EXTRA_FLOW_LOCALS = new Set([
  "sequenceFlow",
  "subProcess",
  "adHocSubProcess",
  "transaction",
  "dataObjectReference",
  "dataStoreReference",
]);
const FLOW_LOCAL_RE = /(?:task|event|gateway|activity)$/iu;
const isFlowElement = (node) => FLOW_LOCAL_RE.test(node.local) || EXTRA_FLOW_LOCALS.has(node.local);
const TRACE_KINDS = new Set(["REFS", "COVERS", "TESTED_BY"]);
const STANDARD_PREFIXES = new Set(["", "bpmn", "omp", "xsi", "bpmndi", "dc", "di", "dmn"]);

export function parseBpmnDocument({ path, specSlug, text }) {
  const positions = new Positions(text);
  const diagnostics = [];
  const issue = (code, message, offset = 0) => {
    diagnostics.push({ code, message: message.slice(0, 512), specSlug, span: positions.spanBetween(offset, offset) });
  };
  const spanForNeedle = (needle, from = 0) => {
    const index = text.indexOf(needle, from);
    return index < 0 ? positions.spanBetween(0, 0) : positions.spanBetween(index, index + needle.length);
  };

  const doctype = /<!DOCTYPE/iu.exec(text);
  if (doctype) {
    issue("BPMN_UNSAFE_XML", "DOCTYPE is forbidden in BPMN documents (external entities are never expanded)", doctype.index);
    return { diagnostics, elements: [], traces: [], diagramComplete: false };
  }

  const { root, error } = parseXmlTree(text);
  if (error || !root || root.local !== "definitions") {
    issue("BPMN_MALFORMED", `not a well-formed BPMN document: ${String(error?.message ?? "missing bpmn:definitions root").slice(0, 160)}`);
    return { diagnostics, elements: [], traces: [], diagramComplete: false };
  }

  // Engine namespaces (camunda/zeebe/flowable/...) are reported, never
  // silently accepted into the descriptive subset.
  const enginePrefixes = new Set();
  walkTree(root, (node) => {
    if (node.prefix && !STANDARD_PREFIXES.has(node.prefix)) enginePrefixes.add(node.prefix);
    for (const key of Object.keys(node.attrs)) {
      const colon = key.indexOf(":");
      if (colon > 0) {
        const prefix = key.slice(0, colon);
        if (!STANDARD_PREFIXES.has(prefix) && prefix !== "xmlns") enginePrefixes.add(prefix);
      }
    }
  });
  for (const prefix of [...enginePrefixes].sort()) {
    diagnostics.push({
      code: "BPMN_ENGINE_EXTENSION",
      message: `engine extension namespace "${prefix}" is outside the descriptive subset`,
      specSlug,
      span: spanForNeedle(`xmlns:${prefix}=`),
    });
  }

  const treeNodes = [];
  const visit = (container) => {
    for (const child of container.children) {
      // Collect one past the cap so the check below can distinguish "exactly at
      // the limit" (valid) from "exceeds the limit" (malformed).
      if (diagnostics.length >= 30 || treeNodes.length > MAX_ELEMENTS) return;
      if (!isFlowElement(child)) continue;
      treeNodes.push(child);
      if (SUBPROCESS_LOCALS.has(child.local)) visit(child);
    }
  };
  for (const process of childrenByLocal(root, "process")) visit(process);
  if (treeNodes.length > MAX_ELEMENTS) {
    issue("BPMN_MALFORMED", `process exceeds ${MAX_ELEMENTS} flow elements`);
  }

  const elements = [];
  const traces = [];
  const seenTraceKeys = new Set();
  const refCursors = new Map();
  const findTraceSpan = (ref) => {
    const needle = `ref="${ref}"`;
    const from = refCursors.get(ref) ?? 0;
    const index = text.indexOf(needle, from);
    if (index < 0) return spanForNeedle(needle);
    refCursors.set(ref, index + needle.length);
    return positions.spanBetween(index, index + needle.length);
  };

  for (const node of treeNodes) {
    const id = node.attrs.id;
    const span = id ? spanForNeedle(`id="${id}"`) : positions.spanBetween(0, 0);
    if (!id) {
      diagnostics.push({ code: "BPMN_MALFORMED", message: `<${node.qname}> has no id attribute`, specSlug, span });
      continue;
    }
    const conditionNode = childByLocal(node, "conditionExpression");
    elements.push({
      id,
      elementType: node.local,
      name: node.attrs.name ?? null,
      flowSource: node.attrs.sourceRef ?? null,
      flowTarget: node.attrs.targetRef ?? null,
      defaultFlow: node.attrs.default ?? null,
      condition: conditionNode ? allText(conditionNode).trim() || null : null,
      span,
    });
    const extensionElements = childByLocal(node, "extensionElements");
    for (const entry of childrenByLocal(extensionElements, "trace")) {
      if (entry.prefix !== "omp") continue;
      const ref = entry.attrs.ref;
      const kind = entry.attrs.kind ?? "REFS";
      const traceSpan = ref ? findTraceSpan(ref) : span;
      if (typeof ref !== "string" || ref === "") {
        diagnostics.push({ code: "MALFORMED_REFERENCE", message: `omp:trace on ${id} has no ref attribute`, specSlug, span: traceSpan });
        continue;
      }
      if (!TRACE_KINDS.has(kind)) {
        diagnostics.push({ code: "MALFORMED_REFERENCE", message: `omp:trace on ${id} uses unknown kind "${kind}"`, specSlug, span: traceSpan });
        continue;
      }
      if (!ref.includes(":")) {
        diagnostics.push({
          code: "UNQUALIFIED_CROSS_SPEC_REFERENCE",
          message: `omp:trace on ${id} targets "${ref}" without a spec qualifier; use <spec-slug>:<ID>`,
          specSlug,
          span: traceSpan,
        });
        continue;
      }
      const key = `${id}|${ref}|${kind}`;
      if (seenTraceKeys.has(key)) {
        diagnostics.push({ code: "DUPLICATE_DEFINITION", message: `duplicate omp:trace ${kind} -> ${ref} on ${id}`, specSlug, span: traceSpan });
        continue;
      }
      seenTraceKeys.add(key);
      traces.push({ elementId: id, ref, kind, span: traceSpan });
    }
  }

  const elementIds = new Set(elements.map((element) => element.id));
  for (const element of elements) {
    if (element.elementType !== "sequenceFlow") continue;
    for (const [label, refId] of [["sourceRef", element.flowSource], ["targetRef", element.flowTarget]]) {
      if (refId && !elementIds.has(refId)) {
        diagnostics.push({
          code: "BROKEN_REFERENCE",
          message: `sequence flow ${element.id} ${label} "${refId}" has no matching flow node`,
          specSlug,
          span: element.span,
        });
      }
    }
  }

  const shapeIds = new Set();
  const edgeIds = new Set();
  walkTree(root, (node) => {
    if (node.local === "BPMNShape" && node.attrs.bpmnElement) shapeIds.add(node.attrs.bpmnElement);
    if (node.local === "BPMNEdge" && node.attrs.bpmnElement) edgeIds.add(node.attrs.bpmnElement);
  });
  const missingDiagram = elements.filter((element) =>
    element.elementType === "sequenceFlow" ? !edgeIds.has(element.id) : !shapeIds.has(element.id));
  const diagramComplete = missingDiagram.length === 0;
  if (missingDiagram.length > 0) {
    diagnostics.push({
      code: "BPMN_DI_INCOMPLETE",
      message: `${missingDiagram.length} element(s) have no diagram entry (first: ${missingDiagram[0].id})`,
      specSlug,
      span: spanForNeedle("definitions"),
    });
  }

  return { diagnostics, elements, traces, diagramComplete };
}
