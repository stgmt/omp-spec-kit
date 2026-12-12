import assert from "node:assert/strict";
import { test } from "node:test";

import { buildKernelGraph } from "../src/kernel/graph/build.js";

const bytes = (text) => Buffer.from(text, "utf8");

function graphFor(tasks) {
  return buildKernelGraph({ files: [
    { path: ".specs/demo/NFR.md", bytes: bytes("# Non-functional Requirements\n\n## NFR-SECURITY-1: Isolation\n\nText.\n") },
    { path: ".specs/demo/ACCEPTANCE_CRITERIA.md", bytes: bytes("# Acceptance criteria\n\n## AC-1.1 — One\n\n**Given** a, **when** b, **then** c.\n") },
    { path: ".specs/demo/TASKS.md", bytes: bytes(tasks) },
  ] });
}

test("retired identifiers in structured reference fields are diagnosed", () => {
  const { diagnostics } = graphFor(
    "# Tasks\n\n## TASK-1 — Do it\n- **Status:** todo\n- **Requirements:** NFR-5, AC-7, NFR-SECURITY-1, AC-1.1\n\n## TASK-2 — Review it\n- **Status:** todo\n- **Implements:** NFR-2, NFR-SECURITY-1\n",
  );
  const stale = diagnostics.filter((entry) => entry.code === "STALE_LOCAL_ID");
  assert.equal(stale.length, 3, JSON.stringify(stale, null, 1));
  assert.ok(stale.every((entry) => entry.severity === "WARNING"));
  const nfr = stale.find((entry) => entry.message.includes("\"NFR-5\""));
  assert.ok(nfr, "the retired NFR id is surfaced");
  assert.equal(nfr.localId, "TASK-1");
  assert.match(nfr.message, /NFR ids carry a category/u);
  assert.match(nfr.message, /NFR-SECURITY-1/u);
  const criterion = stale.find((entry) => entry.message.includes("\"AC-7\""));
  assert.ok(criterion, "the retired criterion id is surfaced");
  assert.match(criterion.message, /AC-<FR>\.<index>/u);
  const implementsField = stale.find((entry) => entry.message.includes("\"NFR-2\""));
  assert.ok(implementsField, "every structured reference field is covered");
  assert.equal(implementsField.localId, "TASK-2");
});

test("decorated tokens and table cells are checked without matching canonical ids", () => {
  const { diagnostics } = buildKernelGraph({ files: [
    { path: ".specs/demo/NFR.md", bytes: bytes("# Non-functional Requirements\n\n## NFR-SECURITY-1: Isolation\n\nText.\n") },
    { path: ".specs/demo/ACCEPTANCE_CRITERIA.md", bytes: bytes("# Acceptance criteria\n\n## AC-1.1 — One\n\n**Given** a, **when** b, **then** c.\n") },
    { path: ".specs/demo/TASKS.md", bytes: bytes(
      "# Tasks\n\n## TASK-1 — Do it\n- **Status:** todo\n- **Requirements:** `NFR-5`, (AC-7), `NFR-SECURITY-1`, `AC-1.1`\n\n| Owner | Requirements |\n|---|---|\n| TASK-2 | NFR-2 |\n",
    ) },
  ] });
  const stale = diagnostics.filter((entry) => entry.code === "STALE_LOCAL_ID");
  const tokens = stale.map((entry) => /names retired identifier "([^"]+)"/u.exec(entry.message)?.[1]).sort();
  assert.deepEqual(tokens, ["AC-7", "NFR-2", "NFR-5"]);
  assert.equal(stale.some((entry) => entry.message.includes("\"NFR-SECURITY-1\"")), false);
  assert.equal(stale.some((entry) => entry.message.includes("\"AC-1.1\"")), false);
});

test("canonical identifiers stay quiet and missing canonical ids stay broken references", () => {
  const valid = graphFor("# Tasks\n\n## TASK-1 — Do it\n- **Status:** todo\n- **Requirements:** NFR-SECURITY-1, AC-1.1\n");
  assert.equal(valid.diagnostics.filter((entry) => entry.code === "STALE_LOCAL_ID").length, 0);
  const broken = graphFor("# Tasks\n\n## TASK-1 — Do it\n- **Status:** todo\n- **Requirements:** FR-9\n");
  assert.equal(broken.diagnostics.filter((entry) => entry.code === "STALE_LOCAL_ID").length, 0);
  assert.ok(broken.diagnostics.some((entry) => entry.code === "BROKEN_REFERENCE"));
});
