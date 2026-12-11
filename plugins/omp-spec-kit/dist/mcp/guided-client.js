import { createHash, randomUUID } from "node:crypto";

// Callers supply a single authenticated MCP session. In particular, stdio
// callers must keep the same child alive through guide, preview and apply.
export class GuidedPatchError extends Error {
  constructor(error) {
    super(`${error?.code ?? "MCP_ERROR"}: ${error?.message ?? "MCP request failed"}`);
    this.name = "GuidedPatchError";
    this.code = error?.code ?? "MCP_ERROR";
    this.details = error;
  }
}

export function patchError(envelope) {
  return envelope?.error ?? (envelope?.data?.outcome === "REFUSED"
    ? envelope.data.error ?? { code: "REFUSED", message: "The server refused the patch" } : null);
}

export function requireApplied(envelope) {
  const data = requireMcpData(envelope);
  if (data?.outcome !== "APPLIED") throw new GuidedPatchError({ code: "PATCH_NOT_APPLIED", message: "MCP did not confirm the write" });
  return data;
}

export function requireMcpData(envelope) {
  const failure = patchError(envelope);
  if (failure) throw new GuidedPatchError(failure);
  if (envelope?.ok !== true) throw new GuidedPatchError({ message: "MCP returned an invalid envelope" });
  return envelope.data;
}

export async function prepareGuidedPatch(call, input, clientContext = `mcp-client-${randomUUID()}`) {
  const request = { ...input, clientContext, dryRun: true };
  let preview = await call("spec_patch", request);
  const firstError = patchError(preview);
  if (firstError?.code === "INSTRUCTION_REQUIRED") {
    if (!Array.isArray(firstError.requiredSelectors) || typeof firstError.instructionSnapshot !== "string") {
      throw new GuidedPatchError({ code: "INSTRUCTION_REQUIRED", message: "MCP did not provide the required guides and snapshot" });
    }
    const receipts = [];
    for (const selector of firstError.requiredSelectors) {
      const delivered = requireMcpData(await call("spec_catalog", {
        view: "instruction", ...selector, spec: input.spec, snapshot: firstError.instructionSnapshot,
        clientContext, ...(input.project ? { project: input.project } : {}), ...(input.topic ? { topic: input.topic } : {}),
      }));
      const guide = delivered?.guide;
      if (!guide || typeof guide.text !== "string" || !guide.text.trim() || !guide.version ||
          createHash("sha256").update(guide.text, "utf8").digest("hex") !== guide.sha256 ||
          guide.selector?.documentKind !== selector.documentKind ||
          (guide.selector?.entityKind ?? null) !== (selector.entityKind ?? null) ||
          guide.selector?.action !== selector.action || typeof delivered.receipt !== "string") {
        throw new GuidedPatchError({ code: "INSTRUCTION_INVALID", message: "MCP returned an incomplete or mismatched guide" });
      }
      receipts.push(delivered.receipt);
    }
    request.instructionReceipts = receipts;
    preview = await call("spec_patch", request);
  }
  const data = requireMcpData(preview);
  if (data?.outcome !== "PREVIEW") {
    throw new GuidedPatchError({ code: "INVALID_PREVIEW", message: "MCP did not return a preview" });
  }
  return { request, preview: data };
}

export async function applyGuidedPatch(call, prepared) {
  const args = { ...prepared.request, dryRun: false,
    ...(prepared.preview.instructionPreview ? { instructionPreview: prepared.preview.instructionPreview } : {}),
    ...(prepared.request.intent === "migrateSpec" ? { expectedProposalHash: prepared.preview.proposalHash } : {}),
  };
  return call("spec_patch", args);
}
