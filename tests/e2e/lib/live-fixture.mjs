import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ARTIFACTS_DIR, SERVICE_URL, YT_URL } from "./compose.mjs";
import { verifyOwnedContour, verifyOwnedEndpoint } from "./owned-contour.mjs";
import { ADMIN_PASSWORD, USERS } from "./bootstrap.mjs";
import { isolateGitEnvironment } from "../../helpers/git-env.mjs";

const CONFIG_PATH = path.join(ARTIFACTS_DIR, "projects.json");

/**
 * One token per (process, login): every test in a file shares it, so a suite
 * run mints one credential per file instead of one per test. The bootstrap
 * keeps previous tokens untouched; owned-contour cleanup removes its fixture.
 */
const suiteTokens = new Map();

/** Config written by the last run-live bootstrap (auth block included). */
export async function readLiveConfig() {
  const config = JSON.parse(await readFile(CONFIG_PATH, "utf8").catch(() => "null"));
  if (!config?.auth?.youtrack?.serviceToken) {
    throw new Error(`live config is missing at ${CONFIG_PATH}: run \`node tests/e2e/run-live.mjs\` first`);
  }
  return config;
}

/**
 * Live fixture for the service test suite. The test compose must already be
 * up (run-live.mjs brings it up and bootstraps); there is no offline mode —
 * authentication is YouTrack-backed by design.
 */
export async function loadLiveFixture() {
  // A hook-started run inherits GIT_DIR/GIT_INDEX_FILE, which would make the
  // suite commit into the product worktree instead of its temp repositories.
  isolateGitEnvironment();
  const health = await fetch(`${SERVICE_URL}/health`, { signal: AbortSignal.timeout(5_000) }).catch(() => null);
  if (!health?.ok) {
    throw new Error("live fixture is not running: start it with `node tests/e2e/run-live.mjs` (compose project spec-auth-e2e)");
  }
  const config = await readLiveConfig();
  const users = {};
  for (const login of Object.keys(USERS)) {
    const response = await fetch(`${YT_URL}/hub/api/rest/users?query=login:${login}&fields=id,login`, {
      headers: { authorization: `Basic ${Buffer.from(`admin:${ADMIN_PASSWORD}`).toString("base64")}`, accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`live fixture: cannot resolve ${login} (${response.status})`);
    users[login] = (await response.json()).users?.[0] ?? null;
    if (!users[login]) throw new Error(`live fixture: user ${login} is missing — re-run run-live.mjs`);
  }
  return {
    configPath: CONFIG_PATH,
    /** Config for an in-process service bound to a test-local specs repo. */
    serviceConfigFor(specsRepo, { projects = ["stgmt/alpha"], tenant = "alpha", hubGroups = ["spec-alpha"] } = {}) {
      return {
        projects: projects.map((id) => ({ id })),
        bindings: projects.map((project) => ({ project, repoUrl: specsRepo })),
        tenants: [{ tenant, projects, hubGroups, defaultProject: projects.length === 1 ? projects[0] : null }],
        // In-process services run on the host: YouTrack is reachable via the
        // published port, not the compose-internal name.
        auth: { ...config.auth, youtrack: { ...config.auth.youtrack, baseUrl: YT_URL } },
      };
    },
    async writeServiceConfig(specsRepo, options) {
      const owner = verifyOwnedContour();
      if (owner.artifacts !== ARTIFACTS_DIR) throw new Error("service fixture artifacts do not belong to the owned contour");
      const target = path.join(ARTIFACTS_DIR, `service-config-${Date.now()}-${Math.floor(Math.random() * 1e6)}.json`);
      await writeFile(target, JSON.stringify(this.serviceConfigFor(specsRepo, options), null, 2));
      return target;
    },
    users,
    async userToken(login) {
      verifyOwnedEndpoint("youtrack");
      if (suiteTokens.has(login)) return suiteTokens.get(login);
      const response = await fetch(`${YT_URL}/hub/api/rest/users?query=login:${login}&fields=id,login`, {
        headers: { authorization: `Basic ${Buffer.from(`admin:${ADMIN_PASSWORD}`).toString("base64")}`, accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      const user = (await response.json()).users?.[0];
      if (!user) throw new Error(`live fixture: user ${login} is missing`);
      const services = await fetch(`${YT_URL}/hub/api/rest/services?fields=id,applicationName`, {
        headers: { authorization: `Basic ${Buffer.from(`admin:${ADMIN_PASSWORD}`).toString("base64")}`, accept: "application/json" },
      }).then((r) => r.json());
      const scope = services.services.map((service) => ({ id: service.id }));
      // Re-check storage and network immediately before this raw POST.
      const endpoint = verifyOwnedEndpoint("youtrack");
      if (YT_URL !== `http://127.0.0.1:${endpoint.port}`) throw new Error("live token target changed");
      const tokenResponse = await fetch(`${YT_URL}/hub/api/rest/users/${user.id}/permanenttokens?fields=token`, {
        method: "POST",
        headers: { authorization: `Basic ${Buffer.from(`admin:${ADMIN_PASSWORD}`).toString("base64")}`, "content-type": "application/json" },
        body: JSON.stringify({ name: `suite-${login}`, scope }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!tokenResponse.ok) throw new Error(`live fixture: token minting failed for ${login} (${tokenResponse.status})`);
      const token = (await tokenResponse.json()).token;
      suiteTokens.set(login, token);
      return token;
    },
  };
}
