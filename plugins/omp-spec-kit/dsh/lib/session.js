/**
 * Session context and fail-open setup diagnostics.
 *
 * `agent/created` is the serial initialization seam in DSH 0.2.2: listeners are
 * awaited before creation resolves, so the message is queued before the first
 * turn. It is injected once and refreshed only when the binding changes.
 */
import { createHash, randomUUID } from "node:crypto";
import { buildContextMessage } from "./context.js";
import { safeProjectBinding } from "./binding.js";
import { credentialState } from "./credentials.js";
import { sessionRoot } from "./gate.js";
import { SPEC_TOOLS, registeredSpecTools } from "./tool-names.js";

const states = new Map();

function digestOf(text) {
  return createHash("sha256").update(text).digest("hex");
}

// DSH session format v4 refuses the retired `plugin` wrapper; an external
// producer keeps the namespaced kind its migrated history already carries.
function messageFor(text) {
  return {
    id: randomUUID(),
    role: "user",
    content: [{ type: "text", text }],
    source: { kind: "plugin:omp-spec-kit" },
  };
}

function injectText(agent, text) {
  const digest = digestOf(text);
  const previous = states.get(agent.id);
  if (previous?.digest === digest) return false;
  agent.inject(messageFor(text));
  states.set(agent.id, { agent, digest });
  return true;
}

/** Publish the current binding to one live agent; also used by bind/unbind commands. */
export function refreshSessionContext(ctx, agent, options) {
  const root = sessionRoot(ctx, agent);
  const binding = safeProjectBinding(root, options);
  return injectText(agent, buildContextMessage(binding));
}

async function diagnose(ctx, agent, binding) {
  try {
    const registered = registeredSpecTools(ctx);
    const url = await credentialState(ctx, "OMP_SPEC_REGISTRY_URL");
    const token = await credentialState(ctx, "OMP_SPEC_REGISTRY_TOKEN");
    const problems = [];
    if (registered.length !== SPEC_TOOLS.length) {
      problems.push(`MCP tools ${registered.length}/${SPEC_TOOLS.length}; check row mcp-omp-spec-kit (serverName omp-spec-kit)`);
    }
    if (url === "missing") problems.push("OMP_SPEC_REGISTRY_URL is not configured");
    if (token === "missing") problems.push("OMP_SPEC_REGISTRY_TOKEN is not configured (ask the registry owner for a registry token; docs/registry-access.md#owner-administration-api)");
    if (binding.project === null && binding.repository === null) {
      problems.push(`PROJECT_REQUIRED for ${binding.root}; run /spec-kit-bind owner/project`);
    }
    if (problems.length > 0) {
      ctx.logger?.warn?.(`[omp-spec-kit] setup: ${problems.join("; ")}`);
    } else {
      ctx.logger?.info?.(
        `[omp-spec-kit] ready: ${registered.length} tools, project ${binding.project ?? "auto"} `
          + `(source: ${binding.source}), workspace ${binding.root}`,
      );
    }
  } catch (error) {
    ctx.logger?.warn?.(`[omp-spec-kit] diagnostic failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export const name = "omp-spec-kit-session";

export function apply(ctx, options = {}) {
  if (typeof ctx.effect === "function") ctx.effect(() => () => states.clear());

  ctx.on("agent/created", ({ agent }) => {
    const root = sessionRoot(ctx, agent);
    const binding = safeProjectBinding(root, options);
    states.set(agent.id, { agent, digest: null });
    try {
      injectText(agent, buildContextMessage(binding));
    } catch (error) {
      ctx.logger?.warn?.(`[omp-spec-kit] context injection failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    void diagnose(ctx, agent, binding);
  });

  ctx.on("session/event", (session, event) => {
    if (event?.type !== "working-directory/change") return;
    const entry = states.get(session.id);
    if (entry === undefined) return;
    try {
      refreshSessionContext(ctx, entry.agent, options);
    } catch (error) {
      ctx.logger?.warn?.(`[omp-spec-kit] context refresh failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  ctx.on("agent/disposed", ({ agent }) => {
    states.delete(agent.id);
  });
}
