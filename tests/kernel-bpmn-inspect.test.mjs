import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { buildKernelGraphAsync } from "../src/kernel/graph/build.js";
import { parseBpmnDocument } from "../src/kernel/parsers/bpmn.js";
import { bpmnCoverage } from "../src/kernel/query/extended.js";
import { bpmnProcessTemplate } from "../src/authoring/bpmn-template.js";
import { applyOperation, operationForFacade } from "../src/authoring/proposals.js";
import { SpecPatchService } from "../src/authoring/service.js";
import { readRepositorySpecs } from "../src/kernel/adapters/fs.js";
import { TOOL_CONTRACTS, validateContractArguments } from "../src/adapters/tool-contracts.js";
import { createSpecService } from "../src/adapters/query-service.js";

const SLUG = "bpmn-lab";
const BPMN_NS = `xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:omp="https://omp.dev/bpmn" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"`;
const DI_NS = `xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI"`;

function bpmnXml({ gatewayTraces = true } = {}) {
  const traces = gatewayTraces
    ? `<bpmn:extensionElements><omp:trace ref="bpmn-lab:FR-1" kind="COVERS"/><omp:trace ref="bpmn-lab:DMN-1" kind="REFS"/></bpmn:extensionElements>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions ${BPMN_NS} ${DI_NS} id="Definitions_1" targetNamespace="https://example.com/bpmn-lab">
  <bpmn:process id="P1" isExecutable="false">
    <bpmn:startEvent id="Start_1"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:task id="Task_check" name="Проверить модель"><bpmn:incoming>F1</bpmn:incoming><bpmn:outgoing>F2</bpmn:outgoing></bpmn:task>
    <bpmn:exclusiveGateway id="Gateway_1" name="Ссылки и DI разрешаются?">${traces}<bpmn:incoming>F2</bpmn:incoming><bpmn:outgoing>F3</bpmn:outgoing><bpmn:outgoing>F4</bpmn:outgoing></bpmn:exclusiveGateway>
    <bpmn:task id="Task_store" name="Сохранить документ"><bpmn:incoming>F3</bpmn:incoming></bpmn:task>
    <bpmn:task id="Task_diag" name="Вернуть диагностику"><bpmn:incoming>F4</bpmn:incoming></bpmn:task>
    <bpmn:sequenceFlow id="F1" sourceRef="Start_1" targetRef="Task_check"/>
    <bpmn:sequenceFlow id="F2" sourceRef="Task_check" targetRef="Gateway_1"/>
    <bpmn:sequenceFlow id="F3" name="accepted" sourceRef="Gateway_1" targetRef="Task_store">
      <bpmn:extensionElements><omp:trace ref="bpmn-lab:DMN-1#R1" kind="REFS"/></bpmn:extensionElements>
      <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">ссылки разрешаются и DI полная</bpmn:conditionExpression>
    </bpmn:sequenceFlow>
    <bpmn:sequenceFlow id="F4" name="rejected" sourceRef="Gateway_1" targetRef="Task_diag">
      <bpmn:extensionElements><omp:trace ref="bpmn-lab:DMN-1#R2" kind="REFS"/></bpmn:extensionElements>
      <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">ссылка не разрешается</bpmn:conditionExpression>
    </bpmn:sequenceFlow>
  </bpmn:process>
  <bpmndi:BPMNDiagram id="Diagram_1"><bpmndi:BPMNPlane id="Plane_1" bpmnElement="P1">
    ${["Start_1", "Task_check", "Gateway_1", "Task_store", "Task_diag"].map((id) => `<bpmndi:BPMNShape id="${id}_di" bpmnElement="${id}"><dc:Bounds x="0" y="0" width="100" height="80"/></bpmndi:BPMNShape>`).join("")}
    ${["F1", "F2", "F3", "F4"].map((id) => `<bpmndi:BPMNEdge id="${id}_di" bpmnElement="${id}"><di:waypoint x="0" y="0"/></bpmndi:BPMNEdge>`).join("")}
  </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
</bpmn:definitions>`;
}

