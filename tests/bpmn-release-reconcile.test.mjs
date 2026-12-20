import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { buildKernelGraph, buildKernelGraphAsync } from "../src/kernel/graph/build.js";
import { pipelineStatus } from "../src/kernel/pipeline.js";
import { bpmnCoverage } from "../src/kernel/query/extended.js";
import { bpmnProcessTemplate } from "../src/authoring/bpmn-template.js";
import { createSpecService } from "../src/adapters/query-service.js";

const SLUG = "bpmn-lab";
const glossary = "schema: omp-spec-kit/glossary@1\nterms:\n  пул:\n    definition: Элемент пула.\n";
const design = "# Design\n\n## DEC-1: Use YAML\n\nText.\n";
const validBrief = [
  "schema: omp-spec-kit/process-brief@1",
  "actors:",
  "  - id: operator",
  "    answer: Оператор пула",
  "    source: grill#q1",
  "decisions:",
  "  - id: capacity",
  "    answer: Есть ли свободная ёмкость",
  "    source: grill#q2",
  "    decision: DMN-1",
  "thresholdOwners:",
  "  - id: capacity-owner",
  "    answer: Владелец порогов",
  "    source: grill#q3",
  "    decision: DMN-1",
  "    owner: operator",
  "",
].join("\n");
const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

describe("YAML documents in the corpus graph", () => {
  const yamlFiles = (glossaryText, briefText) => [
    { path: `.specs/${SLUG}/GLOSSARY.yaml`, bytes: Buffer.from(glossaryText, "utf8") },
    { path: `.specs/${SLUG}/PROCESS_BRIEF.yaml`, bytes: Buffer.from(briefText, "utf8") },
  ];

  it("accepts a valid glossary and process brief as canonical documents", async () => {
    const { graph, diagnostics } = await buildKernelGraphAsync({ files: yamlFiles(glossary, validBrief) });
    assert.equal(diagnostics.some((entry) => entry.code === "GLOSSARY_INVALID"), false, JSON.stringify(diagnostics));
    assert.equal(diagnostics.some((entry) => entry.code === "PROCESS_BRIEF_INVALID"), false, JSON.stringify(diagnostics));
    const documents = graph.documents.filter((entry) => entry.specSlug === SLUG);
    assert.ok(documents.some((entry) => entry.documentKind === "GLOSSARY"));
    assert.ok(documents.some((entry) => entry.documentKind === "PROCESS_BRIEF"));
  });

  it("reports an invalid glossary schema and a brief entry without a source", async () => {
    const badBrief = validBrief.replace("    source: grill#q1\n", "");
    const { diagnostics } = await buildKernelGraphAsync({
      files: yamlFiles("schema: other@1\nterms: {}\n", badBrief),
    });
    assert.ok(diagnostics.some((entry) => entry.code === "GLOSSARY_INVALID"));
    assert.ok(diagnostics.some((entry) => entry.code === "PROCESS_BRIEF_INVALID" && /source/u.test(entry.message)));
  });

  it("does not parse legacy GLOSSARY.md as a canonical document", async () => {
    const { graph } = await buildKernelGraphAsync({
      files: [
        { path: `.specs/${SLUG}/GLOSSARY.md`, bytes: Buffer.from("# Глоссарий\n\n| id | термин | определение | запрещённые формы |\n", "utf8") },
        { path: `.specs/${SLUG}/README.md`, bytes: Buffer.from("# Lab\n", "utf8") },
      ],
    });
    assert.equal(graph.documents.some((entry) => entry.specSlug === SLUG && entry.documentKind === "GLOSSARY"), false);
  });
});

