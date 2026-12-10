/** Map Codex PreToolUse payloads to the shared classifier event. */

const PATCH_PATHS = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/gmu;

function firstString(...values) {
  return values.find((value) => typeof value === "string" && value.trim() !== "") ?? null;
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
      };
    }
    // Preserve unrelated servers' identity when their tool happens to share a
    // spec-kit name. The retired spec-kit server remains subject to the gate.
    const foreignSpecName = (logical.startsWith("spec_") || logical === "mcp_preflight") && server !== "omp_spec_kit" && server !== "omp-spec-kit";
    return { event: { toolName: logical === "" || foreignSpecName ? toolName : logical, input }, root: cwd, registrySpecCall: false };
  }

  return { event: { toolName, input }, root: cwd, registrySpecCall: false };
}