const DMN = `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" id="D" targetNamespace="x">
  <decision id="Decision_1" name="Сохранять?"><decisionTable id="T1" hitPolicy="FIRST">
    <output id="O1" name="outcome"/>
    <rule id="R1"><outputEntry id="R1o"><text>"accepted"</text></outputEntry></rule>
    <rule id="R2"><outputEntry id="R2o"><text>"rejected"</text></outputEntry></rule>
  </decisionTable></decision>
</definitions>`;

function corpus({ bpmn = bpmnXml(), dmn = DMN } = {}) {
  const texts = new Map([
    [`.specs/${SLUG}/FR.md`, "# Functional requirements\n\n## FR-1: Store process\n\nBody.\n"],
    [`.specs/${SLUG}/${SLUG}-process.bpmn`, bpmn],
    [`.specs/${SLUG}/${SLUG}-decisions.dmn`, dmn],
  ]);
  return [...texts].filter(([, text]) => text !== null).map(([filePath, text]) => ({ path: filePath, bytes: Buffer.from(text, "utf8") }));
}

const coverage = async (readme, options) => {
  const { graph } = await buildKernelGraphAsync({ files: corpus(options) });
  const result = bpmnCoverage(graph, SLUG, readme);
  assert.equal(result.ok, true, JSON.stringify(result.error));
  return result.data;
};

