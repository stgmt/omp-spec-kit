#!/usr/bin/env node
/**
 * Install the Codex PreToolUse guard and the HTTP registry entry.
 *
 *   node scripts/install-codex-guard.mjs [--url <http://host/mcp>]
 *     [--token <token>] [--server <name>] [--codex-home <dir>]
 */
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { installSkills } from "../src/hosts/skills.mjs";
import { isProjectIdentity } from "../src/enforcement/project-binding.js";
import { readCodexServer } from "../src/hosts/codex/hook.mjs";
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
  console.error(`install-codex-guard: ${message}`);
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

const token = readToken();
const serverName = flag("server", "spec_registry");
if (!/^[A-Za-z0-9_-]+$/u.test(serverName)) fail("--server must contain only letters, digits, underscore or hyphen");
const codexHome = path.resolve(flag("codex-home", path.join(homedir(), ".codex")));
const installRoot = path.join(codexHome, "spec-kit-guard");
const distSource = path.join(repositoryRoot, "plugins", "omp-spec-kit", "dist");
assertOutsideGitRepository(codexHome);
const hostsSource = path.join(repositoryRoot, "src", "hosts", "codex");
if (!existsSync(path.join(distSource, "enforcement", "classifier.js"))) fail("build the plugin first: npm run build");
if (!existsSync(path.join(hostsSource, "hook.mjs"))) fail(`missing Codex adapter: ${hostsSource}`);

