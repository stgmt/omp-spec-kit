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
  return [
    "PROJECT_REQUIRED: this session's workspace has no project selection record.",
    ...bindingRecordAdvice(root),
  ].join("\n");
}const GIT_REMOTE_TIMEOUT_MS = 2000;

/** The registry identity a remote URL points at, or null when it carries none. */
export function projectIdentityFromRemote(remote) {
  const value = typeof remote === "string" ? remote.trim() : "";
  if (value === "") return null;
  let pathPart;
  const scheme = value.match(/^([A-Za-z][A-Za-z0-9+.-]*):\/\//u)?.[1]?.toLowerCase();
  if (scheme !== undefined) {
    if (scheme !== "https" && scheme !== "ssh") return null;
    try {
      pathPart = new URL(value).pathname;
    } catch {
      return null;
    }
  } else {
    const colon = value.indexOf(":");
    if (colon < 0 || /^[A-Za-z]?$/u.test(value.slice(0, colon))) return null;
    pathPart = value.slice(colon + 1);
  }
  const segments = pathPart
    .replace(/^\/+/u, "")
    .replace(/\/+$/u, "")
    .replace(/\.git$/u, "")
    .split("/")
    .filter(Boolean);
  if (segments.length < 2) return null;
  const project = `${segments[segments.length - 2]}/${segments[segments.length - 1]}`;
  return isProjectIdentity(project) ? project : null;
}

export function deriveProjectFromGitRemote(root) {
  if (typeof root !== "string" || root === "") return null;
  let remote;
  try {
    remote = execFileSync("git", ["-C", root, "remote", "get-url", "origin"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: GIT_REMOTE_TIMEOUT_MS,
      windowsHide: true,
    });
  } catch {
    return null;
  }
  return projectIdentityFromRemote(remote);
}

export function bindingRecordAdvice(root) {
  const file = projectBindingPath(root);
  const derived = deriveProjectFromGitRemote(root);
  const lines = [];
  if (derived === null) {
    lines.push(
      `Next: write {"schema":"${PROJECT_BINDING_SCHEMA}","project":"owner/project"} to ${file} — or run the installer with --project owner/project.`,
    );
    lines.push(
      'Check spec_repo {"action":"bindings"} first: a project that is already listed as active needs only this record, so bind with a fine-grained PAT only when the project is absent from that list.',
    );
  } else {
    lines.push(
      `Next: write {"schema":"${PROJECT_BINDING_SCHEMA}","project":"${derived}"} to ${file} — the origin remote resolves to ${derived}.`,
    );
    lines.push(
      `Check spec_repo {"action":"bindings"} first: ${derived} already listed as active means this record is the only missing piece and no token or bind call is needed; bind with a fine-grained PAT only when ${derived} is absent from that list.`,
    );
  }
  lines.push("Each MCP call then reads that record for the session's own workspace; no restart is needed to change projects.");
  return lines;
}