describe("bpmnCoverage inspect", () => {
  it("passes a required specification with attached DMN", async () => {
    const data = await coverage("# bpmn-lab\n\nProcess-Model: required\n");
    assert.equal(data.status, "required");
    assert.equal(data.errorCount, 0);
    assert.deepEqual(data.findings, []);
    assert.equal(data.document, `.specs/${SLUG}/${SLUG}-process.bpmn`);
  });

  it("warns only when the flag line is absent and leaves errorCount at zero", async () => {
    const data = await coverage("# bpmn-lab\n");
    assert.equal(data.status, "not-required");
    assert.equal(data.errorCount, 0);
    assert.ok(data.findings.some((finding) => finding.code === "BPMN_COVERAGE_FLAG_MISSING" && finding.severity === "warning"));
  });

  it("errors when a required specification has no process document", async () => {
    const data = await coverage("Process-Model: required\n", { bpmn: null });
    assert.ok(data.findings.some((finding) => finding.code === "BPMN_COVERAGE_DOCUMENT_MISSING" && finding.severity === "error"));
    assert.equal(data.errorCount, 1);
  });

  it("requires a reason for an exemption and honors a reasoned one", async () => {
    const bare = await coverage("Process-Model: exempt:\n", { bpmn: null });
    assert.ok(bare.findings.some((finding) => finding.code === "BPMN_COVERAGE_EXEMPTION_REASON_MISSING" && finding.severity === "error"));
    assert.equal(bare.status, "not-required");
    const reasoned = await coverage("Process-Model: exempt: process is trivial\n", { bpmn: null });
    assert.equal(reasoned.status, "exempt");
    assert.equal(reasoned.exemptionReason, "process is trivial");
    assert.equal(reasoned.errorCount, 0);
  });

  it("rejects a malformed flag and a duplicated flag", async () => {
    const malformed = await coverage("Process-Model: yes\n");
    assert.ok(malformed.findings.some((finding) => finding.code === "BPMN_COVERAGE_FLAG_MALFORMED"));
    const duplicated = await coverage("Process-Model: required\nProcess-Model: exempt: x\n");
    assert.ok(duplicated.findings.some((finding) => finding.code === "BPMN_COVERAGE_FLAG_DUPLICATED"));
  });

  it("reports a partial DMN attachment on the gateway", async () => {
    const data = await coverage("Process-Model: required\n", { bpmn: bpmnXml({ gatewayTraces: false }) });
    assert.ok(data.findings.some((finding) => finding.code === "DMN_FLOW_UNBOUND" && finding.severity === "error"));
  });

  it("reports a fully unattached conditional gateway", async () => {
    const text = bpmnXml().replaceAll("<omp:trace", "<omp:other");
    const data = await coverage("Process-Model: required\n", { bpmn: text });
    assert.ok(data.findings.some((finding) => finding.code === "DMN_GATEWAY_UNATTACHED"));
  });

  const DMN_BOOL = `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" xmlns:omp="https://omp.dev/bpmn" id="D" targetNamespace="x">
  <decision id="Decision_1" name="Доступ?">
    <extensionElements><omp:trace ref="bpmn-lab:FR-1" kind="REFS"/></extensionElements>
    <decisionTable id="T1" hitPolicy="FIRST">
      <input id="i1"><inputExpression id="e1" typeRef="boolean">principal_active</inputExpression></input>
      <input id="i2"><inputExpression id="e2" typeRef="boolean">token_valid</inputExpression></input>
      <output id="o1" name="outcome"/>
      <rule id="r1"><inputEntry id="r1a">false</inputEntry><inputEntry id="r1b">-</inputEntry><outputEntry id="r1o"><text>"unauthorized"</text></outputEntry></rule>
      <rule id="r2"><inputEntry id="r2a">true</inputEntry><inputEntry id="r2b">false</inputEntry><outputEntry id="r2o"><text>"unauthorized"</text></outputEntry></rule>
      <rule id="r3"><inputEntry id="r3a">true</inputEntry><inputEntry id="r3b">true</inputEntry><outputEntry id="r3o"><text>"admitted"</text></outputEntry></rule>
    </decisionTable>
  </decision>
</definitions>`;

  const literalConditions = (text) => text
    .replace("ссылки разрешаются и DI полная", "principal_active = false")
    .replace("ссылка не разрешается", "principal_active = true and token_valid = false");

  it("accepts flows whose conditions derive the traced DMN rows", async () => {
    const data = await coverage("Process-Model: required\n", { bpmn: literalConditions(bpmnXml()), dmn: DMN_BOOL });
    assert.equal(data.errorCount, 0, JSON.stringify(data.findings));
    assert.deepEqual(data.findings, []);
  });

  it("reports a flow traced to the wrong DMN row", async () => {
    const shifted = literalConditions(bpmnXml()).replace(
      "principal_active = false",
      "principal_active = true and token_valid = false",
    );
    const data = await coverage("Process-Model: required\n", { bpmn: shifted, dmn: DMN_BOOL });
    assert.ok(data.findings.some((finding) => finding.code === "DMN_FLOW_ROW_MISMATCH" && finding.severity === "error"));
  });

  it("reports a prose condition over a boolean table as unverifiable", async () => {
    const data = await coverage("Process-Model: required\n", { dmn: DMN_BOOL });
    assert.ok(data.findings.some((finding) => finding.code === "DMN_FLOW_CONDITION_UNVERIFIABLE" && finding.severity === "error"));
  });

  it("reports an exclusive gateway flow without a condition", async () => {
    const text = literalConditions(bpmnXml()).replace(
      '<bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">principal_active = true and token_valid = false</bpmn:conditionExpression>',
      "",
    );
    const data = await coverage("Process-Model: required\n", { bpmn: text, dmn: DMN_BOOL });
    assert.ok(data.findings.some((finding) => finding.code === "BPMN_GATEWAY_CONDITIONS_MISSING" && finding.severity === "error"));
  });

  it("accepts a condition-less flow that is the gateway default", async () => {
    const text = literalConditions(bpmnXml())
      .replace('<bpmn:exclusiveGateway id="Gateway_1"', '<bpmn:exclusiveGateway id="Gateway_1" default="F4"')
      .replace(
        '<bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">principal_active = true and token_valid = false</bpmn:conditionExpression>',
        "",
      );
    const data = await coverage("Process-Model: required\n", { bpmn: text, dmn: DMN_BOOL });
    assert.equal(data.findings.some((finding) => finding.code === "BPMN_GATEWAY_CONDITIONS_MISSING"), false);
  });

  it("projects DMN-sourced traces and row identity into graph edges", async () => {
    const { graph } = await buildKernelGraphAsync({ files: corpus({ bpmn: literalConditions(bpmnXml()), dmn: DMN_BOOL }) });
    const fromDmn = graph.edges.filter((edge) => edge.type === "BPMN_TRACE" && edge.from === `${SLUG}:DMN-1` && edge.to === `${SLUG}:FR-1`);
    assert.equal(fromDmn.length, 1);
    const flowRow = graph.edges.find((edge) => edge.type === "BPMN_TRACE" && edge.from === `${SLUG}:F3`);
    assert.equal(flowRow?.dmnRow, 1);
    const table = graph.nodes.find((node) => node.canonicalId === `${SLUG}:DMN-1`);
    assert.deepEqual(table.attributes.ruleInputs, [["false", "-"], ["true", "false"], ["true", "true"]]);
  });
});

