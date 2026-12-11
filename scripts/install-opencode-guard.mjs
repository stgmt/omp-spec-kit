#!/usr/bin/env node
/**
 * Install the OpenCode specification guard.
 *
 *   node scripts/install-opencode-guard.mjs [--url <http://host/mcp>]
 *     [--token <token>] [--server <name>] [--config <path>] [--plugins-dir <dir>]
 *     [--guard-config <path>] [--skills-dir <dir>]
 */
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installSkills } from "../src/hosts/skills.mjs";
import { isProjectIdentity } from "../src/enforcement/project-binding.js";
import { PLUGIN_VERSION } from "../src/adapters/plugin-version.js";
import { writeStamp } from "./install-stamp.mjs";
import { backupHostTargets } from "./lib/host-install-backup.mjs";
import { assertOutsideGitRepository, preflightUserConfig, resolveRegistryUrl, saveRegistryUrl } from "./install-host.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

function flag(name, fallback = null) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
}

function fail(message) {
  console.error(`install-opencode-guard: ${message}`);
  process.exit(1);
}

preflightUserConfig();
const url = resolveRegistryUrl(flag("url"));

const project = flag("project");
if (project !== null && !isProjectIdentity(project)) {
  fail(`--project must be an owner/project registry identity, received ${JSON.stringify(project)}`);
}

function readToken() {
  const direct = flag("token", process.env.OMP_SPEC_REGISTRY_TOKEN ?? null);
  if (typeof direct === "string" && direct.trim() !== "") return direct.trim();
  const file = process.env.OMP_SPEC_REGISTRY_TOKEN_FILE ?? null;
  if (typeof file === "string" && file !== "") {
    const value = readFileSync(file, "utf8").trim();
    if (value !== "") return value;
  }
  fail("provide --token, OMP_SPEC_REGISTRY_TOKEN, or OMP_SPEC_REGISTRY_TOKEN_FILE");
}
// The token is a precondition, never a payload: opencode.json is a file that
// gets copied, committed, and shared, so the header keeps the environment
// reference OpenCode substitutes at call time.
readToken();

const serverName = flag("server", "spec-registry");
const configPath = path.resolve(flag("config", path.join(homedir(), ".config", "opencode", "opencode.json")));
const pluginsDir = path.resolve(flag("plugins-dir", path.join(homedir(), ".config", "opencode", "plugins")));
const guardConfigPath = path.resolve(flag("guard-config", path.join(homedir(), ".config", "opencode", "spec-kit-guard.json")));
const skillsTarget = path.resolve(flag("skills-dir", path.join(homedir(), ".config", "opencode", "skills")));

const pluginRoot = path.join(pluginsDir, "omp-spec-kit");
for (const target of [configPath, pluginRoot, guardConfigPath, skillsTarget]) assertOutsideGitRepository(target);
const distSource = path.join(repositoryRoot, "plugins", "omp-spec-kit", "dist");
const hostSource = path.join(repositoryRoot, "src", "hosts", "opencode", "plugin.mjs");
if (!existsSync(path.join(distSource, "enforcement", "classifier.js"))) fail("build the plugin first: npm run build");
if (!existsSync(hostSource)) fail(`missing host adapter: ${hostSource}`);

