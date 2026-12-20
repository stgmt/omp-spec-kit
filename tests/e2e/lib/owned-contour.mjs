import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const SCHEMA = "omp-delivery-contour@1";
const OWNER_LABEL = "io.omp.delivery.owner";
const ID = /^[a-f0-9]{32}$/u;
const PORT_KEYS = ["yt", "ytExt", "git", "service"];
const RESOURCE_KEYS = ["containers", "volumes", "networks"];
const DATA_DIRS = ["yt-data", "yt-conf", "yt-logs", "yt-backups", "yt-ext-data", "yt-ext-conf", "yt-ext-logs", "yt-ext-backups", "git-data", "service-data"];

export function safeDockerEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(?:DOCKER_HOST|DOCKER_CONTEXT|COMPOSE_)/u.test(key)) delete env[key];
  return env;
}

export function dockerCommand(args, { allowFailure = false } = {}) {
  const result = spawnSync("docker", args, { encoding: "utf8", windowsHide: true, env: safeDockerEnvironment() });
  if (result.error || (!allowFailure && result.status !== 0)) {
    throw new Error(`owned contour docker command failed: ${args[0]} (${result.status ?? result.error?.code ?? "unknown"})`);
  }
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function lines(value) { return value.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).sort(); }
function localDocker(run) {
  const result = run(["context", "inspect", "--format", "{{json .Endpoints.docker.Host}}"]);
  let host;
  try { host = JSON.parse(result.stdout.trim()); } catch { throw new Error("cannot verify the Docker context"); }
  // This checks address locality only. A local pipe or socket can itself be
  // a user-configured proxy, so it does not prove which daemon is behind it.
  const localWindowsPipe = typeof host === "string" && /^npipe:\/\/\/\/\.\/pipe\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/iu.test(host);
  if (typeof host !== "string" || !(host === "unix:///var/run/docker.sock" || localWindowsPipe || /^unix:\/\/\/[^\r\n]*\/\.docker\/run\/docker\.sock$/u.test(host))) {
    throw new Error("owned delivery contour requires a local Docker context");
  }
  run(["info", "--format", "{{.ID}}"]);
}

function resources(project, run) {
  const filter = `label=com.docker.compose.project=${project}`;
  return {
    containers: lines(run(["ps", "-aq", "--no-trunc", "--filter", filter]).stdout),
    volumes: lines(run(["volume", "ls", "-q", "--filter", filter]).stdout),
    networks: lines(run(["network", "ls", "-q", "--no-trunc", "--filter", filter]).stdout),
  };
}

function labelsFor(kind, id, run) {
  const args = kind === "containers" ? ["inspect", "--format", "{{json .Config.Labels}}", id]
    : [kind === "volumes" ? "volume" : "network", "inspect", "--format", "{{json .Labels}}", id];
  try { return JSON.parse(run(args).stdout.trim()); } catch { throw new Error(`cannot verify owned ${kind}`); }
}

function imageId(tag, run) {
  const result = run(["image", "inspect", "--format", "{{.Id}}", tag], { allowFailure: true });
  if (result.status === 0) return result.stdout.trim();
  if (result.status === 1 && /no such (?:image|object)/iu.test(result.stderr)) return null;
  throw new Error("cannot verify owned image tag");
}

