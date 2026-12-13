import assert from "node:assert/strict";
import { test } from "node:test";

import { introducedDefinitionFindings } from "../src/authoring/definition-integrity.js";
import { makeDiagnostic } from "../src/kernel/diagnostics.js";

const stale = (offset) => makeDiagnostic({
  code: "STALE_LOCAL_ID",
  message: "TASK-1 field \"Requirements\" names retired identifier \"NFR-5\"",
  span: { path: ".specs/demo/TASKS.md", startOffset: offset, endOffset: offset + 5, startLine: 5, endLine: 5, startColumn: 1, endColumn: 6 },
  specSlug: "demo",
  localId: "TASK-1",
  canonicalId: "demo:TASK-1",
});

test("a newly introduced stale identifier is a blocking definition-integrity finding", () => {
  const findings = introducedDefinitionFindings([], [stale(10)]);
  assert.equal(findings.length, 1, JSON.stringify(findings));
  assert.equal(findings[0].code, "STALE_LOCAL_ID");
  assert.equal(findings[0].path, ".specs/demo/TASKS.md");
});

test("a pre-existing stale identifier is preserved, not reported again", () => {
  assert.equal(introducedDefinitionFindings([stale(10)], [stale(10)]).length, 0);
});
