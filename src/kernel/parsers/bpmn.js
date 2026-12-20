// BPMN process projection through bpmn-moddle: flow nodes and sequence flows
// become elements, omp:trace extension elements become trace occurrences, and
// diagram interchange completeness is reported. Read-only: nothing here writes
// XML. The moddle parse is async; the synchronous graph builder consumes the
// projection prepared by buildKernelGraphAsync.
import { BpmnModdle } from "../vendor/moddle.js";
import { Positions } from "./markdown.js";

const MAX_ELEMENTS = 5000;
const SUBPROCESS_TYPES = new Set(["bpmn:SubProcess", "bpmn:Transaction", "bpmn:AdHocSubProcess"]);
// Only flow elements become graph elements. Container-level children
// (documentation, incoming/outgoing, extensionElements, laneSet, artifacts,
// loop characteristics, ...) are skipped, never projected as id-less nodes.
const EXTRA_FLOW_TYPES = new Set([
  "bpmn:SequenceFlow",
  "bpmn:SubProcess",
  "bpmn:AdHocSubProcess",
  "bpmn:Transaction",
  "bpmn:DataObjectReference",
  "bpmn:DataStoreReference",
]);
const FLOW_TYPE_RE = /(?:Task|Event|Gateway|Activity)$/u;
const TRACE_KINDS = new Set(["REFS", "COVERS", "TESTED_BY"]);
const STANDARD_PREFIXES = new Set(["", "bpmn", "omp", "xsi", "bpmndi", "dc", "di", "dmn"]);

// Unprefixed attributes are load-bearing: moddle writes namespaced attributes
// back without their prefix, silently. The descriptor types omp:trace so the
// attributes arrive as ref/kind properties.
const OMP_DESCRIPTOR = {
  name: "Omp",
  uri: "https://omp.dev/bpmn",
  prefix: "omp",
  xml: { tagAlias: "lowerCase" },
  types: [
    {
      name: "Trace",
      superClass: ["Element"],
      properties: [
        { name: "ref", isAttr: true, type: "String" },
        { name: "kind", isAttr: true, type: "String" },
      ],
    },
  ],
};

const moddle = new BpmnModdle({ omp: OMP_DESCRIPTOR });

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

// Moddle types are PascalCase (bpmn:SequenceFlow); the graph contract uses
// XML local names (sequenceFlow, exclusiveGateway, startEvent).
function xmlLocalOf(type) {
  const local = localOf(type);
  return local ? local.charAt(0).toLowerCase() + local.slice(1) : local;
}

function refId(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") return value.id ?? null;
  return null;
}

function textOf(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") return value.body ?? value.text ?? null;
  return null;
}

function isFlowElement(element) {
  const type = element?.$type ?? "";
  return FLOW_TYPE_RE.test(localOf(type)) || EXTRA_FLOW_TYPES.has(type);
}

function collectFlowElements(container, out, state) {
  for (const element of container?.flowElements ?? []) {
    // Collect one past the cap so the check below can distinguish "exactly at
    // the limit" (valid) from "exceeds the limit" (malformed).
    if (state.stop) return;
    if (isFlowElement(element)) {
      out.push(element);
      if (out.length > MAX_ELEMENTS) {
        state.stop = true;
        return;
      }
    }
    if (SUBPROCESS_TYPES.has(element?.$type)) collectFlowElements(element, out, state);
  }
}

function enginePrefixesFromTypes(rootElement) {
  const prefixes = new Set();
  const seen = new Set();
  const visit = (value) => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    const type = value.$type;
    if (typeof type === "string") {
      const prefix = prefixOf(type);
      if (prefix && !STANDARD_PREFIXES.has(prefix)) prefixes.add(prefix);
    }
    for (const [key, child] of Object.entries(value)) {
      const colon = key.indexOf(":");
      if (colon > 0) {
        const prefix = key.slice(0, colon);
        if (!STANDARD_PREFIXES.has(prefix) && prefix !== "xmlns") prefixes.add(prefix);
      }
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child === "object") visit(child);
    }
  };
  visit(rootElement);
  return prefixes;
}

function diagramElementIds(rootElement) {
  const shapeIds = new Set();
  const edgeIds = new Set();
  for (const diagram of rootElement.diagrams ?? []) {
    for (const element of diagram.plane?.planeElement ?? []) {
      const target = refId(element.bpmnElement);
      if (!target) continue;
      if (element.$type === "bpmndi:BPMNShape") shapeIds.add(target);
      if (element.$type === "bpmndi:BPMNEdge") edgeIds.add(target);
    }
  }
  return { shapeIds, edgeIds };
}