function readManifest(env) {
  const manifestPath = env.SPEC_AUTH_E2E_OWNER_FILE;
  if (typeof manifestPath !== "string" || !path.isAbsolute(manifestPath)) throw new Error("owned delivery manifest is required");
  const parent = path.resolve(path.dirname(manifestPath));
  const parentInfo = lstatSync(parent);
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) throw new Error("owned delivery root must be a real directory");
  const actualParent = realpathSync(parent);
  if (actualParent !== parent) throw new Error("owned delivery root must resolve to itself");
  const tempParent = realpathSync(tmpdir());
  if (path.dirname(actualParent) !== tempParent || path.basename(manifestPath) !== "owner.json") throw new Error("owned delivery manifest is outside its temporary root");
  const info = lstatSync(manifestPath);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("owned delivery manifest must be a regular file");
  const data = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (data?.schema !== SCHEMA || !ID.test(data.id ?? "") || path.basename(actualParent) !== `omp-delivery-${data.id}` ||
      data.root !== actualParent || data.project !== `omp-delivery-${data.id}` || env.SPEC_AUTH_E2E_OWNER !== data.id ||
      data.artifacts !== path.join(actualParent, "artifacts") || data.data !== path.join(actualParent, "data") ||
      data.config !== path.join(data.artifacts, "projects.json") ||
      data.gitImage !== `omp-delivery-git-${data.id}:local` || data.serviceImage !== `omp-delivery-service-${data.id}:local` ||
      !PORT_KEYS.every((key) => Number.isInteger(data.ports?.[key]) && data.ports[key] > 1023 && data.ports[key] < 65536) ||
      new Set(PORT_KEYS.map((key) => data.ports[key])).size !== PORT_KEYS.length ||
      !RESOURCE_KEYS.every((key) => Array.isArray(data.resources?.[key]))) throw new Error("invalid owned delivery manifest");
  const artifactsInfo = lstatSync(data.artifacts);
  if (!artifactsInfo.isDirectory() || artifactsInfo.isSymbolicLink() || realpathSync(data.artifacts) !== data.artifacts) {
    throw new Error("owned delivery artifacts must be a real directory");
  }
  for (const directory of [data.data, ...DATA_DIRS.map((name) => path.join(data.data, name))]) {
    const dirInfo = lstatSync(directory);
    if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink() || realpathSync(directory) !== directory) {
      throw new Error("owned delivery data path must be a real directory");
    }
  }
  try {
    const configInfo = lstatSync(data.config);
    if (!configInfo.isFile() || configInfo.isSymbolicLink() || realpathSync(data.config) !== data.config) {
      throw new Error("owned delivery config must be a regular file");
    }
  } catch (error) { if (error?.code !== "ENOENT") throw error; }
  const expectedEnv = contourEnvironment(data, manifestPath);
  for (const [key, value] of Object.entries(expectedEnv)) if (env[key] !== value) throw new Error(`owned delivery environment mismatch: ${key}`);
  return { data, manifestPath };
}

export function contourEnvironment(data, manifestPath) {
  return {
    SPEC_AUTH_E2E_OWNER_FILE: manifestPath,
    SPEC_AUTH_E2E_OWNER: data.id,
    SPEC_AUTH_E2E_PROJECT: data.project,
    SPEC_AUTH_E2E_ARTIFACTS: data.artifacts,
    SPEC_AUTH_E2E_DATA: data.data,
    SPEC_AUTH_E2E_CONFIG: data.config,
    SPEC_AUTH_E2E_YT_PORT: String(data.ports.yt),
    SPEC_AUTH_E2E_YT_EXT_PORT: String(data.ports.ytExt),
    SPEC_AUTH_E2E_GIT_PORT: String(data.ports.git),
    SPEC_AUTH_E2E_SERVICE_PORT: String(data.ports.service),
    SPEC_AUTH_E2E_GIT_IMAGE: data.gitImage,
    SPEC_AUTH_E2E_SERVICE_IMAGE: data.serviceImage,
  };
}

function checkResources(data, actual, run, { allowNew = false, requireRecordedPresent = false } = {}) {
  for (const kind of RESOURCE_KEYS) {
    const expected = [...data.resources[kind]].sort();
    // Parallel suites mutate the contour under the docker lock and record
    // resources only after their mutation finishes; a concurrent verify
    // can legitimately observe labelled-but-unrecorded resources. Recorded
    // resources must still all exist (deletions are never tolerated).
    const supersetOk = expected.every((item) => actual[kind].includes(item));
    if (!allowNew && JSON.stringify(actual[kind]) !== JSON.stringify(expected)) throw new Error(`owned delivery ${kind} changed or are unrecorded`);
    if (requireRecordedPresent && !supersetOk) throw new Error(`owned delivery ${kind} changed or are unrecorded`);
    if (requireRecordedPresent) {
      // Labelled extras are concurrent-suite resources; unlabelled extras
      // are unrecorded foreign state and keep the original classification.
      for (const item of actual[kind]) {
        if (expected.includes(item)) continue;
        const labels = labelsFor(kind, item, run);
        if (labels?.["com.docker.compose.project"] !== data.project || labels?.[OWNER_LABEL] !== data.id) {
          throw new Error(`owned delivery ${kind} changed or are unrecorded`);
        }
      }
    }
    for (const item of actual[kind]) {
      const labels = labelsFor(kind, item, run);
      if (labels?.["com.docker.compose.project"] !== data.project || labels?.[OWNER_LABEL] !== data.id) {
        throw new Error(`foreign ${kind} found in owned delivery namespace`);
      }
    }
  }
}

