import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { canonicalGitRepository } from "../kernel/repository-identity.js";
import { isValidProjectId } from "../kernel/project-id.js";

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function userConfigPath({ env = process.env, platform = process.platform, home = homedir() } = {}) {
  const base = platform === "win32"
    ? (env.APPDATA || path.join(home, "AppData", "Roaming"))
    : platform === "darwin"
      ? path.join(home, "Library", "Application Support")
      : (env.XDG_CONFIG_HOME || path.join(home, ".config"));
  return path.resolve(base, "omp-spec-kit", "config.json");
}

function assertSafeConfigPath(destination) {
  let current = path.parse(destination).root;
  for (const part of destination.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const info = lstatSync(current, { throwIfNoEntry: false });
    if (info === undefined) break;
    if (info.isSymbolicLink()) throw new Error("User configuration path contains a symbolic link");
  }
}

function validateUserConfig(config) {
  const invalid = () => { throw new Error("Invalid omp-spec-kit user configuration"); };
  if (!isRecord(config) || Object.keys(config).some((key) => key !== "registryUrl" && key !== "repositories")) invalid();
  if (config.registryUrl !== undefined) {
    if (typeof config.registryUrl !== "string") invalid();
    let url;
    try { url = new URL(config.registryUrl); } catch { invalid(); }
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) invalid();
  }
  if (config.repositories !== undefined) {
    if (!isRecord(config.repositories)) invalid();
    for (const [identity, binding] of Object.entries(config.repositories)) {
      if ((canonicalGitRepository(`https://${identity}`) !== identity && canonicalGitRepository(`ssh://${identity}`) !== identity) ||
          !isRecord(binding) || Object.keys(binding).some((key) => key !== "project") ||
          !isValidProjectId(binding.project)) invalid();
    }
  }
  return config;
}

export function readUserConfig(options = {}) {
  let content;
  const destination = userConfigPath(options);
  assertSafeConfigPath(destination);
  try { content = readFileSync(destination, "utf8"); } catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Error("Unable to read omp-spec-kit user configuration", { cause: error });
  }
  let config;
  try { config = JSON.parse(content); } catch { throw new Error("Invalid JSON in omp-spec-kit user configuration"); }
  return validateUserConfig(config);
}

export function writeUserConfig(config, options = {}) {
  validateUserConfig(config);
  const destination = userConfigPath(options);
  const directory = path.dirname(destination);
  assertSafeConfigPath(destination);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  assertSafeConfigPath(destination);
  const temporary = path.join(directory, `.config-${randomUUID()}.tmp`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try { writeFileSync(fd, `${JSON.stringify(config, null, 2)}\n`); } finally { closeSync(fd); }
    renameSync(temporary, destination);
  } finally {
    try { unlinkSync(temporary); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}
