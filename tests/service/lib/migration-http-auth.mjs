const TEST_BOOTSTRAP_TOKEN = "registry-test-bootstrap-token-0123456789";

/**
 * Registry-auth test fixture: config plus owner/writer tokens provisioned
 * through the owner-only admin API of each started service. There is no
 * external IdP and no YouTrack protocol stub.
 */
export async function startMigrationAuthMock() {
  const saved = {
    token: process.env.SPEC_REGISTRY_BOOTSTRAP_TOKEN,
    login: process.env.SPEC_REGISTRY_BOOTSTRAP_LOGIN,
    role: process.env.SPEC_REGISTRY_BOOTSTRAP_ROLE,
    projects: process.env.SPEC_REGISTRY_BOOTSTRAP_PROJECTS,
  };
  process.env.SPEC_REGISTRY_BOOTSTRAP_TOKEN = TEST_BOOTSTRAP_TOKEN;
  delete process.env.SPEC_REGISTRY_BOOTSTRAP_LOGIN;
  delete process.env.SPEC_REGISTRY_BOOTSTRAP_ROLE;
  delete process.env.SPEC_REGISTRY_BOOTSTRAP_PROJECTS;
  const auth = {
    // Legacy suites still pass this through their environment; registry-auth
    // services ignore YouTrack settings and authenticate with issued tokens.
    url: "http://127.0.0.1:1",
    calls: [],
    owner: null,
    writer: null,
    reader: null,
    secondOwner: null,
    config(project, repoUrl) {
      return {
        projects: [{ id: project }],
        bindings: [{ project, repoUrl }],
        auth: { mode: "registry" },
      };
    },
    async provision(api, projects) {
      const headers = { "content-type": "application/json", authorization: `Bearer ${TEST_BOOTSTRAP_TOKEN}` };
      const provisionOne = async (login, role) => {
        const principal = await fetch(`${api}/access/principals`, {
          method: "POST", headers,
          body: JSON.stringify({ login, role, projects }),
        });
        if (!principal.ok) throw new Error(`fixture: cannot provision ${login}: ${principal.status} ${await principal.text()}`);
        const issued = await fetch(`${api}/access/tokens`, {
          method: "POST", headers, body: JSON.stringify({ login }),
        });
        if (!issued.ok) throw new Error(`fixture: cannot issue token for ${login}: ${issued.status} ${await issued.text()}`);
        return (await issued.json()).token;
      };
      auth.owner = await provisionOne("carol", "owner");
      auth.writer = await provisionOne("alice", "writer");
      auth.reader = await provisionOne("bob", "reader");
      auth.secondOwner = await provisionOne("dana", "owner");
      return { owner: auth.owner, writer: auth.writer, reader: auth.reader, secondOwner: auth.secondOwner };
    },
    async close() {
      if (saved.token === undefined) delete process.env.SPEC_REGISTRY_BOOTSTRAP_TOKEN;
      else process.env.SPEC_REGISTRY_BOOTSTRAP_TOKEN = saved.token;
      if (saved.login === undefined) delete process.env.SPEC_REGISTRY_BOOTSTRAP_LOGIN;
      else process.env.SPEC_REGISTRY_BOOTSTRAP_LOGIN = saved.login;
      if (saved.role === undefined) delete process.env.SPEC_REGISTRY_BOOTSTRAP_ROLE;
      else process.env.SPEC_REGISTRY_BOOTSTRAP_ROLE = saved.role;
      if (saved.projects === undefined) delete process.env.SPEC_REGISTRY_BOOTSTRAP_PROJECTS;
      else process.env.SPEC_REGISTRY_BOOTSTRAP_PROJECTS = saved.projects;
    },
  };
  return auth;
}