export function verifyOwnedContour({ env = process.env, run = dockerCommand } = {}) {
  const owner = readManifest(env);
  localDocker(run);
  const actual = resources(owner.data.project, run);
  checkResources(owner.data, actual, run, { allowNew: true, requireRecordedPresent: true });
  for (const [key, tag] of [["git", owner.data.gitImage], ["service", owner.data.serviceImage]]) {
    if (imageId(tag, run) !== (owner.data.images?.[key] ?? null)) throw new Error("owned delivery image tag changed or is unrecorded");
  }
  return owner.data;
}

/** Claim an unused contour for a live suite that must test destructive UI
 * operations. The exclusive marker prevents another such suite from reusing
 * this contour; a partially used contour is preserved and refused. */
export function claimFreshLiveContour({ env = process.env, run = dockerCommand } = {}) {
  const owner = verifyOwnedContour({ env, run });
  // The tolerant verify accepts labelled-but-unrecorded resources from
  // concurrent suites; a claimable fresh contour must have none at all.
  const actual = resources(owner.project, run);
  if (RESOURCE_KEYS.some((key) => actual[key].length !== 0)) {
    throw new Error("live app suite requires an unused owned contour; preserving existing state");
  }
  if (RESOURCE_KEYS.some((key) => owner.resources[key].length !== 0) ||
      owner.images?.git !== null || owner.images?.service !== null ||
      readdirSync(owner.artifacts).length !== 0 ||
      JSON.stringify(readdirSync(owner.data).sort()) !== JSON.stringify([...DATA_DIRS].sort()) ||
      DATA_DIRS.some((name) => readdirSync(path.join(owner.data, name)).length !== 0)) {
    throw new Error("live app suite requires an unused owned contour; preserving existing state");
  }
  try {
    writeFileSync(path.join(owner.artifacts, "app-install-live.claim"), `${owner.id}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error?.code === "EEXIST") throw new Error("live app suite contour is already claimed");
    throw error;
  }
  return owner;
}

function findOwnedContainer(service, owner, run) {
  if (!["youtrack", "youtrack-ext", "spec-git", "spec-registryd"].includes(service)) throw new Error("unknown owned delivery service");
  const name = `${owner.project}-${service}-1`;
  const found = lines(run(["ps", "-aq", "--no-trunc", "--filter", `name=^/${name}$`]).stdout);
  if (found.length !== 1 || !owner.resources.containers.includes(found[0])) throw new Error("owned delivery container is missing or unrecorded");
  return found[0];
}
export function ownedContainerId(service, { env = process.env, run = dockerCommand } = {}) {
  return findOwnedContainer(service, verifyOwnedContour({ env, run }), run);
}

function ownedContourContainer(owner, id, run) {
  // Concurrent live suites may attach labelled containers that have not yet
  // been written to this suite's manifest snapshot; they still belong to
  // the same owned contour. Unlabelled or foreign-labelled containers are
  // never accepted.
  try {
    const labels = labelsFor("containers", id, run);
    return labels?.["com.docker.compose.project"] === owner.project && labels?.[OWNER_LABEL] === owner.id;
  } catch {
    return false;
  }
}

function verifyOwnedNetwork(owner, containers, run) {
  const expectedName = `${owner.project}_default`;
  if (owner.resources.networks.length !== 1) throw new Error("owned delivery network is ambiguous");
  const networkId = owner.resources.networks[0];
  let rows;
  try { rows = JSON.parse(run(["network", "inspect", networkId]).stdout); }
  catch { throw new Error("cannot inspect owned delivery network"); }
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0].Id !== networkId || rows[0].Name !== expectedName ||
      Object.keys(rows[0].Containers ?? {}).some((id) => !owner.resources.containers.includes(id) && !ownedContourContainer(owner, id, run))) {
    throw new Error("foreign container or network found in owned delivery contour");
  }
  for (const container of containers) {
    const networks = container.NetworkSettings?.Networks ?? {};
    if (Object.keys(networks).length !== 1 || networks[expectedName]?.NetworkID !== networkId ||
        !Object.hasOwn(rows[0].Containers ?? {}, container.Id)) {
      throw new Error("delivery container is attached outside its owned network");
    }
  }
  return networkId;
}

/** Verify an endpoint and its backing storage before mutation. */
export function verifyOwnedEndpoint(service, { env = process.env, run = dockerCommand } = {}) {
  const settings = { youtrack: ["8080/tcp", "yt"], "youtrack-ext": ["8080/tcp", "ytExt"],
    "spec-git": ["9418/tcp", "git"], "spec-registryd": ["8642/tcp", "service"] }[service];
  if (!settings) throw new Error("unknown owned delivery endpoint");
  const owner = verifyOwnedContour({ env, run });
  const id = findOwnedContainer(service, owner, run);
  let rows;
  try { rows = JSON.parse(run(["inspect", id]).stdout); } catch { throw new Error("cannot inspect owned delivery endpoint"); }
  const container = rows?.[0], bindings = container?.NetworkSettings?.Ports?.[settings[0]];
  if (!Array.isArray(rows) || rows.length !== 1 || container.Id !== id || container.State?.Running !== true ||
      !Array.isArray(bindings) || bindings.length !== 1 || bindings[0].HostIp !== "127.0.0.1" ||
      bindings[0].HostPort !== String(owner.ports[settings[1]])) throw new Error("owned delivery endpoint binding is missing or changed");
  if (service === "youtrack" || service === "youtrack-ext") {
    verifyOwnedNetwork(owner, [container], run);
    const prefix = service === "youtrack" ? "yt" : "yt-ext";
    const mounts = container.Mounts ?? [];
    if (mounts.length !== 4) throw new Error("owned YouTrack has additional or missing mounts");
    const normalize = (value) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
    for (const name of ["data", "conf", "logs", "backups"]) {
      const found = mounts.filter((mount) => mount.Destination === `/opt/youtrack/${name}`);
      if (found.length !== 1 || found[0].Type !== "bind" || found[0].RW !== true ||
          typeof found[0].Source !== "string" ||
          normalize(found[0].Source) !== normalize(path.join(owner.data, `${prefix}-${name}`))) {
        throw new Error(`owned YouTrack ${name} mount is outside its owned root or invalid`);
      }
    }
  } else if (service === "spec-registryd") {
    verifyOwnedNetwork(owner, [container], run);
    try {
      if (!lstatSync(owner.config).isFile()) throw new Error("invalid config");
    } catch { throw new Error("delivery service config file is unavailable"); }
    const mounts = container.Mounts ?? [];
    if (mounts.length !== 2) throw new Error("unexpected additional or missing delivery mounts");
    const normalize = (value) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
    const data = mounts.filter((mount) => mount.Destination === "/data");
    if (data.length !== 1 || data[0].Type !== "bind" || data[0].RW !== true ||
        typeof data[0].Source !== "string" || normalize(data[0].Source) !== normalize(path.join(owner.data, "service-data"))) {
      throw new Error("delivery repository storage is outside the owned root or not writable");
    }
    const config = mounts.filter((mount) => mount.Destination === "/data/config/projects.json");
    if (config.length !== 1 || config[0].Type !== "bind" || config[0].RW !== false ||
        typeof config[0].Source !== "string" || normalize(config[0].Source) !== normalize(owner.config)) {
      throw new Error("delivery service config mount is not owned and read-only");
    }
  }
  return { id, port: owner.ports[settings[1]] };
}

export function verifyOwnedHttpMutation(target, { env = process.env, run = dockerCommand,
  allowedServices = ["youtrack", "youtrack-ext", "spec-registryd"] } = {}) {
  const url = new URL(target);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password) {
    throw new Error("browser mutation target is outside the owned contour");
  }
  const owner = verifyOwnedContour({ env, run });
  const service = Object.entries({ youtrack: owner.ports.yt, "youtrack-ext": owner.ports.ytExt,
    "spec-registryd": owner.ports.service }).find(([, port]) => String(port) === url.port)?.[0];
  if (!service || !allowedServices.includes(service)) throw new Error("browser mutation port is outside the owned contour");
  return verifyOwnedEndpoint(service, { env, run });
}

/** Guard every mutating browser request, including wizard and app forms. */
export async function protectOwnedBrowser(target, { beforeMutation, ...options } = {}) {
  await target.route("**/*", async (route) => {
    if (!/^(?:GET|HEAD|OPTIONS)$/u.test(route.request().method())) {
      try {
        verifyOwnedHttpMutation(route.request().url(), options);
        // fetchApp posts to YouTrack, whose extension handler forwards the
        // request to the registry; check both backing stores before it runs.
        if (new URL(route.request().url()).pathname.startsWith("/api/extensionEndpoints/")) {
          verifyOwnedEndpoint("spec-registryd", options);
        }
        beforeMutation?.(route.request().url());
      } catch (error) { await route.abort("blockedbyclient"); throw error; }
    }
    await route.continue();
  });
}

/** Git is bootstrapped before the registry service exists, so verify its
 * immutable ID, sole owned bind and network independently of that service. */
export function verifyOwnedGitStorage({ env = process.env, run = dockerCommand } = {}) {
  const owner = verifyOwnedContour({ env, run });
  const id = findOwnedContainer("spec-git", owner, run);
  let rows;
  try { rows = JSON.parse(run(["inspect", id]).stdout); }
  catch { throw new Error("cannot inspect owned Git container"); }
  const git = rows?.[0];
  if (!Array.isArray(rows) || rows.length !== 1 || git.Id !== id || git.State?.Running !== true ||
      Object.keys(git.HostConfig?.PortBindings ?? {}).length !== 0 ||
      Object.values(git.NetworkSettings?.Ports ?? {}).some((bindings) => Array.isArray(bindings) && bindings.length > 0)) {
    throw new Error("owned Git must run without a published host port");
  }
  const networkId = verifyOwnedNetwork(owner, [git], run);
  const mounts = git.Mounts ?? [];
  const normalize = (value) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
  if (mounts.length !== 1 || mounts[0].Destination !== "/srv/git" || mounts[0].Type !== "bind" ||
      mounts[0].RW !== true || typeof mounts[0].Source !== "string" ||
      normalize(mounts[0].Source) !== normalize(path.join(owner.data, "git-data"))) {
    throw new Error("owned Git has an invalid or foreign repository mount");
  }
  return { id, networkId, gitData: mounts[0].Source };
}

export function verifyOwnedGitRepository(project, { env = process.env, run = dockerCommand } = {}) {
  const owner = verifyOwnedContour({ env, run });
  const gitProof = verifyOwnedGitStorage({ env, run });
  const gitId = gitProof.id;
  const serviceId = verifyOwnedEndpoint("spec-registryd", { env, run }).id;
  const inspect = (id) => {
    let rows;
    try { rows = JSON.parse(run(["inspect", id]).stdout); } catch { throw new Error("cannot inspect owned delivery container"); }
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0].Id !== id) throw new Error("owned delivery container identity changed");
    return rows[0];
  };
  const git = inspect(gitId), service = inspect(serviceId);
  const networkId = verifyOwnedNetwork(owner, [git, service], run);
  const bindings = JSON.parse(readFileSync(owner.config, "utf8")).bindings ?? [];
  if (!bindings.some((binding) => binding.project === project && binding.repoUrl === "git://spec-git/specs.git") ||
      bindings.some((binding) => binding.repoUrl !== "git://spec-git/specs.git")) throw new Error("delivery project is not bound exclusively to the owned Git service");
  return { project, gitContainerId: gitId, serviceContainerId: serviceId, gitData: gitProof.gitData, networkId };
}

function saveManifest(manifestPath, data) {
  const temporary = `${manifestPath}.${randomBytes(8).toString("hex")}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  renameSync(temporary, manifestPath);
}

export function withOwnedDockerMutation(fn, { env = process.env, run = dockerCommand } = {}) {
  const { data, manifestPath } = readManifest(env);
  const lock = require("fs-native-extensions");
  const fd = openSync(path.join(data.root, "docker.lock"), "a+", 0o600);
  let locked = false;
  try {
    locked = lock.tryLock(fd);
    if (!locked) throw new Error("owned delivery contour is busy");
    verifyOwnedContour({ env, run });
    const result = fn(data);
    const actual = resources(data.project, run);
    checkResources(data, actual, run, { allowNew: true });
    data.resources = actual;
    data.images = { git: imageId(data.gitImage, run), service: imageId(data.serviceImage, run) };
    saveManifest(manifestPath, data);
    return result;
  } finally {
    try { if (locked) lock.unlock(fd); } finally { closeSync(fd); }
  }
}

function removeOwnRoot(root) {
  const tempParent = realpathSync(tmpdir());
  if (path.dirname(root) !== tempParent || !/^omp-delivery-[a-f0-9]{32}$/u.test(path.basename(root))) throw new Error("refusing cleanup outside owned temporary root");
  const visit = (entry) => {
    const info = lstatSync(entry);
    if (info.isSymbolicLink() || realpathSync(entry) !== entry) throw new Error("owned delivery cleanup found a symlink or reparse point");
    if (info.isDirectory()) for (const name of readdirSync(entry)) visit(path.join(entry, name));
  };
  visit(root);
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
// Remove immutable container/network IDs only. Unexpected named volumes are
// never removed by name. The run-owned bind directories are checked separately.
export function cleanupOwnedContour({ env = process.env, run = dockerCommand } = {}) {
  let retained, root;
  withOwnedDockerMutation((data) => {
    // Containers first: a network cannot be removed while containers are
    // still attached to it, including labelled-but-unrecorded containers
    // from concurrent suites. Only then remove networks, and recompute
    // retained from actual state rather than the manifest.
    if (data.resources.containers.length) run(["rm", "-f", ...data.resources.containers]);
    const owned = (kind, item) => {
      const labels = labelsFor(kind, item, run);
      return labels?.["com.docker.compose.project"] === data.project && labels?.[OWNER_LABEL] === data.id;
    };
    for (const item of resources(data.project, run).containers) if (owned("containers", item)) run(["rm", "-f", item]);
    if (data.resources.networks.length) run(["network", "rm", ...data.resources.networks]);
    for (const item of resources(data.project, run).networks) if (owned("networks", item)) run(["network", "rm", item]);
    const after = resources(data.project, run);
    retained = { volumes: [...after.volumes], networks: [...after.networks] };
    root = data.root;
  }, { env, run });
  if (retained.volumes.length || retained.networks.length) {
    throw new Error(`owned delivery cleanup retained ${retained.volumes.length} volume(s) and ${retained.networks.length} network(s); inspect before removal`);
  }
  removeOwnRoot(root);
  return { outcome: "clean" };
}

async function availablePorts() {
  const servers = [];
  try {
    for (let index = 0; index < PORT_KEYS.length; index += 1) {
      const server = createServer();
      await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
      servers.push(server);
    }
    return Object.fromEntries(PORT_KEYS.map((key, index) => [key, servers[index].address().port]));
  } finally { await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve)))); }
}

