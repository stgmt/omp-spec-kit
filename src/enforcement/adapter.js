import { classifyToolCall } from "./classifier.js";
import { workspaceGitContext } from "./project-binding.js";

/** Create the fail-closed OMP tool_call handler for specification access. */
export function createSpecEnforcementHandler(options = {}) {
  return (event, ctx) => {
    const root = typeof ctx?.cwd === "string" && ctx.cwd !== "" ? ctx.cwd : options.root;
    const decision = classifyToolCall(event, { ...options, root: root ?? options.root });
    if (decision.action === "block") return { block: true, reason: decision.reason };
    if (decision.touchesSpecs !== true) return undefined;

    const context = workspaceGitContext(event?.input ?? {}, root, decision.logicalName);
    if (context.reason) return { block: true, reason: context.reason };
    return context.input ? { input: context.input } : undefined;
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
