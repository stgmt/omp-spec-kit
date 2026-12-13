import test from "node:test";
import assert from "node:assert/strict";
import { parseSpecMetadata, specMetadataIssue, specMetadataTransitionIssue } from "../src/kernel/parsers/spec-metadata.js";
import { scanBlocks } from "../src/kernel/parsers/md-blocks.js";
import { applyOperation, normalizeLegacySpecStatus, normalizeLegacySpecVersion } from "../src/authoring/proposals.js";

test("README metadata is root prose, respecting BOM, mixed newlines, fences, and sections", () => {
  const text = "\uFEFF# Demo\r\nStatus: ACTIVE\nVersion: 1.2.3\r\n```yaml\nStatus: DRAFT\r\nVersion: 9\n```\r\n## Example\nStatus: BACKLOG\r\nVersion: 8\n";
  const fields = parseSpecMetadata(text);
  assert.equal(fields.status.state, "valid");
  assert.equal(fields.status.value, "ACTIVE");
  assert.equal(fields.version.state, "valid");
  assert.equal(fields.version.value, "1.2.3");
  assert.equal(text.slice(fields.status.start, fields.status.end), "Status: ACTIVE");
  const nested = parseSpecMetadata("# Demo\r\n```yaml\r\nStatus: ACTIVE\nVersion: 2\r\n```\n\n## Example\r\nStatus: ACTIVE\nVersion: 3\n");
  assert.equal(nested.status.state, "missing");
  assert.equal(nested.version.state, "missing");
  const setext = parseSpecMetadata("# Demo\nExample\n---\nStatus: ACTIVE\n");
  assert.equal(setext.status.state, "missing");
});

test("Setext headings do not change thematic breaks, fences, or list content", () => {
  assert.deepEqual(scanBlocks("---\n\ntext\n").headings, []);
  assert.deepEqual(scanBlocks("paragraph\n\n---\n").headings, []);
  assert.deepEqual(scanBlocks("```\nExample\n---\n```\n").headings, []);
  assert.deepEqual(scanBlocks("- list item\n\n---\n").headings, []);
  for (const text of ["- item\n---\n", "1. item\n---\n", "> quote\n---\n", "<div>\ntext\n---\n</div>\n"]) {
    assert.deepEqual(scanBlocks(text).headings, [], text);
  }
  const heading = scanBlocks("# Title\nExample\n---\n").headings;
  assert.equal(heading.length, 2);
  assert.equal(heading[1].level, 2);
  const multiline = "# Demo\nStatus: ACTIVE\ncontext\n---\nrest\n";
  const parsed = scanBlocks(multiline);
  assert.equal(parsed.headings[1].blockLineStart, multiline.indexOf("Status:"));
  assert.equal(parsed.headings[1].rawText, "Status: ACTIVE\ncontext");
  assert.equal(parseSpecMetadata(multiline).status.state, "missing");
  assert.equal(parseSpecMetadata("# Demo\n<div>\nStatus: ACTIVE\n---\n</div>\n").status.state, "missing");
  const nestedHeading = parseSpecMetadata("# Demo\n- bullet\n  ## Inside list\n\nStatus: ACTIVE\n");
  assert.equal(nestedHeading.status.state, "valid");
  assert.equal(nestedHeading.status.value, "ACTIVE");
  for (const text of ["# Demo\n> quote\nStatus: ACTIVE\n\nNormal\n",
    "# Demo\n- bullet\nStatus: ACTIVE\n\nNormal\n", "# Demo\n- bullet\n  Status: ACTIVE\n\nNormal\n"]) {
    assert.equal(parseSpecMetadata(text).status.state, "missing", text);
  }
  const neighboringList = "# Demo\n\n- first\n- **Status:** backlog\n- second\n";
  const normalized = applyOperation(neighboringList, { kind: "replace_spec_status", status: "backlog" });
  assert.equal(normalized.ok, true);
  assert.equal(normalized.text, "# Demo\nStatus: BACKLOG\n\n- first\n- second\n");
  assert.equal(parseSpecMetadata(normalized.text).status.value, "BACKLOG");
  const withContinuation = "# Demo\n\n- **Status:** backlog\n  context stays in this item\n";
  assert.equal(applyOperation(withContinuation, { kind: "replace_spec_status", status: "backlog" }).code, "VALIDATION_FAILED");
});

