#!/usr/bin/env node
/**
 * One installer entry point for the agent hosts.
 *
 *   node scripts/install-host.mjs --host claude  --url <http://host/mcp> --project owner/project [--workspace <dir>]
 *   node scripts/install-host.mjs --host codex   --url ... --project owner/project (delegates)
 *   node scripts/install-host.mjs --host opencode --url ... --project owner/project (delegates)
 *   node scripts/install-host.mjs --host omp     --url ... --project owner/project [--config <mcp.json>]
 *
 * `--project` is required unless the workspace Git origin already has a user
 * binding. The installer writes the
 * canonical repository -> project mapping to the user-level
 * `omp-spec-kit/config.json`, keyed by the workspace's Git origin. It never
 * writes a repo-local record, and it removes a pre-4.0.2 legacy record after a
 * successful migration. Auth stays in the environment (`OMP_SPEC_REGISTRY_TOKEN`).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bindProjectToUserConfig, gitRepositoryForWorkspace, isProjectIdentity, migrateLegacyProjectBinding } from "../src/enforcement/project-binding.js";
import { readUserConfig } from "../src/enforcement/user-config.js";

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOSTS = new Set(["claude", "codex", "opencode", "omp"]);

function fail(message) {
  console.error(`install-host: ${message}`);
  process.exit(1);
}

function valueAfter(argv, name) {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && index + 1 < argv.length ? argv[index + 1] : null;
}

export function parseHostArgs(argv, env = process.env) {
  const host = valueAfter(argv, "host");
  if (!HOSTS.has(host)) throw new Error("--host must be claude, codex, opencode, or omp");
  const url = valueAfter(argv, "url") ?? env.OMP_SPEC_REGISTRY_URL ?? null;
  const token = valueAfter(argv, "token") ?? env.OMP_SPEC_REGISTRY_TOKEN ?? null;
  const project = valueAfter(argv, "project");
  if (project !== null && project.trim() === "") {
    throw new Error("--project must not be empty");
  }
  if (project !== null && !isProjectIdentity(project)) {
    throw new Error(`--project must be an owner/project registry identity, received ${JSON.stringify(project)}`);
  }
  const config = valueAfter(argv, "config");
  const workspace = path.resolve(valueAfter(argv, "workspace") ?? process.cwd());
  if (typeof url !== "string" || !/^https?:\/\/[^/]+\/mcp$/u.test(url)) {
    throw new Error("--url must be an http(s) endpoint ending in /mcp");
  }
  if (host === "claude" && valueAfter(argv, "token") !== null) {
    throw new Error("--token is not written to Claude config; set OMP_SPEC_REGISTRY_TOKEN in the environment instead");
  }
  return { host, url, token: typeof token === "string" ? token.trim() : token, project: typeof project === "string" ? project.trim() : null, config, workspace };
}

export function mergeClaudeMcpConfig({ configPath, url }) {
  const target = path.resolve(configPath);
  const existing = existsSync(target) ? JSON.parse(readFileSync(target, "utf8")) : {};
  const config = existing && typeof existing === "object" && !Array.isArray(existing) ? existing : {};
  config.mcpServers = config.mcpServers ?? {};
  config.mcpServers["omp-spec-kit"] = {
    type: "http",
    url,
    // Never persist the bearer token in a file that teams routinely commit.
    // The packaged plugin uses the same environment expansion. The project is
    // resolved per call from `.omp-spec-kit/project.json`, never from a header.
    headers: {
      Authorization: "Bearer ${OMP_SPEC_REGISTRY_TOKEN}",
    },
  };
  mkdirSync(path.dirname(target), { recursive: true });
  if (existsSync(target)) {
    const backup = `${target}.bak`;
    writeFileSync(backup, readFileSync(target), { mode: 0o600 });
    try {
      chmodSync(backup, 0o600);
    } catch {
      // Windows has no POSIX mode bits.
    }
  }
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
  const existing = existsSync(target) ? JSON.parse(readFileSync(target, "utf8")) : {};
  const config = existing && typeof existing === "object" && !Array.isArray(existing) ? existing : {};
  if (config.$schema === undefined) {
    config.$schema = "https://raw.githubusercontent.com/can1357/oh-my-pi/main/packages/coding-agent/src/config/mcp-schema.json";
  }
  config.mcpServers = config.mcpServers ?? {};
  // OMP-native config is the only place OMP expands `${VAR}`: a portable
  // plugin's `.mcp.json` keeps header values literal (OMP docs, "Portable
  // Agent Plugins"), so the plugin's own entry can never authenticate.
  config.mcpServers["omp-spec-kit"] = {
    type: "http",
    url,
    // No secret in the file: the token stays in the environment and the
    // removed project header is never written back.
    headers: { Authorization: "Bearer ${OMP_SPEC_REGISTRY_TOKEN}" },
  };
  mkdirSync(path.dirname(target), { recursive: true });
  if (existsSync(target)) {
    const backup = `${target}.bak`;
    writeFileSync(backup, readFileSync(target), { mode: 0o600 });
    try {
      chmodSync(backup, 0o600);
    } catch {
      // Windows has no POSIX mode bits.
    }
  }
  writeFileSync(target, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(target, 0o600);
  } catch {
    // Windows has no POSIX mode bits; the file is still user-scoped.
  }
  return config.mcpServers["omp-spec-kit"];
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
  const repository = gitRepositoryForWorkspace(parsed.workspace);
  if (repository !== null) migrateLegacyProjectBinding(parsed.workspace, { thorough: true });
  const configuredProject = repository === null ? null : readUserConfig().repositories?.[repository]?.project ?? null;
  const project = parsed.project ?? configuredProject;
  if (project === null) {
    fail("--project owner/project is required: no explicit value and no user-config binding for this workspace's Git origin");
  }
  const delegated = parsed.host === "codex" || parsed.host === "opencode";
  const delegatedArgs = delegated && parsed.project === null ? [...argv, "--project", project] : argv;
  const record = delegated ? null : bindProjectToUserConfig(parsed.workspace, project);
  if (parsed.host === "claude") {
    const target = parsed.config ?? path.join(parsed.workspace, ".mcp.json");
    mergeClaudeMcpConfig({ configPath: target, url: parsed.url });
    console.log(`Claude MCP config written: ${path.resolve(target)}`);
    console.log("Set OMP_SPEC_REGISTRY_TOKEN in the environment; the config references it and contains no secret. If you do not have a registry token, ask the registry owner to issue one for your principal (POST /access/principals, POST /access/tokens; docs/registry-access.md#owner-administration-api).");
    console.log(`Project config written: ${record.configPath} (${record.repository} -> ${record.project})`);
    return;
  }
  if (parsed.host === "codex") {
    delegate("install-codex-guard.mjs", delegatedArgs);
    return;
  }
  if (parsed.host === "opencode") {
    delegate("install-opencode-guard.mjs", delegatedArgs);
    return;
  }
  if (parsed.host === "omp") {
    const target = parsed.config ?? path.join(
      process.env.PI_CONFIG_DIR ? path.resolve(process.env.PI_CONFIG_DIR) : path.join(homedir(), ".omp"),
      "agent",
      "mcp.json",
    );
    mergeOmpMcpConfig({ configPath: target, url: parsed.url ?? process.env.OMP_SPEC_REGISTRY_URL });
    console.log(`OMP MCP config written: ${path.resolve(target)}`);
    console.log("Set OMP_SPEC_REGISTRY_TOKEN in the environment; the config references it and contains no secret. If you do not have a registry token, ask the registry owner to issue one for your principal (POST /access/principals, POST /access/tokens; docs/registry-access.md#owner-administration-api).");
    console.log(`Project config written: ${record.configPath} (${record.repository} -> ${record.project})`);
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
