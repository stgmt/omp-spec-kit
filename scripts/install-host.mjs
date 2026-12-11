#!/usr/bin/env node
/**
 * One installer entry point for the agent hosts.
 *
 * The registry endpoint comes from --url, the user config, or the environment.
 * Authentication remains in OMP_SPEC_REGISTRY_TOKEN, not the user config.
 */
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync, constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isProjectIdentity } from "../src/enforcement/project-binding.js";
import { readUserConfig, userConfigPath, writeUserConfig } from "../src/enforcement/user-config.js";
import { validateHostTarget } from "./lib/host-install-backup.mjs";

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOSTS = new Set(["claude", "codex", "opencode", "omp"]);

export function resolveRegistryUrl(explicit, env = process.env) {
  const config = readUserConfig({ env });
  const raw = explicit ?? config.registryUrl ?? env.OMP_SPEC_REGISTRY_URL ?? null;
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error("--url must be an http(s) endpoint ending in /mcp"); }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password ||
      parsed.pathname !== "/mcp" || parsed.search || parsed.hash) {
    throw new Error("--url must be an http(s) endpoint ending in /mcp");
  }
  return parsed.href;
}

export function preflightUserConfig(env = process.env) {
  const target = userConfigPath({ env });
  assertOutsideGitRepository(target);
  validateHostTarget(path.dirname(target), target);
  const info = lstatSync(target, { throwIfNoEntry: false });
  if (info && !info.isFile()) throw new Error(`refusing to replace non-regular user config: ${target}`);
  return readUserConfig({ env });
}

export function saveRegistryUrl(url, env = process.env) {
  try {
    const config = preflightUserConfig(env);
    writeUserConfig({ ...config, registryUrl: url }, { env });
  } catch (error) {
    throw new Error(`host installation completed, but user configuration was not saved: ${error.message}`, { cause: error });
  }
}

// Check the target itself, not just cwd: independent temporary user roots are valid.
export function assertOutsideGitRepository(target) {
  const absolute = path.resolve(target);
  validateHostTarget(path.dirname(absolute), absolute);
  let ancestor = absolute;
  while (!lstatSync(ancestor, { throwIfNoEntry: false })) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  if (!lstatSync(ancestor).isDirectory()) ancestor = path.dirname(ancestor);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")));
  const result = spawnSync("git", ["-C", ancestor, "rev-parse", "--show-toplevel"], { encoding: "utf8", windowsHide: true, env });
  if (result.error) throw new Error(`cannot inspect installation target for a Git repository: ${result.error.message}`);
  if (result.status === 0) throw new Error(`refusing to install user configuration inside a Git repository: ${absolute}`);
}

function fail(message) {
  console.error(`install-host: ${message}`);
  process.exit(1);
}

function valueAfter(argv, name) {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && index + 1 < argv.length ? argv[index + 1] : null;
}

// Keep the familiar first backup while never replacing an earlier backup.
// EXCL also prevents a concurrent installer from silently clobbering one.
function backupExisting(target) {
  let info;
  try { info = lstatSync(target); } catch (error) { if (error?.code === "ENOENT") return null; throw error; }
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`refusing to replace a non-regular config or binding: ${target}`);
  const before = readFileSync(target);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const backup = attempt === 0 ? `${target}.bak` : `${target}.bak-${randomUUID()}`;
    try {
      copyFileSync(target, backup, constants.COPYFILE_EXCL);
      if (!readFileSync(backup).equals(before) || !readFileSync(target).equals(before)) {
        throw new Error(`configuration changed while its backup was created: ${target}; backup ${backup}`);
      }
      try { chmodSync(backup, 0o600); } catch { /* Windows has no POSIX mode bits. */ }
      return backup;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
  }
  throw new Error(`could not reserve a distinct backup for ${target}`);
}


export function preflightMcpConfig(configPath) {
  const target = path.resolve(configPath);
  validateHostTarget(path.dirname(target), target);
  const info = lstatSync(target, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.isSymbolicLink())) throw new Error(`refusing to replace a non-regular config: ${target}`);
  const existing = info ? JSON.parse(readFileSync(target, "utf8")) : {};
  if (!existing || typeof existing !== "object" || Array.isArray(existing) ||
      (existing.mcpServers !== undefined && (!existing.mcpServers || typeof existing.mcpServers !== "object" || Array.isArray(existing.mcpServers)))) {
    throw new Error(`unsupported MCP config structure: ${target}`);
  }
  return existing;
}

