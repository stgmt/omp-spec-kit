import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { composeEnvironment } from "../../../skills/spec-stack-setup/compose-env.mjs";

test("inactive writeback gets child-only placeholders without replacing supplied values", () => {
  const original = { YOUTRACK_TOKEN: "supplied-value", OTHER: "unchanged" };
  const child = composeEnvironment({ env: original });
  assert.equal(child.YOUTRACK_TOKEN, "supplied-value");
  assert.ok(child.SPEC_AGENT_TOKEN);
  assert.ok(child.SPEC_WRITEBACK_TOKEN);
  assert.ok(child.SPEC_SYNC_MARKER_KEY);
  assert.deepEqual(original, { YOUTRACK_TOKEN: "supplied-value", OTHER: "unchanged" });
});

test("active or ambiguous profiles never receive placeholder credentials", () => {
  for (const options of [
    { env: { COMPOSE_PROFILES: "writeback" } },
    { env: { COMPOSE_PROFILES: "other,writeback" } },
    { env: { COMPOSE_PROFILES: "*" } },
    { env: {}, args: ["--profile", "writeback"] },
    { env: {}, args: ["--profile=writeback"] },
    { env: {}, hasEnvFile: true },
    { env: { COMPOSE_ENV_FILES: "some.env" } },
  ]) {
    const result = composeEnvironment(options);
    assert.equal(result.SPEC_AGENT_TOKEN, undefined);
    assert.equal(result.YOUTRACK_TOKEN, undefined);
    assert.equal(result.SPEC_WRITEBACK_TOKEN, undefined);
    assert.equal(result.SPEC_SYNC_MARKER_KEY, undefined);
  }
});

test("owner review refuses a non-interactive setup invocation before accessing the stack", () => {
  const result = spawnSync(process.execPath, [path.resolve("skills/spec-stack-setup/setup.mjs"), "--review-demo"],
    { encoding: "utf8", input: "", timeout: 10000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /requires an interactive terminal/u);
  assert.doesNotMatch(result.stdout, /phase 0|token|password/iu);
});
