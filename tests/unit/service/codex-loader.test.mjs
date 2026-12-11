import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

test("the Codex installer keeps setup-warning beside project-binding and the SessionStart adapter loads", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "codex-loader-"));
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, XDG_CONFIG_HOME: home,
    TMP: home, TEMP: home, TMPDIR: home, GIT_CONFIG_GLOBAL: path.join(home, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
  try {
    const codexHome = path.join(home, "codex custom");
    mkdirSync(codexHome, { recursive: true });
    const project = path.join(home, "project");
    mkdirSync(path.join(project, ".specs", "demo"), { recursive: true });
    writeFileSync(path.join(project, ".specs", "demo", "README.md"), "# demo\n");
    for (const args of [["init", "-q"], ["remote", "add", "origin", "https://github.com/Stgmt/Alpha.git"]]) {
      const git = spawnSync("git", ["-C", project, ...args], { encoding: "utf8", env });
      assert.equal(git.status, 0, git.stderr);
    }

    const installer = spawnSync(
      process.execPath,
      [
        path.join(REPO_ROOT, "scripts", "install-codex-guard.mjs"),
        "--url", "http://127.0.0.1:8650/mcp",
        "--token", "test-token",
        // A unit test must not write a throwaway token into the account
        // environment; the installer would then leave a dead bearer token
        // behind for every later real install.
        "--no-persist-env",
        "--project", "stgmt/omp-spec-kit",
        "--workspace", project,
        "--codex-home", codexHome,
      ],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 120_000,
        env,
      },
    );
    assert.equal(installer.status, 0, installer.stderr || installer.stdout);
    assert.doesNotMatch(
      installer.stdout ?? "",
      /environment: /u,
      "the test install writes no environment value",
    );

    const installRoot = path.join(codexHome, "spec-kit-guard");
    const built = path.join(REPO_ROOT, "plugins", "omp-spec-kit", "dist", "enforcement", "setup-warning.js");
    const installed = path.join(installRoot, "enforcement", "setup-warning.js");
    assert.equal(
      readFileSync(installed, "utf8"),
      readFileSync(built, "utf8"),
      "the built setup-warning is installed beside its project-binding import",
    );
    assert.ok(
      existsSync(path.join(installRoot, "enforcement", "project-binding.js")),
      "project-binding.js sits beside the installed setup-warning",
    );

    const hostShim = path.join(installRoot, "hosts", "codex", "setup-warning.js");
    assert.match(
      readFileSync(hostShim, "utf8"),
      /export \* from "\.\.\/\.\.\/enforcement\/setup-warning\.js"/u,
      "the host copy re-exports the built setup-warning",
    );
    const shim = await import(`${pathToFileURL(hostShim).href}?shim=${Date.now()}`);
    assert.equal(typeof shim.setupWarning, "function", "the host re-export resolves");

    // The SessionStart adapter is the live consumer; before this fix it died
    // with ERR_MODULE_NOT_FOUND on `./project-binding.js`.
    const sessionStart = await import(
      `${pathToFileURL(path.join(installRoot, "hosts", "codex", "sessionstart.mjs")).href}?ss=${Date.now()}`
    );
    assert.equal(typeof sessionStart.warningForPayload, "function", "the installed SessionStart adapter loads");

    writeFileSync(path.join(home, "omp-spec-kit-codex-caps.json"), JSON.stringify({ at: Date.now(), supported: true }));
    const hooks = JSON.parse(readFileSync(path.join(codexHome, "hooks.json"), "utf8"));
    const preToolCommand = hooks.hooks.PreToolUse.at(-1).hooks[0].command;
    const preTool = spawnSync(preToolCommand, [], {
      shell: true, cwd: project, env, encoding: "utf8",
      input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "mcp__spec_registry__spec_catalog", tool_input: { view: "specs" }, cwd: project }),
    });
    assert.equal(preTool.status, 0, preTool.stderr);
    assert.equal(JSON.parse(preTool.stdout).hookSpecificOutput.updatedInput.gitRepository, "github.com/stgmt/alpha");
    const sessionCommand = hooks.hooks.SessionStart.at(-1).hooks[0].command;
    const session = spawnSync(sessionCommand, [], { shell: true, cwd: project, env, encoding: "utf8", input: JSON.stringify({ cwd: project }) });
    assert.equal(session.status, 0, session.stderr);
    assert.equal(session.stdout, "", "the configured custom Codex home is recognized");
  } finally {
    cleanup(home);
  }
});
