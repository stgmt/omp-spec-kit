// Test client for the current authoring protocol. It obtains actual guide
// receipts from the catalog and performs a verified preview before applying.
// Gate-specific tests should call the service directly instead.
import { SpecPatchService as RawSpecPatchService } from "../../src/authoring/service.js";
import { createSpecService } from "../../src/adapters/query-service.js";

const previews = new Map();
const clientContext = "legacy-regression-test-client";

export async function previewWithInstructions(callPatch, callCatalog, input) {
  const args = { ...input, clientContext: input.clientContext ?? clientContext, dryRun: true };
  let result = await callPatch(args);
  if (result.error?.code !== "INSTRUCTION_REQUIRED") return { args, result };
  const receipts = [];
  for (const selector of result.error.requiredSelectors) {
    const delivered = await callCatalog({
      view: "instruction", ...selector, spec: input.spec, snapshot: result.error.instructionSnapshot,
      clientContext: args.clientContext, ...(input.project ? { project: input.project } : {}),
      ...(input.topic ? { topic: input.topic } : {}),
    });
    if (!delivered.ok || !delivered.data?.receipt) throw new Error(`guide delivery failed: ${JSON.stringify(delivered)}`);
    receipts.push(delivered.data.receipt);
  }
  args.instructionReceipts = receipts;
  result = await callPatch(args);
  return { args, result };
}

function stored(root, requestId) {
  return previews.get(`${root}\0${requestId}`) ?? [];
}
function remember(root, requestId, entry) {
  const key = `${root}\0${requestId}`;
  const values = previews.get(key) ?? [];
  values.push(entry);
  previews.set(key, values);
}

async function author(root, callPatch, callCatalog, input) {
  // Semantic review requires a plain-language brief line per decision target;
  // synthesize one from each decision when the caller did not supply briefs.
  if (input.intent === "reviewSemantic" && Array.isArray(input.decisions) && input.decisions.length > 0
      && !Array.isArray(input.reviewBrief)) {
    input = { ...input, reviewBrief: input.decisions.map((decision) => ({
      id: decision.id,
      line: decision.decision === "reject"
        ? `Reject ${decision.id}: content reviewed in this flow is not accepted as written`
        : `Accept ${decision.id}: content reviewed in this flow is accepted as written`,
    })) };
  }
  if (input.dryRun !== false) {
    const { args, result } = await previewWithInstructions(callPatch, callCatalog, input);
    if (result.data?.outcome === "PREVIEW") remember(root, input.requestId, { args, result });
    return result;
  }
  const prior = stored(root, input.requestId);
  let entry = [...prior].reverse().find((value) => !input.expectedProposalHash || value.result.data.proposalHash === input.expectedProposalHash);
  if (!entry) {
    entry = await previewWithInstructions(callPatch, callCatalog, input);
    if (entry.result.data?.outcome === "PREVIEW") remember(root, input.requestId, entry);
  }
  // Invalid requests still reach the ordinary apply path, which may return a
  // refusal envelope different from the dry-run validation envelope.
  const args = { ...input, clientContext: input.clientContext ?? clientContext,
    ...(entry.args.instructionReceipts ? { instructionReceipts: entry.args.instructionReceipts } : {}),
    ...(entry.result.data?.instructionPreview ? { instructionPreview: entry.result.data.instructionPreview } : {}),
  };
  return callPatch(args);
}

// Legacy focused tests exercise the authoring service rather than MCP. This
// subclass leaves its compiler/transaction behavior intact while driving the
// same public catalog endpoint used by MCP to issue signed guide receipts.
export class SpecPatchService extends RawSpecPatchService {
  constructor(root, ...args) {
    super(root, ...args);
    this.testCatalog = createSpecService(root);
  }
  async execute(input = {}, context = {}, internal = {}) {
    if (internal.migrationLockHeld) return super.execute(input, context, internal);
    const serviceContext = { ...context, project: context.project ?? this.testCatalog.provenance.resolvedRootId };
    // Replay tests may supply the exact previously submitted signed payload;
    // never replace it, because the durable request key covers the whole input.
    if (input.instructionReceipts) return super.execute(input, serviceContext, internal);
    const queryContext = context.project ? { project: context.project, guidePrincipal: context.guidePrincipal } : {};
    const callPatch = (args) => super.execute(args, serviceContext);
    const callCatalog = (args) => this.testCatalog.runQuery("catalog", args, queryContext);
    return author(this.root, callPatch, callCatalog, input);
  }
}

export function patchWithInstructions(service, input, options = {}) {
  const authored = { ...input, requestId: input.requestId ?? options.requestId };
  return author(service.root, (args) => service.runQuery("specPatch", args, options),
    (args) => service.runQuery("catalog", args, options), authored);
}

// Real MCP transports can supply their existing authenticated request
// function; guide reads and the resulting preview then use that same caller.
export function patchWithMcpInstructions(clientKey, call, input) {
  if (input.instructionReceipts) return call("spec_patch", input);
  return author(clientKey, (args) => call("spec_patch", args),
    (args) => call("spec_catalog", args), input);
}
