import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { buildKernelGraph, buildKernelGraphAsync } from "../src/kernel/graph/build.js";
import { parseBpmnDocument } from "../src/kernel/parsers/bpmn.js";
import { parseDmnDocument } from "../src/kernel/parsers/dmn.js";
import { parseXmlTree, allText, childrenByLocal } from "../src/kernel/parsers/xml-tree.js";
import { executeDocumentOperation } from "../src/adapters/document-service.js";
import {
  canonicalDocumentFilename, canonicalDocumentKind, MARKDOWN_DOCUMENT_KINDS, XML_DOCUMENT_KINDS,
  DIAGNOSTIC_DEFAULT_SEVERITY,
} from "../src/kernel/types.js";
import { makeDiagnostic } from "../src/kernel/diagnostics.js";
import { localIdKind } from "../src/kernel/identity.js";
import { endpointAllowed } from "../src/kernel/graph/resolve-edges.js";

const SLUG = "bpmn-lab";

const BPMN_NS = `xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:omp="https://omp.dev/bpmn" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"`;
const DI_NS = `xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI"`;

function bpmnXml({ traces = true, di = true, extraTrace = "" } = {}) {
  const gatewayTraces = traces
    ? `<bpmn:extensionElements><omp:trace ref="bpmn-lab:FR-1" kind="COVERS"/><omp:trace ref="bpmn-lab:DMN-1" kind="REFS"/>${extraTrace}</bpmn:extensionElements>`
    : "";
  const shapes = di
    ? `<bpmndi:BPMNDiagram id="Diagram_1"><bpmndi:BPMNPlane id="Plane_1" bpmnElement="P1">${[
        "Start_1", "Task_check", "Gateway_1", "Task_store", "Task_diag", "End_1",
      ].map((id) => `<bpmndi:BPMNShape id="${id}_di" bpmnElement="${id}"><dc:Bounds x="0" y="0" width="100" height="80"/></bpmndi:BPMNShape>`).join("")}${[
        "F1", "F2", "F3", "F4", "F5", "F6",
      ].map((id) => `<bpmndi:BPMNEdge id="${id}_di" bpmnElement="${id}"><di:waypoint x="0" y="0"/></bpmndi:BPMNEdge>`).join("")}</bpmndi:BPMNPlane></bpmndi:BPMNDiagram>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions ${BPMN_NS} ${DI_NS} id="Definitions_1" targetNamespace="https://example.com/bpmn-lab">
  <bpmn:process id="P1" isExecutable="false">
    <bpmn:startEvent id="Start_1"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:task id="Task_check" name="Проверить модель"><bpmn:incoming>F1</bpmn:incoming><bpmn:outgoing>F2</bpmn:outgoing></bpmn:task>
    <bpmn:exclusiveGateway id="Gateway_1" name="Ссылки и DI разрешаются?">${gatewayTraces}<bpmn:incoming>F2</bpmn:incoming><bpmn:outgoing>F3</bpmn:outgoing><bpmn:outgoing>F4</bpmn:outgoing></bpmn:exclusiveGateway>
    <bpmn:task id="Task_store" name="Сохранить документ"><bpmn:incoming>F3</bpmn:incoming><bpmn:outgoing>F5</bpmn:outgoing></bpmn:task>
    <bpmn:task id="Task_diag" name="Вернуть диагностику"><bpmn:incoming>F4</bpmn:incoming><bpmn:outgoing>F6</bpmn:outgoing></bpmn:task>
    <bpmn:endEvent id="End_1"><bpmn:incoming>F5</bpmn:incoming><bpmn:incoming>F6</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start_1" targetRef="Task_check"/>
    <bpmn:sequenceFlow id="F2" sourceRef="Task_check" targetRef="Gateway_1"/>
    <bpmn:sequenceFlow id="F3" name="accepted" sourceRef="Gateway_1" targetRef="Task_store">
      <bpmn:extensionElements><omp:trace ref="bpmn-lab:DMN-1#R1" kind="REFS"/><omp:trace ref="bpmn-lab:UC-1#accepted" kind="REFS"/></bpmn:extensionElements>
      <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">ссылки разрешаются и DI полная</bpmn:conditionExpression>
    </bpmn:sequenceFlow>
    <bpmn:sequenceFlow id="F4" name="rejected" sourceRef="Gateway_1" targetRef="Task_diag">
      <bpmn:extensionElements><omp:trace ref="bpmn-lab:DMN-1#R2" kind="REFS"/><omp:trace ref="bpmn-lab:DMN-1#R3" kind="REFS"/></bpmn:extensionElements>
      <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">ссылка не разрешается или DI неполная</bpmn:conditionExpression>
    </bpmn:sequenceFlow>
    <bpmn:sequenceFlow id="F5" sourceRef="Task_store" targetRef="End_1"/>
    <bpmn:sequenceFlow id="F6" sourceRef="Task_diag" targetRef="End_1"/>
  </bpmn:process>
  ${shapes}
</bpmn:definitions>`;
}

