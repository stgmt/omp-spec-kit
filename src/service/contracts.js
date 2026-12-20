import { CLAIM_CONTRACTS } from "./ops/claim.js";
import { REGISTRY_CONTRACTS } from "./ops/registry.js";
import { BRANCH_CONTRACTS } from "./ops/branch.js";
import { REPO_CONTRACTS } from "./ops/repos.js";

// Keep the hosted service and its generated public reference on the same
// collection. Visibility still depends on the authenticated caller's role.
export const SERVICE_TOOL_CONTRACTS = Object.freeze([
  ...CLAIM_CONTRACTS, ...REGISTRY_CONTRACTS, ...BRANCH_CONTRACTS, ...REPO_CONTRACTS,
]);