export async function prepareOwnedContour({ run = dockerCommand } = {}) {
  localDocker(run);
  const id = randomBytes(16).toString("hex");
  const tempParent = realpathSync(tmpdir());
  const root = path.join(tempParent, `omp-delivery-${id}`);
  mkdirSync(root, { mode: 0o700 });
  const artifacts = path.join(root, "artifacts");
  mkdirSync(artifacts, { mode: 0o700 });
  const dataDir = path.join(root, "data");
  mkdirSync(dataDir, { mode: 0o700 });
  for (const name of DATA_DIRS) {
    const directory = path.join(dataDir, name);
    mkdirSync(directory, { mode: 0o777 });
    // Linux containers run as distinct unprivileged UIDs; the host-only root
    // remains private, while each bind mount is writable by its container.
    if (process.platform !== "win32") chmodSync(directory, 0o777);
  }
  const actualRoot = realpathSync(root);
  assert.equal(actualRoot, root);
  const data = { schema: SCHEMA, id, root, project: `omp-delivery-${id}`, artifacts, data: dataDir,
    config: path.join(artifacts, "projects.json"), ports: await availablePorts(),
    gitImage: `omp-delivery-git-${id}:local`, serviceImage: `omp-delivery-service-${id}:local`,
    resources: { containers: [], volumes: [], networks: [] }, images: { git: null, service: null } };
  const actual = resources(data.project, run);
  checkResources(data, actual, run);
  if (imageId(data.gitImage, run) !== null || imageId(data.serviceImage, run) !== null) throw new Error("owned delivery image tag already exists");
  const manifestPath = path.join(root, "owner.json");
  writeFileSync(manifestPath, `${JSON.stringify(data, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  return contourEnvironment(data, manifestPath);
}
