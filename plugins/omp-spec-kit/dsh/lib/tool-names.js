/**
 * Names shared by the gate, the session context, the skills mapper and the
 * doctor. The raw tool list comes from the upstream contracts, so adding a
 * tenth spec tool cannot silently leave DSH behind.
 */
import { TOOL_CONTRACTS } from "../upstream/adapters/tool-contracts.js";

/** The MCP client row's server name, and therefore the public DSH namespace. */
export const SERVER_NAME = "omp-spec-kit";
/** Prefix of every model-facing spec tool name in DSH. */
export const MCP_PREFIX = `mcp__${SERVER_NAME}__`;
/** Prefix the upstream classifier derives for the same server. */
export const CLASSIFIER_MCP_PREFIX = "mcp__omp_spec_kit_";

/** Raw MCP tool names, in upstream contract order. */
export const SPEC_TOOLS = Object.freeze(TOOL_CONTRACTS.map((contract) => contract.tool));
const SPEC_TOOL_SET = new Set(SPEC_TOOLS);

/**
 * Hosted registry operations served by the same MCP endpoint. They are not in
 * TOOL_CONTRACTS because they do not belong to the corpus kernel, but they are
 * still spec tools: direct short names must be refused, and a project-scoped
 * operation must carry project context.
 */
export const HOSTED_SPEC_TOOLS = Object.freeze([
  "spec_registry",
  "spec_drift",
  "spec_claim",
  "spec_release",
  "spec_branch",
  "spec_repo",
]);
const HOSTED_SPEC_TOOL_SET = new Set(HOSTED_SPEC_TOOLS);
const ALL_SPEC_TOOL_SET = new Set([...SPEC_TOOLS, ...HOSTED_SPEC_TOOLS]);

/** Tools that do not depend on a project selection at all. */
const PROJECT_INDEPENDENT_TOOLS = new Set(["mcp_preflight", "spec_registry", "spec_drift"]);
/** spec_repo actions that address the registry rather than one corpus. */
const PROJECT_INDEPENDENT_REPO_ACTIONS = new Set(["register", "bindings", "probe"]);

export function isCoreSpecTool(rawName) {
  return SPEC_TOOL_SET.has(rawName);
}

export function isKnownSpecTool(rawName) {
  return ALL_SPEC_TOOL_SET.has(rawName);
}

/** Short names that look like spec tools, including hosted and unknown spec_* names. */
export function isSpecShapedName(toolName) {
  return toolName === "mcp_preflight" || HOSTED_SPEC_TOOL_SET.has(toolName) || /^spec_[a-z0-9_]+$/u.test(toolName);
}

export function isSpecMcpTool(toolName) {
  return typeof toolName === "string"
    && toolName.startsWith(MCP_PREFIX)
    && isKnownSpecTool(toolName.slice(MCP_PREFIX.length));
}

export function rawSpecName(toolName) {
  return toolName.slice(MCP_PREFIX.length);
}

/** The name the upstream classifier expects for this MCP tool. */
export function toClassifierToolName(toolName) {
  return CLASSIFIER_MCP_PREFIX + rawSpecName(toolName);
}

/** The model-facing name for one raw upstream tool. */
export function toPublicToolName(rawName) {
  return MCP_PREFIX + rawName;
}

export function isProjectIndependent(rawName, input) {
  if (PROJECT_INDEPENDENT_TOOLS.has(rawName)) return true;
  return rawName === "spec_repo"
    && input !== null
    && typeof input === "object"
    && PROJECT_INDEPENDENT_REPO_ACTIONS.has(input.action);
}

/** Registered model-facing spec tools in the current composition. */
export function registeredSpecTools(ctx) {
  const definitions = typeof ctx.tools?.definitions === "function" ? ctx.tools.definitions() : [];
  return definitions
    .map((definition) => definition.name)
    .filter((name) => typeof name === "string"
      && name.startsWith(MCP_PREFIX)
      && SPEC_TOOL_SET.has(name.slice(MCP_PREFIX.length)));
}

/** Replace raw spec tool names in prose with their DSH-qualified names. */
export function mapToolNamesInText(text) {
  let mapped = text;
  for (const rawName of [...ALL_SPEC_TOOL_SET].sort((left, right) => right.length - left.length)) {
    const pattern = new RegExp(`(?<!mcp__${SERVER_NAME}__)\\b${rawName}\\b`, "gu");
    mapped = mapped.replace(pattern, toPublicToolName(rawName));
  }
  return mapped;
}