function mergeHttpEntry(existing, url) {
  if (existing !== undefined && (!existing || typeof existing !== "object" || Array.isArray(existing) ||
      (existing.type !== undefined && existing.type !== "http") || existing.command !== undefined)) {
    throw new Error("existing omp-spec-kit server is not an HTTP entry; preserve and resolve it before installing");
  }
  if (existing !== undefined && existing.url !== url) {
    throw new Error("existing omp-spec-kit server points at a different or unspecified URL; preserve and resolve it before installing");
  }
  if (existing?.enabled === false || (typeof existing?.enabled === "string" && ["false", "0"].includes(existing.enabled.toLowerCase()))) {
    throw new Error("existing omp-spec-kit server is disabled; resolve it before installing");
  }
  const previousHeaders = existing?.headers ?? {};
  if (typeof previousHeaders !== "object" || Array.isArray(previousHeaders)) throw new Error("existing MCP headers are not an object");
  const headers = Object.fromEntries(Object.entries(previousHeaders)
    .filter(([name]) => !["authorization", "x-spec-project"].includes(name.toLowerCase())));
  headers.Authorization = "Bearer ${OMP_SPEC_REGISTRY_TOKEN}";
  return { ...existing, type: "http", url, headers };
}

export function preflightClaudeMcpConfig(configPath, url) {
  const config = preflightMcpConfig(configPath);
  mergeHttpEntry(config.mcpServers?.["omp-spec-kit"], url);
  return config;
}

export function parseHostArgs(argv, env = process.env) {
  const host = valueAfter(argv, "host");
  if (!HOSTS.has(host)) throw new Error("--host must be claude, codex, opencode, or omp");
  const url = resolveRegistryUrl(valueAfter(argv, "url"), env);
  const token = valueAfter(argv, "token") ?? env.OMP_SPEC_REGISTRY_TOKEN ?? null;
  const project = valueAfter(argv, "project");
  if (project !== null && !isProjectIdentity(project)) {
    throw new Error(`--project must be an owner/project registry identity, received ${JSON.stringify(project)}`);
  }
  const config = valueAfter(argv, "config");
  const workspace = path.resolve(valueAfter(argv, "workspace") ?? process.cwd());
  preflightUserConfig(env);
  if (host === "claude" && valueAfter(argv, "token") !== null) {
    throw new Error("--token is not written to Claude config; set OMP_SPEC_REGISTRY_TOKEN in the environment instead");
  }
  return { host, url, token: typeof token === "string" ? token.trim() : token, project: project?.trim() ?? null, config, workspace };
}

export function mergeClaudeMcpConfig({ configPath, url }) {
  const target = path.resolve(configPath);
  const config = preflightMcpConfig(target);
  config.mcpServers = config.mcpServers ?? {};
  config.mcpServers["omp-spec-kit"] = mergeHttpEntry(config.mcpServers["omp-spec-kit"], url);
  mkdirSync(path.dirname(target), { recursive: true });
  backupExisting(target);
  writeFileSync(target, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(target, 0o600);
  } catch {
    // Windows has no POSIX mode bits; the file is still user-scoped.
  }
  return config.mcpServers["omp-spec-kit"];
}

export function mergeOmpMcpConfig({ configPath, url }) {
  const target = path.resolve(configPath);
  const config = preflightMcpConfig(target);
  if (config.disabledServers !== undefined && (!Array.isArray(config.disabledServers) || config.disabledServers.some((item) => typeof item !== "string"))) {
    throw new Error("OMP disabledServers must be an array of names before installing");
  }
  if (config.disabledServers?.includes("omp-spec-kit")) {
    throw new Error("omp-spec-kit is disabled by the OMP disabledServers list; resolve it before installing");
  }
  if (config.$schema === undefined) {
    config.$schema = "https://raw.githubusercontent.com/can1357/oh-my-pi/main/packages/coding-agent/src/config/mcp-schema.json";
  }
  config.mcpServers = config.mcpServers ?? {};
  // OMP-native config is the only place OMP expands `${VAR}`: a portable
  // plugin's `.mcp.json` keeps header values literal (OMP docs, "Portable
  // Agent Plugins"), so the plugin's own entry can never authenticate.
  config.mcpServers["omp-spec-kit"] = mergeHttpEntry(config.mcpServers["omp-spec-kit"], url);
  mkdirSync(path.dirname(target), { recursive: true });
  backupExisting(target);
  writeFileSync(target, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(target, 0o600);
  } catch {
    // Windows has no POSIX mode bits; the file is still user-scoped.
  }
  return config.mcpServers["omp-spec-kit"];
}

