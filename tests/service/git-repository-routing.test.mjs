import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";

test("source and built stdio servers advertise and refuse hosted Git selection", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "spec-git-stdio-"));
  const servers = ["../../src/mcp/server.js", "../../plugins/omp-spec-kit/dist/mcp/server.js"];
  try {
    for (const relative of servers) {
      const server = fileURLToPath(new URL(relative, import.meta.url));
      const child = spawn(process.execPath, [server], { cwd: root, env: { ...process.env, OMP_SPEC_KIT_ROOT: root }, stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      const finished = once(child, "close");
      const requests = [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "git-stdio-e2e", version: "1" } } },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "spec_catalog", arguments: { view: "specs", gitRepository: "github.com/owner/repo" } } },
      ];
      child.stdin.end(`${requests.map((request) => JSON.stringify(request)).join("\n")}\n`);
      const [code] = await finished;
      assert.equal(code, 0, `${relative}: ${stderr}`);
      const messages = stdout.trim().split(/\r?\n/u).map((line) => JSON.parse(line));
      assert.ok(messages.find((message) => message.id === 1)?.result?.protocolVersion);
      const tools = messages.find((message) => message.id === 2)?.result?.tools;
      assert.equal(tools?.find((tool) => tool.name === "spec_catalog")?.inputSchema?.properties?.gitRepository?.type, "string");
      const response = messages.find((message) => message.id === 3);
      assert.equal(response?.result?.structuredContent?.error?.code, "GIT_REPOSITORY_ROUTING_UNSUPPORTED");
      assert.match(response?.result?.structuredContent?.error?.message ?? "", /declaredWorktree/u);
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});
