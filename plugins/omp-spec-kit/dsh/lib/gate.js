/**
 * DSH `tools/pre-execute` gate for specification bytes.
 *
 * Direct filesystem and shell access to `.specs` is denied by the upstream
 * classifier. A spec MCP call must carry an explicit `project` or
 * `gitRepository`: DSH forbids rewriting logged arguments, so the gate
 * refuses with the upstream `PROJECT_REQUIRED` vocabulary and names the exact
 * field to add instead of injecting it silently.
 */
import { classifyToolCall } from "../upstream/enforcement/classifier.js";
import { projectRequiredText, resolveProjectBinding } from "./binding.js";
import { toClassifierEvent } from "./normalize.js";
import {
  MCP_PREFIX,
  isCoreSpecTool,
  isKnownSpecTool,
  isProjectIndependent,
  isSpecShapedName,
  mapToolNamesInText,
  rawSpecName,
  toClassifierToolName,
  toPublicToolName,
} from "./tool-names.js";

const PROJECT_CONTEXT_FIELDS = ["project", "gitRepository", "declaredWorktree"];

function hasOwn(value, key) {
  return value !== null && typeof value === "object" && Object.hasOwn(value, key);
}

function present(value) {
  return value !== undefined && value !== null && !(typeof value === "string" && value.trim() === "");
}

function hasProjectContext(input) {
  if (input === null || typeof input !== "object") return false;
  if (typeof input.project === "string" && input.project.trim() !== "") return true;
  if (typeof input.gitRepository === "string" && input.gitRepository.trim() !== "") return true;
  return hasOwn(input, "declaredWorktree") && present(input.declaredWorktree);
}

function allow() {
  return { kind: "allow" };
}

function deny(reason) {
  return { kind: "deny", reason };
}

/** Convert one classifier outcome; an unknown action is a local failure, never an allow. */
function classifierDenial(decision) {
  if (decision?.action === "block") {
    return deny(typeof decision.reason === "string" && decision.reason !== ""
      ? mapToolNamesInText(decision.reason)
      : `SPEC_GATE_BLOCKED: ${decision.code ?? "blocked"}`);
  }
  if (decision?.action !== "allow" && decision?.action !== "continue") {
    return deny("SPEC_GATE_FAILED: classifier returned no decision");
  }
  return null;
}

/**
 * Decide one call without touching DSH services. Exported as the unit seam.
 *
 * @param {object} call
 * @param {string} call.toolName public DSH tool name
 * @param {unknown} call.arguments parsed tool arguments
 * @param {string} call.root session workspace
 * @param {object|null} [call.binding] pre-resolved binding
 * @param {() => object} [call.resolveBinding] lazy resolver
 * @param {NodeJS.Platform} [call.platform]
 * @param {Function} [call.classify] injectable classifier (tests)
 * @returns {{kind: 'allow'} | {kind: 'deny', reason: string}}
 */
export function evaluateToolCall({
  toolName,
  arguments: input,
  root,
  binding = null,
  resolveBinding,
  platform = process.platform,
  classify = classifyToolCall,
}) {
  try {
    const workspace = typeof root === "string" && root !== "" ? root : process.cwd();
    if (typeof toolName !== "string" || toolName === "") {
      return deny("SPEC_GATE_FAILED: tool call has no name");
    }

    if (toolName.startsWith(MCP_PREFIX)) {
      const rawName = rawSpecName(toolName);
      if (!isKnownSpecTool(rawName)) {
        return deny(`UNREGISTERED_AUTHORING_CALL: ${toolName} is not a known spec tool; use one of the documented mcp__omp-spec-kit__* names`);
      }
      if (isCoreSpecTool(rawName)) {
        const decision = classify(
          { toolName: toClassifierToolName(toolName), input: input ?? {}, cwd: workspace },
          { root: workspace },
        );
        const blockedDecision = classifierDenial(decision);
        if (blockedDecision !== null) return blockedDecision;
      }
      if (hasProjectContext(input) || isProjectIndependent(rawName, input)) return allow();
      const resolved = binding ?? resolveBinding?.() ?? null;
      return deny(projectRequiredText(resolved));
    }

    if (isSpecShapedName(toolName)) {
      if (isCoreSpecTool(toolName)) {
        // A raw short name is never an authorized MCP call, even if a foreign
        // tool squats on it; let the classifier produce its own refusal.
        const decision = classify({ toolName, input: input ?? {}, cwd: workspace }, { root: workspace });
        const blockedDecision = classifierDenial(decision);
        if (blockedDecision !== null) return blockedDecision;
        return allow();
      }
      return deny(mapToolNamesInText(
        `UNREGISTERED_AUTHORING_CALL: use ${toPublicToolName(toolName)} instead of the raw short name for this spec operation`,
      ));
    }

    const normalized = toClassifierEvent(toolName, input ?? {}, { root: workspace, platform });
    if (normalized === null) return allow();
    const decision = classify(normalized.event, { root: normalized.root });
    const blockedDecision = classifierDenial(decision);
    if (blockedDecision !== null) return blockedDecision;
    return allow();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return deny(`SPEC_GATE_FAILED: ${message}`);
  }
}

/** The effective workspace for one agent, preferring the working-directory projection. */
export function sessionRoot(ctx, agent) {
  if (agent === undefined) return process.cwd();
  try {
    const workingDirectory = ctx.get?.("workingDirectory");
    if (workingDirectory !== undefined && typeof workingDirectory.get === "function") {
      const value = workingDirectory.get(agent.session);
      if (typeof value === "string" && value !== "") return value;
    }
  } catch {
    // An optional service may be absent or unavailable; the session header is
    // the stable fallback.
  }
  return agent.session?.header?.cwd ?? process.cwd();
}

export const name = "omp-spec-kit-gate";

export function apply(ctx) {
  ctx.on("tools/pre-execute", async (exec, next) => {
    const workspace = sessionRoot(ctx, exec.agent);
    const decision = evaluateToolCall({
      toolName: exec.name,
      arguments: exec.arguments,
      root: workspace,
      resolveBinding: () => resolveProjectBinding(workspace),
    });
    if (decision.kind === "deny") return { kind: "deny", reason: decision.reason };
    return next();
  });
}