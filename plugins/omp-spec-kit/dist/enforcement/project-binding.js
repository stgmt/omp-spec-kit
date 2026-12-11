import { execFileSync } from "node:child_process";
import { canonicalGitRepository } from "../kernel/repository-identity.js";
import { isValidProjectId } from "../kernel/project-id.js";
import { readUserConfig } from "./user-config.js";


export function isProjectIdentity(value) {
  return typeof value === "string" && isValidProjectId(value.trim());
}

/** Resolve the effective origin for this working tree, without network access. */
export function gitRepositoryForWorkspace(root) {
  if (typeof root !== "string" || root === "") return null;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")));
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_OPTIONAL_LOCKS = "0";
  const options = { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000, windowsHide: true, env };
  try {
    if (execFileSync("git", ["-C", root, "rev-parse", "--is-inside-work-tree"], options).trim() !== "true") return null;
    const remote = execFileSync("git", ["-C", root, "remote", "get-url", "origin"], options).trim();
    return canonicalGitRepository(remote);
  } catch {
    return null;
  }
}

const PROJECT_INDEPENDENT_TOOLS = new Set(["spec_registry", "spec_drift"]);
const PROJECT_INDEPENDENT_REPO_ACTIONS = new Set(["register", "bindings", "probe"]);

/** Preserve explicit call context and leave project discovery independent. */
export function workspaceGitContext(input, root, tool) {
  if (Object.hasOwn(input, "project") || Object.hasOwn(input, "gitRepository") ||
      Object.hasOwn(input, "declaredWorktree") || PROJECT_INDEPENDENT_TOOLS.has(tool) ||
      (tool === "spec_repo" && PROJECT_INDEPENDENT_REPO_ACTIONS.has(input.action))) return {};
  const gitRepository = gitRepositoryForWorkspace(root);
  if (gitRepository === null) {
    if (tool === "mcp_preflight") return {};
    return { reason: "PROJECT_REQUIRED: this workspace has no usable Git origin. Configure a remote origin or pass project explicitly; use spec_repo bindings to inspect registered projects." };
  }
  let preference;
  try {
    preference = readUserConfig().repositories?.[gitRepository];
  } catch (error) {
    return { reason: error.message };
  }
  return { input: { ...input, gitRepository, ...(preference ? { project: preference.project } : {}) } };
}