describe("pipeline grill status", () => {
  it("reports not_started with a warning for an ordinary specification", () => {
    const status = pipelineStatus({ spec: SLUG, readmeText: "# Lab\n", glossaryText: null, briefText: null, receiptText: null, designText: null });
    assert.equal(status.state, "not_started");
    assert.equal(status.complete, false);
    assert.equal(status.errorCount, 0);
    assert.equal(status.warningCount, 1);
    assert.ok(status.missing.includes("glossary"));
    assert.ok(status.missing.includes("decisions"));
    assert.ok(status.missing.includes("receipt"));
    assert.ok(status.humanQuestion.includes("Подтвердите"));
  });

  it("reports an error finding for a required specification without a receipt but never blocks", () => {
    const status = pipelineStatus({ spec: SLUG, readmeText: "Process-Model: required\n", glossaryText: glossary, briefText: validBrief, receiptText: null, designText: design });
    assert.equal(status.mode, "required");
    assert.equal(status.state, "in_progress");
    assert.equal(status.have.terms, 1);
    assert.equal(status.have.decisions, 1);
    assert.equal(status.have.briefEntries, 3);
    assert.equal(status.errorCount, 1);
    assert.equal(status.warningCount, 0);
    assert.ok(status.missing.includes("receipt"));
    assert.equal(status.findings[0].code, "PIPELINE_GRILL_INCOMPLETE");
    assert.equal(status.findings[0].severity, "error");
  });

  it("is silent for a reasoned exemption in either accepted form", () => {
    for (const flag of ["Process-Model: exempt — trivial\n", "Process-Model: exempt: trivial\n"]) {
      const status = pipelineStatus({ spec: SLUG, readmeText: flag, glossaryText: null, briefText: null, receiptText: null, designText: null });
      assert.equal(status.mode, "exempt");
      assert.deepEqual(status.findings, []);
      assert.equal(status.errorCount, 0);
      assert.equal(status.warningCount, 0);
      assert.equal(status.humanQuestion, null);
    }
  });

  it("is complete only with a matching confirmed receipt, a term and a decision", () => {
    const receipt = [
      "schema: omp-spec-kit/grill-receipt@1",
      "stage: grill",
      "at: '2026-12-20T00:00:00Z'",
      `spec: ${SLUG}`,
      "artifacts:",
      "  - path: GLOSSARY.yaml",
      `    sha256: ${sha256(glossary)}`,
      "  - path: DESIGN.md",
      `    sha256: ${sha256(design)}`,
      "humanConfirmation:",
      "  question: Какие термины и решения фиксируем?",
      "  answer: Термин пул и решение DEC-1.",
      "  at: '2026-12-20T00:00:00Z'",
      "",
    ].join("\n");
    const status = pipelineStatus({ spec: SLUG, readmeText: "Process-Model: required\n", glossaryText: glossary, briefText: null, receiptText: receipt, designText: design });
    assert.equal(status.state, "complete", JSON.stringify(status));
    assert.equal(status.complete, true);
    assert.equal(status.have.verified, true);
    assert.deepEqual(status.findings, []);
  });

  it("is stale when an artifact changed after the receipt", () => {
    const receipt = [
      "schema: omp-spec-kit/grill-receipt@1",
      "stage: grill",
      "at: '2026-12-20T00:00:00Z'",
      `spec: ${SLUG}`,
      "artifacts:",
      "  - path: GLOSSARY.yaml",
      `    sha256: ${sha256("different glossary")}`,
      "humanConfirmation:",
      "  question: Что подтверждаем?",
      "  answer: Термин пул.",
      "  at: '2026-12-20T00:00:00Z'",
      "",
    ].join("\n");
    const status = pipelineStatus({ spec: SLUG, readmeText: "Process-Model: required\n", glossaryText: glossary, briefText: null, receiptText: receipt, designText: design });
    assert.equal(status.state, "stale");
    assert.equal(status.errorCount, 1);
  });

  const confirmedReceipt = ({ spec = SLUG, artifacts = [{ path: "GLOSSARY.yaml", sha256: sha256(glossary) }] } = {}) => [
    "schema: omp-spec-kit/grill-receipt@1",
    "stage: grill",
    "at: '2026-12-20T00:00:00Z'",
    `spec: ${spec}`,
    "artifacts:",
    ...artifacts.flatMap((artifact) => [`  - path: ${artifact.path}`, `    sha256: ${artifact.sha256}`]),
    "humanConfirmation:",
    "  question: Какие термины и решения фиксируем?",
    "  answer: Термин пул и решение DEC-1.",
    "  at: '2026-12-20T00:00:00Z'",
    "",
  ].join("\n");

  it("does not count a receipt that names another specification", () => {
    const status = pipelineStatus({
      spec: SLUG, readmeText: "Process-Model: required\n", glossaryText: glossary, briefText: null, designText: design,
      receiptText: confirmedReceipt({ spec: "other-spec" }),
    });
    assert.equal(status.state, "in_progress");
    assert.equal(status.complete, false);
    assert.equal(status.have.verified, false);
    assert.equal(status.errorCount, 1);
    assert.ok(status.missing.includes("receipt"));
  });

  it("does not report complete for a receipt without artifacts or matching hashes", () => {
    const empty = pipelineStatus({
      spec: SLUG, readmeText: "Process-Model: required\n", glossaryText: glossary, briefText: null, designText: design,
      receiptText: confirmedReceipt({ artifacts: [] }),
    });
    assert.equal(empty.state, "in_progress");
    assert.equal(empty.complete, false);
    assert.equal(empty.have.verified, false);
    assert.ok(empty.missing.includes("receipt"));

    const missingDesign = pipelineStatus({
      spec: SLUG, readmeText: "Process-Model: required\n", glossaryText: glossary, briefText: null, designText: design,
      receiptText: confirmedReceipt({ artifacts: [{ path: "DESIGN.md", sha256: sha256("not the design") }] }),
    });
    assert.equal(missingDesign.state, "stale");
    assert.equal(missingDesign.complete, false);
    assert.equal(missingDesign.have.verified, false);
  });

  it("does not count invalid YAML artifacts as grill progress", () => {
    const status = pipelineStatus({
      spec: SLUG, readmeText: "Process-Model: required\n",
      glossaryText: "schema: wrong\nterms:\n  пул:\n    definition: x\n",
      briefText: "schema: wrong\nactors: []\n", receiptText: null, designText: design,
    });
    assert.equal(status.have.terms, 0);
    assert.equal(status.have.briefEntries, 0);
    assert.equal(status.state, "in_progress");
  });
});