describe("BPMN scaffold template", () => {
  it("parses cleanly, is diagram-complete, and is deterministic", async () => {
    const first = bpmnProcessTemplate(SLUG);
    assert.equal(first, bpmnProcessTemplate(SLUG));
    const parsed = await parseBpmnDocument({ path: "x.bpmn", specSlug: SLUG, text: first });
    assert.deepEqual(parsed.diagnostics, []);
    assert.equal(parsed.diagramComplete, true);
    assert.deepEqual(parsed.elements.map((entry) => entry.id), ["Start_1", "Task_1", "End_1", "Flow_1", "Flow_2"]);
  });
});

describe("createSpec scaffold", () => {
  it("writes a BPMN template, skips DMN and keeps the Gherkin pair", async () => {
    const proposal = operationForFacade("createSpec", { spec: SLUG, title: "BPMN lab" }, {});
    assert.ok(Array.isArray(proposal.operations), JSON.stringify(proposal));
    const documents = proposal.operations.map((operation) => operation.document);
    assert.ok(documents.includes(`${SLUG}-process.bpmn`));
    assert.equal(documents.includes(`${SLUG}-decisions.dmn`), false);
    assert.ok(documents.includes(`${SLUG}-user-stories.feature`));
    assert.ok(documents.includes(`${SLUG}-use-cases.feature`));
    const bpmn = proposal.operations.find((operation) => operation.document === `${SLUG}-process.bpmn`);
    assert.match(bpmn.content, /^<\?xml version="1\.0"/);
    assert.match(bpmn.content, /<bpmn:definitions/);
    const parsed = await parseBpmnDocument({ path: "x.bpmn", specSlug: SLUG, text: bpmn.content });
    assert.deepEqual(parsed.diagnostics, []);
  });
});

