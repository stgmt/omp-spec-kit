import { classifyToolCall } from "./classifier.js";
import { projectRequiredMessage, resolveWorkspaceProject } from "./project-binding.js";

/**
 * Create the fail-closed OMP tool_call handler for specification paths.
 *
 * Scope is unchanged: the classifier decides about specification access only,
 * so a bash/read/grep call that never touches specs passes through untouched.
 *
 * What this adds is the session project. A spec MCP call either states its own
 * `project` (an explicit per-call selection, left alone) or receives the
 * project mapped to this workspace's Git origin in the user-level
 * `omp-spec-kit/config.json`, or the origin itself for registry selection,
 * injected through `ToolCallEventResult.input`. A repo-local
 * `.omp-spec-kit/project.json` is migrated and deleted, never used for routing.
 */
export function createSpecEnforcementHandler(options = {}) {
  return (event, ctx) => {
    const root = typeof ctx?.cwd === "string" && ctx.cwd !== "" ? ctx.cwd : options.root;
    const decision = classifyToolCall(event, { ...options, root: root ?? options.root });
    if (decision.action === "block") return { block: true, reason: decision.reason };
    if (decision.touchesSpecs !== true) return undefined;

    const explicitProject = event?.input?.project;
    if (typeof explicitProject === "string" && explicitProject.trim() !== "") return undefined;
    if (explicitProject !== undefined && explicitProject !== null) return undefined;
    if (typeof event?.input?.gitRepository === "string" && event.input.gitRepository.trim() !== "") return undefined;

    const context = resolveWorkspaceProject(event?.input ?? {}, root, decision.logicalName ?? event?.toolName);
    if (!context.ok) return { block: true, reason: context.reason ?? projectRequiredMessage(root) };
    return {
      input: {
        ...(event.input ?? {}),
        ...(context.project ? { project: context.project } : {}),
        ...(!context.project && context.gitRepository ? { gitRepository: context.gitRepository } : {}),
      },
    };
  };
}

/** Register the enforcement handler on an OMP extension API. */
export function registerSpecEnforcement(pi, options = {}) {
  if (typeof pi?.on !== "function") return undefined;
  const getAllTools = typeof pi.getAllTools === "function" ? () => pi.getAllTools() : undefined;
  const handler = createSpecEnforcementHandler({ ...options, pi, getAllTools });
  pi.on("tool_call", handler);
  return handler;
}