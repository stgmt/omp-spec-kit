import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import { canonicalGitRepository } from "../kernel/repository-identity.js";
import { isValidProjectId } from "../kernel/project-id.js";
import { readUserConfig, updateUserConfig, userConfigPath } from "./user-config.js";

export const PROJECT_BINDING_SCHEMA = "omp-spec-kit/project-binding@1";
export const PROJECT_BINDING_DIR = ".omp-spec-kit";
export const PROJECT_BINDING_FILE = "project.json";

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

function gitTopLevel(root) {
  try {
    return execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 2000, windowsHide: true,
    }).trim() || null;
  } catch {
    return null;
  }
}

export function projectBindingPath(root) {
  return path.join(root, PROJECT_BINDING_DIR, PROJECT_BINDING_FILE);
}

function parseLegacyFile(file) {
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed?.schema !== PROJECT_BINDING_SCHEMA || !isProjectIdentity(parsed?.project)) {
      return { file, project: null, error: `invalid legacy binding schema or project: ${file}` };
    }
    return { file, project: parsed.project.trim() };
  } catch (error) {
    return { file, project: null, error: `invalid legacy binding JSON: ${file}` };
  }
}

function legacyCandidateFiles(root, thorough = false) {
  const candidates = [projectBindingPath(root)];
  if (thorough) {
    const top = gitTopLevel(root);
    if (top !== null && path.resolve(top) !== path.resolve(root)) candidates.push(projectBindingPath(top));
  }
  return [...new Set(candidates.map((value) => path.resolve(value)))];
}

/** Read one repo-local legacy record. Hosts must not use this for routing. */
export function readLegacyProjectBinding(root) {
  if (typeof root !== "string" || root === "") return null;
  const record = parseLegacyFile(projectBindingPath(root));
  return record?.project ? { project: record.project, file: record.file } : null;
}

/** Compatibility name retained for setup diagnostics and migration tests. */
export const readProjectBinding = readLegacyProjectBinding;

function removeLegacyFile(file) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (info === undefined) return false;
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`refusing to remove non-regular legacy binding: ${file}`);
  unlinkSync(file);
  try { rmdirSync(path.dirname(file)); } catch { /* keep non-empty directory */ }
  return true;
}

/** Remove the repo-local record after its project has been persisted centrally. */
export function removeLegacyProjectBinding(root) {
  if (typeof root !== "string" || root === "") return [];
  const candidates = [projectBindingPath(root)];
  const top = gitTopLevel(root);
  if (top !== null && path.resolve(top) !== path.resolve(root)) candidates.push(projectBindingPath(top));
  const removed = [];
  for (const file of new Set(candidates.map((value) => path.resolve(value)))) {
    if (removeLegacyFile(file)) removed.push(file);
  }
  return removed;
}

function configOptions(options = {}) {
  return {
    env: options.env ?? process.env,
    platform: options.platform ?? process.platform,
    home: options.home ?? (options.env?.USERPROFILE || options.env?.HOME || undefined),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.staleMs !== undefined ? { staleMs: options.staleMs } : {}),
  };
}

/** Persist one project against an already canonical repository identity. */
export function bindRepositoryToUserConfig(repository, project, options = {}) {
  if (typeof repository !== "string" || canonicalGitRepository(`https://${repository}`) !== repository) {
    throw new Error(`BINDING_INVALID: invalid canonical Git repository ${JSON.stringify(repository)}`);
  }
  if (!isProjectIdentity(project)) {
    throw new Error(`PROJECT_REQUIRED: project must be an owner/project registry identity, received ${JSON.stringify(project ?? null)}`);
  }
  const normalized = project.trim();
  updateUserConfig((config) => {
    const repositories = { ...(config.repositories ?? {}) };
    const existing = repositories[repository]?.project;
    if (existing !== undefined && existing !== normalized && options.replace !== true) {
      throw new Error(`BINDING_CONFLICT: ${repository} is already bound to ${existing}; pass an explicit replace to change it`);
    }
    repositories[repository] = { project: normalized };
    return { ...config, repositories };
  }, configOptions(options));
  return { project: normalized, repository, configPath: userConfigPath(configOptions(options)) };
}

