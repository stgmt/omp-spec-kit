/**
 * User-level project binding for the DSH port.
 *
 * The repository must stay free of binding artifacts, so the writable store
 * lives in `~/.agents/omp-spec-kit/projects.json`. Reads fall back, in order,
 * to the upstream machine-wide configuration and the legacy repository-local
 * record, so a migration does not break a project mid-flight.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { gitRepositoryForWorkspace } from "../upstream/enforcement/project-binding.js";
import { readUserConfig } from "../upstream/enforcement/user-config.js";
import { isValidProjectId } from "../upstream/kernel/project-id.js";

export const BINDINGS_SCHEMA = "omp-spec-kit/dsh-projects@1";
export const LEGACY_SCHEMA = "omp-spec-kit/project-binding@1";
export const BINDINGS_DIRECTORY = "omp-spec-kit";
export const BINDINGS_FILE = "projects.json";

const LOCK_SUFFIX = ".lock";
const LOCK_TIMEOUT_MS = 5000;
const LOCK_STALE_MS = 10000;
const LOCK_RETRY_MS = 25;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

function sleepSync(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

/** Shared agent-config root, honouring an explicit directory, then DSH_AGENTS_HOME, then ~/.agents. */
export function agentsHome({ env = process.env, home = homedir(), directory } = {}) {
  if (nonEmptyString(directory)) return path.resolve(directory);
  const configured = env.DSH_AGENTS_HOME;
  return path.resolve(nonEmptyString(configured) ? configured : path.join(home, ".agents"));
}

export function bindingsPath(options = {}) {
  return path.join(agentsHome(options), BINDINGS_DIRECTORY, BINDINGS_FILE);
}

/** Resolve symlinks for the workspace identity; a missing path keeps the lexical form. */
export function canonicalWorkspace(root) {
  const absolute = path.resolve(root);
  try {
    return path.normalize(realpathSync.native(absolute));
  } catch {
    return path.normalize(absolute);
  }
}

function directoryKey(root, platform) {
  const canonical = canonicalWorkspace(root);
  return platform === "win32" ? canonical.toLowerCase() : canonical;
}

export function bindingKey({ repository, root, platform = process.platform }) {
  if (nonEmptyString(repository)) return `git:${repository}`;
  return `dir:${directoryKey(root, platform)}`;
}

function emptyState() {
  return { schema: BINDINGS_SCHEMA, bindings: {} };
}

function validateState(state) {
  if (!isRecord(state) || state.schema !== BINDINGS_SCHEMA || !isRecord(state.bindings)) {
    throw new Error(`invalid omp-spec-kit DSH binding store: expected schema ${BINDINGS_SCHEMA}`);
  }
  for (const [key, entry] of Object.entries(state.bindings)) {
    if (!key.startsWith("git:") && !key.startsWith("dir:")) throw new Error(`invalid binding key: ${key}`);
    if (!isRecord(entry) || !isValidProjectId(entry.project)) {
      throw new Error(`invalid project binding for ${key}`);
    }
    for (const field of ["repository", "workspace", "updatedAt"]) {
      if (entry[field] !== undefined && typeof entry[field] !== "string") {
        throw new Error(`invalid ${field} for binding ${key}`);
      }
    }
    for (const field of Object.keys(entry)) {
      if (!["project", "repository", "workspace", "updatedAt"].includes(field)) {
        throw new Error(`unknown field ${field} in binding ${key}`);
      }
    }
  }
  return state;
}

/** Read the writable store. A missing file is an empty store; corruption throws. */
export function readBindings(options = {}) {
  const file = bindingsPath(options);
  if (!existsSync(file)) return emptyState();
  const text = readFileSync(file, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`invalid JSON in ${file}`);
  }
  return validateState(parsed);
}

