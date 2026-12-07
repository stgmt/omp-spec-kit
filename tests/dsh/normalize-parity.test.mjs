import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import { toClassifierEvent as toDshEvent } from "../../hosts/dsh/omp-spec-kit-dsh/lib/normalize.js";
import { toClassifierEvent as toClaudeEvent } from "../../plugins/omp-spec-kit/hooks/normalize.mjs";

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "spec-normalize-parity-"));
  mkdirSync(path.join(root, ".specs", "demo"), { recursive: true });
  roots.push(root);
  return root;
}

describe("DSH and Claude glob normalization parity", () => {
  const cases = [
    "*.md",
    "**/*.md",
    ".specs/**",
    ".specs/demo/*.feature",
    "src/*.js",
    "src/**/*.js",
    "docs/**",
    "../outside/*.md",
    "app (v2)/*.md",
  ];

  it("classifies the same glob patterns identically", () => {
    const root = fixture();
    for (const pattern of cases) {
      const dsh = toDshEvent("glob", { pattern, path: root }, { root, platform: "linux" });
      const claude = toClaudeEvent(
        { tool_name: "Glob", tool_input: { pattern, path: root }, cwd: root },
        { env: { CLAUDE_PROJECT_DIR: root }, platform: "linux" },
      );
      assert.deepEqual(dsh?.event, claude?.event, pattern);
    }
  });

  it("anchors a relative glob at the session root in both adapters", () => {
    const root = fixture();
    const dsh = toDshEvent("glob", { pattern: "**/*.md" }, { root, platform: "linux" });
    const claude = toClaudeEvent(
      { tool_name: "Glob", tool_input: { pattern: "**/*.md" }, cwd: root },
      { env: { CLAUDE_PROJECT_DIR: root }, platform: "linux" },
    );
    assert.deepEqual(dsh?.event, claude?.event);
    assert.equal(dsh?.event.toolName, "glob");
  });
});
