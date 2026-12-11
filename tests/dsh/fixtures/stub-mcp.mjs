import http from "node:http";
import fs from "node:fs";

const log = process.env.E2E_LOG;
const token = process.env.E2E_TOKEN ?? "test-token";
const portFile = process.env.E2E_PORT_FILE;
const tools = [
  "mcp_preflight", "spec_catalog", "spec_entities", "spec_graph", "spec_documents",
  "spec_inspect", "spec_tasks", "spec_markdown", "spec_patch",
];

const server = http.createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    fs.appendFileSync(log, JSON.stringify({ method: request.method, url: request.url, headers: request.headers, body }) + "\n");
    if (request.method === "GET") {
      response.writeHead(405);
      response.end();
      return;
    }
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      response.writeHead(400);
      response.end();
      return;
    }
    const send = (payload) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
    };
    if (message.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "spec-stub", version: "1.0.0" },
        },
      });
      return;
    }
    if (message.method === "notifications/initialized") {
      response.writeHead(202);
      response.end();
      return;
    }
    if (message.method === "tools/list") {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          tools: tools.map((name) => ({
            name,
            description: "stub " + name,
            inputSchema: { type: "object", properties: {} },
          })),
        },
      });
      return;
    }
    if (message.method === "tools/call") {
      if (request.headers.authorization !== "Bearer " + token) {
        send({ jsonrpc: "2.0", id: message.id, error: { code: -32001, message: "bad auth" } });
        return;
      }
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          content: [{ type: "text", text: "stub:" + message.params?.name + ":" + JSON.stringify(message.params?.arguments ?? {}) }],
        },
      });
      return;
    }
    send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "method not found" } });
  });
});

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  fs.writeFileSync(portFile, String(address.port));
  console.log("stub listening " + address.port);
});