describe("bpmnCoverage exemption spellings", () => {
  const graphFor = async () => {
    const { graph } = await buildKernelGraphAsync({ files: [
      { path: `.specs/${SLUG}/README.md`, bytes: Buffer.from("# Lab\n", "utf8") },
    ] });
    return graph;
  };

  it("accepts the em-dash form used by specifications and keeps the reason", async () => {
    const graph = await graphFor();
    const result = bpmnCoverage(graph, SLUG, "# Lab\n\nProcess-Model: exempt — the canonical BPMN document kind does not exist yet\n");
    assert.equal(result.ok, true, JSON.stringify(result.error));
    assert.equal(result.data.status, "exempt");
    assert.equal(result.data.errorCount, 0);
    assert.equal(result.data.warningCount, 0);
    assert.match(result.data.exemptionReason, /canonical BPMN document kind does not exist yet/u);
    assert.deepEqual(result.data.findings, []);
  });

  it("still refuses a bare exemption without a reason", async () => {
    const graph = await graphFor();
    const result = bpmnCoverage(graph, SLUG, "Process-Model: exempt —\n");
    assert.equal(result.ok, true);
    assert.equal(result.data.errorCount, 1);
    assert.equal(result.data.findings[0].code, "BPMN_COVERAGE_EXEMPTION_REASON_MISSING");
  });
});

