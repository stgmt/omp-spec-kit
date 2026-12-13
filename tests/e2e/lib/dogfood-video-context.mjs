import assert from "node:assert/strict";
import { lstat, mkdtemp, readdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { protectOwnedBrowser, verifyOwnedContour, verifyOwnedEndpoint, verifyOwnedGitRepository } from "./owned-contour.mjs";

export function dogfoodFixtureSlugs(runId) {
  assert.match(runId, /^[a-f0-9]{32}$/u, "dogfood fixture needs an owned run ID");
  // The manifest retains the full 128-bit owner. A 64-bit suffix keeps native
  // Windows Git paths shorter; the seeder still refuses any existing slug.
  const suffix = runId.slice(0, 16);
  return Object.freeze({ existing: `delivery-demo-e-${suffix}`, created: `delivery-demo-n-${suffix}`,
    roadmap: `roadmap-demo-${suffix}` });
}

// Verify the actual endpoint, its complete bind mount set and isolated network
// before a video operation can mutate that YouTrack. The Git proof also checks
// the service and network, including that no foreign container is attached.
export function verifyDogfoodTarget(context, service) {
  const { env, run, owner, identities } = context;
  const options = run ? { env, run } : { env };
  const current = verifyOwnedContour(options);
  assert.equal(current.id, owner.id, "dogfood contour owner changed");
  const git = verifyOwnedGitRepository("stgmt/alpha", options);
  assert.equal(git.gitContainerId, identities.git, "dogfood Git container changed");
  assert.equal(git.serviceContainerId, identities.service, "dogfood service container changed");
  if (service === "spec-git") return { ...git, owner: current };
  if (service === "spec-registryd") return { id: git.serviceContainerId, port: current.ports.service, owner: current };
  if (service !== "youtrack" && service !== "youtrack-ext") throw new Error("unknown dogfood target");
  const endpoint = verifyOwnedEndpoint(service, options);
  if (identities[service]) assert.equal(endpoint.id, identities[service], "dogfood YouTrack container changed");
  identities[service] ??= endpoint.id;
  return { ...endpoint, owner: current };
}

export function verifyDogfoodUrl(context, target) {
  const url = new URL(target);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password) {
    throw new Error("dogfood request must target an owned loopback endpoint");
  }
  const service = Object.entries({ youtrack: context.owner.ports.yt,
    "youtrack-ext": context.owner.ports.ytExt, "spec-registryd": context.owner.ports.service })
    .find(([, port]) => String(port) === url.port)?.[0];
  if (!service) throw new Error("dogfood request port is not owned by this run");
  return verifyDogfoodTarget(context, service);
}

export async function protectDogfoodBrowser(browserContext, context) {
  await protectOwnedBrowser(browserContext, { env: context.env, ...(context.run ? { run: context.run } : {}),
    beforeMutation: (url) => verifyDogfoodUrl(context, url) });
}

export function guardDogfoodMcp(client, context) {
  const callTool = client.callTool.bind(client);
  client.callTool = async (...args) => {
    verifyDogfoodTarget(context, "spec-registryd");
    return callTool(...args);
  };
  return client;
}

/** Re-open an existing run after recording without allocating output paths. */
export function openDogfoodContour({ env = process.env, run } = {}) {
  const options = run ? { env, run } : { env };
  const owner = verifyOwnedContour(options);
  const git = verifyOwnedGitRepository("stgmt/alpha", options);
  const context = { env, run, owner, identities: { git: git.gitContainerId, service: git.serviceContainerId } };
  verifyDogfoodTarget(context, "youtrack");
  verifyDogfoodTarget(context, "youtrack-ext");
  return context;
}

/** Preflight first: no directory, Docker mutation, HTTP request or browser
 * activity occurs without a bootstrapped, verified run-owned contour. */
export async function prepareDogfoodVideo({ env = process.env, run } = {}) {
  const options = run ? { env, run } : { env };
  const owner = verifyOwnedContour(options);
  const git = verifyOwnedGitRepository("stgmt/alpha", options);
  const context = { env, run, owner, identities: { git: git.gitContainerId, service: git.serviceContainerId } };
  const track = verifyDogfoodTarget(context, "youtrack");
  assert.deepEqual([...owner.resources.containers].sort(), [git.gitContainerId, git.serviceContainerId, track.id].sort(),
    "dogfood requires a fresh contour with only the bootstrapped services");
  for (const name of ["data", "conf", "logs", "backups"]) {
    assert.deepEqual(await readdir(path.join(owner.data, `yt-ext-${name}`)), [],
      "dogfood requires an unused external YouTrack fixture");
  }
  const repoPath = path.join(owner.data, "git-data", "acme-specs.git");
  try {
    await lstat(repoPath);
    throw new Error("dogfood requires a fresh owned tenant repository");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const scratch = await mkdtemp(path.join(owner.artifacts, "dogfood-"));
  const tempParent = await realpath(tmpdir());
  const outputDir = await mkdtemp(path.join(tempParent, "omp-spec-video-"));
  assert.equal(path.dirname(await realpath(outputDir)), tempParent, "dogfood output must be outside the contour");
  return Object.assign(context, { scratch, repoPath, outputDir, outputFile: path.join(outputDir, "omp-spec-kit-onboarding.mp4") });
}
