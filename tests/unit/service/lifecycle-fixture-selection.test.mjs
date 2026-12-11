import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { preparePriorFixture, selectionNeedsPrior } from "../../../scripts/prepare-omp-v032-fixture.mjs";

const prior = "the v0.3.2 prior release extracted by build-tagged-candidate";
const messages = (rows) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";

test("historical fixture is prepared only when a selected scenario needs it", () => {
  const rows = [
    { pickle: { id: "prior", steps: [{ text: prior }] } },
    { pickle: { id: "ordinary", steps: [{ text: "an ordinary step" }] } },
    { testCase: { pickleId: "ordinary" } },
  ];
  assert.equal(selectionNeedsPrior(messages(rows)), false, "an unselected historical scenario does not require a fixture");
  assert.equal(selectionNeedsPrior(messages([...rows, { testCase: { pickleId: "prior" } }])), true);
  assert.throws(() => selectionNeedsPrior(messages(rows.slice(0, 2))), /no scenarios/u);
  assert.throws(() => selectionNeedsPrior(messages([...rows, { testCase: { pickleId: "unknown" } }])), /unknown scenario/u);
  assert.throws(() => selectionNeedsPrior("{bad json\n"), /invalid Cucumber/u);
  const root = mkdtempSync(path.join(tmpdir(), "omp-fixture-selection-"));
  try {
    const file = path.join(root, "selection.ndjson");
    writeFileSync(file, messages(rows));
    assert.deepEqual(preparePriorFixture(file), { required: false });
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});
