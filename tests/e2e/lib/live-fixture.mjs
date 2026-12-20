import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { USERS } from "./bootstrap.mjs";
import { isolateGitEnvironment } from "../../helpers/git-env.mjs";

export const TEST_BOOTSTRAP_TOKEN = "registry-test-bootstrap-token-0123456789";

/**
 * In-process test fixture for the registry service. Authentication is the
 * registry's own principal/token store; no external IdP is contacted. Each
 * started service receives a bootstrap owner credential through the inherited
 * environment, and activateService() provisions the test principals/tokens
 * through the public owner-only admin API.
 */
export async function loadLiveFixture() {
  isolateGitEnvironment();
  process.env.SPEC_REGISTRY_BOOTSTRAP_TOKEN ??= TEST_BOOTSTRAP_TOKEN;
  delete process.env.SPEC_REGISTRY_BOOTSTRAP_LOGIN;
  delete process.env.SPEC_REGISTRY_BOOTSTRAP_ROLE;
  delete process.env.SPEC_REGISTRY_BOOTSTRAP_PROJECTS;
  const tokens = new Map();

  function scopesFor(login, projects, tenants) {
    const user = USERS[login];
    if (!user || !user.role) return null;
    if (!tenants) return projects;
    const groups = new Set(user.groups);
    const matched = tenants.filter((tenant) => tenant.hubGroups.some((group) => groups.has(group)));
    const allowed = new Set(matched.flatMap((tenant) => tenant.projects));
    const scopes = projects.filter((project) => allowed.has(project));
    return scopes.length > 0 ? scopes : null;
  }

  return {
    /** Config for an in-process service bound to a test-local specs repo. */
    serviceConfigFor(specsRepo, { projects = ["stgmt/alpha"] } = {}) {
      return {
        projects: projects.map((id) => ({ id })),
        bindings: projects.map((project) => ({ project, repoUrl: specsRepo })),
        auth: { mode: "registry" },
        repoPolicy: { allowedHosts: ["file", "github.com"] },
      };
    },
    async writeServiceConfig(specsRepo, options) {
      const dir = await mkdtemp(path.join(tmpdir(), "omp-service-config-"));
      const target = path.join(dir, "projects.json");
      await writeFile(target, JSON.stringify(this.serviceConfigFor(specsRepo, options), null, 2));
      return target;
    },
    async activateService({ api, projects = ["stgmt/alpha"], tenants = null } = {}) {
      tokens.clear();
      const admin = { "content-type": "application/json", authorization: `Bearer ${TEST_BOOTSTRAP_TOKEN}` };
      for (const login of Object.keys(USERS)) {
        const scopes = scopesFor(login, projects, tenants);
        if (scopes === null) continue;
        const principal = await fetch(`${api}/access/principals`, {
          method: "POST", headers: admin,
          body: JSON.stringify({ login, role: USERS[login].role, projects: scopes }),
        });
        if (!principal.ok) throw new Error(`fixture: cannot provision ${login}: ${principal.status} ${await principal.text()}`);
        const issued = await fetch(`${api}/access/tokens`, {
          method: "POST", headers: admin, body: JSON.stringify({ login }),
        });
        if (!issued.ok) throw new Error(`fixture: cannot issue token for ${login}: ${issued.status} ${await issued.text()}`);
        tokens.set(login, (await issued.json()).token);
      }
      return Object.fromEntries(tokens);
    },
    async userToken(login) {
      return tokens.get(login) ?? null;
    },
  };
}
