/**
 * The one durable model-facing message that tells a session how to call the
 * spec tools. It carries the resolved binding because DSH cannot inject the
 * argument into an already-logged call.
 */
import { SPEC_TOOLS, toPublicToolName } from "./tool-names.js";

const MAX_CONTEXT_BYTES = 4096;

function quote(value) {
  return JSON.stringify(value);
}

export function buildContextMessage(binding) {
  const tools = SPEC_TOOLS.map(toPublicToolName).join(", ");
  const header = "<omp-spec-kit>";
  const footer = "</omp-spec-kit>";
  const lines = [
    header,
    `Specification tools are available under the mcp__omp-spec-kit__ prefix: ${tools}.`,
    `Workspace: ${quote(binding.root)}.`,
    `Git repository: ${binding.repository === null ? "none" : quote(binding.repository)}.`,
  ];

  if (binding.project !== null) {
    lines.push(
      `Project: ${quote(binding.project)} (source: ${binding.source}).`,
      `For every spec MCP call, include "project": ${quote(binding.project)} in the arguments. `
        + "The host cannot add it to an already-logged call; a call without project or gitRepository is denied with PROJECT_REQUIRED.",
    );
    if (binding.repository !== null) {
      lines.push(
        `If a project override is not permitted, include "gitRepository": ${quote(binding.repository)} instead; `
          + "the registry may auto-select exactly one active binding.",
      );
    }
  } else if (binding.repository !== null) {
    lines.push(
      "Project: not bound in the user store (source: none).",
      `For every spec MCP call, include "gitRepository": ${quote(binding.repository)} in the arguments. `
        + "The host cannot add it to an already-logged call; a call without project or gitRepository is denied with PROJECT_REQUIRED.",
    );
  } else {
    lines.push(
      "PROJECT_REQUIRED: this workspace has no project binding and no usable Git origin.",
      "Run /spec-kit-bind owner/project, or pass \"project\": \"owner/project\" explicitly on each spec MCP call.",
    );
  }

  lines.push(
    "Direct reads, writes, searches, and shell commands that address .specs are denied: read through "
      + "mcp__omp-spec-kit__spec_catalog or mcp__omp-spec-kit__spec_documents, and change specification bytes only through "
      + "mcp__omp-spec-kit__spec_patch. Run /spec-kit-doctor when a call is unexpectedly refused.",
    footer,
  );

  const text = lines.join("\n");
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= MAX_CONTEXT_BYTES) return text;
  let cut = bytes.subarray(0, MAX_CONTEXT_BYTES - 3).toString("utf8");
  while (cut.endsWith("\uFFFD")) cut = cut.slice(0, -1);
  return `${cut}...`;
}