function dmnXml({ hitPolicy = true } = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" id="Definitions_DMN" targetNamespace="https://example.com/bpmn-lab">
  <decision id="Decision_1" name="Можно ли сохранять модель?">
    <decisionTable id="Table_1"${hitPolicy ? ' hitPolicy="FIRST"' : ""}>
      <input id="Input_1"><inputExpression id="InputExpression_1" typeRef="boolean"><text>linksResolve</text></inputExpression></input>
      <input id="Input_2"><inputExpression id="InputExpression_2" typeRef="boolean"><text>diComplete</text></inputExpression></input>
      <output id="Output_1" name="outcome" typeRef="string"/>
      <rule id="Rule_1"><inputEntry id="Rule_1_1"><text>true</text></inputEntry><inputEntry id="Rule_1_2"><text>true</text></inputEntry><outputEntry id="Rule_1_o"><text>"accepted"</text></outputEntry></rule>
      <rule id="Rule_2"><inputEntry id="Rule_2_1"><text>true</text></inputEntry><inputEntry id="Rule_2_2"><text>false</text></inputEntry><outputEntry id="Rule_2_o"><text>"rejected"</text></outputEntry></rule>
      <rule id="Rule_3"><inputEntry id="Rule_3_1"><text>false</text></inputEntry><inputEntry id="Rule_3_2"><text>-</text></inputEntry><outputEntry id="Rule_3_o"><text>"rejected"</text></outputEntry></rule>
    </decisionTable>
  </decision>
</definitions>`;
}

const STORIES = `Feature: Lab

  @story:US-1
  Rule: Store a process
    Actor: Author
    Goal: Store the model
    Benefit: It is kept

    @feature1 @id:SCEN-lab-stored
    Scenario: Stored
      Given a parsed model
      When the author stores it
      Then the model is stored
`;

const CASES = `Feature: Lab cases

  @case:UC-1 @story:US-1
  Rule: Store a process model
    Actor: Author
    Boundary: Repository
    Trigger: Author stores the model
    Precondition: The model parses
    Success: The model is stored
    Step: check | Check the model
    Step: store | Store the model
    Branch: accepted | check | links resolve | store the model | end
    Branch: rejected | check | a link is missing | store the model | end
`;

function corpus({ bpmn = bpmnXml(), dmn = dmnXml() } = {}) {
  const texts = new Map([
    [`.specs/${SLUG}/FR.md`, "# Functional requirements\n\n## FR-1: Store process\n\nThe model is stored.\n"],
    [`.specs/${SLUG}/${SLUG}-user-stories.feature`, STORIES],
    [`.specs/${SLUG}/${SLUG}-use-cases.feature`, CASES],
    [`.specs/${SLUG}/${SLUG}-process.bpmn`, bpmn],
    [`.specs/${SLUG}/${SLUG}-decisions.dmn`, dmn],
  ]);
  return [...texts].filter(([, text]) => text !== null).map(([filePath, text]) => ({ path: filePath, bytes: Buffer.from(text, "utf8") }));
}

const build = (options) => buildKernelGraphAsync({ files: corpus(options) });
const node = (graph, canonicalId) => graph.nodes.find((entry) => entry.canonicalId === canonicalId);
const traceEdges = (graph) => graph.edges.filter((edge) => edge.type === "BPMN_TRACE");
const codes = (diagnostics) => diagnostics.map((entry) => entry.code);

describe("XML tree", () => {
  it("keeps nesting, self-closing elements, decoded entities and raw CDATA", async () => {
    const xml = `<root xmlns:a="urn:x"><a:item id="1" name="A &amp; B"><child/>text &gt; end<![CDATA[<raw & stuff>]]></a:item></root>`;
    const { root, error } = parseXmlTree(xml);
    assert.equal(error, null);
    assert.equal(root.local, "root");
    const item = childrenByLocal(root, "item")[0];
    assert.equal(item.prefix, "a");
    assert.equal(item.attrs.id, "1");
    assert.equal(item.attrs.name, "A & B");
    assert.equal(item.children.length, 1);
    assert.equal(item.children[0].local, "child");
    assert.equal(allText(item).includes("text > end"), true);
    assert.equal(allText(item).includes("<raw & stuff>"), true);
    assert.equal(allText(item).includes("[object Object]"), false);
  });

  it("reports malformed XML instead of returning a partial root", async () => {
    const { root, error } = parseXmlTree("<root><unclosed>");
    assert.equal(root, null);
    assert.ok(error);
  });
});

describe("BPMN/DMN document kinds", () => {
  it("maps canonical filenames and keeps XML kinds out of the Markdown parser", async () => {
    assert.equal(canonicalDocumentKind("demo-process.bpmn", "demo"), "BPMN_PROCESS");
    assert.equal(canonicalDocumentKind("demo-decisions.dmn", "demo"), "DMN_DECISIONS");
    assert.equal(canonicalDocumentFilename("BPMN_PROCESS", "demo"), "demo-process.bpmn");
    assert.equal(canonicalDocumentFilename("DMN_DECISIONS", "demo"), "demo-decisions.dmn");
    assert.deepEqual([...XML_DOCUMENT_KINDS].sort(), ["BPMN_PROCESS", "DMN_DECISIONS"]);
    assert.equal(MARKDOWN_DOCUMENT_KINDS.includes("BPMN_PROCESS"), false);
    assert.equal(MARKDOWN_DOCUMENT_KINDS.includes("DMN_DECISIONS"), false);
  });

  it("orders local-id roles so branches, tables and BPMN ids resolve correctly", async () => {
    assert.equal(localIdKind("UC-1#happy"), "BRANCH");
    assert.equal(localIdKind("DMN-1#R2"), "DECISION_TABLE");
    assert.equal(localIdKind("DMN-1"), "DECISION_TABLE");
    assert.equal(localIdKind("Task_1"), "BPMN_ELEMENT");
    assert.equal(localIdKind("FR-1"), "FUNCTIONAL_REQUIREMENT");
    assert.equal(endpointAllowed("BPMN_TRACE", "BPMN_ELEMENT", "SCENARIO"), true);
    assert.equal(endpointAllowed("BPMN_TRACE", "BPMN_ELEMENT", "BPMN_ELEMENT"), false);
  });

  it("selects a default severity for every new diagnostic code", async () => {
    for (const code of ["BPMN_MALFORMED", "BPMN_UNSAFE_XML", "BPMN_DI_INCOMPLETE", "BPMN_ENGINE_EXTENSION", "DMN_MALFORMED", "DMN_UNSAFE_XML", "DMN_HIT_POLICY_MISSING", "DMN_ENGINE_EXTENSION"]) {
      const diagnostic = makeDiagnostic({ code, message: code, span: { startLine: 1, startColumn: 1, startOffset: 0, endLine: 1, endColumn: 1, endOffset: 0 } });
      assert.equal(diagnostic.code, code);
      assert.equal(diagnostic.severity, DIAGNOSTIC_DEFAULT_SEVERITY[code]);
    }
  });
});

describe("BPMN parser projection", () => {
  it("projects flow nodes, flows, traces, and DI status", async () => {
    const parsed = await parseBpmnDocument({ path: "x.bpmn", specSlug: SLUG, text: bpmnXml() });
    assert.deepEqual(parsed.diagnostics, []);
    assert.equal(parsed.diagramComplete, true);
    assert.equal(parsed.elements.length, 12);
    const gateway = parsed.elements.find((entry) => entry.id === "Gateway_1");
    assert.equal(gateway.elementType, "exclusiveGateway");
    assert.equal(gateway.name, "Ссылки и DI разрешаются?");
    assert.deepEqual(
      parsed.traces.filter((trace) => trace.elementId === "Gateway_1").map((trace) => trace.ref),
      ["bpmn-lab:FR-1", "bpmn-lab:DMN-1"],
    );
    const flow3 = parsed.elements.find((entry) => entry.id === "F3");
    assert.equal(flow3.flowSource, "Gateway_1");
    assert.equal(flow3.flowTarget, "Task_store");
    assert.match(flow3.condition, /ссылки/);
  });

  it("reports missing diagram geometry as BPMN_DI_INCOMPLETE", async () => {
    const parsed = await parseBpmnDocument({ path: "x.bpmn", specSlug: SLUG, text: bpmnXml({ di: false }) });
    assert.equal(parsed.diagramComplete, false);
    assert.ok(parsed.diagnostics.some((entry) => entry.code === "BPMN_DI_INCOMPLETE"));
  });

  it("refuses DOCTYPE and a foreign root without projecting anything", async () => {
    const doctype = await parseBpmnDocument({
      path: "x.bpmn", specSlug: SLUG,
      text: `<?xml version="1.0"?><!DOCTYPE bpmn:definitions [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="D"/>`,
    });
    assert.deepEqual(doctype.elements, []);
    assert.deepEqual(doctype.traces, []);
    assert.equal(doctype.diagramComplete, false);
    assert.deepEqual(codes(doctype.diagnostics), ["BPMN_UNSAFE_XML"]);

    const foreign = await parseBpmnDocument({ path: "x.bpmn", specSlug: SLUG, text: `<?xml version="1.0"?><other:root xmlns:other="urn:other"><other:process id="P1"/></other:root>` });
    assert.deepEqual(foreign.elements, []);
    assert.equal(foreign.diagramComplete, false);
    assert.deepEqual(codes(foreign.diagnostics), ["BPMN_MALFORMED"]);
  });

  it("skips container children, keeps flow allowlist entries and reports an id-less flow element", async () => {
    const text = `<?xml version="1.0"?>
<bpmn:definitions ${BPMN_NS} id="Definitions_1" targetNamespace="x">
  <bpmn:process id="P1"><bpmn:documentation>Process docs</bpmn:documentation>
    <bpmn:subProcess id="Sub_1" name="Подпроцесс">
      <bpmn:extensionElements><omp:trace ref="bpmn-lab:FR-1" kind="REFS"/></bpmn:extensionElements>
      <bpmn:incoming>F1</bpmn:incoming><bpmn:outgoing>F2</bpmn:outgoing>
      <bpmn:userTask id="Task_inner" name="Внутренняя задача"/>
      <bpmn:callActivity id="Call_1" name="Вызов"/>
      <bpmn:multiInstanceLoopCharacteristics><bpmn:loopCondition>всегда</bpmn:loopCondition></bpmn:multiInstanceLoopCharacteristics>
    </bpmn:subProcess>
    <bpmn:task name="Без id"/>
    <bpmn:sequenceFlow id="F1" sourceRef="Sub_1" targetRef="Sub_1"/>
    <bpmn:sequenceFlow id="F2" sourceRef="Sub_1" targetRef="Sub_1"/>
  </bpmn:process>
</bpmn:definitions>`;
    const parsed = await parseBpmnDocument({ path: "x.bpmn", specSlug: SLUG, text });
    assert.deepEqual(parsed.elements.map((entry) => entry.id), ["Sub_1", "Task_inner", "Call_1", "F1", "F2"]);
    assert.equal(parsed.engineExtensions, undefined);
    assert.ok(parsed.diagnostics.some((entry) => entry.code === "BPMN_MALFORMED" && entry.message.includes("no id")));
    assert.ok(parsed.traces.some((trace) => trace.elementId === "Sub_1"));
  });

  it("reports trace diagnostics in one pass and drops the bad entries", async () => {
    const text = bpmnXml({ extraTrace:
      `<omp:trace ref="bpmn-lab:FR-1" kind="COVERS"/><omp:trace ref="FR-1" kind="COVERS"/><omp:trace ref="bpmn-lab:FR-2" kind="NOPE"/><omp:trace kind="COVERS"/>` });
    const parsed = await parseBpmnDocument({ path: "x.bpmn", specSlug: SLUG, text });
    const found = codes(parsed.diagnostics);
    assert.ok(found.includes("DUPLICATE_DEFINITION"));
    assert.ok(found.includes("UNQUALIFIED_CROSS_SPEC_REFERENCE"));
    assert.ok(found.includes("MALFORMED_REFERENCE"));
    assert.equal(parsed.traces.filter((trace) => trace.elementId === "Gateway_1").length, 2);
  });

  it("accepts exactly 5000 flow elements and rejects one more", async () => {
    const make = (count) => `<bpmn:definitions ${BPMN_NS} id="D" targetNamespace="x"><bpmn:process id="P1">${
      Array.from({ length: count }, (_, index) => `<bpmn:task id="T${index + 1}"/>`).join("")
    }</bpmn:process></bpmn:definitions>`;
    const atLimit = await parseBpmnDocument({ path: "x.bpmn", specSlug: SLUG, text: make(5000) });
    assert.equal(codes(atLimit.diagnostics).includes("BPMN_MALFORMED"), false);
    const overLimit = await parseBpmnDocument({ path: "x.bpmn", specSlug: SLUG, text: make(5001) });
    assert.ok(codes(overLimit.diagnostics).includes("BPMN_MALFORMED"));
  });
});

describe("DMN parser projection", () => {
  it("projects decision tables with ordered rules and hit policy", async () => {
    const parsed = await parseDmnDocument({ path: "x.dmn", specSlug: SLUG, text: dmnXml() });
    assert.deepEqual(parsed.diagnostics, []);
    assert.equal(parsed.tables.length, 1);
    assert.equal(parsed.tables[0].localId, "DMN-1");
    assert.equal(parsed.tables[0].hitPolicy, "FIRST");
    assert.equal(parsed.tables[0].ruleCount, 3);
    assert.deepEqual(parsed.tables[0].inputs, ["linksResolve", "diComplete"]);
    assert.deepEqual(parsed.tables[0].outputs, ["outcome"]);
    assert.deepEqual(parsed.tables[0].rules.map((rule) => rule.then), [["\"accepted\""], ["\"rejected\""], ["\"rejected\""]]);
  });

  it("reports a missing hit policy and applies the inherited default", async () => {
    const parsed = await parseDmnDocument({ path: "x.dmn", specSlug: SLUG, text: dmnXml({ hitPolicy: false }) });
    assert.ok(parsed.diagnostics.some((entry) => entry.code === "DMN_HIT_POLICY_MISSING"));
    assert.equal(parsed.tables[0].hitPolicy, "UNIQUE");
    assert.equal(parsed.tables[0].explicitHitPolicy, false);
  });

  it("refuses DMN DOCTYPE and a foreign root without projecting tables", async () => {
    const doctype = await parseDmnDocument({
      path: "x.dmn", specSlug: SLUG,
      text: `<?xml version="1.0"?><!DOCTYPE definitions [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" id="D"/>`,
    });
    assert.deepEqual(doctype.tables, []);
    assert.deepEqual(codes(doctype.diagnostics), ["DMN_UNSAFE_XML"]);
    const foreign = await parseDmnDocument({ path: "x.dmn", specSlug: SLUG, text: `<?xml version="1.0"?><other:root xmlns:other="urn:other"/>` });
    assert.deepEqual(foreign.tables, []);
    assert.deepEqual(codes(foreign.diagnostics), ["DMN_MALFORMED"]);
  });

  it("preserves CDATA expression text verbatim", async () => {
    const text = dmnXml()
      .replace("<text>linksResolve</text>", "<text><![CDATA[linksResolve]]></text>")
      .replace("<text>true</text>", "<text><![CDATA[true]]></text>");
    const parsed = await parseDmnDocument({ path: "x.dmn", specSlug: SLUG, text });
    assert.equal(parsed.tables[0].inputs[0], "linksResolve");
    assert.equal(parsed.tables[0].rules[0].when[0], "true");
    assert.equal(JSON.stringify(parsed.tables).includes("[object Object]"), false);
  });

  it("numbers only decisions that carry a table", async () => {
    const text = `<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" id="D" targetNamespace="x">
      <decision id="NoTable"><decisionTable id="T0" hitPolicy="UNIQUE"><output id="O0" name="o"/></decisionTable></decision>
      <decision id="Skipped" name="Без таблицы"/>
      <decision id="WithTable" name="С таблицей"><decisionTable id="T1" hitPolicy="FIRST">
        <input id="I1"><inputExpression id="IE1"><text>a</text></inputExpression></input>
        <output id="O1" name="o"/>
        <rule id="R1"><inputEntry id="R1i"><text>true</text></inputEntry><outputEntry id="R1o"><text>"x"</text></outputEntry></rule>
        <rule id="R2"><inputEntry id="R2i"><text>false</text></inputEntry><outputEntry id="R2o"><text>"y"</text></outputEntry></rule>
      </decisionTable></decision>
    </definitions>`;
    const parsed = await parseDmnDocument({ path: "x.dmn", specSlug: SLUG, text });
    assert.deepEqual(parsed.tables.map((table) => table.localId), ["DMN-1", "DMN-2"]);
    assert.equal(parsed.tables[1].decisionId, "WithTable");
    assert.equal(parsed.tables[1].rules.length, 2);
    assert.equal(parsed.diagnostics.some((entry) => entry.code === "DMN_HIT_POLICY_MISSING"), false);
  });
});