describe("pipeline inspect adapter", () => {
  it("reports warnings without blocking for an ordinary specification", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "omp-pipeline-inspect-"));
    try {
      await mkdir(path.join(root, ".specs", SLUG), { recursive: true });
      await writeFile(path.join(root, ".specs", SLUG, "README.md"), "# Lab\n", "utf8");
      const service = createSpecService(root, {});
      const envelope = await service.runQuery("inspect", { check: "pipeline", spec: SLUG });
      assert.equal(envelope.ok, true, JSON.stringify(envelope.error ?? envelope));
      assert.equal(envelope.data.kind, "pipeline");
      assert.equal(envelope.data.mode, "not-required");
      assert.equal(envelope.data.state, "not_started");
      assert.equal(envelope.data.errorCount, 0);
      assert.equal(envelope.data.warningCount, 1);
      assert.ok(envelope.data.findings.some((finding) => finding.code === "PIPELINE_GRILL_INCOMPLETE" && finding.severity === "warning"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reads YAML artifacts and reports a required specification as an error finding only", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "omp-pipeline-required-"));
    try {
      const dir = path.join(root, ".specs", SLUG);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "README.md"), "# Lab\n\nProcess-Model: required\n", "utf8");
      await writeFile(path.join(dir, "GLOSSARY.yaml"), glossary, "utf8");
      await writeFile(path.join(dir, "PROCESS_BRIEF.yaml"), validBrief, "utf8");
      await writeFile(path.join(dir, "DESIGN.md"), design, "utf8");
      const service = createSpecService(root, {});
      const envelope = await service.runQuery("inspect", { check: "pipeline", spec: SLUG });
      assert.equal(envelope.ok, true, JSON.stringify(envelope.error ?? envelope));
      assert.equal(envelope.data.mode, "required");
      assert.equal(envelope.data.state, "in_progress");
      assert.equal(envelope.data.have.terms, 1);
      assert.equal(envelope.data.have.decisions, 1);
      assert.equal(envelope.data.errorCount, 1);
      assert.ok(envelope.data.missing.includes("receipt"));
      assert.equal(envelope.data.findings[0].severity, "error");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("spec-grill adapted reference", () => {
  it("keeps the upstream reference structure and source header while adapting targets to YAML and MCP", async () => {
    const text = await readFile(new URL("../plugins/omp-spec-kit/skills/spec-grill/SKILL.md", import.meta.url), "utf8");
    assert.match(text, /^---\nname: spec-grill\ndescription: .*reference grill-with-docs family/su);
    assert.match(text, /Adapted copy\. Source: reference skills `grill-with-docs`, `grilling`, `domain-modeling`, `GLOSSARY-FORMAT` and `ADR-FORMAT`; copied 2026-12-20\./u);
    // Preserved grilling method from the reference, not an invented questionnaire.
    assert.match(text, /frontier\*\* is every decision whose\s+prerequisites are already settled/u);
    assert.match(text, /Ask the whole frontier in one round:\s+number each question and give your recommended answer\. Then wait for the\s+owner's answers before the next round\./u);
    assert.match(text, /Do not record or\s+act on the answers until the owner confirms you have reached a shared\s+understanding\./u);
    // Preserved domain-modeling discipline adapted to canonical YAML/DEC destinations.
    assert.match(text, /Challenge against the glossary/u);
    assert.match(text, /Sharpen fuzzy language/u);
    assert.match(text, /Offer decisions sparingly/u);
    assert.match(text, /schema: omp-spec-kit\/glossary@1/u);
    assert.match(text, /## DEC-<n>: <title>/u);
    assert.match(text, /replaces `docs\/adr`/u);
    assert.doesNotMatch(text, /Call the Skill tool twice/u);
    assert.doesNotMatch(text, /write (?:a |the )?`?GLOSSARY\.md`?/iu);
  });
});

describe("SDK requirement", () => {
  it("sync build refuses unprepared BPMN and DMN instead of using a fallback parser", async () => {
    const dmn = `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" id="D" targetNamespace="x">
  <decision id="Decision_1" name="Allowed?"><decisionTable id="T1" hitPolicy="FIRST">
    <output id="O1" name="outcome"/><rule id="R1"><outputEntry id="R1o"><text>"ok"</text></outputEntry></rule>
  </decisionTable></decision>
</definitions>`;
    const { graph, diagnostics } = buildKernelGraph({ files: [
      { path: `.specs/${SLUG}/${SLUG}-process.bpmn`, bytes: Buffer.from(bpmnProcessTemplate(SLUG), "utf8") },
      { path: `.specs/${SLUG}/${SLUG}-decisions.dmn`, bytes: Buffer.from(dmn, "utf8") },
    ] });
    assert.ok(diagnostics.some((entry) => entry.code === "BPMN_MALFORMED" && /bpmn-moddle/u.test(entry.message)));
    assert.ok(diagnostics.some((entry) => entry.code === "DMN_MALFORMED" && /dmn-moddle/u.test(entry.message)));
    assert.equal(graph.nodes.some((entry) => entry.kind === "BPMN_ELEMENT"), false);
    assert.equal(graph.nodes.some((entry) => entry.kind === "DECISION_TABLE"), false);
  });
});
