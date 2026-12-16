/**
 * Human-facing setup diagnostics and the two binding commands.
 *
 * DSH has no host notification surface, so the same facts are written to the
 * structured log at session start and rendered here on demand.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { agentsHome, projectRequiredText, removeBinding, safeProjectBinding, writeBinding } from "./binding.js";
import { credentialState } from "./credentials.js";
import { sessionRoot } from "./gate.js";
import { refreshSessionContext } from "./session.js";
import { SKILL_NAMES, loadRuntimeSkills } from "./skills.js";
import { SPEC_TOOLS, registeredSpecTools } from "./tool-names.js";

function shadowedUserSkills(options = {}) {
  const root = path.join(agentsHome(options), "skills");
  const shadowed = [];
  for (const name of SKILL_NAMES) {
    for (const file of [path.join(root, name, "SKILL.md"), path.join(root, `${name}.md`)]) {
      if (existsSync(file)) shadowed.push({ name, path: file });
    }
  }
  return shadowed;
}

export async function collectDoctorReport(ctx, agent, options = {}) {
  const root = sessionRoot(ctx, agent);
  const binding = safeProjectBinding(root, { ...options, thorough: true });
  const registeredTools = registeredSpecTools(ctx).sort();
  let registeredSkills = [];
  try {
    const skills = ctx.get?.("skills");
    if (skills !== undefined && typeof skills.list === "function") {
      const list = await skills.list({ cwd: root });
      const names = new Set(list.map((entry) => entry.name));
      registeredSkills = SKILL_NAMES.filter((name) => names.has(name));
    }
  } catch {
    registeredSkills = [];
  }
  return {
    root,
    binding,
    // The loader entry is not reliably addressable from a plugin context; the
    // row's observable effect is the registered tool family.
    mcpRow: registeredTools.length === SPEC_TOOLS.length ? "effective" : "not-effective",
    tools: {
      registered: registeredTools,
      expected: SPEC_TOOLS.length,
    },
    credentials: {
      url: await credentialState(ctx, "OMP_SPEC_REGISTRY_URL"),
      token: await credentialState(ctx, "OMP_SPEC_REGISTRY_TOKEN"),
    },
    skills: {
      registered: registeredSkills,
      expected: SKILL_NAMES.length,
    },
    shadowed: shadowedUserSkills(options),
  };
}

export function formatDoctorReport(report) {
  const { binding } = report;
  const lines = ["omp-spec-kit DSH doctor", `workspace: ${report.root}`];
  lines.push(`git repository: ${binding.repository ?? "none"}`);
  if (binding.project !== null) {
    lines.push(`project: ${binding.project} (source: ${binding.source})`);
  } else {
    lines.push("project: none (PROJECT_REQUIRED)");
  }
  if (binding.legacyFile !== null) lines.push(`legacy binding: ${binding.legacyFile}`);
  const toolNames = report.tools.registered.length === 0 ? "none" : report.tools.registered.join(", ");
  lines.push(`tools: ${report.tools.registered.length}/${report.tools.expected} (${toolNames})`);
  lines.push(`MCP row: mcp-omp-spec-kit (${report.mcpRow}), serverName omp-spec-kit, transport streamable-http`);
  lines.push(`credentials: OMP_SPEC_REGISTRY_URL=${report.credentials.url}, OMP_SPEC_REGISTRY_TOKEN=${report.credentials.token}`);
  lines.push(
    `skills: ${report.skills.registered.length}/${report.skills.expected} runtime`
      + `${report.skills.registered.length === 0 ? "" : ` (${report.skills.registered.join(", ")})`}`,
  );
  if (report.shadowed.length > 0) {
    lines.push(
      "shadowed user skills: "
        + report.shadowed.map((entry) => `${entry.name} (${entry.path})`).join(", "),
    );
  }
  if (binding.errors.length > 0) lines.push(`binding errors: ${binding.errors.join("; ")}`);

  const next = [];
  if (report.mcpRow === "missing" || report.mcpRow === "disabled") {
    next.push("enable the mcp-omp-spec-kit row (serverName omp-spec-kit)");
  }
  if (report.tools.registered.length !== report.tools.expected) {
    next.push("install/enable the omp-spec-kit-dsh bundle and check the mcp-omp-spec-kit row (serverName omp-spec-kit)");
  }
  if (report.credentials.url === "missing" || report.credentials.token === "missing") {
    next.push("set OMP_SPEC_REGISTRY_URL and OMP_SPEC_REGISTRY_TOKEN in the credential store or the host environment; if you do not have a registry token, ask the registry owner to issue one for your principal (POST /access/principals, POST /access/tokens; docs/registry-access.md#owner-administration-api)");
  }
  if (binding.project === null && binding.repository === null) {
    next.push(projectRequiredText(binding));
  }
  if (next.length === 0) next.push("ready: spec tools, credentials, and project binding are usable");
  lines.push(`next: ${next.join("; ")}`);
  return lines.join("\n");
}

function bindUsage() {
  return { kind: "error", text: "usage: /spec-kit-bind owner/project (the workspace binding is stored in ~/.agents)" };
}

export const name = "omp-spec-kit-doctor";
export const inject = ["commands"];

export function apply(ctx) {
  const register = (definition) => {
    const add = () => ctx.commands.register(definition);
    if (typeof ctx.effect === "function") ctx.effect(add);
    else add();
  };

  register({
    name: "spec-kit-doctor",
    description: "Report omp-spec-kit tools, credentials, project binding, and skills",
    handler: async ({ agent }) => {
      try {
        return { kind: "success", text: formatDoctorReport(await collectDoctorReport(ctx, agent)) };
      } catch (error) {
        return { kind: "error", text: `SPEC_KIT_DOCTOR_FAILED: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  });

  register({
    name: "spec-kit-bind",
    description: "Bind the current workspace to an owner/project specification project",
    input: { hint: "owner/project" },
    handler: ({ agent, rawInput }) => {
      const project = rawInput.trim();
      if (project === "") return bindUsage();
      try {
        const record = writeBinding(sessionRoot(ctx, agent), project);
        refreshSessionContext(ctx, agent);
        return {
          kind: "success",
          text: `bound ${record.project} for ${record.repository ?? record.workspace} (key: ${record.key}); `
            + "the session context was refreshed",
        };
      } catch (error) {
        return { kind: "error", text: `SPEC_KIT_BIND_FAILED: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  });

  register({
    name: "spec-kit-unbind",
    description: "Remove the current workspace's omp-spec-kit project binding",
    handler: ({ agent }) => {
      try {
        const removed = removeBinding(sessionRoot(ctx, agent));
        refreshSessionContext(ctx, agent);
        return {
          kind: removed ? "success" : "error",
          text: removed ? "binding removed; the session context was refreshed" : "no user-level binding for this workspace",
        };
      } catch (error) {
        return { kind: "error", text: `SPEC_KIT_UNBIND_FAILED: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  });
}
