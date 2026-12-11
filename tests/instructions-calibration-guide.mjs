// Read one complete guide through the real stdio MCP transport.
// Usage: node tests/instructions-calibration-guide.mjs DOCUMENT_KIND ENTITY_KIND [ACTION]
import { createHash } from "node:crypto";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnMcpServer } from "./helpers/mcp-world.mjs";
import { removeTempRepo } from "./helpers/kernel-world.mjs";

const [documentKind, entityKind, action = "create"] = process.argv.slice(2);
if (!documentKind || !entityKind) throw new Error("provide DOCUMENT_KIND and ENTITY_KIND");
const root = await mkdtemp(path.join(tmpdir(), "omp-calibration-guide-"));
let server;
try {
  await mkdir(path.join(root, ".specs"));
  server = spawnMcpServer({ serverPath: path.resolve("src/mcp/server.js"), root, cwd: root });
  await server.request("initialize", { protocolVersion: "2025-11-25", capabilities: {},
    clientInfo: { name: "instructions-calibration", version: "1" } });
  const response = await server.request("tools/call", { name: "spec_catalog", arguments: {
    view: "instruction", documentKind, entityKind, action, spec: "calibration", clientContext: "calibration-agent",
  } });
  const result = response.result?.structuredContent;
  if (!result?.ok) throw new Error(JSON.stringify(result?.error ?? response));
  const { guide } = result.data;
  const observedDigest = createHash("sha256").update(guide.text, "utf8").digest("hex");
  if (observedDigest !== guide.sha256) throw new Error("guide text does not match its advertised SHA-256");
  process.stdout.write(JSON.stringify(guide, null, 2) + "\n");
} finally {
  if (server) await server.close();
  await removeTempRepo(root);
}