describe("inspect adapter for bpmnCoverage", () => {
  it("reads README through the adapter and returns the kernel verdict", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "omp-bpmn-inspect-"));
    try {
      const dir = path.join(root, ".specs", SLUG);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, `${SLUG}-process.bpmn`), bpmnXml());
      await writeFile(path.join(dir, `${SLUG}-decisions.dmn`), DMN);
      await writeFile(path.join(dir, "README.md"), "# bpmn-lab\n\nProcess-Model: required\n");
      const service = createSpecService(root, {});
      const envelope = await service.runQuery("inspect", { check: "bpmnCoverage", spec: SLUG });
      assert.equal(envelope.ok, true, JSON.stringify(envelope.error ?? envelope));
      assert.equal(envelope.data.status, "required");
      assert.equal(envelope.data.errorCount, 0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("pages a README longer than the per-read limit before judging the declaration", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "omp-bpmn-inspect-long-"));
    try {
      const dir = path.join(root, ".specs", SLUG);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, `${SLUG}-process.bpmn`), bpmnXml());
      await writeFile(path.join(dir, `${SLUG}-decisions.dmn`), DMN);
      const longReadme = ["# bpmn-lab", "", "Process-Model: required", ...Array.from({ length: 700 }, (_, index) => `line ${index + 1}`)].join("\n");
      await writeFile(path.join(dir, "README.md"), longReadme);
      const service = createSpecService(root, {});
      const envelope = await service.runQuery("inspect", { check: "bpmnCoverage", spec: SLUG });
      assert.equal(envelope.ok, true, JSON.stringify(envelope.error ?? envelope));
      assert.equal(envelope.data.status, "required");
      assert.equal(envelope.data.errorCount, 0);
      assert.equal(envelope.data.findings.some((finding) => finding.code === "BPMN_COVERAGE_FLAG_MISSING"), false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("BPMN/DMN authoring preview and XML fragment edits", () => {
  it("replaces a unique XML fragment inside a document with replace_in_document", async () => {
    const xml = bpmnXml();
    const oldText = '<bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">ссылки разрешаются и DI полная</bpmn:conditionExpression>';
    const updated = applyOperation(xml, {
      kind: "replace_in_document",
      document: `${SLUG}-process.bpmn`,
      oldText,
      newText: '<bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">input_a = true</bpmn:conditionExpression>',
    });
    assert.equal(updated.ok, true, updated.message);
    assert.match(updated.text, /input_a = true/u);
    assert.doesNotMatch(updated.text, /ссылки разрешаются и DI полная/u);

    const ambiguous = applyOperation(xml, {
      kind: "replace_in_document",
      document: `${SLUG}-process.bpmn`,
      oldText: "<bpmn:sequenceFlow",
      newText: "<bpmn:sequenceFlow",
    });
    assert.equal(ambiguous.ok, false);
    assert.equal(ambiguous.code, "CONFLICT");
  });

  it("accepts replace_in_document in the spec_patch contract", async () => {
    const contract = TOOL_CONTRACTS.find((entry) => entry.tool === "spec_patch");
    const validation = validateContractArguments(contract, {
      schemaVersion: "spec-kernel@2",
      requestId: "fragment-1",
      intent: "patch",
      spec: SLUG,
      reason: "edit one XML fragment",
      dryRun: true,
      operations: [{ kind: "replace_in_document", document: `${SLUG}-process.bpmn`, oldText: "a", newText: "b" }],
    });
    assert.equal(validation.ok, true, JSON.stringify(validation));
  });

  it("surfaces bpmnCoverage errors in a spec_patch preview", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "omp-bpmn-preview-"));
    try {
      await cp(
        path.join(process.cwd(), "tests", "fixtures", "kernel", "authoring-real-corpus", ".specs"),
        path.join(root, ".specs"),
        { recursive: true },
      );
      const spec = "spec-mcp-access-gate";
      const graphAt = async () => (await buildKernelGraphAsync(await readRepositorySpecs({ root }))).graph;
      const service = new SpecPatchService(root, graphAt, graphAt);
      const bpmn = bpmnXml()
        .replaceAll("bpmn-lab:", `${spec}:`)
        .replace(
          '      <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">ссылка не разрешается</bpmn:conditionExpression>\n',
          "",
        );
      const result = await service.execute({
        requestId: "preview-coverage-1",
        intent: "patch",
        spec,
        reason: "preview coverage findings",
        dryRun: true,
        operations: [
          {
            kind: "replace_document",
            document: "README.md",
            content: `# ${spec}\n\nStatus: DRAFT\n\nProcess-Model: required\n`,
          },
          { kind: "replace_document", document: `${spec}-process.bpmn`, content: bpmn },
          { kind: "replace_document", document: `${spec}-decisions.dmn`, content: DMN },
        ],
      });
      assert.equal(result.ok, true, JSON.stringify(result.error ?? result));
      assert.equal(result.data.outcome, "PREVIEW");
      assert.ok(
        result.data.findings.some((finding) => finding.code === "BPMN_GATEWAY_CONDITIONS_MISSING"),
        JSON.stringify(result.data.findings),
      );
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it("returns a complete fix hint for a forced archive", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "omp-archive-hint-"));
    try {
      const spec = "legacy-hint";
      await mkdir(path.join(root, ".specs", spec), { recursive: true });
      await writeFile(path.join(root, ".specs", spec, "README.md"), `# ${spec}\n\nStatus: DRAFT\n`);
      const graphAt = async () => (await buildKernelGraphAsync(await readRepositorySpecs({ root }))).graph;
      const service = new SpecPatchService(root, graphAt, graphAt);
      const result = await service.execute({
        requestId: "archive-hint-1",
        intent: "archiveSpec",
        spec,
        project: "stgmt/omp-spec-kit",
        reason: "force archive preview",
        dryRun: true,
      });
      assert.equal(result.ok, false);
      assert.equal(result.error.code, "VALIDATION_FAILED");
      assert.equal(result.error.causeCode, "INCOMPLETE_SPEC_GRAPH");
      const fix = result.error.fix[0].arguments;
      assert.equal(fix.project, "stgmt/omp-spec-kit");
      assert.equal(fix.requestId, "archive-hint-1");
      assert.equal(fix.dryRun, false);
      assert.equal(fix.force, true);
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});
