import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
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
// Deprecated repo-local record, kept for the OMP/Claude installers and hosts
// that still read it. DSH project selection uses workspaceGitContext above and
// never writes this file.
export const PROJECT_BINDING_SCHEMA = "omp-spec-kit/project-binding@1";
export const PROJECT_BINDING_DIR = ".omp-spec-kit";
export const PROJECT_BINDING_FILE = "project.json";

export function projectBindingPath(root) {
  return path.join(root, PROJECT_BINDING_DIR, PROJECT_BINDING_FILE);
}

export function readProjectBinding(root) {
  if (typeof root !== "string" || root === "") return null;
  const file = projectBindingPath(root);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed?.schema !== PROJECT_BINDING_SCHEMA) return null;
    if (!isProjectIdentity(parsed?.project)) return null;
    return { project: parsed.project.trim(), file };
  } catch {
    return null;
  }
}

export function writeProjectBinding(root, project) {
  if (!isProjectIdentity(project)) {
    throw new Error(
      `PROJECT_REQUIRED: --project must be an owner/project registry identity, received ${JSON.stringify(project ?? null)}`,
    );
  }
  const dir = path.join(root, PROJECT_BINDING_DIR);
  mkdirSync(dir, { recursive: true });
  const file = projectBindingPath(root);
  writeFileSync(file, `${JSON.stringify({ schema: PROJECT_BINDING_SCHEMA, project: project.trim() }, null, 2)}\n`);
  return file;
}

export function projectRequiredMessage(root) {
  const file = projectBindingPath(root);
  return [
    "PROJECT_REQUIRED: this session's workspace has no project selection record.",
    `Write ${file} as {"schema":"${PROJECT_BINDING_SCHEMA}","project":"owner/project"} (or run the installer with --project owner/project),`,
    'then bind the repository: spec_repo {"action":"bind","project":"owner/project","repoUrl":"<git-url>","token":"<fine-grained-pat-with-contents-rw>"}.',
  ].join("\n");
}
