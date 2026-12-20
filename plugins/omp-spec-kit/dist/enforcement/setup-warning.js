/**
 * Shared "installed but not bound to this project" diagnostic.
 *
 * Two independent states are reported separately, because they are not the
 * same question:
 *
 *  - `endpointConfigured`: the registry MCP endpoint exists for this host
 *    (endpoint/token environment pair, or a project `.mcp.json` entry).
 *  - `projectBound`: this workspace's Git origin is mapped to a project in the
 *    user-level `omp-spec-kit/config.json`.
 *
 * A configured endpoint with no resolved project record still warns: the agent
 * would otherwise call with no project and receive `PROJECT_REQUIRED`.
 * A local `.specs` corpus is NOT a configuration signal: hosted projects carry
 * no local corpus by design.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { bindingRecordAdvice, resolveWorkspaceProject } from "./project-binding.js";

const REGISTRY_SERVER_NAME = /(?:^|[-_.])(?:omp[-_]?spec[-_]?kit|spec[-_]?registry)(?:$|[-_.])/iu;
const TOKEN_NEXT_ACTION = "Next: ask the registry owner to create or update your principal grant and issue a registry token (POST /access/principals, POST /access/tokens), set OMP_SPEC_REGISTRY_URL and OMP_SPEC_REGISTRY_TOKEN in the host environment or credential store, then restart the host. Guide: docs/registry-access.md#owner-administration-api.";

export function hasLocalCorpus(root) {
  const specs = path.join(root, ".specs");
  if (!existsSync(specs)) return false;
  try {
    return readdirSync(specs).length > 0;
  } catch {
    return false;
  }
}

export function hasProjectMcpConfig(root) {
  const file = path.join(root, ".mcp.json");
  if (!existsSync(file)) return false;
  try {
    const content = JSON.parse(readFileSync(file, "utf8"));
    const servers = content?.mcpServers;
    if (servers === null || typeof servers !== "object") return false;
    for (const [name, server] of Object.entries(servers)) {
      if (!REGISTRY_SERVER_NAME.test(name)) continue;
      if (server?.type === "http" && typeof server?.url === "string" && server.url.length > 0) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * @param {object} input
 * @param {string|(() => string)} [input.root] workspace under inspection
 * @param {object} [input.env]
 * @param {boolean|null} [input.configured] host-specific endpoint verdict
 * @param {string} [input.endpointVar]
 * @param {string} [input.tokenVar]
 */
export function setupWarning({
  root = process.cwd(),
  env = process.env,
  configured = null,
  endpointVar = "OMP_SPEC_REGISTRY_URL",
  tokenVar = "OMP_SPEC_REGISTRY_TOKEN",
} = {}) {
  const workspace = typeof root === "function" ? root() : root;
  const url = env?.[endpointVar];
  const token = env?.[tokenVar];
  const tokenConfigured = typeof token === "string" && token.length > 0;
  const envConfigured = typeof url === "string" && url.length > 0 && tokenConfigured;
  const endpointConfigured =
    configured === true || (configured === null && (envConfigured || hasProjectMcpConfig(workspace)));
  const binding = resolveWorkspaceProject({}, workspace, "spec_catalog", {
    env,
    platform: process.platform,
    home: env?.USERPROFILE || env?.HOME,
  });
  const projectBound = binding.ok && binding.project !== null;

  if (endpointConfigured && projectBound && tokenConfigured) return "";

  const missing = [];
  if (!endpointConfigured) {
    if (configured === null) {
      if (typeof url !== "string" || url.length === 0) missing.push(`${endpointVar} is not set`);
      if (typeof token !== "string" || token.length === 0) missing.push(`${tokenVar} is not set`);
      if (typeof url === "string" && url.length > 0 && typeof token === "string" && token.length > 0) {
        missing.push("no registry MCP entry in this project's .mcp.json");
      }
    } else {
      missing.push("the registry MCP endpoint/token is not configured for this host");
    }
  } else if (!tokenConfigured) {
    missing.push(`${tokenVar} is not set`);
  }
  if (!projectBound) {
    missing.push(binding.ok
      ? `no project binding for ${binding.gitRepository ?? "this Git origin"} in the user configuration`
      : binding.reason ?? "no project binding in the user configuration");
  }

  const lines = [
    "SPEC_SETUP_REQUIRED: the omp-spec-kit plugin is installed but this workspace is not bound to a project.",
    `Missing: ${missing.join("; ")}.`,
  ];
  if (!tokenConfigured || missing.some((entry) => entry.includes(endpointVar) || entry.includes(tokenVar))) {
    lines.push(TOKEN_NEXT_ACTION);
  }
  if (!projectBound) lines.push(...bindingRecordAdvice(workspace));
  return lines.join("\n");
}

/**
 * OMP extension registration: one bounded message on `session_start`.
 * Never throws into the host, never blocks a turn.
 */
export function registerSetupWarning(pi, options = {}) {
  if (typeof pi?.on !== "function") return false;
  pi.on("session_start", (_event, ctx) => {
    try {
      const root =
        typeof ctx?.cwd === "string" && ctx.cwd !== ""
          ? ctx.cwd
          : typeof options.root === "function"
            ? options.root()
            : (options.root ?? process.cwd());
      const warning = setupWarning({ ...options, root });
      if (warning !== "" && typeof pi.sendMessage === "function") {
        pi.sendMessage(
          { customType: "spec-setup", content: warning, display: true },
          { deliverAs: "nextTurn" },
        );
      }
    } catch {
      // Diagnostics must never break a session.
    }
  });
  return true;
}