describe("BPMN and DMN in the corpus graph", () => {
  it("creates BPMN_ELEMENT, DECISION_TABLE, and BRANCH nodes with BPMN_TRACE edges", async () => {
    const { graph, diagnostics } = await build();
    const relevant = diagnostics.filter((entry) => /^(BPMN|DMN)_/u.test(entry.code) || entry.code === "BROKEN_REFERENCE");
    assert.deepEqual(relevant, [], JSON.stringify(relevant, null, 2));

    const gateway = node(graph, `${SLUG}:Gateway_1`);
    assert.equal(gateway.kind, "BPMN_ELEMENT");
    assert.equal(gateway.attributes.elementType, "exclusiveGateway");
    assert.equal(gateway.attributes.traceCount, 2);

    const table = node(graph, `${SLUG}:DMN-1`);
    assert.equal(table.kind, "DECISION_TABLE");
    assert.equal(table.attributes.hitPolicy, "FIRST");
    assert.equal(table.attributes.rules, 3);
    assert.equal(table.attributes.decisionId, "Decision_1");

    const branch = node(graph, `${SLUG}:UC-1#accepted`);
    assert.equal(branch.kind, "BRANCH");
    assert.equal(branch.attributes.caseId, "UC-1");
    assert.equal(branch.attributes.branchId, "accepted");
    assert.equal(branch.attributes.decision, "check");
    assert.equal(branch.attributes.condition, "links resolve");
    assert.equal(branch.attributes.outcome, "store the model");
    assert.equal(branch.attributes.exit, "end");

    const edges = traceEdges(graph);
    const has = (from, to) => edges.some((edge) => edge.from === from && edge.to === to);
    assert.equal(has(`${SLUG}:Gateway_1`, `${SLUG}:FR-1`), true);
    assert.equal(has(`${SLUG}:Gateway_1`, `${SLUG}:DMN-1`), true);
    assert.equal(has(`${SLUG}:F3`, `${SLUG}:DMN-1`), true);
    assert.equal(has(`${SLUG}:F3`, `${SLUG}:UC-1#accepted`), true);
    assert.equal(has(`${SLUG}:F4`, `${SLUG}:DMN-1`), true);
  });

  it("reports a dangling trace target as BROKEN_REFERENCE", async () => {
    const { graph, diagnostics } = await build({
      bpmn: bpmnXml({ extraTrace: `<omp:trace ref="bpmn-lab:FR-9" kind="COVERS"/>` }),
    });
    assert.ok(codes(diagnostics).includes("BROKEN_REFERENCE"));
    assert.equal(traceEdges(graph).some((edge) => edge.to === `${SLUG}:FR-9`), false);
  });

  it("reports an unqualified trace as UNQUALIFIED_CROSS_SPEC_REFERENCE without an edge", async () => {
    const { graph, diagnostics } = await build({
      bpmn: bpmnXml({ extraTrace: `<omp:trace ref="FR-1" kind="COVERS"/>` }),
    });
    assert.ok(codes(diagnostics).includes("UNQUALIFIED_CROSS_SPEC_REFERENCE"));
    const gatewayEdges = traceEdges(graph).filter((edge) => edge.from === `${SLUG}:Gateway_1` && edge.to === `${SLUG}:FR-1`);
    assert.equal(gatewayEdges.length, 1);
  });

  it("resolves an in-range DMN row to its table and rejects an out-of-range row", async () => {
    const { graph, diagnostics } = await build({
      bpmn: bpmnXml({ extraTrace: `<omp:trace ref="bpmn-lab:DMN-1#R9" kind="REFS"/>` }),
    });
    assert.ok(codes(diagnostics).includes("BROKEN_REFERENCE"));
    const rowEdges = traceEdges(graph).filter((edge) => edge.from === `${SLUG}:F3` && edge.to === `${SLUG}:DMN-1`);
    assert.equal(rowEdges.length, 1);
  });

  it("reports a duplicate trace as DUPLICATE_DEFINITION", async () => {
    const { diagnostics } = await build({
      bpmn: bpmnXml({ extraTrace: `<omp:trace ref="bpmn-lab:FR-1" kind="COVERS"/>` }),
    });
    assert.ok(codes(diagnostics).includes("DUPLICATE_DEFINITION"));
  });

  it("projects REQUIREMENTS.md R headings and traces to R and DECISION nodes", async () => {
    const files = [
      ...corpus({
        bpmn: bpmnXml({
          extraTrace: `<omp:trace ref="bpmn-lab:R-1" kind="REFS"/><omp:trace ref="bpmn-lab:DEC-1" kind="REFS"/>`,
        }),
      }),
      { path: `.specs/${SLUG}/REQUIREMENTS.md`, bytes: Buffer.from("# Requirements\n\n## R-1 — Top level\n\nBody.\n") },
      { path: `.specs/${SLUG}/DESIGN.md`, bytes: Buffer.from("# Design\n\n## DEC-1: Chosen approach\n\nBody.\n") },
    ];
    const { graph, diagnostics } = await buildKernelGraphAsync({ files });
    assert.equal(node(graph, `${SLUG}:R-1`)?.kind, "REQUIREMENT");
    assert.equal(node(graph, `${SLUG}:DEC-1`)?.kind, "DECISION");
    const edges = traceEdges(graph);
    assert.ok(edges.some((edge) => edge.from === `${SLUG}:Gateway_1` && edge.to === `${SLUG}:R-1`));
    assert.ok(edges.some((edge) => edge.from === `${SLUG}:Gateway_1` && edge.to === `${SLUG}:DEC-1`));
    assert.equal(codes(diagnostics).includes("BROKEN_REFERENCE"), false);
  });
});

