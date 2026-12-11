/** Shared advisory for the user-level registry connection and Git origin. */
import { gitRepositoryForWorkspace } from "./project-binding.js";
import { readUserConfig } from "./user-config.js";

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
  let userConfig;
  let invalidUserConfig = false;
  try {
    userConfig = readUserConfig({ env });
  } catch {
    invalidUserConfig = true;
    userConfig = {};
  }
  const url = userConfig.registryUrl ?? env?.[endpointVar];
  const token = env?.[tokenVar];
  const envConfigured = typeof url === "string" && url.length > 0 && typeof token === "string" && token.length > 0;
  const endpointConfigured = configured === true || (configured === null && envConfigured);
  const gitRepository = gitRepositoryForWorkspace(workspace);

  if (endpointConfigured && gitRepository !== null && !invalidUserConfig) return "";

  const missing = [];
  if (invalidUserConfig) missing.push("the user configuration is invalid or unreadable");
  if (!endpointConfigured) {
    if (configured === null) {
      if (typeof url !== "string" || url.length === 0) missing.push(`${endpointVar} is not set`);
      if (typeof token !== "string" || token.length === 0) missing.push(`${tokenVar} is not set`);
      if (!envConfigured) missing.push("no configured registry MCP connection was found");
    } else {
      missing.push("the registry MCP endpoint/token is not configured for this host");
    }
  }
  if (gitRepository === null) {
    missing.push("the workspace has no usable Git origin");
  }

  const lines = [
    "SPEC_SETUP_REQUIRED: the omp-spec-kit connection or workspace Git identity is not configured.",
    `Missing: ${missing.join("; ")}.`,
    "Configure the user-level registry connection and a Git origin, or pass project explicitly. Use spec_repo bindings to inspect registered projects.",
  ];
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
      const tools = typeof pi.getAllTools === "function" ? pi.getAllTools() : null;
      const registryLoaded = Array.isArray(tools) && tools.some((tool) =>
        /^mcp__omp_spec_kit_(?:omp_spec_kit_)?spec_catalog$/u.test(tool.name) &&
        tool.sourceInfo?.source === "mcp" && tool.sourceInfo?.path === `<mcp:${tool.name}>`);
      const configured = options.configured == null && registryLoaded ? true : options.configured;
      const warning = setupWarning({ ...options, root, configured });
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