const hooksPath = path.join(codexHome, "hooks.json");
const hooks = existsSync(hooksPath) ? JSON.parse(readFileSync(hooksPath, "utf8")) : { hooks: {} };
if (!hooks || typeof hooks !== "object" || Array.isArray(hooks) ||
    (hooks.hooks !== undefined && (!hooks.hooks || typeof hooks.hooks !== "object" || Array.isArray(hooks.hooks))) ||
    ["PreToolUse", "SessionStart"].some((key) => hooks.hooks?.[key] !== undefined && !Array.isArray(hooks.hooks[key]))) {
  fail(`hooks.json has an unsupported structure: ${hooksPath}`);
}
const configPath = path.join(codexHome, "config.toml");
const configText = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
const existing = readCodexServer(configText, serverName);
const alternateHeader = new RegExp(`^\\s*\\[\\s*(?:mcp_servers|["']mcp_servers["'])\\s*\\.\\s*(?:${serverName}|["']${serverName}["'])\\s*\\]`, "mu");
if (existing === null && (alternateHeader.test(configText) || /^\s*(?:mcp_servers|["']mcp_servers["'])\s*=\s*\{/mu.test(configText))) {
  fail(`mcp_servers.${serverName} may already exist in a TOML form this installer cannot safely edit`);
}
if (existing !== null) {
  if (existing.command !== undefined) fail(`mcp_servers.${serverName} is a stdio server; remove it first`);
  if (existing.url !== `"${url}"`) fail(`mcp_servers.${serverName} points at a different URL; preserve and resolve it before installing`);
  if (existing.bearer_token_env_var !== '"OMP_SPEC_REGISTRY_TOKEN"') {
    fail(`mcp_servers.${serverName} must reference OMP_SPEC_REGISTRY_TOKEN before installing the guard`);
  }
  if (/x-spec-project/iu.test(existing.http_headers ?? "")) {
    fail(`mcp_servers.${serverName} contains the removed X-Spec-Project header`);
  }
}
const guardPath = path.join(codexHome, "spec-kit-guard.json");
const skillsSource = path.join(repositoryRoot, "plugins", "omp-spec-kit", "skills");
const skillsTarget = path.join(codexHome, "skills");
if (!existsSync(skillsSource)) fail(`skills source is missing: ${skillsSource}`);
const skillNames = readdirSync(skillsSource).filter((name) => statSync(path.join(skillsSource, name)).isDirectory());
if (skillNames.length === 0) fail(`skills source is empty: ${skillsSource}`);
for (const name of ["hook.mjs", "normalize.mjs", "sessionstart.mjs", "caps.mjs"]) {
  if (!existsSync(path.join(hostsSource, name))) fail(`missing Codex adapter file: ${name}`);
}
if (!existsSync(path.join(distSource, "enforcement", "setup-warning.js"))) fail("build the plugin first: npm run build");
if (!existsSync(path.join(repositoryRoot, "src", "enforcement", "project-binding.js"))) fail("missing project binding source");
if (!existsSync(path.join(repositoryRoot, "src", "enforcement", "user-config.js"))) fail("missing user configuration source");
if (!existsSync(path.join(repositoryRoot, "src", "kernel", "repository-identity.js"))) fail("missing repository identity source");
if (!existsSync(path.join(repositoryRoot, "src", "kernel", "project-id.js"))) fail("missing project identity source");
const backup = backupHostTargets({ hostRoot: codexHome, targets: [
  ...[installRoot, guardPath, hooksPath, configPath, ...skillNames.map((name) => path.join(skillsTarget, name))]
    .map((target) => ({ root: codexHome, target })),
] });
if (backup.backupDir) console.log(`previous host files saved: ${backup.backupDir}`);
backup.assertUnchanged(installRoot);
rmSync(installRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
mkdirSync(path.join(installRoot, "hosts", "codex"), { recursive: true });
mkdirSync(path.join(installRoot, "enforcement"), { recursive: true });
mkdirSync(path.join(installRoot, "kernel"), { recursive: true });
cpSync(distSource, path.join(installRoot, "dist"), { recursive: true });
for (const name of ["hook.mjs", "normalize.mjs", "sessionstart.mjs", "caps.mjs"]) {
  copyFileSync(path.join(hostsSource, name), path.join(installRoot, "hosts", "codex", name));
}
copyFileSync(path.join(distSource, "enforcement", "setup-warning.js"), path.join(installRoot, "enforcement", "setup-warning.js"));
// The built file imports `./project-binding.js`, which resolves only beside
// `enforcement/`. The host copy is a re-export so the import stays correct
// instead of pointing at a file that does not exist in `hosts/codex`.
writeFileSync(
  path.join(installRoot, "hosts", "codex", "setup-warning.js"),
  'export * from "../../enforcement/setup-warning.js";\n',
);
copyFileSync(path.join(repositoryRoot, "src", "enforcement", "project-binding.js"), path.join(installRoot, "enforcement", "project-binding.js"));
copyFileSync(path.join(repositoryRoot, "src", "enforcement", "user-config.js"), path.join(installRoot, "enforcement", "user-config.js"));
copyFileSync(path.join(repositoryRoot, "src", "kernel", "repository-identity.js"), path.join(installRoot, "kernel", "repository-identity.js"));
copyFileSync(path.join(repositoryRoot, "src", "kernel", "project-id.js"), path.join(installRoot, "kernel", "project-id.js"));
writeFileSync(path.join(installRoot, "package.json"), JSON.stringify({ type: "module" }, null, 2) + "\n");
const skills = installSkills({
  sourceRoot: skillsSource,
  targetSkillsDir: skillsTarget,
  beforeReplace: (target) => backup.assertUnchanged(target),
});

const hookPath = path.join(installRoot, "hosts", "codex", "hook.mjs");
backup.assertUnchanged(guardPath);
writeFileSync(
  guardPath,
  JSON.stringify({ schema: "omp-spec-kit/codex-guard@1", registryServer: serverName, registryUrl: url }, null, 2) + "\n",
);

hooks.hooks = hooks.hooks ?? {};
const groups = Array.isArray(hooks.hooks.PreToolUse) ? hooks.hooks.PreToolUse : [];
const kept = groups.filter(
  (group) => !(group?.hooks ?? []).some((hook) => typeof hook?.command === "string" && hook.command.includes("spec-kit-guard")),
);
kept.push({
  matcher: "Bash|apply_patch|Edit|Write|MultiEdit|mcp__.*",
  hooks: [{ type: "command", command: `node "${hookPath}" --codex-home "${codexHome}"`, timeout: 10 }],
});
hooks.hooks.PreToolUse = kept;
const sessionGroups = Array.isArray(hooks.hooks.SessionStart) ? hooks.hooks.SessionStart : [];
hooks.hooks.SessionStart = sessionGroups.filter(
  (group) => !(group?.hooks ?? []).some((hook) => typeof hook?.command === "string" && hook.command.includes("spec-kit-guard")),
);
hooks.hooks.SessionStart.push({
  hooks: [{ type: "command", command: `node "${path.join(installRoot, "hosts", "codex", "sessionstart.mjs")}" --codex-home "${codexHome}"`, timeout: 10 }],
});
mkdirSync(codexHome, { recursive: true });
backup.assertUnchanged(hooksPath);
writeFileSync(hooksPath, JSON.stringify(hooks, null, 2) + "\n");

if (existing === null) {
  const block = [
    "",
    `[mcp_servers.${serverName}]`,
    `url = "${url}"`,
    'bearer_token_env_var = "OMP_SPEC_REGISTRY_TOKEN"',
    "startup_timeout_sec = 10",
    "tool_timeout_sec = 120",
    "",
  ].join("\n");
  if (configText !== "" && !configText.endsWith("\n")) configText + "\n";
  mkdirSync(codexHome, { recursive: true });
  backup.assertUnchanged(configPath);
  writeFileSync(configPath, configText + block);
}

const envName = "OMP_SPEC_REGISTRY_TOKEN";
// The installer is not a token manager. A caller that starts before a
// rotation carries an older value, and writing it back here would replace a
// working environment with a dead one — which is exactly how a repair pass
// once broke every host at once. Persist only a missing variable; a
// deliberate rotation passes --overwrite-env.
const overwriteEnv = args.includes("--overwrite-env");
// A caller that must not touch the account environment (tests, CI, ephemeral
// sandboxes) passes --no-persist-env; the install then only references the
// variable and writes it nowhere.
const persistEnv = !args.includes("--no-persist-env");
if (persistEnv && process.platform === "win32") {
  const read = spawnSync(
    "powershell",
    ["-NoProfile", "-Command", `[Environment]::GetEnvironmentVariable('${envName}','User')`],
    { encoding: "utf8", windowsHide: true, timeout: 30_000 },
  );
  const persisted = (read.stdout ?? "").trim();
  if (persisted !== "" && persisted !== token && !overwriteEnv) {
    console.log(`environment: ${envName} already set; left unchanged (pass --overwrite-env to rotate it)`);
  } else if (persisted !== token) {
    const set = spawnSync("setx", [envName, token], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
    if (set.status !== 0) fail(`setx ${envName} failed: ${(set.stderr ?? "").trim().slice(0, 200)}`);
    console.log(`environment: ${envName} set for new processes`);
  }
} else if (persistEnv) {
  const profile = path.join(homedir(), ".profile");
  const current = existsSync(profile) ? readFileSync(profile, "utf8") : "";
  if (!current.includes(`export ${envName}=`)) {
    writeFileSync(profile, `${current}${current.endsWith("\n") || current === "" ? "" : "\n"}export ${envName}=${JSON.stringify(token)}\n`);
    try {
      chmodSync(profile, 0o600);
    } catch {
      // best effort on filesystems without POSIX modes
    }
  }
}

const stamp = writeStamp(installRoot, { version: PLUGIN_VERSION, source: repositoryRoot });
saveRegistryUrl(url);

console.log(`guard installed: ${installRoot}`);
console.log(`installed copy: omp-spec-kit@${stamp.version} (digest ${stamp.digest.slice(0, 12)})`);
console.log(`skills installed: ${skills.join(", ")}`);
console.log(`hooks.json: ${hooksPath}`);
console.log(`config.toml: [mcp_servers.${serverName}] -> ${url}`);
console.log("run /hooks in Codex once to review and trust the new hook");
