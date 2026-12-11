import { HOSTED_TOOL_NAMES } from "../../adapters/tool-contracts.js";
import { serviceErrorEnvelope } from "../dispatch.js";
import { instructionPrincipal } from "../instruction-context.js";

export const BRANCH_CONTRACTS = Object.freeze([
  {
    tool: HOSTED_TOOL_NAMES.branch,
    label: "Spec Branch",
    operation: "specBranch",
    mutating: true,
    description: "Create or merge a spec branch, cancel an exact interrupted transfer, or delete a branch. On merge, the owner may set transferReviews and transferCoverage to transfer the current topic's exact semantic and BDD approvals to canonical; stale or mismatched content requires a new decision. For cancelTransfer, provide the original topic, requestId, transferReviews, transferCoverage and withdrawals as in the merge; only the initiating owner can cancel. An in-flight or unknown Git push requires reconciliation. A protected Git ref retains the merge commit; uncommitted user files are never reset.",
    fields: [
      { name: "action", kind: "enum", values: ["create", "merge", "cancelTransfer", "delete", "deleteSpec"], optional: false },
      { name: "spec", kind: "string", optional: false },
      { name: "topic", kind: "string", optional: true },
      { name: "force", kind: "boolean", optional: true },
      { name: "demo", kind: "boolean", optional: true },
      { name: "transferReviews", kind: "boolean", optional: true },
      { name: "transferCoverage", kind: "boolean", optional: true },
      { name: "withdrawals", kind: "reviewWithdrawals", optional: true },
    ],
  },
]);

export function createBranchOps({ branches }) {
  return {
    specBranch: {
      async run({ args, project, requestId, ctx, force = false }) {
        if (!project) {
          // The dispatcher never reaches here with an unresolved project; the
          // refusal exists for direct callers and goes through the one envelope
          // builder instead of a hand-written literal.
          return {
            envelope: serviceErrorEnvelope("specBranch", requestId, "INVALID_REQUEST", "project is required", { parameter: "project" }),
          };
        }
        const envelope = await branches.run({
          args,
          project,
          requestId,
          login: ctx?.identity?.login ?? null,
          // `force` is a transport field: the dispatcher strips it from `args`
          // and passes it beside them. Reading `args.force` here silently
          // disabled owner force-delete.
          force: force === true,
          role: ctx?.role ?? null,
          reviewer: instructionPrincipal(ctx),
        });
        return { envelope };
      },
    },
  };
}
