import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

// Claude Code SessionStart hook: a bounded setup warning, never a block.
// It runs once per session; failures are swallowed so a broken diagnostic
// cannot break the agent.
const MAX_STDIN_BYTES = 1024 * 1024;

async function readStdin() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_STDIN_BYTES) return "";
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function projectRoot(input) {
  if (typeof input?.cwd === "string" && input.cwd.length > 0) return input.cwd;
  if (typeof process.env.CLAUDE_PROJECT_DIR === "string" && process.env.CLAUDE_PROJECT_DIR.length > 0) {
    return process.env.CLAUDE_PROJECT_DIR;
  }
  return process.cwd();
}

function hasCorpus(root) {
  const specs = path.join(root, ".specs");
  if (!existsSync(specs)) return false;
  try {
    return readdirSync(specs).some((entry) => {
      if (entry.startsWith(".")) return false;
      const dir = path.join(specs, entry);
      return statSync(dir).isDirectory();
    });
  } catch {
    return false;
  }
}

/**
 * Hosted projects carry no local `.specs` by design — their corpus lives on
 * orphan branches behind the registry. A project `.mcp.json`, a user-scope
 * Claude config (`~/.claude.json` / `CLAUDE_CONFIG_DIR`), or a fully populated
 * environment is the configuration signal.
 */
const REGISTRY_SERVER_NAME = /(?:^|[-_.])(?:omp[-_]?spec[-_]?kit|spec[-_]?registry)(?:$|[-_.])/iu;

function hasServers(file) {
  if (!existsSync(file)) return false;
  try {
    const servers = JSON.parse(readFileSync(file, "utf8"))?.mcpServers;
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) return false;
    return Object.entries(servers).some(
      ([name, server]) => REGISTRY_SERVER_NAME.test(name) && typeof server?.url === "string" && server.url.length > 0,
    );
  } catch {
    return false;
  }
}

function hasMcpConfig(root) {
  if (hasServers(path.join(root, ".mcp.json"))) return true;
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  const candidates = [
    configDir === undefined ? null : path.join(configDir, ".claude.json"),
    configDir === undefined ? null : path.join(configDir, "claude.json"),
    path.join(homedir(), ".claude.json"),
  ].filter((file) => typeof file === "string" && file.length > 0);
  return candidates.some((file) => hasServers(file));
}

function warningFor(root) {
  const corpus = hasCorpus(root);
  const url = process.env.OMP_SPEC_REGISTRY_URL;
  const token = process.env.OMP_SPEC_REGISTRY_TOKEN;
  const tokenConfigured = typeof token === "string" && token.length > 0;
  const urlConfigured = typeof url === "string" && url.length > 0;
  const mcpConfigured = hasMcpConfig(root);
  // A configured hosted project still needs the registry token in its
  // environment or credential store; warn when it is absent instead of
  // failing later on MCP.
  if (tokenConfigured && (mcpConfigured || urlConfigured)) return "";
  const missing = [];
  if (!mcpConfigured && !corpus) missing.push("no .specs corpus in this project");
  if (!mcpConfigured && !urlConfigured) missing.push("OMP_SPEC_REGISTRY_URL is not set");
  if (!tokenConfigured) missing.push("OMP_SPEC_REGISTRY_TOKEN is not set");
  if (missing.length === 0) return "";
  return [
    "SPEC_SETUP_REQUIRED: the omp-spec-kit plugin is installed but this project is not fully configured.",
    `Missing: ${missing.join("; ")}.`,
    "Next: ask the registry owner to create or update your principal grant and issue a registry token (POST /access/principals, POST /access/tokens), set OMP_SPEC_REGISTRY_URL and OMP_SPEC_REGISTRY_TOKEN in the host environment or credential store, then restart the session. Guide: docs/registry-access.md#owner-administration-api.",
  ].join("\n");
}

try {
  const input = await readStdin();
  let parsed = {};
  try {
    parsed = input.trim() === "" ? {} : JSON.parse(input);
  } catch {
    parsed = {};
  }
  const message = warningFor(projectRoot(parsed));
  if (message !== "") process.stdout.write(message + "\n");
} catch {
  // Never block or fail the session for a diagnostic.
}
process.exitCode = 0;
