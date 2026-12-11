import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { contourEnvironment, safeDockerEnvironment, withOwnedDockerMutation } from "./owned-contour.mjs";

export const E2E_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = path.resolve(E2E_DIR, "..", "..");
export const PROJECT = process.env.SPEC_AUTH_E2E_PROJECT ?? "spec-auth-e2e";
export const COMPOSE_FILE = path.join(E2E_DIR, "compose.yml");

export const YT_URL = `http://127.0.0.1:${process.env.SPEC_AUTH_E2E_YT_PORT ?? "8081"}`;
export const SERVICE_URL = `http://127.0.0.1:${process.env.SPEC_AUTH_E2E_SERVICE_PORT ?? "8643"}`;
export const GIT_URL = `git://127.0.0.1:${process.env.SPEC_AUTH_E2E_GIT_PORT ?? "9418"}/specs.git`;
export const ARTIFACTS_DIR = process.env.SPEC_AUTH_E2E_ARTIFACTS ?? path.join(E2E_DIR, "artifacts");
const DEFAULT_CONFIG = path.join(ARTIFACTS_DIR, "projects.json");

export function compose(args, { env = {}, allowFailure = false } = {}) {
  const readOnly = ["ps", "logs", "config", "images"].includes(args[0]);
  if (["down", "rm"].includes(args[0])) throw new Error("owned delivery never removes compose resources by project name");
  if (!readOnly && !["up", "restart", "start", "stop", "build"].includes(args[0])) throw new Error("unsupported owned delivery compose mutation");
  if (args.some((arg) => /^(?:-p.*|-f.*|--project-name(?:=.*)?|--file(?:=.*)?|--project-directory(?:=.*)?)$/u.test(arg))) {
    throw new Error("compose project or file overrides are forbidden");
  }
  const invoke = (owner = null) => {
    if (owner && (owner.project !== PROJECT || owner.config !== (env.SPEC_AUTH_E2E_CONFIG ?? DEFAULT_CONFIG))) {
      throw new Error("owned delivery compose target mismatch");
    }
    const childEnv = { ...safeDockerEnvironment(), ...env,
      SPEC_AUTH_E2E_CONFIG: owner?.config ?? env.SPEC_AUTH_E2E_CONFIG ?? DEFAULT_CONFIG };
    if (owner) Object.assign(childEnv, contourEnvironment(owner, process.env.SPEC_AUTH_E2E_OWNER_FILE), { SPEC_REGISTRY_GIT_TOKEN: "", SPEC_REGISTRY_GIT_AUTH_URL: "",
      SPEC_REGISTRY_GIT_USER: "x-access-token", SPEC_REGISTRY_SECRETS_KEY: "e2e-local-secrets-key-not-for-production",
      SPEC_REGISTRY_LOCAL_BOOTSTRAP_LOGIN: "" });
    const result = spawnSync("docker", ["compose", "-p", PROJECT, "-f", COMPOSE_FILE, ...args], {
      cwd: REPO_ROOT, env: childEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
    if (result.error || (result.status !== 0 && (!allowFailure || !readOnly))) {
      throw new Error(`docker compose ${args.join(" ")} failed (${result.status ?? result.error?.code}):\n${result.stdout ?? ""}\n${result.stderr ?? ""}`);
    }
    return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  };
  return readOnly ? invoke() : withOwnedDockerMutation(invoke);
}

export function composeEnv({ configPath }) {
  return { SPEC_AUTH_E2E_CONFIG: configPath };
}

export async function waitFor(url, { timeoutMs = 180_000, intervalMs = 2_000, accept = (response) => response.ok, label = url } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (accept(response)) return response;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error?.message ?? String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`timed out waiting for ${label}: ${lastError}`);
}

export function containerLogs(service, { tail = 200 } = {}) {
  const { stdout } = compose(["logs", "--no-color", "--tail", String(tail), service], { allowFailure: true });
  return stdout;
}