const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : {};
if (!config || typeof config !== "object" || Array.isArray(config) ||
    (config.mcp !== undefined && (!config.mcp || typeof config.mcp !== "object" || Array.isArray(config.mcp)))) {
  fail(`OpenCode config has an unsupported structure: ${configPath}`);
}
config.mcp = config.mcp ?? {};
const existing = config.mcp[serverName];
if (existing !== undefined) {
  if (existing?.type !== "remote") fail(`mcp.${serverName} exists with type ${existing?.type ?? "unknown"}; remove it first`);
  if (existing?.url !== url) fail(`mcp.${serverName} points at a different URL; preserve and resolve it before installing`);
  if (existing.headers !== undefined && (!existing.headers || typeof existing.headers !== "object" || Array.isArray(existing.headers))) {
    fail(`mcp.${serverName} headers must be an object`);
  }
}
const loaderPath = path.join(pluginsDir, "omp-spec-kit-guard.js");
const legacyLoaderPath = path.join(pluginsDir, "omp-spec-kit-guard.mjs");
const setupLoaderPath = path.join(pluginsDir, "omp-spec-kit-setup.js");
const legacySetupLoaderPath = path.join(pluginsDir, "omp-spec-kit-setup.mjs");
const skillsSource = path.join(repositoryRoot, "plugins", "omp-spec-kit", "skills");
if (!existsSync(skillsSource)) fail(`skills source is missing: ${skillsSource}`);
const skillNames = readdirSync(skillsSource).filter((name) => statSync(path.join(skillsSource, name)).isDirectory());
if (skillNames.length === 0) fail(`skills source is empty: ${skillsSource}`);
for (const source of [path.join(repositoryRoot, "src", "hosts", "opencode", "setup.mjs"),
  path.join(distSource, "enforcement", "setup-warning.js"), path.join(repositoryRoot, "src", "enforcement", "project-binding.js"),
  path.join(repositoryRoot, "src", "enforcement", "user-config.js"),
  path.join(repositoryRoot, "src", "kernel", "repository-identity.js"), path.join(repositoryRoot, "src", "kernel", "project-id.js")]) {
  if (!existsSync(source)) fail(`missing OpenCode source: ${source}`);
}
const backup = backupHostTargets({ hostRoot: path.dirname(guardConfigPath), targets: [
  ...[pluginRoot, loaderPath, legacyLoaderPath, setupLoaderPath, legacySetupLoaderPath].map((target) => ({ root: pluginsDir, target })),
  { root: path.dirname(guardConfigPath), target: guardConfigPath },
  { root: path.dirname(configPath), target: configPath },
  ...skillNames.map((name) => ({ root: skillsTarget, target: path.join(skillsTarget, name) })),
] });
if (backup.backupDir) console.log(`previous host files saved: ${backup.backupDir}`);
backup.assertUnchanged(pluginRoot);
rmSync(pluginRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
mkdirSync(path.join(pluginRoot, "hosts", "opencode"), { recursive: true });
mkdirSync(path.join(pluginRoot, "enforcement"), { recursive: true });
mkdirSync(path.join(pluginRoot, "kernel"), { recursive: true });
cpSync(distSource, path.join(pluginRoot, "dist"), { recursive: true });
copyFileSync(hostSource, path.join(pluginRoot, "hosts", "opencode", "plugin.mjs"));
copyFileSync(path.join(repositoryRoot, "src", "hosts", "opencode", "setup.mjs"), path.join(pluginRoot, "hosts", "opencode", "setup.mjs"));
copyFileSync(path.join(distSource, "enforcement", "setup-warning.js"), path.join(pluginRoot, "enforcement", "setup-warning.js"));
// The built file imports `./project-binding.js`, which resolves only beside
// `enforcement/`. The host copy is a re-export so the import stays correct
// instead of pointing at a file that does not exist in `hosts/opencode`.
writeFileSync(
  path.join(pluginRoot, "hosts", "opencode", "setup-warning.js"),
  'export * from "../../enforcement/setup-warning.js";\n',
);
copyFileSync(path.join(repositoryRoot, "src", "enforcement", "project-binding.js"), path.join(pluginRoot, "enforcement", "project-binding.js"));
copyFileSync(path.join(repositoryRoot, "src", "enforcement", "user-config.js"), path.join(pluginRoot, "enforcement", "user-config.js"));
copyFileSync(path.join(repositoryRoot, "src", "kernel", "repository-identity.js"), path.join(pluginRoot, "kernel", "repository-identity.js"));
copyFileSync(path.join(repositoryRoot, "src", "kernel", "project-id.js"), path.join(pluginRoot, "kernel", "project-id.js"));

backup.assertUnchanged(loaderPath);
// OpenCode 1.19.3 scans `.js` plugin files but ignores `.mjs` in the plugin
// directory. Newer builds load a default plugin definition and call `server`
// with the plugin input; older builds load the named export. `effect` must not
// appear here: OpenCode treats that key as an Effect-based entry and awaits it,
// and a plain async function never settles that way, so every prompt stalls
// right after `config.updated`. `setup` is not needed either — `server` alone is
// the documented shape (`PluginModule` in @opencode-ai/plugin).
writeFileSync(
  loaderPath,
  'const guard = async (ctx) => {\n' +
    '  const mod = await import("./omp-spec-kit/hosts/opencode/plugin.mjs");\n' +
    `  return mod.OmpSpecKitGuard({ ...ctx, guardConfigPath: ${JSON.stringify(guardConfigPath)} });\n` +
    '};\n' +
    'export const OmpSpecKitGuard = guard;\n' +
    'export default { id: "omp-spec-kit-guard", server: guard };\n',
);
backup.assertUnchanged(legacyLoaderPath);
writeFileSync(legacyLoaderPath, 'export { OmpSpecKitGuard } from "./omp-spec-kit-guard.js";\n');
backup.assertUnchanged(setupLoaderPath);
writeFileSync(
  setupLoaderPath,
  'const setup = async (ctx) => {\n' +
    '  const mod = await import("./omp-spec-kit/hosts/opencode/setup.mjs");\n' +
    `  return mod.OmpSpecKitSetup({ ...ctx, guardConfigPath: ${JSON.stringify(guardConfigPath)} });\n` +
    '};\n' +
    'export const OmpSpecKitSetup = setup;\n' +
    'export default { id: "omp-spec-kit-setup", server: setup };\n',
);
backup.assertUnchanged(legacySetupLoaderPath);
writeFileSync(legacySetupLoaderPath, 'export { OmpSpecKitSetup } from "./omp-spec-kit-setup.js";\n');
writeFileSync(path.join(pluginRoot, "package.json"), JSON.stringify({ type: "module" }, null, 2) + "\n");
const skills = installSkills({
  sourceRoot: skillsSource,
  targetSkillsDir: skillsTarget,
  beforeReplace: (target) => backup.assertUnchanged(target),
});
backup.assertUnchanged(guardConfigPath);

writeFileSync(
  guardConfigPath,
  JSON.stringify({ schema: "omp-spec-kit/opencode-guard@1", registryServer: serverName, registryUrl: url, opencodeConfigPath: configPath }, null, 2) + "\n",
);
try {
  chmodSync(guardConfigPath, 0o600);
} catch {
  // Windows has no POSIX mode bits; the token file location is still user-scoped.
}

const retainedHeaders = Object.fromEntries(Object.entries(existing?.headers ?? {})
  .filter(([name]) => !["authorization", "x-spec-project"].includes(name.toLowerCase())));
config.mcp[serverName] = {
  ...existing,
  type: "remote",
  url,
  enabled: true,
  headers: { ...retainedHeaders, Authorization: "Bearer {env:OMP_SPEC_REGISTRY_TOKEN}" },
};
mkdirSync(path.dirname(configPath), { recursive: true });
backup.assertUnchanged(configPath);
writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");

const stamp = writeStamp(pluginRoot, { version: PLUGIN_VERSION, source: repositoryRoot });
saveRegistryUrl(url);

console.log(`guard installed: ${pluginsDir}`);
console.log(`installed copy: omp-spec-kit@${stamp.version} (digest ${stamp.digest.slice(0, 12)})`);
console.log(`skills installed: ${skills.join(", ")}`);
console.log(`registry: ${serverName} -> ${url}`);
console.log(`host config: ${configPath}`);
console.log("OpenCode picks the plugin and MCP server up at the next session start");