export async function parseBpmnDocument({ path, specSlug, text }) {
  const positions = new Positions(text);
  const diagnostics = [];
  const issue = (code, message, offset = 0) => {
    diagnostics.push({ code, message: message.slice(0, 512), specSlug, span: positions.spanBetween(offset, offset) });
  };
  const spanForNeedle = (needle, from = 0) => {
    const index = text.indexOf(needle, from);
    return index < 0 ? positions.spanBetween(0, 0) : positions.spanBetween(index, index + needle.length);
  };
  const empty = { diagnostics, elements: [], traces: [], diagramComplete: false };

  const doctype = /<!DOCTYPE/iu.exec(text);
  if (doctype) {
    issue("BPMN_UNSAFE_XML", "DOCTYPE is forbidden in BPMN documents (external entities are never expanded)", doctype.index);
    return empty;
  }

  let rootElement;
  let references = [];
  try {
    ({ rootElement, references } = await moddle.fromXML(text));
  } catch (error) {
    issue("BPMN_MALFORMED", `not a well-formed BPMN document: ${String(error?.message ?? "missing bpmn:Definitions root").slice(0, 160)}`);
    return empty;
  }
  if (!rootElement || rootElement.$type !== "bpmn:Definitions") {
    issue("BPMN_MALFORMED", "not a well-formed BPMN document: missing bpmn:Definitions root");
    return empty;
  }

  // Engine namespaces (camunda/zeebe/flowable/...) are reported, never
  // silently accepted into the descriptive subset.
  const enginePrefixes = new Set();
  for (const match of text.matchAll(/xmlns:([A-Za-z_][\w.-]*)=/gu)) {
    if (!STANDARD_PREFIXES.has(match[1])) enginePrefixes.add(match[1]);
  }
  for (const prefix of [...new Set([...enginePrefixes, ...enginePrefixesFromTypes(rootElement)])].sort()) {
    diagnostics.push({
      code: "BPMN_ENGINE_EXTENSION",
      message: `engine extension namespace "${prefix}" is outside the descriptive subset`,
      specSlug,
      span: spanForNeedle(`xmlns:${prefix}=`),
    });
  }

  const flowElements = [];
  const state = { stop: false };
  for (const process of (rootElement.rootElements ?? []).filter((el) => el.$type === "bpmn:Process")) {
    collectFlowElements(process, flowElements, state);
    if (state.stop) break;
  }
  if (flowElements.length > MAX_ELEMENTS) {
    issue("BPMN_MALFORMED", `process exceeds ${MAX_ELEMENTS} flow elements`);
  }

  // Moddle leaves dangling IDREFs out of the property and reports them in the
  // unresolved reference list instead. Keep the authored id for diagnostics.
  const unresolvedByElement = new Map();
  for (const reference of references ?? []) {
    if (!reference?.element || typeof reference.property !== "string") continue;
    const property = localOf(reference.property);
    if (!unresolvedByElement.has(reference.element)) unresolvedByElement.set(reference.element, new Map());
    unresolvedByElement.get(reference.element).set(property, reference.id ?? null);
  }
  const unresolvedRef = (element, property) => unresolvedByElement.get(element)?.get(property) ?? null;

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

  for (const element of flowElements) {
    const id = element.id ?? null;
    const span = id ? spanForNeedle(`id="${id}"`) : positions.spanBetween(0, 0);
    if (!id) {
      diagnostics.push({ code: "BPMN_MALFORMED", message: `<${element.$type ?? "bpmn:element"}> has no id attribute`, specSlug, span });
      continue;
    }
    const conditionNode = element.conditionExpression;
    elements.push({
      id,
      elementType: xmlLocalOf(element.$type),
      name: element.name ?? null,
      flowSource: refId(element.sourceRef) ?? unresolvedRef(element, "sourceRef"),
      flowTarget: refId(element.targetRef) ?? unresolvedRef(element, "targetRef"),
      defaultFlow: refId(element.default) ?? unresolvedRef(element, "default"),
      condition: conditionNode ? textOf(conditionNode)?.trim() || null : null,
      span,
    });
    for (const entry of element.extensionElements?.values ?? []) {
      if (prefixOf(entry.$type) !== "omp") continue;
      if (localOf(entry.$type).toLowerCase() !== "trace") continue;
      const ref = entry.ref ?? entry["omp:ref"] ?? null;
      const kind = entry.kind ?? entry["omp:kind"] ?? "REFS";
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
    for (const [label, ref] of [["sourceRef", element.flowSource], ["targetRef", element.flowTarget]]) {
      if (ref && !elementIds.has(ref)) {
        diagnostics.push({
          code: "BROKEN_REFERENCE",
          message: `sequence flow ${element.id} ${label} "${ref}" has no matching flow node`,
          specSlug,
          span: element.span,
        });
      }
    }
  }

  const { shapeIds, edgeIds } = diagramElementIds(rootElement);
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