export function resolveOmpUserPaths({ env = process.env, userHome = homedir(), cwd = process.cwd() } = {}) {
  const configRoot = path.join(userHome, env.PI_CONFIG_DIR || ".omp");
  const normalizeProfile = (value) => {
    const name = typeof value === "string" ? value.trim() : "";
    if (name === "" || name === "default") return null;
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/u.test(name) || name.endsWith(".") ||
        /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\..*)?$/iu.test(name)) throw new Error("invalid OMP profile; cannot determine the active user config");
    return name;
  };
  const profile = normalizeProfile(env.OMP_PROFILE !== undefined ? env.OMP_PROFILE : env.PI_PROFILE);
  let previousProfile = null;
  try { previousProfile = normalizeProfile(env.PI_PROFILE); } catch { /* OMP ignores an invalid legacy profile while resolving the default. */ }
  const derivedPrevious = previousProfile ? path.join(configRoot, "profiles", previousProfile, "agent") : null;
  const agentOverride = typeof env.PI_CODING_AGENT_DIR === "string" && env.PI_CODING_AGENT_DIR !== "" && env.PI_CODING_AGENT_DIR !== derivedPrevious
    ? path.resolve(cwd, env.PI_CODING_AGENT_DIR) : null;
  const root = profile ? path.join(configRoot, "profiles", profile) : configRoot;
  const agent = profile ? path.join(root, "agent") : agentOverride ?? path.join(root, "agent");
  return { config: path.join(agent, "mcp.json"), alternate: path.join(agent, ".mcp.json"), plugins: path.join(root, "plugins", "node_modules", "omp-spec-kit") };
}

export function preflightOmpWorkspaceConfig(workspace, configPath, { userPaths = resolveOmpUserPaths() } = {}) {
  const target = path.resolve(configPath);
  const normalize = (file) => process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file);
  const files = [path.join(workspace, ".omp", "mcp.json"), path.join(workspace, ".omp", ".mcp.json"),
    userPaths.config, userPaths.alternate, path.join(workspace, "mcp.json"), path.join(workspace, ".mcp.json"),
    path.join(path.dirname(target), "mcp.json"), path.join(path.dirname(target), ".mcp.json")];
  for (const file of new Set(files.map((value) => path.resolve(value)))) {
    if (normalize(file) === normalize(target)) continue;
    const config = preflightMcpConfig(file);
    if (normalize(file) === normalize(userPaths.config)) {
      if (config.disabledServers !== undefined && (!Array.isArray(config.disabledServers) || config.disabledServers.some((item) => typeof item !== "string"))) {
        throw new Error("OMP user disabledServers must be an array of names before installing");
      }
      if (config.disabledServers?.includes("omp-spec-kit")) {
        throw new Error("omp-spec-kit is disabled by the OMP user disabledServers list; resolve it before installing");
      }
    }
    if (config.mcpServers && Object.hasOwn(config.mcpServers, "omp-spec-kit")) {
      throw new Error(`another OMP config defines omp-spec-kit; resolve the competing entry before installing: ${file}`);
    }
  }
}

function delegate(script, argv) {
  const passthrough = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--host") {
      index += 1;
      continue;
    }
    passthrough.push(argv[index]);
  }
  const result = spawnSync(process.execPath, [path.join(REPOSITORY_ROOT, "scripts", script), ...passthrough], {
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) fail(result.error.message);
  process.exitCode = result.status ?? 1;
}

async function main() {
  const argv = process.argv.slice(2);
  const parsed = parseHostArgs(argv);
  if (parsed.host === "claude") {
    const configRoot = typeof process.env.CLAUDE_CONFIG_DIR === "string" && process.env.CLAUDE_CONFIG_DIR.trim() !== ""
      ? path.resolve(process.env.CLAUDE_CONFIG_DIR.trim())
      : homedir();
    const target = parsed.config ?? path.join(configRoot, ".claude.json");
    assertOutsideGitRepository(target);
    mergeClaudeMcpConfig({ configPath: target, url: parsed.url });
    saveRegistryUrl(parsed.url);
    console.log(`Claude MCP config written: ${path.resolve(target)}`);
    console.log("Set OMP_SPEC_REGISTRY_TOKEN in the environment; the config references it and contains no secret.");
    return;
  }
  if (parsed.host === "codex") {
    delegate("install-codex-guard.mjs", argv);
    return;
  }
  if (parsed.host === "opencode") {
    delegate("install-opencode-guard.mjs", argv);
    return;
  }
  if (parsed.host === "omp") {
    const userPaths = resolveOmpUserPaths();
    const target = parsed.config ?? userPaths.config;
    assertOutsideGitRepository(target);
    preflightOmpWorkspaceConfig(parsed.workspace, target, { userPaths });
    mergeOmpMcpConfig({ configPath: target, url: parsed.url ?? process.env.OMP_SPEC_REGISTRY_URL });
    saveRegistryUrl(parsed.url);
    console.log(`OMP MCP config written: ${path.resolve(target)}`);
    console.log("Set OMP_SPEC_REGISTRY_TOKEN in the environment; the config references it and contains no secret.");
    console.log("The packaged plugin still needs linking through OMP's PluginManager for the spec access gate.");
    return;
  }
  console.log("unknown host");
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
}