describe("document service for BPMN and DMN documents", () => {
  it("lists, reads, and refuses attachments; preflight carries the contract", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "omp-bpmn-doc-"));
    try {
      const dir = path.join(root, ".specs", SLUG);
      await mkdir(dir, { recursive: true });
      const bpmn = bpmnXml();
      await writeFile(path.join(dir, `${SLUG}-process.bpmn`), bpmn);
      await writeFile(path.join(dir, `${SLUG}-decisions.dmn`), dmnXml());
      await writeFile(path.join(dir, "README.md"), "# bpmn-lab\n\nProcess-Model: required\n");
      await writeFile(path.join(dir, "picture.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

      const list = await executeDocumentOperation(root, "listSpecDocs", { spec: SLUG });
      assert.equal(list.ok, true, JSON.stringify(list.error));
      assert.ok(list.data.docs.includes(`${SLUG}-process.bpmn`));
      assert.ok(list.data.docs.includes(`${SLUG}-decisions.dmn`));
      assert.ok(list.data.attachments.includes("picture.png"));
      assert.equal(list.data.attachments.includes(`${SLUG}-process.bpmn`), false);

      const read = await executeDocumentOperation(root, "readSpecDoc", { spec: SLUG, doc: `${SLUG}-process.bpmn` });
      assert.equal(read.ok, true, JSON.stringify(read.error));
      assert.equal(await readFile(path.join(dir, `${SLUG}-process.bpmn`), "utf8"), bpmn);
      assert.ok(read.data.content.includes("Gateway_1"));

      const attachment = await executeDocumentOperation(root, "readAttachment", { spec: SLUG, path: `${SLUG}-process.bpmn` });
      assert.equal(attachment.ok, false);
      assert.equal(attachment.error.code, "ATTACHMENT_NOT_FOUND");

      const preflight = await executeDocumentOperation(root, "mcpPreflight", {}, {});
      assert.equal(preflight.ok, true, JSON.stringify(preflight.error));
      assert.equal(typeof preflight.data.contract, "object");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
