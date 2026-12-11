import { existsSync, readFileSync } from "node:fs";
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


/** User-scope Claude configuration is a connection signal. */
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

function hasMcpConfig() {
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  const option = process.argv.indexOf("--user-config-root", 2);
  if (option !== -1 && (!process.argv[option + 1] || process.argv[option + 1].startsWith("--"))) {
    throw new Error("--user-config-root requires a directory");
  }
  const userConfigRoot = option === -1 ? homedir() : path.resolve(process.argv[option + 1]);
  const candidates = [
    configDir === undefined ? null : path.join(configDir, ".claude.json"),
    configDir === undefined ? null : path.join(configDir, "claude.json"),
    path.join(userConfigRoot, ".claude.json"),
  ].filter((file) => typeof file === "string" && file.length > 0);
  return candidates.some((file) => hasServers(file));
}

async function warningFor(root) {
  const { setupWarning } = await import(new URL("../dist/enforcement/setup-warning.js", import.meta.url).href);
  return setupWarning({ root, configured: hasMcpConfig() ? true : null });
}

try {
  const input = await readStdin();
  let parsed = {};
  try {
    parsed = input.trim() === "" ? {} : JSON.parse(input);
  } catch {
    parsed = {};
  }
  const message = await warningFor(projectRoot(parsed));
  if (message !== "") process.stdout.write(message + "\n");
} catch {
  // Never block or fail the session for a diagnostic.
}
process.exitCode = 0;