test("noncanonical, duplicate and unknown legacy metadata require explicit correction", () => {
  for (const input of ["Status: active", "**Status:** active", "- **Status:** backlog", "+ **Status:** active", "1. **Status:** active", "1) **Status:** active", "status: DRAFT"]) {
    const parsed = parseSpecMetadata(`# Demo\n${input}\n`);
    assert.equal(parsed.status.state, "unconfirmed", input);
    assert.equal(specMetadataIssue(parsed)?.code, "SPEC_METADATA_INVALID");
  }
  for (const input of ["Status: payment pending", "Status:"]) {
    const parsed = parseSpecMetadata(`# Demo\n${input}\n`);
    assert.equal(parsed.status.state, "invalid", input);
  }
  assert.equal(parseSpecMetadata("# Demo\nStatus: DRAFT\n**Status:** active\n").status.state, "duplicate");
  assert.equal(parseSpecMetadata("# Demo\nVersion: 1\nVersion: 2\n").version.state, "duplicate");
  assert.equal(parseSpecMetadata("# Demo\nversion: 1\n").version.state, "unconfirmed");
  assert.equal(parseSpecMetadata("# Demo\nVersion:\n").version.state, "invalid");
  for (const status of ["DRAFT", "ACTIVE", "BACKLOG"]) {
    assert.equal(parseSpecMetadata(`# Demo\nStatus: ${status}\n`).status.state, "valid");
    const legacy = parseSpecMetadata(`# Demo\nStatus: ${status.toLowerCase()}\n`);
    const normalized = parseSpecMetadata(`# Demo\nStatus: ${status}\n`);
    assert.equal(specMetadataTransitionIssue(legacy, normalized)?.code, "SPEC_METADATA_INVALID");
    assert.equal(specMetadataTransitionIssue(legacy, normalized, { ownerResolution: true }), null);
  }
  const duplicate = parseSpecMetadata("# Demo\nStatus: DRAFT\nStatus: ACTIVE\n");
  assert.equal(specMetadataTransitionIssue(duplicate, parseSpecMetadata("# Demo\nStatus: ACTIVE\n"), { ownerResolution: true })?.code, "SPEC_METADATA_INVALID");
  const oldDraftVersion = parseSpecMetadata("# Demo\nStatus: DRAFT\n**Version:** 1.0.0\n");
  const newDraftVersion = parseSpecMetadata("# Demo\nStatus: DRAFT\nVersion: 2.0.0\n");
  assert.equal(specMetadataTransitionIssue(oldDraftVersion, newDraftVersion,
    { ownerResolution: true, allowActiveVersionBump: true })?.code, "SPEC_METADATA_INVALID");
});

test("lone CR and mixed line endings preserve bytes outside the lifecycle field", () => {
  const source = "\uFEFF# Demo\rStatus: DRAFT\rVersion: 1.0.0\r\n\n## Example\rStatus: ACTIVE\n";
  const parsed = parseSpecMetadata(source);
  assert.equal(parsed.status.value, "DRAFT");
  assert.equal(parsed.version.value, "1.0.0");
  const changed = applyOperation(source, { kind: "replace_spec_status", status: "active" });
  assert.equal(changed.ok, true);
  assert.deepEqual(Buffer.from(changed.text), Buffer.from(source.replace("Status: DRAFT", "Status: ACTIVE")));
  const missing = "\uFEFF# Demo\r\n\rA paragraph.\n\r## Example\rStatus: ACTIVE\r";
  const inserted = applyOperation(missing, { kind: "replace_spec_status", status: "backlog" });
  assert.equal(inserted.ok, true);
  assert.deepEqual(Buffer.from(inserted.text), Buffer.from(missing.replace("# Demo\r\n", "# Demo\r\nStatus: BACKLOG\r\n")));
  const crOnly = "# Demo\rA paragraph.\r";
  assert.equal(applyOperation(crOnly, { kind: "replace_spec_status", status: "active" }).text,
    "# Demo\rStatus: ACTIVE\rA paragraph.\r");
});

test("local owner normalization retains draft status and exact legacy Version value", () => {
  const source = "\uFEFF# Demo\r\n\n- first\n- **Status:** draft\r\n- **Version:** 1.2.3+build\n- second\r\n";
  const status = normalizeLegacySpecStatus(source);
  assert.equal(status.ok, true);
  assert.equal(parseSpecMetadata(status.text).status.value, "DRAFT");
  const version = normalizeLegacySpecVersion(status.text);
  assert.equal(version.ok, true);
  assert.equal(parseSpecMetadata(version.text).version.value, "1.2.3+build");
  assert.match(version.text, /- first\n- second\r\n/u);
  assert.equal(normalizeLegacySpecVersion("# Demo\n- **Version:** 1.0.0\n  nested detail\n").code, "VALIDATION_FAILED");
});
