import assert from "node:assert/strict";
import { lstat, readFile, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { cleanupOwnedContour, prepareOwnedContour, verifyOwnedContour, verifyOwnedGitRepository, withOwnedDockerMutation } from "../../e2e/lib/owned-contour.mjs";

test("owned contour accepts only a local Windows Docker named pipe", async () => {
  const mockDocker = (host) => (args) => {
    if (args[0] === "context") return { status: 0, stdout: JSON.stringify(host), stderr: "" };
    if (args[0] === "info") return { status: 0, stdout: "local-id\n", stderr: "" };
    if (args[0] === "ps" || (args[0] === "volume" && args[1] === "ls") ||
        (args[0] === "network" && args[1] === "ls")) return { status: 0, stdout: "", stderr: "" };
    if (args[0] === "image" && args[1] === "inspect") return { status: 1, stdout: "", stderr: "No such image" };
    throw new Error(`unexpected test docker call: ${args.join(" ")}`);
  };
  for (const host of ["npipe:////./pipe/dockerDesktopLinuxEngine", "npipe:////./pipe/docker_engine",
    "unix:///var/run/docker.sock", "unix:///home/example/.docker/run/docker.sock"]) {
    const run = mockDocker(host);
    const env = await prepareOwnedContour({ run });
    assert.equal(verifyOwnedContour({ env, run }).project, env.SPEC_AUTH_E2E_PROJECT);
    assert.deepEqual(cleanupOwnedContour({ env, run }), { outcome: "clean" });
  }
  for (const host of ["npipe:////remote-machine/pipe/docker_engine", "npipe:////./pipe/",
    "npipe:////./pipe/docker_engine/extra", "npipe:////./pipe/docker_engine\\other",
    "npipe:////./pipe/docker_engine?redirect=remote", "npipe://./pipe/docker_engine",
    "tcp://127.0.0.1:2375"]) {
    const run = mockDocker(host);
    let mistakenlyAllowed;
    try { mistakenlyAllowed = await prepareOwnedContour({ run }); }
    catch (error) { assert.match(error.message, /requires a local Docker context/u, host); continue; }
    cleanupOwnedContour({ env: mistakenlyAllowed, run });
    assert.fail(`unexpectedly accepted Docker host: ${host}`);
  }
});

test("owned contour rejects foreign state and never removes volumes or images", async (t) => {
  const tempParent = await realpath(tmpdir());
  const state = { containers: [], volumes: [], networks: [], labels: {}, images: {}, calls: [] };
  const run = (args, { allowFailure = false } = {}) => {
    state.calls.push(args);
    if (args[0] === "context") return { status: 0, stdout: '"unix:///var/run/docker.sock"\n', stderr: "" };
    if (args[0] === "info") return { status: 0, stdout: "local-id\n", stderr: "" };
    if (args[0] === "ps") return { status: 0, stdout: state.containers.join("\n"), stderr: "" };
    if (args[0] === "volume" && args[1] === "ls") return { status: 0, stdout: state.volumes.join("\n"), stderr: "" };
    if (args[0] === "network" && args[1] === "ls") return { status: 0, stdout: state.networks.join("\n"), stderr: "" };
    if (args[0] === "inspect" || ((args[0] === "volume" || args[0] === "network") && args[1] === "inspect")) {
      return { status: 0, stdout: JSON.stringify(state.labels[args.at(-1)] ?? {}), stderr: "" };
    }
    if (args[0] === "image" && args[1] === "inspect") {
      const found = state.images[args.at(-1)];
      if (found) return { status: 0, stdout: found, stderr: "" };
      assert.equal(allowFailure, true);
      return { status: 1, stdout: "", stderr: "Error: No such image" };
    }
    if (args[0] === "rm" && args[1] === "-f") {
      for (const id of args.slice(2)) state.containers = state.containers.filter((value) => value !== id);
      return { status: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "network" && args[1] === "rm") {
      for (const id of args.slice(2)) state.networks = state.networks.filter((value) => value !== id);
      return { status: 0, stdout: "", stderr: "" };
    }
    throw new Error(`unexpected test docker call: ${args.join(" ")}`);
  };
  const env = await prepareOwnedContour({ run });
  const manifest = JSON.parse(await readFile(env.SPEC_AUTH_E2E_OWNER_FILE, "utf8"));
  t.after(async () => {
    const info = await lstat(manifest.root);
    assert.equal(info.isDirectory(), true);
    assert.equal(info.isSymbolicLink(), false);
    const actual = await realpath(manifest.root);
    assert.equal(path.dirname(actual), tempParent);
    assert.match(path.basename(actual), /^omp-delivery-[a-f0-9]{32}$/u);
    await rm(actual, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  assert.equal(verifyOwnedContour({ env, run }).project, env.SPEC_AUTH_E2E_PROJECT);
  assert.equal(new Set(Object.values(manifest.ports)).size, 4);
  assert.throws(() => verifyOwnedContour({ env: { ...env, SPEC_AUTH_E2E_PROJECT: "spec-auth-e2e" }, run }), /environment mismatch/u);
  assert.throws(() => verifyOwnedContour({ env: { ...env, SPEC_AUTH_E2E_ARTIFACTS: tempParent }, run }), /environment mismatch/u);
  let touched = false;
  state.containers = ["foreign-id"];
  assert.throws(() => withOwnedDockerMutation(() => { touched = true; }, { env, run }), /changed or are unrecorded/u);
  assert.equal(touched, false);
  state.containers = [];
  const labels = { "com.docker.compose.project": manifest.project, "io.omp.delivery.owner": manifest.id };
  withOwnedDockerMutation(() => {
    state.containers = ["owned-container-id"];
    state.volumes = [`${manifest.project}_git-data`];
    state.networks = ["owned-network-id"];
    for (const id of [...state.containers, ...state.volumes, ...state.networks]) state.labels[id] = labels;
  }, { env, run });
  assert.deepEqual(verifyOwnedContour({ env, run }).resources.containers, ["owned-container-id"]);
  state.labels["owned-container-id"] = { ...labels, "io.omp.delivery.owner": "foreign" };
  assert.throws(() => verifyOwnedContour({ env, run }), /foreign containers/u);
  state.labels["owned-container-id"] = labels;
  assert.throws(() => cleanupOwnedContour({ env, run }), /retained 1 volume/u);
  assert.ok(state.calls.some((args) => args[0] === "rm" && args[2] === "owned-container-id"));
  assert.ok(state.calls.some((args) => args[0] === "network" && args[1] === "rm" && args[2] === "owned-network-id"));
  assert.ok(!state.calls.some((args) => args[0] === "volume" && args[1] === "rm"));
  assert.ok(!state.calls.some((args) => args[0] === "image" && args[1] === "rm"));
  assert.deepEqual(state.volumes, [`${manifest.project}_git-data`]);
});

test("repository proof checks complete container mounts, network and project binding", async (t) => {
  const tempParent = await realpath(tmpdir());
  const state = { containers: [], volumes: [], networks: [], labels: {}, inspect: {}, names: {} };
  const run = (args, { allowFailure = false } = {}) => {
    if (args[0] === "context") return { status: 0, stdout: '"unix:///var/run/docker.sock"\n', stderr: "" };
    if (args[0] === "info") return { status: 0, stdout: "local-id\n", stderr: "" };
    if (args[0] === "ps") {
      const filter = args.find((value) => value.startsWith("name=^/"));
      return { status: 0, stdout: filter ? (state.names[filter.slice(7, -1)] ?? "") : state.containers.join("\n"), stderr: "" };
    }
    if (args[0] === "volume" && args[1] === "ls") return { status: 0, stdout: state.volumes.join("\n"), stderr: "" };
    if (args[0] === "network" && args[1] === "ls") return { status: 0, stdout: state.networks.join("\n"), stderr: "" };
    if (args[0] === "inspect" && args.length === 2) return { status: 0, stdout: JSON.stringify([state.inspect[args[1]]]), stderr: "" };
    if (args[0] === "network" && args[1] === "inspect" && args.length === 3) return { status: 0, stdout: JSON.stringify([{ Id: state.networks[0], Name: `${env.SPEC_AUTH_E2E_PROJECT}_default`, Containers: state.networkMembers ?? {} }]), stderr: "" };
    if (args[0] === "inspect" || ((args[0] === "volume" || args[0] === "network") && args[1] === "inspect")) {
      return { status: 0, stdout: JSON.stringify(state.labels[args.at(-1)] ?? {}), stderr: "" };
    }
    if (args[0] === "image" && args[1] === "inspect") {
      assert.equal(allowFailure, true);
      return { status: 1, stdout: "", stderr: "No such image" };
    }
    if (args[0] === "rm" && args[1] === "-f") { state.containers = []; return { status: 0, stdout: "", stderr: "" }; }
    if (args[0] === "network" && args[1] === "rm") { state.networks = []; return { status: 0, stdout: "", stderr: "" }; }
    throw new Error(`unexpected test docker call: ${args.join(" ")}`);
  };
  const env = await prepareOwnedContour({ run });
  const owner = JSON.parse(await readFile(env.SPEC_AUTH_E2E_OWNER_FILE, "utf8"));
  t.after(async () => {
    const info = await lstat(owner.root).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
    if (!info) return;
    assert.equal(info.isSymbolicLink(), false);
    const actual = await realpath(owner.root);
    assert.equal(path.dirname(actual), tempParent);
    assert.equal(path.basename(actual), `omp-delivery-${owner.id}`);
    await rm(actual, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const git = "a".repeat(64), service = "b".repeat(64), network = "c".repeat(64);
  const labels = { "com.docker.compose.project": owner.project, "io.omp.delivery.owner": owner.id };
  withOwnedDockerMutation(() => {
    state.containers = [git, service];
    state.networks = [network];
    state.names[`${owner.project}-spec-git-1`] = git;
    state.names[`${owner.project}-spec-registryd-1`] = service;
    for (const id of [...state.containers, network]) state.labels[id] = labels;
  }, { env, run });
  const networks = { [`${owner.project}_default`]: { NetworkID: network } };
  state.networkMembers = { [git]: {}, [service]: {} };
  state.inspect[git] = { Id: git, State: { Running: true }, HostConfig: { PortBindings: {} }, NetworkSettings: { Networks: networks,
    Ports: { "9418/tcp": null } }, Mounts: [
    { Type: "bind", Source: path.join(owner.data, "git-data"), Destination: "/srv/git", RW: true },
  ] };
  state.inspect[service] = { Id: service, State: { Running: true }, NetworkSettings: { Networks: networks,
    Ports: { "8642/tcp": [{ HostIp: "127.0.0.1", HostPort: String(owner.ports.service) }] } }, Mounts: [
    { Type: "bind", Source: path.join(owner.data, "service-data"), Destination: "/data", RW: true },
    { Type: "bind", Source: owner.config, Destination: "/data/config/projects.json", RW: false },
  ] };
  await writeFile(owner.config, JSON.stringify({ bindings: [{ project: "stgmt/alpha", repoUrl: "git://spec-git/specs.git" }] }));
  assert.equal(verifyOwnedGitRepository("stgmt/alpha", { env, run }).gitContainerId, git);
  state.inspect[git].HostConfig.PortBindings = { "9418/tcp": [{ HostIp: "127.0.0.1", HostPort: String(owner.ports.git) }] };
  assert.throws(() => verifyOwnedGitRepository("stgmt/alpha", { env, run }), /without a published host port/u);
  state.inspect[git].HostConfig.PortBindings = {};
  state.inspect[git].Mounts.push({ Type: "bind", Source: tempParent, Destination: "/srv/git/specs.git" });
  assert.throws(() => verifyOwnedGitRepository("stgmt/alpha", { env, run }), /invalid or foreign repository mount/u);
  state.inspect[git].Mounts.pop();
  state.inspect[service].Mounts[0].Source = tempParent;
  assert.throws(() => verifyOwnedGitRepository("stgmt/alpha", { env, run }), /outside the owned root/u);
  state.inspect[service].Mounts[0].Source = path.join(owner.data, "service-data");
  state.inspect[service].NetworkSettings.Networks = { foreign: { NetworkID: network } };
  assert.throws(() => verifyOwnedGitRepository("stgmt/alpha", { env, run }), /outside its owned network/u);
  state.inspect[service].NetworkSettings.Networks = networks;
  state.inspect[service].NetworkSettings.Ports["8642/tcp"][0].HostPort = "1";
  assert.throws(() => verifyOwnedGitRepository("stgmt/alpha", { env, run }), /endpoint binding is missing or changed/u);
  state.inspect[service].NetworkSettings.Ports["8642/tcp"][0].HostPort = String(owner.ports.service);
  state.networkMembers = { ["d".repeat(64)]: {} };
  assert.throws(() => verifyOwnedGitRepository("stgmt/alpha", { env, run }), /foreign container or network/u);
  state.networkMembers = { [git]: {}, [service]: {} };
  await writeFile(owner.config, JSON.stringify({ bindings: [{ project: "stgmt/alpha", repoUrl: "file:///foreign.git" }] }));
  assert.throws(() => verifyOwnedGitRepository("stgmt/alpha", { env, run }), /not bound exclusively/u);
  const link = path.join(owner.root, "unexpected-link");
  await symlink(owner.data, link, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => cleanupOwnedContour({ env, run }), /symlink or reparse point/u);
  await unlink(link);
  assert.deepEqual(cleanupOwnedContour({ env, run }), { outcome: "clean" });
  assert.equal(await lstat(owner.root).then(() => true, () => false), false);
});