/** Persist one project against the workspace's canonical Git origin. */
export function bindProjectToUserConfig(root, project, options = {}) {
  if (!isProjectIdentity(project)) {
    throw new Error(`PROJECT_REQUIRED: project must be an owner/project registry identity, received ${JSON.stringify(project ?? null)}`);
  }
  const repository = gitRepositoryForWorkspace(root);
  if (repository === null) {
    throw new Error("PROJECT_REQUIRED: this workspace has no usable Git origin. Configure a remote origin before binding the project.");
  }
  const normalized = project.trim();
  updateUserConfig((config) => {
    const repositories = { ...(config.repositories ?? {}) };
    const existing = repositories[repository]?.project;
    if (existing !== undefined && existing !== normalized && options.replace !== true) {
      throw new Error(`BINDING_CONFLICT: ${repository} is already bound to ${existing}; pass an explicit replace to change it`);
    }
    repositories[repository] = { project: normalized };
    return { ...config, repositories };
  }, configOptions(options));
  const legacyRemoved = removeLegacyProjectBinding(root);
  return {
    project: normalized,
    repository,
    configPath: userConfigPath(configOptions(options)),
    legacyRemoved,
  };
}

/**
 * Move every valid repo-local record to the one user configuration, then delete
 * only the files that were copied. A second record with a different project is a
 * conflict, not permission to delete it; a malformed record is reported and left
 * for an explicit repair.
 */
export function migrateLegacyProjectBinding(root, options = {}) {
  const inspected = legacyCandidateFiles(root, options.thorough === true)
    .map(parseLegacyFile)
    .filter((record) => record !== null);
  if (inspected.length === 0) return { migrated: false, legacyFile: null, legacyRemoved: [], invalidLegacy: [] };
  const valid = inspected.filter((record) => record.project !== null);
  const invalid = inspected.filter((record) => record.project === null);
  if (valid.length === 0) {
    const errors = invalid.map((record) => record.error);
    return { migrated: false, legacyFile: invalid[0]?.file ?? null, legacyRemoved: [], invalidLegacy: invalid, errors, error: errors.join("; ") };
  }
  const projects = [...new Set(valid.map((record) => record.project))];
  if (projects.length > 1) {
    const error = `BINDING_CONFLICT: multiple legacy records disagree (${projects.join(", ")}); resolve them before migration`;
    return { migrated: false, legacyFile: valid[0].file, legacyRemoved: [], invalidLegacy: invalid, errors: [error], error };
  }
  const project = projects[0];
  const repository = gitRepositoryForWorkspace(root);
  if (repository === null) {
    return {
      migrated: false,
      legacyFile: valid[0].file,
      legacyRemoved: [],
      invalidLegacy: invalid,
      errors: ["PROJECT_REQUIRED: legacy binding cannot be migrated without a Git origin"],
      error: "PROJECT_REQUIRED: legacy binding cannot be migrated without a Git origin",
    };
  }
  try {
    updateUserConfig((config) => {
      const repositories = { ...(config.repositories ?? {}) };
      const existing = repositories[repository]?.project;
      if (existing !== undefined && existing !== project) {
        throw new Error(`BINDING_CONFLICT: ${repository} is already bound to ${existing}; legacy says ${project}`);
      }
      repositories[repository] = { project };
      return { ...config, repositories };
    }, configOptions(options));
  } catch (error) {
    return { migrated: false, legacyFile: valid[0].file, legacyRemoved: [], invalidLegacy: invalid, errors: [error.message], error: error.message };
  }
  const legacyRemoved = [];
  for (const record of valid) {
    if (removeLegacyFile(record.file)) legacyRemoved.push(record.file);
  }
  const errors = invalid.map((record) => record.error);
  return {
    migrated: true,
    legacyFile: valid[0].file,
    legacyRemoved,
    invalidLegacy: invalid,
    ...(errors.length > 0 ? { errors, error: errors.join("; ") } : {}),
    repository,
    project,
  };
}

const PROJECT_INDEPENDENT_TOOLS = new Set(["spec_registry", "spec_drift"]);
const PROJECT_INDEPENDENT_REPO_ACTIONS = new Set(["register", "bindings", "probe"]);

