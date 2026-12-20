// Pipeline stage status for the grill stage (read-only).
//
// The check is universal for visibility: every specification reports its
// grill state, but only a specification that declared `Process-Model:
// required` gets an error finding. Everyone else gets a warning, so legacy
// specifications stay writable while the gap stays highlighted. Nothing here
// blocks a write; admission stays with the existing gates.
import { parseGlossary } from "./glossary.js";
import { sha256Bytes } from "./normalize.js";
import { parseProcessBriefDocument } from "./parsers/yaml-documents.js";
import { parseDocument } from "./vendor/yaml.js";

export const GRILL_RECEIPT_SCHEMA = "omp-spec-kit/grill-receipt@1";

function processModelMode(readmeText) {
  const lines = typeof readmeText === "string"
    ? readmeText.split(/\r?\n/u).filter((line) => /^Process-Model:/u.test(line))
    : [];
  const first = (lines[0] ?? "").replace(/^Process-Model:\s*/u, "").trim();
  if (first === "required") return "required";
  if (/^exempt(?:\s*[:—-]\s*)\S/u.test(first)) return "exempt";
  return "not-required";
}

function decisionCount(designText) {
  if (typeof designText !== "string") return 0;
  return (designText.match(/^## DEC-[1-9][0-9]*\b/gmu) ?? []).length;
}

function parseReceipt(receiptText, expectedSpec) {
  if (typeof receiptText !== "string" || receiptText.trim() === "") return { present: false };
  let doc;
  try {
    doc = parseDocument(receiptText, { uniqueKeys: true });
  } catch {
    return { present: true, valid: false, reason: "receipt is not valid YAML" };
  }
  if (doc.errors.length > 0) return { present: true, valid: false, reason: "receipt is not valid YAML" };
  const data = doc.toJS();
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { present: true, valid: false, reason: "receipt must be a YAML mapping" };
  }
  if (data.schema !== GRILL_RECEIPT_SCHEMA) {
    return { present: true, valid: false, reason: `receipt schema must be "${GRILL_RECEIPT_SCHEMA}"` };
  }
  if (data.stage !== "grill") {
    return { present: true, valid: false, reason: "receipt stage must be \"grill\"" };
  }
  if (typeof data.spec !== "string" || data.spec !== expectedSpec) {
    return { present: true, valid: false, reason: `receipt spec must be "${expectedSpec}"` };
  }
  if (!Array.isArray(data.artifacts) || data.artifacts.length === 0) {
    return { present: true, valid: false, artifacts: [], hasConfirmation: false, reason: "receipt must list at least one artifact" };
  }
  const confirmation = data.humanConfirmation;
  const hasConfirmation = confirmation && typeof confirmation === "object" &&
    typeof confirmation.question === "string" && confirmation.question.trim() !== "" &&
    typeof confirmation.answer === "string" && confirmation.answer.trim() !== "" &&
    typeof confirmation.at === "string" && confirmation.at.trim() !== "";
  const artifacts = Array.isArray(data.artifacts) ? data.artifacts : [];
  return { present: true, valid: true, artifacts, hasConfirmation: Boolean(hasConfirmation) };
}

export function pipelineStatus({
  spec,
  readmeText = null,
  glossaryText = null,
  briefText = null,
  receiptText = null,
  designText = null,
} = {}) {
  const mode = processModelMode(readmeText);
  const glossary = typeof glossaryText === "string" ? parseGlossary(glossaryText) : { terms: [], errors: [], ok: false };
  const termCount = glossary.ok === true ? glossary.terms.length : 0;
  const decisions = decisionCount(designText);
  const brief = typeof briefText === "string"
    ? parseProcessBriefDocument({ path: "PROCESS_BRIEF.yaml", specSlug: spec, text: briefText })
    : null;
  const briefAnswered = brief?.ok === true && brief.brief
    ? Object.values(brief.brief.sections).reduce((sum, entries) => sum + entries.length, 0)
    : 0;

  const receipt = parseReceipt(receiptText, spec);
  const artifactTexts = new Map([
    ["GLOSSARY.yaml", glossaryText],
    ["PROCESS_BRIEF.yaml", briefText],
    ["DESIGN.md", designText],
    ["README.md", readmeText],
  ]);
  let hashesMatch = false;
  if (receipt.valid) {
    hashesMatch = receipt.artifacts.length > 0 && receipt.artifacts.every((artifact) => {
      const expected = artifactTexts.get(artifact?.path);
      return typeof expected === "string" && typeof artifact?.sha256 === "string" &&
        sha256Bytes(Buffer.from(expected, "utf8")) === artifact.sha256;
    });
  }

  const missing = [];
  if (termCount === 0) missing.push("glossary");
  if (decisions === 0) missing.push("decisions");
  if (!receipt.present || !receipt.valid) missing.push("receipt");
  if (receipt.valid && !receipt.hasConfirmation && !missing.includes("confirmation")) missing.push("confirmation");

  let state;
  if (!receipt.present) state = termCount > 0 || decisions > 0 || briefAnswered > 0 ? "in_progress" : "not_started";
  else if (!receipt.valid || !receipt.hasConfirmation) state = "in_progress";
  else if (!hashesMatch) state = "stale";
  else if (termCount >= 1 && decisions >= 1) state = "complete";
  else state = "in_progress";

  const findings = [];
  if (mode !== "exempt" && state !== "complete") {
    findings.push({
      code: "PIPELINE_GRILL_INCOMPLETE",
      severity: mode === "required" ? "error" : "warning",
      message: `grill stage is ${state}; missing: ${missing.join(", ") || "completion"}`,
      missing,
    });
  }

  return {
    kind: "pipeline",
    spec,
    mode,
    stage: "grill",
    state,
    complete: state === "complete",
    have: {
      terms: termCount,
      decisions,
      briefEntries: briefAnswered,
      receipt: receipt.present,
      verified: Boolean(receipt.valid && receipt.hasConfirmation && hashesMatch),
    },
    missing,
    humanQuestion: mode === "exempt"
      ? null
      : "Подтвердите одной фразой: какие термины и решения интервью вы фиксируете в этой спеке?",
    findings,
    errorCount: findings.filter((finding) => finding.severity === "error").length,
    warningCount: findings.filter((finding) => finding.severity === "warning").length,
  };
}
