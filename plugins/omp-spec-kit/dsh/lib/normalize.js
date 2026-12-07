/**
 * Translate one DSH tool call into the shape the upstream classifier reads.
 *
 * DSH names its filesystem and shell tools differently from Claude Code
 * (`pwsh`, `read_image`, `str_replace_editor`) and resolves relative paths
 * against the session workspace. The classifier is reused unchanged; this
 * module owns only the DSH-side vocabulary and path anchoring.
 */
import { existsSync } from "node:fs";
import path from "node:path";

const MSYS_DRIVE_PATH = /^\/(?:cygdrive\/)?([a-zA-Z])(?:\/([\s\S]*))?$/u;
const DRIVE_PREFIX = /^[a-zA-Z]:/u;
const URI_PREFIX = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u;
const GLOB_WILDCARD = /[*?[{]|[@!+]\(/u;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

function fromMsysPath(value, platform) {
  if (platform !== "win32" || typeof value !== "string") return value;
  const match = MSYS_DRIVE_PATH.exec(value);
  return match === null ? value : `${match[1].toUpperCase()}:/${match[2] ?? ""}`;
}

function absolutize(value, root, platform) {
  if (!nonEmptyString(value) || value.includes("\u0000")) return value;
  if (path.isAbsolute(value) || DRIVE_PREFIX.test(value) || URI_PREFIX.test(value)) return value;
  if (platform === "win32" && value.includes(":")) return value;
  return path.resolve(root, value);
}

export function isWithin(child, parent) {
  const relative = path.relative(parent, child);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export function searchRoot(searchDir, root) {
  const specs = path.join(root, ".specs");
  return isWithin(specs, searchDir) && existsSync(specs) ? specs : searchDir;
}

export function globStart(searchDir, pattern, platform) {
  const normalized = fromMsysPath(pattern, platform);
  const root = path.isAbsolute(normalized) ? path.parse(normalized).root : "";
  const segments = normalized.slice(root.length).split(/[\\/]/u);
  let directory = root === "" ? searchDir : root;
  for (let index = 0; index < segments.length; index += 1) {
    if (GLOB_WILDCARD.test(segments[index])) return { directory, rest: segments.slice(index) };
    directory = path.resolve(directory, segments[index]);
  }
  return { directory, rest: undefined };
}

export function globTargets({ directory, rest }, root) {
  const specs = path.join(root, ".specs");
  if (rest === undefined) return isWithin(directory, specs) ? { paths: [directory] } : {};
  if (isWithin(directory, specs)) return { paths: [path.join(directory, ...rest)] };
  const descends = rest.length > 1 || rest[0].includes("**");
  return descends && isWithin(specs, directory) && existsSync(specs) ? { path: specs } : {};
}

function requiredString(input, key, toolName) {
  const value = input[key];
  if (typeof value !== "string") throw new TypeError(`${toolName} argument ${key} must be a string`);
  return value;
}

function optionalString(input, key, toolName) {
  const value = input[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new TypeError(`${toolName} argument ${key} must be a string`);
  return value;
}

/**
 * Map one DSH call to a classifier event.
 * @returns {{ event: { toolName: string, input: unknown, cwd: string }, root: string } | null}
 *   null when the tool can never touch the filesystem or specifications.
 */
export function toClassifierEvent(toolName, toolInput, { root, platform = process.platform } = {}) {
  if (!nonEmptyString(toolName)) throw new TypeError("tool name must be a non-empty string");
  const input = toolInput === undefined ? {} : toolInput;
  if (!isPlainObject(input)) throw new TypeError(`${toolName} arguments must be an object`);
  const projectRoot = path.resolve(root);
  const target = (value) => absolutize(fromMsysPath(value, platform), projectRoot, platform);

  let classifierName;
  let classifierInput;
  switch (toolName) {
    case "read":
    case "read_image":
      classifierName = "read";
      classifierInput = { path: target(requiredString(input, "file_path", toolName)) };
      break;
    case "write":
      classifierName = "write";
      classifierInput = { path: target(requiredString(input, "file_path", toolName)) };
      break;
    case "edit":
      classifierName = "edit";
      classifierInput = { path: target(requiredString(input, "file_path", toolName)) };
      break;
    case "str_replace_editor": {
      const command = requiredString(input, "command", toolName);
      classifierName = command === "view" ? "read" : "edit";
      classifierInput = { path: target(requiredString(input, "path", toolName)) };
      break;
    }
    case "grep": {
      classifierName = "grep";
      classifierInput = { path: searchRoot(target(optionalString(input, "path", toolName) ?? projectRoot), projectRoot) };
      break;
    }
    case "glob": {
      classifierName = "glob";
      const pattern = optionalString(input, "pattern", toolName);
      const searchDir = target(optionalString(input, "path", toolName) ?? projectRoot);
      classifierInput = {
        path: searchDir,
        ...(pattern === undefined ? {} : globTargets(globStart(searchDir, pattern, platform), projectRoot)),
      };
      break;
    }
    case "bash":
      classifierName = "bash";
      classifierInput = { command: requiredString(input, "command", toolName) };
      break;
    case "pwsh":
      classifierName = "powershell";
      classifierInput = { command: requiredString(input, "command", toolName) };
      break;
    default:
      return null;
  }
  return { event: { toolName: classifierName, input: classifierInput, cwd: projectRoot }, root: projectRoot };
}