/** Preserve explicit call context and resolve the project from the user config by Git origin. */
export function workspaceGitContext(input, root, tool, options = {}) {
  if (Object.hasOwn(input, "project") || Object.hasOwn(input, "gitRepository") ||
      Object.hasOwn(input, "declaredWorktree") || PROJECT_INDEPENDENT_TOOLS.has(tool) ||
      (tool === "spec_repo" && PROJECT_INDEPENDENT_REPO_ACTIONS.has(input.action))) return {};
  const migration = options.migrateLegacy === false ? {} : migrateLegacyProjectBinding(root, options);
  const gitRepository = gitRepositoryForWorkspace(root);
  if (gitRepository === null) {
    if (tool === "mcp_preflight") return {};
    return { reason: "PROJECT_REQUIRED: this workspace has no usable Git origin. Configure a remote origin or pass project explicitly; use spec_repo bindings to inspect registered projects." };
  }
  let preference;
  try {
    preference = readUserConfig(configOptions(options)).repositories?.[gitRepository];
  } catch (error) {
    return { reason: error.message };
  }
  if (preference === undefined && migration.error !== undefined) return { reason: migration.error };
  return { input: { ...input, gitRepository, ...(preference ? { project: preference.project } : {}) } };
}

/** Structured resolver for host adapters that rewrite call arguments. */
export function resolveWorkspaceProject(input, root, tool = "spec_catalog", options = {}) {
  const context = workspaceGitContext(input ?? {}, root, tool, options);
  if (context.reason !== undefined) return { ok: false, reason: context.reason };
  return { ok: true, project: context.input?.project ?? null, gitRepository: context.input?.gitRepository ?? null };
}

const GIT_REMOTE_TIMEOUT_MS = 2000;

export function projectIdentityFromRemote(remote) {
  const value = typeof remote === "string" ? remote.trim() : "";
  if (value === "") return null;
  let pathPart;
  const scheme = value.match(/^([A-Za-z][A-Za-z0-9+.-]*):\/\//u)?.[1]?.toLowerCase();
  if (scheme !== undefined) {
    if (scheme !== "https" && scheme !== "ssh") return null;
    try { pathPart = new URL(value).pathname; } catch { return null; }
  } else {
    const colon = value.indexOf(":");
    if (colon < 0 || /^[A-Za-z]?$/u.test(value.slice(0, colon))) return null;
    pathPart = value.slice(colon + 1);
  }
  const segments = pathPart.replace(/^\/+/u, "").replace(/\/+$/u, "").replace(/\.git$/u, "").split("/").filter(Boolean);
  if (segments.length < 2) return null;
  const project = `${segments[segments.length - 2]}/${segments[segments.length - 1]}`;
  return isProjectIdentity(project) ? project : null;
}

export function deriveProjectFromGitRemote(root) {
  if (typeof root !== "string" || root === "") return null;
  let remote;
  try {
    remote = execFileSync("git", ["-C", root, "remote", "get-url", "origin"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: GIT_REMOTE_TIMEOUT_MS, windowsHide: true,
    });
  } catch { return null; }
  return projectIdentityFromRemote(remote);
}

export function bindingRecordAdvice(root) {
  const configPath = userConfigPath(configOptions());
  const derived = deriveProjectFromGitRemote(root);
  const lines = [];
  if (derived === null) {
    lines.push(`Next: configure a Git origin, then run the installer with --project owner/project (user configuration: ${configPath}).`);
  } else {
    lines.push(`Next: run the installer with --project ${derived} (or /spec-kit-bind ${derived}); it writes the repository entry to ${configPath}.`);
  }
  lines.push('Check spec_repo {"action":"bindings"} first: an already active project needs only the user-config entry, not a new bind call.');
  lines.push("Do not create .omp-spec-kit/project.json: repo-local bindings are legacy and are migrated automatically.");
  return lines;
}

/** Compatibility shim: writes the central user config, never the workspace. */
export function writeProjectBinding(root, project, options = {}) {
  return bindProjectToUserConfig(root, project, { ...options, replace: true });
}

export function projectRequiredMessage(root) {
  return [
    "PROJECT_REQUIRED: this workspace has no project binding in the user configuration.",
    ...bindingRecordAdvice(root),
  ].join("\n");
}