function atomicWriteJson(file, state) {
  const directory = path.dirname(file);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `.projects-${process.pid}-${randomUUID()}.tmp`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, `${JSON.stringify(state, null, 2)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        renameSync(temporary, file);
        return;
      } catch (error) {
        if (attempt >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(error?.code)) throw error;
        sleepSync(LOCK_RETRY_MS);
      }
    }
  } finally {
    try {
      unlinkSync(temporary);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
}

function withLock(file, callback, { timeoutMs = LOCK_TIMEOUT_MS, staleMs = LOCK_STALE_MS } = {}) {
  const lock = file + LOCK_SUFFIX;
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const started = Date.now();
  let fd;
  for (;;) {
    try {
      fd = openSync(lock, "wx", 0o600);
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      try {
        const stats = statSync(lock);
        if (Date.now() - stats.mtimeMs > staleMs) {
          unlinkSync(lock);
          continue;
        }
      } catch (inspectError) {
        if (inspectError?.code !== "ENOENT") throw inspectError;
        continue;
      }
      if (Date.now() - started > timeoutMs) {
        throw new Error(`BINDING_LOCK_TIMEOUT: ${lock} is held by another process`);
      }
      sleepSync(LOCK_RETRY_MS);
    }
  }
  try {
    return callback();
  } finally {
    closeSync(fd);
    try {
      unlinkSync(lock);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
}

/** Write one binding under an exclusive lock and replace the file atomically. */
export function writeBinding(root, project, options = {}) {
  if (!isValidProjectId(project)) {
    throw new Error(`PROJECT_REQUIRED: project must be an owner/project identity, received ${JSON.stringify(project ?? null)}`);
  }
  const workspace = canonicalWorkspace(root);
  const repository = options.repository !== undefined ? options.repository : gitRepositoryForWorkspace(workspace);
  const key = bindingKey({ repository, root: workspace, platform: options.platform });
  return withLock(bindingsPath(options), () => {
    const state = readBindings(options);
    state.bindings[key] = {
      project,
      ...(nonEmptyString(repository) ? { repository } : {}),
      workspace,
      updatedAt: new Date().toISOString(),
    };
    atomicWriteJson(bindingsPath(options), state);
    return { key, project, repository, workspace, source: "user" };
  }, options);
}

/** Remove one workspace/repository binding; returns whether anything changed. */
export function removeBinding(root, options = {}) {
  const workspace = canonicalWorkspace(root);
  const repository = options.repository !== undefined ? options.repository : gitRepositoryForWorkspace(workspace);
  const key = bindingKey({ repository, root: workspace, platform: options.platform });
  return withLock(bindingsPath(options), () => {
    const state = readBindings(options);
    if (!Object.hasOwn(state.bindings, key)) return false;
    delete state.bindings[key];
    atomicWriteJson(bindingsPath(options), state);
    return true;
  }, options);
}

function gitTopLevel(root) {
  try {
    const value = execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
      windowsHide: true,
    }).trim();
    return value === "" ? null : value;
  } catch {
    return null;
  }
}

/** Read one legacy repository-local record without ever writing it. */
export function readLegacyBinding(root, options = {}) {
  const candidates = [path.join(root, ".omp-spec-kit", "project.json")];
  const top = options.gitTopLevel === false ? null : gitTopLevel(root);
  if (top !== null && canonicalWorkspace(top) !== canonicalWorkspace(root)) {
    candidates.push(path.join(top, ".omp-spec-kit", "project.json"));
  }
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return { file, error: `invalid JSON in ${file}` };
    }
    if (parsed?.schema !== LEGACY_SCHEMA || !isValidProjectId(parsed?.project)) {
      return { file, error: `invalid legacy binding in ${file}` };
    }
    return { file, project: parsed.project.trim() };
  }
  return null;
}

function lookup(state, key) {
  return Object.hasOwn(state.bindings, key) ? state.bindings[key] : undefined;
}

function findBinding(state, { repository, root, platform }) {
  if (nonEmptyString(repository)) {
    const entry = lookup(state, `git:${repository}`);
    if (entry !== undefined) return { entry, key: `git:${repository}` };
  }
  const key = `dir:${directoryKey(root, platform)}`;
  const entry = lookup(state, key);
  return entry === undefined ? null : { entry, key };
}

/**
 * Resolve the project for one workspace.
 *
 * Precedence: DSH user store, upstream machine-wide config, legacy repository
 * record. The result always carries `source` and any non-fatal read errors.
 */
export function resolveProjectBinding(root, options = {}) {
  const workspace = canonicalWorkspace(root);
  const platform = options.platform ?? process.platform;
  const repository = options.repository !== undefined
    ? options.repository
    : gitRepositoryForWorkspace(workspace);
  const result = {
    root: workspace,
    repository: repository ?? null,
    project: null,
    source: "none",
    key: null,
    legacyFile: null,
    errors: [],
  };

  let state;
  try {
    state = readBindings(options);
  } catch (error) {
    result.errors.push(error instanceof Error ? error.message : String(error));
    state = emptyState();
  }
  const found = findBinding(state, { repository, root: workspace, platform });
  if (found !== null) {
    return { ...result, project: found.entry.project, source: "user", key: found.key };
  }

  if (nonEmptyString(repository)) {
    try {
      const config = readUserConfig({
        env: options.env ?? process.env,
        platform: options.platform ?? process.platform,
        home: options.home ?? homedir(),
      });
      const project = config.repositories?.[repository]?.project;
      if (isValidProjectId(project)) {
        return { ...result, project, source: "upstream" };
      }
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  let legacy = null;
  try {
    legacy = readLegacyBinding(workspace, options);
  } catch (error) {
    result.errors.push(error instanceof Error ? error.message : String(error));
  }
  if (legacy !== null && legacy.error !== undefined) result.errors.push(legacy.error);
  if (legacy !== null && legacy.project !== undefined) {
    return { ...result, project: legacy.project, source: "legacy", legacyFile: legacy.file };
  }
  if (legacy !== null && legacy.file !== undefined) result.legacyFile = legacy.file;
  return result;
}

/** Resolve without throwing: a corrupt store or a Git failure becomes a diagnostic, not a crash. */
export function safeProjectBinding(root, options = {}) {
  try {
    return resolveProjectBinding(root, options);
  } catch (error) {
    return {
      root: canonicalWorkspace(root),
      repository: null,
      project: null,
      source: "none",
      key: null,
      legacyFile: null,
      errors: [error instanceof Error ? error.message : String(error)],
    };
  }
}

/** The actionable refusal for a spec call that carries no project context. */
export function projectRequiredText(binding) {
  const prefix = "PROJECT_REQUIRED:";
  if (binding?.project) {
    return `${prefix} the spec call must include \"project\": \"${binding.project}\". `
      + `The host cannot add it to already-logged arguments. Workspace: ${binding.root}`
      + ` (binding source: ${binding.source}). Read specs through `
      + "mcp__omp-spec-kit__spec_catalog or mcp__omp-spec-kit__spec_documents; write only through mcp__omp-spec-kit__spec_patch.";
  }
  if (binding?.repository) {
    return `${prefix} the spec call must include \"gitRepository\": \"${binding.repository}\" `
      + `(or an explicit \"project\"). The host cannot add it to already-logged arguments. `
      + "Read specs through mcp__omp-spec-kit__spec_catalog or mcp__omp-spec-kit__spec_documents; write only through mcp__omp-spec-kit__spec_patch.";
  }
  return `${prefix} this workspace has no project binding and no usable Git origin. `
    + "Run /spec-kit-bind owner/project, or pass \"project\": \"owner/project\" explicitly. "
    + "Direct reads and writes of .specs are denied; use mcp__omp-spec-kit__spec_catalog, "
    + "mcp__omp-spec-kit__spec_documents, or mcp__omp-spec-kit__spec_patch.";
}