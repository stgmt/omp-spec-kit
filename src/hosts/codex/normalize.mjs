/**
 * Map one Codex PreToolUse payload to the shared classifier event, and resolve
 * the session's project from the workspace record.
 *
 * Codex reports `Bash` for shell calls, `apply_patch` for file edits (with the
 * patch text in `tool_input.command`), and `mcp__<server>__<tool>` for MCP
 * tools. The registry server is configured as `spec_registry`, so only
 * `mcp__spec_registry__spec_patch` is minted into the authorized family; any
 * other spelling becomes a short name and is refused by the classifier.
 *
 * The project is never a filesystem path: it is the `owner/project` mapped to
 * the workspace's Git origin in the user-level `omp-spec-kit/config.json`, or
 * an explicit `project` argument on the call. The hook attaches it with
 * `updatedInput` (see `hook.mjs` and `caps.mjs`); nothing is cached at install time.
 */
import { resolveWorkspaceProject } from "../../enforcement/project-binding.js";

const PATCH_PATHS = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/gmu;

function firstString(...values) {
  return values.find((value) => typeof value === "string" && value.trim() !== "") ?? null;
}

/** Explicit argument first, then the user config keyed by the workspace Git origin. */
export function resolveCallProject(input, root) {
  const explicit = firstString(input?.project);
  if (explicit !== null) return { project: explicit, source: "explicit" };
  const explicitRepository = firstString(input?.gitRepository);
  if (explicitRepository !== null) return { project: null, gitRepository: explicitRepository, source: "explicit" };
  const context = resolveWorkspaceProject(input ?? {}, root, "spec_catalog");
  if (!context.ok) return { project: null, gitRepository: null, source: null, reason: context.reason };
  return {
    project: context.project,
    gitRepository: context.gitRepository,
    source: context.project !== null ? "user" : context.gitRepository !== null ? "repository" : null,
  };
}

export function toClassifierEvent(payload, { registryServer = "spec_registry" } = {}) {
  const toolName = typeof payload?.tool_name === "string" ? payload.tool_name : "";
  const input = payload?.tool_input ?? {};
  const cwd = typeof payload?.cwd === "string" && payload.cwd !== "" ? payload.cwd : process.cwd();

  if (toolName === "Bash") {
    return { event: { toolName: "bash", input: { command: firstString(input.command) ?? "" } }, root: cwd };
  }
  if (toolName === "apply_patch" || toolName === "Edit" || toolName === "Write" || toolName === "MultiEdit") {
    const text = firstString(input.command, input.patch, input.patchText);
    if (text !== null) {
      const paths = [...text.matchAll(PATCH_PATHS)].map((match) => match[1].trim());
      return { event: { toolName: "edit", input: paths.length > 0 ? { paths } : { command: text } }, root: cwd };
    }
    const target = firstString(input.file_path, input.filePath, input.path);
    return { event: { toolName: "edit", input: target === null ? {} : { path: target } }, root: cwd };
  }

  if (toolName.startsWith("mcp__")) {
    const [, server, ...rest] = toolName.split("__");
    const logical = rest.join("__");
    if (server === registryServer && (logical.startsWith("spec_") || logical === "mcp_preflight")) {
      return {
        event: { toolName: `mcp__omp_spec_kit_${logical}`, input },
        root: cwd,
        registrySpecCall: true,
        ...resolveCallProject(input, cwd),
      };
    }
    // Preserve unrelated servers' identity when their tool happens to share a
    // spec-kit name. The retired spec-kit server remains subject to the gate.
    const foreignSpecName = (logical.startsWith("spec_") || logical === "mcp_preflight") && server !== "omp_spec_kit" && server !== "omp-spec-kit";
    return { event: { toolName: logical === "" || foreignSpecName ? toolName : logical, input }, root: cwd, registrySpecCall: false };
  }

  return { event: { toolName, input }, root: cwd, registrySpecCall: false };
}
