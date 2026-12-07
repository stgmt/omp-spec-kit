import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
function dshOnPath() {
  const probe = process.platform === "win32" ? "where" : "which";
  return spawnSync(probe, ["dsh"], { stdio: "ignore" }).status === 0;
}

const enabled = process.env.DSH_E2E === "1"
  && (process.env.DSH_BIN !== undefined || process.env.DSH_EXE !== undefined || dshOnPath());

test("DSH e2e against a stub MCP registry", { skip: enabled ? false : "set DSH_E2E=1 with DSH_EXE/DSH_BIN or dsh on PATH" }, () => {
  execFileSync(process.execPath, [path.join(repositoryRoot, "scripts", "dsh-e2e.mjs")], {
    cwd: repositoryRoot,
    env: process.env,
    stdio: "inherit",
    timeout: 300_000,
  });
});