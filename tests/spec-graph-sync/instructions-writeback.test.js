import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { McpTaskStatusWriteback } from "../../scripts/spec-graph-sync.mjs";

test("local writeback obtains guides and applies in the same real stdio MCP process", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "spec-guided-writeback-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const spec = "spec-stack-skill";
  await mkdir(path.join(root, ".specs"), { recursive: true });
  await cp(path.resolve("skills/spec-stack-setup/template", spec), path.join(root, ".specs", spec), { recursive: true });
  const before = await readFile(path.join(root, ".specs", spec, "TASKS.md"), "utf8");
  assert.match(before, /## TASK-1[^]*?\*\*Status:\*\* done/u);
  const writeback = new McpTaskStatusWriteback({ root, server: path.resolve("src/mcp/server.js") });
  const result = await writeback.setSpecTaskStatus({ specId: `${spec}:TASK-1`, status: "todo" });
  assert.equal(result.data.outcome, "APPLIED");
  const after = await readFile(path.join(root, ".specs", spec, "TASKS.md"), "utf8");
  assert.match(after, /## TASK-1[^]*?\*\*Status:\*\* todo/u);
});
