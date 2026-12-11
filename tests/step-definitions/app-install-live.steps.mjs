import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { After, AfterAll, Before, BeforeAll, Given, setDefaultTimeout, Status, Then, When } from "@cucumber/cucumber";
import { chromium } from "playwright-core";
import { ADMIN_PASSWORD, APP_NAME, BRIDGE_TOKEN, USERS, createOwnedAnchorIssue, deployApp } from "../e2e/lib/bootstrap.mjs";
import { ARTIFACTS_DIR, SERVICE_URL, YT_URL } from "../e2e/lib/compose.mjs";
import { claimFreshLiveContour, protectOwnedBrowser, safeDockerEnvironment, verifyOwnedEndpoint, verifyOwnedGitRepository, verifyOwnedGitStorage } from "../e2e/lib/owned-contour.mjs";
import { createYouTrackAdmin, withTemporaryPermanentToken } from "../e2e/lib/youtrack.mjs";
import { browserLogin } from "../e2e/lib/browser.mjs";
import { attachAppToProjectViaUI, fillAppSettings, openAppsPage, openAppTab, uploadAppZip } from "../e2e/lib/app-admin-ui.mjs";
import { ensureExtYoutrack, extAdmin, extBindBody, EXT_YT_HOST_URL, EXT_YT_NET_URL, EXT_USERS } from "../e2e/lib/idp-fixture.mjs";
import { assertOwnedBinding, assertTenantAvailable, isIdpBindResponse, liveTenantName, recordCreatedBinding } from "../e2e/lib/live-binding.mjs";

const execute = promisify(execFile);
const execFileAsync = (command, args, options = {}) => execute(command, args,
  command === "docker" ? { ...options, env: safeDockerEnvironment() } : options);
const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const RUN_LIVE = path.join(REPO_ROOT, "tests", "e2e", "run-live.mjs");
const ARTIFACTS = ARTIFACTS_DIR;
const APP_DIR = path.join(REPO_ROOT, "tools", "spec-graph-app");
const SERVICE_SETTINGS = {
  serviceUrl: "http://spec-registryd:8642",
  serviceBridgeToken: BRIDGE_TOKEN,
};

// Stack bring-up and UI steps both far exceed the 5s cucumber default.
setDefaultTimeout(300_000);

/** Suite-level state built once by BeforeAll (the stack run takes minutes). */
const live = { issue: null, zipPath: null, manifest: null, browser: null };
const admin = () => createYouTrackAdmin({ login: "admin", password: ADMIN_PASSWORD });
const basicAuth = `Basic ${Buffer.from(`admin:${ADMIN_PASSWORD}`).toString("base64")}`;

// These hooks bootstrap a real compose stack and a browser — they must not
// fire for unrelated cucumber runs. cucumber.mjs glob-imports every step
// file for ALL runs (docker-bdd container, safe-authoring, staged, …), so
// the container check alone is not enough: on a host runner the stack would
// still be built. Register the hooks only when this invocation explicitly
// targets the live feature (or is opted in via env for debugging).
const hostOnly = process.env.OMP_SPEC_KIT_BDD_CONTAINER !== "1"
  && process.env.OMP_SPEC_KIT_LIVE_E2E === "1";
if (hostOnly) BeforeAll({ timeout: 900_000 }, async () => {
  live.owner = claimFreshLiveContour();
  live.extTenant = liveTenantName(live.owner.id);
  // Real stack, no app: the scenario uploads it through the UI itself.
  const { stdout } = await execFileAsync(
    process.execPath, [RUN_LIVE, "--bootstrap-only", "--skip-app"],
    { timeout: 840_000, maxBuffer: 16 * 1024 * 1024 },
  ).catch((error) => {
    throw new Error(`stack bootstrap failed: ${(error.stdout ?? error.message).slice(-2000)}`);
  });
  console.log(stdout.trim().split("\n").pop());

  // An existing app may belong to a different run. Preserve it and fail the
  // fresh-install precondition rather than silently uninstalling it.
  const installedApps = await admin().listApps();
  assert.ok(!installedApps.some((item) => item.name === APP_NAME), "app already exists in this contour; refusing to uninstall it");

  // The exact artifact CI produces — same build command, same output path.
  const manifest = JSON.parse(await readFile(path.join(APP_DIR, "manifest.json"), "utf8"));
  live.manifest = manifest;
  live.zipPath = path.join(REPO_ROOT, "dist", `${APP_NAME}-${manifest.version}.zip`);
  await execFileAsync(process.execPath, [path.join(REPO_ROOT, "scripts", "build-youtrack-app.mjs")], { timeout: 120_000 });

  // The anchor issue is provisioned by the bootstrap; fetch it like the
  // fixture does (it is not persisted to projects.json).
  const issues = await fetch(`${YT_URL}/api/issues?query=project:SPEC&fields=id,idReadable`, {
    headers: { authorization: basicAuth, accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  }).then((response) => (response.ok ? response.json() : []));
  assert.ok(Array.isArray(issues) && issues.length > 0, "no anchor issue in project SPEC");
  live.issue = issues[0];

  live.browser = await chromium.launch({ channel: "chrome", headless: true });
});

if (hostOnly) Before(async function () {
  this.adminPage = await live.browser.newPage();
  await protectOwnedBrowser(this.adminPage);
  this.adminPage.setDefaultTimeout(60_000);
});

if (hostOnly) AfterAll(async () => {
  await live.browser?.close();
});

// Failure artifact: whatever the operator would see on screen at the point
// of failure — admin page and alice's issue page side by side.
if (hostOnly) After(async function (scenario) {
  if (scenario.result?.status !== Status.FAILED) return;
  for (const [name, page] of [["admin", this.adminPage], ["alice", this.alicePage], ["mia", this.miaPage], ["oda", this.odaPage], ["noa", this.noaPage]]) {
    if (page && !page.isClosed()) {
      await page.screenshot({ path: path.join(ARTIFACTS, `live-failed-${name}.png`), fullPage: true }).catch(() => {});
    }
  }
});

Given("the live stack without the spec-graph-app installed", async function () {
  const health = await fetch(`${SERVICE_URL}/health`, { signal: AbortSignal.timeout(5_000) });
  assert.ok(health.ok, "spec-registryd is not healthy — the UI suite needs the live stack");
  const installed = await admin().listApps();
  assert.ok(!installed.some((app) => app.name === APP_NAME), `${APP_NAME} must be absent before the UI upload`);
});

Given("the built release zip", async function () {
  const { size } = await stat(live.zipPath);
  assert.ok(size > 0, `release zip missing: ${live.zipPath}`);
});

When("the admin signs in and opens the Apps administration page", async function () {
  await browserLogin(this.adminPage, "admin", ADMIN_PASSWORD);
  await openAppsPage(this.adminPage);
});

When("uploads the zip through the Add app menu", async function () {
  await uploadAppZip(this.adminPage, live.zipPath);
  await this.adminPage.screenshot({ path: path.join(ARTIFACTS, "live-upload.png"), fullPage: true }).catch(() => {});
});

Then("the app card opens for the uploaded app", async function () {
  assert.match(this.adminPage.url(), /selected=\d+-\d+/, "the app card must auto-select after upload");
  await this.adminPage.getByText("Spec Graph", { exact: false }).first().waitFor({ state: "visible", timeout: 15_000 });
});

Then("the installed version equals the manifest version", async function () {
  const app = await admin().appByName(APP_NAME);
  assert.equal(app.version, live.manifest.version);
});

When("the admin attaches the app to the Spec E2E project", async function () {
  await openAppTab(this.adminPage, "Projects");
  await attachAppToProjectViaUI(this.adminPage, "Spec E2E");
  // The Projects tab badge counts usages; assert the attach landed via API.
  const app = await admin().appByName(APP_NAME);
  const usages = await admin().call("GET", `/api/admin/apps/${app.id}/usages?fields=id,project(shortName)`);
  assert.ok(usages.some((u) => u.project?.shortName === "SPEC"), `SPEC missing from usages: ${JSON.stringify(usages)}`);
});

// YouTrack does not mount the widget while required settings are empty
// (verified live: globalSettings {} -> no iframe). A syntactically valid but
// unreachable URL mounts the widget and surfaces the handler's error —
// the honest way to exercise the failure UX through the UI.
When("the admin fills the service connection settings with an unreachable URL", async function () {
  await openAppTab(this.adminPage, "Settings");
  await fillAppSettings(this.adminPage, { ...SERVICE_SETTINGS, serviceUrl: "http://spec-registryd:9999" });
});

// The app's own page (ADMINISTRATION_MENU_ITEM, Administration → Integrations) - all onboarding lives here,
// issues only carry the context card. The URL was probed live on 2025.3: both
// the admin-menu item and the issue card link to /app/<appName>/<widgetKey>.
const APP_PAGE_PATH = "/app/spec-graph-app/spec-app";

async function openSpecAppPage(page, baseUrl = YT_URL) {
  await page.goto(`${baseUrl}${APP_PAGE_PATH}`, { waitUntil: "domcontentloaded" });
  await widgetOnboardingFrame(page);
}

When("alice opens the Spec Service app page", async function () {
  this.aliceContext = await live.browser.newContext();
  this.alicePage = await this.aliceContext.newPage();
  await protectOwnedBrowser(this.alicePage);
  this.alicePage.setDefaultTimeout(60_000);
  await browserLogin(this.alicePage, "alice", USERS.alice.password);
  await openSpecAppPage(this.alicePage);
});

When("alice opens the SPEC anchor issue", async function () {
  this.aliceContext = await live.browser.newContext();
  this.alicePage = await this.aliceContext.newPage();
  await protectOwnedBrowser(this.alicePage);
  this.alicePage.setDefaultTimeout(60_000);
  await browserLogin(this.alicePage, "alice", USERS.alice.password);
  await this.alicePage.goto(`${YT_URL}/issue/${live.issue.idReadable}`, { waitUntil: "domcontentloaded" });
});

Then("the Spec Service page shows a connection error", async function () {
  const frame = await widgetOnboardingFrame(this.alicePage);
  const text = await frame.locator('[data-testid="service-error"]').innerText();
  assert.ok(text.trim().length > 0, "an unreachable service must surface a readable error");
  await this.alicePage.screenshot({ path: path.join(ARTIFACTS, "live-page-error.png"), fullPage: true }).catch(() => {});
});

When("the admin fills the service connection settings", async function () {
  await openAppTab(this.adminPage, "Settings");
  await fillAppSettings(this.adminPage, SERVICE_SETTINGS);
  // Persisted config is the observable result of the UI save.
  const app = await admin().appByName(APP_NAME);
  const config = await admin().call("GET", `/api/admin/apps/${app.id}/globalConfig?fields=globalSettings`);
  const saved = JSON.parse(config.globalSettings ?? "{}");
  assert.equal(saved.serviceUrl, SERVICE_SETTINGS.serviceUrl, `settings not saved: ${config.globalSettings}`);
});

When("alice reloads the Spec Service page", async function () {
  await openSpecAppPage(this.alicePage);
});

Then("the Spec Service page lists alpha-spec", async function () {
  const frame = await widgetOnboardingFrame(this.alicePage);
  const text = await frame.locator('[data-testid="spec-list"]').innerText();
  assert.match(text, /alpha-spec/, "the app page must render the remote spec");
  await this.alicePage.screenshot({ path: path.join(ARTIFACTS, "live-page-specs.png"), fullPage: true }).catch(() => {});
});

// ---- TASK-17: BYO specs repository through the widget ----------------------

let BYO_REPO_URL;
let BYO_REPO_PATH;
let EXT_REPO_URL;
let EXT_REPO_PATH;

/** Widget's inner frame once the repo section is rendered (spec list or repo list). */
async function widgetRepoFrame(page) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      const marker = await frame.locator('[data-testid="repo-form"], [data-testid="repo-list"], [data-testid="service-error"]').count().catch(() => 0);
      if (marker > 0) return frame;
    }
    await page.waitForTimeout(1_000);
  }
  throw new Error("widget repo section did not render");
}

Given("the spec-graph-app is installed with the service settings", async function () {
  const app = await admin().appByName(APP_NAME);
  assert.ok(app, `${APP_NAME} must be installed (previous scenario uploads it)`);
  const config = await admin().call("GET", `/api/admin/apps/${app.id}/globalConfig?fields=globalSettings`);
  const saved = JSON.parse(config.globalSettings ?? "{}");
  assert.equal(saved.serviceUrl, SERVICE_SETTINGS.serviceUrl, "service settings must be in place");
});

Given("a second specs repo exists in the stack", async function () {
  const name = `byo-${live.owner.id}.git`;
  BYO_REPO_URL = `git://spec-git/${name}`;
  BYO_REPO_PATH = `/srv/git/${name}`;
  const seedDir = `/tmp/omp-byo-${live.owner.id}`;
  // Reserve a unique repo and scratch path. An ambiguous earlier attempt
  // is preserved and fails instead of reusing or deleting its contents.
  const script = [
    "set -e",
    `test ! -e "${BYO_REPO_PATH}" && test ! -e "${seedDir}"`,
    `git init --bare --initial-branch=main "${BYO_REPO_PATH}"`,
    `git clone -q git://127.0.0.1/specs.git "${seedDir}"`,
    `cd "${seedDir}"`,
    `git checkout -q spec-alpha-spec`,
    `sed -i 's#git://spec-git/specs.git#${BYO_REPO_URL}#' .spec-kit.json`,
    `git -c user.email=seed@example.invalid -c user.name=seed commit -qam "seed: byo metadata"`,
    `git push -q "${BYO_REPO_URL}" HEAD:refs/heads/spec-alpha-spec`,
    `ls "${BYO_REPO_PATH}/HEAD"`,
  ].join("\n");
  const { gitContainerId } = verifyOwnedGitRepository("stgmt/alpha");
  const { stdout } = await execFileAsync("docker", ["exec", gitContainerId, "sh", "-c", script]);
  assert.match(stdout, /HEAD/u, `byo repo was not created: ${stdout}`);
});

Given("alice is on the Spec Service app page", async function () {
  this.aliceContext = await live.browser.newContext();
  this.alicePage = await this.aliceContext.newPage();
  await protectOwnedBrowser(this.alicePage);
  this.alicePage.setDefaultTimeout(60_000);
  await browserLogin(this.alicePage, "alice", USERS.alice.password);
  await openSpecAppPage(this.alicePage);
});

When("alice tests the repository connection on the page", async function () {
  const frame = await widgetRepoFrame(this.alicePage);
  await frame.locator('[data-testid="repo-url"]').fill(BYO_REPO_URL);
  await frame.locator('[data-testid="repo-token"]').fill("e2e-unused-git-daemon");
  await frame.locator('[data-testid="repo-branch"]').fill("main");
  await frame.locator('[data-testid="repo-test"]').click();
  await frame.locator('[data-testid="repo-result"][data-outcome="ok"]').waitFor({ state: "attached", timeout: 30_000 });
});

Then("the page reports the repository connection is ok", async function () {
  const frame = await widgetRepoFrame(this.alicePage);
  const text = await frame.locator('[data-testid="repo-result"]').innerText();
  assert.match(text, /connection ok/u, `probe outcome: ${text}`);
});

When("alice binds the project to her repository", async function () {
  verifyOwnedGitRepository("stgmt/alpha");
  const current = await readOperatorRepo("alice", "stgmt/alpha");
  assert.equal(current.repoUrl, "git://spec-git/specs.git", "operator project is already bound elsewhere; preserving it");
  const frame = await widgetRepoFrame(this.alicePage);
  await frame.locator('[data-testid="repo-url"]').fill(BYO_REPO_URL);
  await frame.locator('[data-testid="repo-token"]').fill("e2e-unused-git-daemon");
  await frame.locator('[data-testid="repo-bind"]').click();
  // The widget reloads after a successful bind — wait for the bound state.
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const bound = await widgetRepoFrame(this.alicePage)
      .then((f) => f.locator('[data-testid="repo-status-active"]').count())
      .catch(() => 0);
    if (bound > 0) {
      const actual = await readOperatorRepo("alice", "stgmt/alpha");
      assert.equal(actual.repoUrl, BYO_REPO_URL, "the bound repo differs from this run's repository");
      live.byoProof = Object.freeze({ project: "stgmt/alpha", repoUrl: BYO_REPO_URL });
      return;
    }
    await this.alicePage.waitForTimeout(1_500);
  }
  throw new Error("widget never reached the bound state after bind");
});

Then("the page shows the bound repository state", async function () {
  const frame = await widgetRepoFrame(this.alicePage);
  const text = await frame.locator('[data-testid="repo-list"]').innerText();
  assert.ok(text.includes(BYO_REPO_URL), `binding not visible: ${text}`);
  await this.alicePage.screenshot({ path: path.join(ARTIFACTS, "live-widget-repo-bound.png"), fullPage: true }).catch(() => {});
});

Then("the project specs landed in her repository", async function () {
  const { stdout } = await execFileAsync("docker", [
    "exec", verifyOwnedGitStorage().id, "git", `--git-dir=${BYO_REPO_PATH}`, "show", "spec-alpha-spec:.specs/alpha-spec/README.md",
  ]);
  assert.match(stdout, /Alpha Spec/u, `migrated README missing in byo repo: ${stdout.slice(0, 200)}`);
});

When("alice unbinds the project on the page", async function () {
  verifyOwnedGitRepository("stgmt/alpha");
  assert.equal(live.byoProof?.repoUrl, BYO_REPO_URL, "this run has not created the repository binding");
  const current = await readOperatorRepo("alice", "stgmt/alpha");
  assert.equal(current.repoUrl, live.byoProof.repoUrl, "the repository binding changed; preserving it");
  const frame = await widgetRepoFrame(this.alicePage);
  await frame.locator('[data-testid="repo-unbind"]').click();
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const back = await widgetRepoFrame(this.alicePage)
      .then((f) => f.locator('[data-testid="repo-status-default"]').count())
      .catch(() => 0);
    if (back > 0) { live.byoProof = null; return; }
    await this.alicePage.waitForTimeout(1_500);
  }
  throw new Error("widget never returned to the default state after unbind");
});

Then("the project uses the default repository again", async function () {
  // The default clone still holds the migrated-away snapshot; reads resolve there.
  const { stdout } = await execFileAsync("docker", [
    "exec", verifyOwnedGitStorage().id, "git", "--git-dir=/srv/git/specs.git", "show", "spec-alpha-spec:.specs/alpha-spec/README.md",
  ]);
  assert.match(stdout, /Alpha Spec/u, "default repo must still carry alpha-spec");
});

// --- TASK-13: external YouTrack binding through the widget -----------------
// The customer-IdP flow end to end: the ext YouTrack is a real second
// instance in the same compose network; the app upload on it goes through
// the official CLI exactly like the operator install.

/** Widget frame once the IdP section is rendered. */
async function widgetIdpFrame(page) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      const marker = await frame.locator('[data-testid="idp-form"], [data-testid="idp-list"], [data-testid="service-error"]').count().catch(() => 0);
      if (marker > 0) return frame;
    }
    await page.waitForTimeout(1_000);
  }
  throw new Error("widget IdP section did not render");
}

Given("a second YouTrack is provisioned for the external tenant", async function () {
  if (live.ext) return;
  assertTenantAvailable(await readIdpBindings(), live.extTenant, EXT_YT_NET_URL);
  live.ext = await ensureExtYoutrack();
  // The ext tenant needs its own project + anchor issue for the app to
  // attach to, and mia on the project team so the widget renders for her.
  const ext = extAdmin();
  const me = await ext.meNative();
  const project = await ext.createProject({ name: "Acme E2E", shortName: "ACME", leaderId: me.id });
  const hubProjectId = await ext.hubProjectId("ACME");
  await ext.addUserToProjectTeam({ hubProjectId, userId: live.ext.users.mia.id });
  // Team membership grants issue visibility only — spec scopes still come
  // from the bound hubGroups, so noa (reader group) and oda (no groups) can
  // open the issue while the service sees their true access level.
  await ext.addUserToProjectTeam({ hubProjectId, userId: live.ext.users.noa.id });
  await ext.addUserToProjectTeam({ hubProjectId, userId: live.ext.users.oda.id });
  const existing = await fetch(`${EXT_YT_HOST_URL}/api/issues?query=project:ACME&fields=id,idReadable`, {
    headers: { authorization: basicAuth, accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  }).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  if (Array.isArray(existing) && existing.length > 0) {
    live.ext.issue = existing[0];
  } else {
    live.ext.issue = await createOwnedAnchorIssue({ baseUrl: EXT_YT_HOST_URL, service: "youtrack-ext",
      projectId: project.id, summary: "External IdP E2E anchor issue" });
  }
  live.ext.project = project;
});

Given("the tenant has its own specs repo in the stack", async function () {
  assert.ok(live.ext, "external YouTrack must be provisioned first");
  if (live.ext.repoBound) return;
  live.ext.repoSequence = (live.ext.repoSequence ?? 0) + 1;
  const name = `acme-${live.owner.id}-${live.ext.repoSequence}.git`;
  EXT_REPO_URL = `git://spec-git/${name}`;
  EXT_REPO_PATH = `/srv/git/${name}`;
  const seedDir = `/tmp/omp-ext-${live.owner.id}-${live.ext.repoSequence}`;
  const script = [
    "set -e",
    `test ! -e "${EXT_REPO_PATH}" && test ! -e "${seedDir}"`,
    `git init --bare --initial-branch=main "${EXT_REPO_PATH}"`,
    `git clone -q git://127.0.0.1/specs.git "${seedDir}"`,
    `cd "${seedDir}"`,
    `git checkout -q spec-gamma-spec`,
    `sed -i 's#git://spec-git/specs.git#${EXT_REPO_URL}#' .spec-kit.json`,
    `git -c user.email=seed@example.invalid -c user.name=seed commit -qam "seed: ext metadata"`,
    `git push -q "${EXT_REPO_URL}" HEAD:refs/heads/spec-gamma-spec`,
  ].join("\n");
  const { gitContainerId } = verifyOwnedGitRepository("stgmt/alpha");
  await execFileAsync("docker", ["exec", gitContainerId, "sh", "-c", script]);
});

When("alice binds the external YouTrack on the page", async function () {
  verifyOwnedGitRepository("stgmt/alpha");
  assertTenantAvailable(await readIdpBindings(), live.extTenant, EXT_YT_NET_URL);
  const frame = await widgetIdpFrame(this.alicePage);
  const body = extBindBody({ serviceToken: live.ext.serviceToken, tenant: live.extTenant });
  await frame.locator('[data-testid="idp-tenant"]').fill(body.tenant);
  await frame.locator('[data-testid="idp-url"]').fill(body.youtrackUrl);
  await frame.locator('[data-testid="idp-token"]').fill(body.serviceToken);
  await frame.locator('[data-testid="idp-projects"]').fill(body.projects.join(","));
  await frame.locator('[data-testid="idp-hubgroups"]').fill(body.hubGroups.join(","));
  await frame.locator('[data-testid="idp-owners"]').fill(body.roleGroups.owner.join(","));
  await frame.locator('[data-testid="idp-writers"]').fill(body.roleGroups.writer.join(","));
  await frame.locator('[data-testid="idp-readers"]').fill(body.roleGroups.reader.join(","));
  // The tenant's own specs repo rides in the same bind — their specs must
  // never land in the operator's shared repository.
  await frame.locator('[data-testid="idp-repo-url"]').fill(EXT_REPO_URL);
  await frame.locator('[data-testid="idp-repo-token"]').fill("e2e-unused-git-daemon");
  await frame.locator('[data-testid="idp-repo-branch"]').fill("main");
  await frame.locator('[data-testid="idp-test"]').click();
  await frame.locator('[data-testid="idp-result"][data-outcome="ok"]').waitFor({ state: "attached", timeout: 30_000 });
  const [bindResponse] = await Promise.all([
    this.alicePage.waitForResponse((response) => isIdpBindResponse(response, live.extTenant), { timeout: 90_000 }),
    frame.locator('[data-testid="idp-bind"]').click(),
  ]);
  assert.ok(bindResponse.ok(), "IdP bind request failed");
  const proof = recordCreatedBinding(await bindResponse.json(), { tenant: live.extTenant, youtrackUrl: EXT_YT_NET_URL,
    project: "acme/gamma", binder: "alice" });
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const bound = await widgetIdpFrame(this.alicePage)
      .then((f) => f.locator(`[data-testid="idp-row-${live.extTenant}"] [data-testid="idp-status-active"]`).count())
      .catch(() => 0);
    if (bound > 0) {
      assertOwnedBinding(await readIdpBindings(), proof);
      live.ext.bindingProof = proof;
      return;
    }
    await this.alicePage.waitForTimeout(1_500);
  }
  throw new Error("widget never reached the bound IdP state");
});

Then("the page shows the minted app settings for the external tenant", async function () {
  const frame = await widgetIdpFrame(this.alicePage);
  const install = frame.locator('[data-testid="idp-install"]');
  await install.waitFor({ state: "visible", timeout: 15_000 });
  const text = await install.innerText();
  const urlMatch = text.match(/serviceUrl = (\S+)/);
  assert.ok(urlMatch, `install block missing serviceUrl: ${text}`);
  const tokenMatch = text.match(/serviceBridgeToken = (\S+)/);
  assert.ok(tokenMatch, `install block missing the minted bridge token: ${text}`);
  live.ext.serviceUrl = urlMatch[1];
  live.ext.bridgeToken = tokenMatch[1];
  await this.alicePage.screenshot({ path: path.join(ARTIFACTS, "live-widget-idp-bound.png"), fullPage: true }).catch(() => {});
});

Then("the tenant specs landed in the tenant repository", async function () {
  // The repo block on idp/bind migrated acme/gamma's .specs snapshot out of
  // the operator repo into the tenant's own bare repo.
  const deadline = Date.now() + 60_000;
  for (;;) {
    const { stdout, failed } = await execFileAsync("docker", [
      "exec", verifyOwnedGitStorage().id, "git", `--git-dir=${EXT_REPO_PATH}`, "show", "spec-gamma-spec:.specs/gamma-spec/README.md",
    ]).then((r) => ({ stdout: r.stdout, failed: false })).catch(() => ({ stdout: "", failed: true }));
    if (!failed && /gamma-spec|Gamma Spec/iu.test(stdout)) return;
    if (Date.now() > deadline) throw new Error(`tenant repo never received the migrated specs: ${stdout.slice(0, 200)}`);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
});

When("the app is installed on the external YouTrack with the minted settings", async function () {
  const appId = await deployApp({ admin: extAdmin(), token: live.ext.serviceToken, hostUrl: EXT_YT_HOST_URL });
  live.ext.appId = appId;
  // Use the settings exactly as the widget displayed them — the operator
  // copies serviceUrl + bridge token into their own YouTrack's app settings.
  await extAdmin().setAppSettings(appId, { serviceUrl: live.ext.serviceUrl, serviceBridgeToken: live.ext.bridgeToken });
  await extAdmin().attachAppToProject(appId, live.ext.project.id);
});

Then("mia sees her tenant specs on the external Spec Service page", async function () {
  this.miaContext = await live.browser.newContext();
  this.miaPage = await this.miaContext.newPage();
  await protectOwnedBrowser(this.miaPage);
  this.miaPage.setDefaultTimeout(60_000);
  await browserLogin(this.miaPage, "mia", EXT_USERS.mia.password, EXT_YT_HOST_URL);
  await openSpecAppPage(this.miaPage, EXT_YT_HOST_URL);
  // The migrated corpus lands on the service's next sync tick — reload the
  // page until the catalog shows the tenant spec rather than trusting one
  // snapshot taken seconds after the bind.
  const deadline = Date.now() + 45_000;
  let text = "";
  while (Date.now() < deadline) {
    const frame = await widgetOnboardingFrame(this.miaPage);
    text = await frame.locator('[data-testid="spec-list"]').innerText().catch(() => "");
    if (/gamma-spec/.test(text)) break;
    await this.miaPage.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await this.miaPage.waitForTimeout(1_500);
  }
  assert.match(text, /gamma-spec/, `ext app page must list the tenant spec, got: ${text}`);
  await this.miaPage.screenshot({ path: path.join(ARTIFACTS, "live-page-idp-mia.png"), fullPage: true }).catch(() => {});
});

When("alice unbinds the external YouTrack on the page", async function () {
  verifyOwnedGitRepository("stgmt/alpha");
  assertOwnedBinding(await readIdpBindings(), live.ext.bindingProof);
  const frame = await widgetIdpFrame(this.alicePage);
  await frame.locator(`[data-testid="idp-row-${live.extTenant}"] [data-testid="idp-unbind"]`).click();
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const gone = await widgetIdpFrame(this.alicePage)
      .then((f) => f.locator(`[data-testid="idp-row-${live.extTenant}"]`).count())
      .catch(() => 0);
    if (gone === 0) {
      live.ext.bindingProof = null;
      live.ext.repoBound = false;
      return;
    }
    await this.alicePage.waitForTimeout(1_500);
  }
  throw new Error("widget still shows the binding after unbind");
});

Then("the external tenant loses access", async function () {
  // Direct token and minted bridge secret both die with the binding — the
  // auth cache may serve the previous ctx for up to its TTL, so poll.
  const deadline = Date.now() + 30_000;
  for (;;) {
    const direct = await fetch(`${SERVICE_URL}/me`, { headers: { authorization: `Bearer ${live.ext.users.mia.token}` } });
    const bridge = await fetch(`${SERVICE_URL}/me`, {
      headers: { authorization: `Bearer ${live.ext.bridgeToken}`, "x-spec-user": "mia" },
    });
    if (direct.status === 401 && bridge.status === 401) return;
    if (Date.now() > deadline) {
      throw new Error(`access not revoked within 30s (direct=${direct.status}, bridge=${bridge.status})`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
});

// ---- TASK-19: guided onboarding through the widget -------------------------
// The member journey: required repo state -> bind -> migration evidence ->
// .mcp.json whose own token is verified against the live service.

/** Service REST call with a YouTrack permanent token (direct, not bridge). */
async function serviceRest(token, method, route, body) {
  if (method !== "GET" && method !== "HEAD") verifyOwnedGitRepository("stgmt/alpha");
  const endpoint = verifyOwnedEndpoint("spec-registryd");
  if (SERVICE_URL !== `http://127.0.0.1:${endpoint.port}`) throw new Error("service target is outside the owned contour");
  const response = await fetch(`${SERVICE_URL}${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function readIdpBindings() {
  const operator = admin();
  const carol = await operator.findUserByLogin("carol");
  assert.ok(carol?.id, "owner account is required to inventory all IdP bindings");
  const serviceIds = [await operator.youtrackServiceId(), await operator.hubServiceId()];
  return withTemporaryPermanentToken(operator, { userId: carol.id, name: `idp-inventory-${live.owner.id}`, serviceIds }, async (token) => {
    const result = await serviceRest(token, "GET", "/idp/bindings");
    assert.equal(result.status, 200, "IdP binding inventory is unavailable");
    assert.ok(Array.isArray(result.body?.bindings), "IdP binding inventory is incomplete");
    return result.body.bindings;
  });
}

async function readOperatorRepo(login, project) {
  const operator = admin();
  const user = await operator.findUserByLogin(login);
  assert.ok(user?.id, "operator user is required for repository readback");
  const serviceIds = [await operator.youtrackServiceId(), await operator.hubServiceId()];
  return withTemporaryPermanentToken(operator, { userId: user.id, name: `repo-read-${live.owner.id}`, serviceIds }, async (token) => {
    const response = await serviceRest(token, "GET", "/me");
    assert.equal(response.status, 200, "repository identity readback failed");
    assert.ok(Array.isArray(response.body?.repos), "repository inventory is unavailable");
    const matches = response.body.repos.filter((entry) => entry.project === project);
    assert.equal(matches.length, 1, "repository binding is absent or ambiguous");
    return matches[0];
  });
}

/** Widget frame once the member onboarding sections are rendered. */
async function widgetOnboardingFrame(page) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      const marker = await frame
        .locator('[data-testid="wizard"], [data-testid="no-access"], [data-testid="service-error"]')
        .count()
        .catch(() => 0);
      if (marker > 0) return frame;
    }
    await page.waitForTimeout(1_000);
  }
  throw new Error("widget onboarding sections did not render");
}

/** Click "Get my .mcp.json" and return the parsed snippet the user copies. */
async function requestAgentConfig(page) {
  const frame = await widgetOnboardingFrame(page);
  await frame.locator('[data-testid="agent-mint"]').click();
  await frame.locator('[data-testid="agent-mcp"]').waitFor({ state: "visible", timeout: 60_000 });
  const text = await frame.locator('[data-testid="agent-mcp"]').innerText();
  return JSON.parse(text);
}

/** Fresh IdP binding via REST + the app installed on the ext YouTrack. */
async function bindTenantAndInstallApp() {
  const bindings = await readIdpBindings();
  if (live.ext.bindingProof) {
    assertOwnedBinding(bindings, live.ext.bindingProof);
    assert.ok(live.ext.serviceUrl && live.ext.bridgeToken, "owned binding has no recoverable install block");
  } else {
    assertTenantAvailable(bindings, live.extTenant, EXT_YT_NET_URL);
    const operator = admin();
    const serviceIds = [await operator.youtrackServiceId(), await operator.hubServiceId()];
    const alice = await operator.findUserByLogin("alice");
    const bound = await withTemporaryPermanentToken(operator,
      { userId: alice.id, name: "idp-binder-" + live.owner.id, serviceIds },
      (token) => serviceRest(token, "POST", "/idp/bind", extBindBody({ serviceToken: live.ext.serviceToken, tenant: live.extTenant })));
    assert.equal(bound.status, 200, "idp bind failed: " + JSON.stringify(bound.body).slice(0, 300));
    assert.ok(bound.body.install?.serviceBridgeToken, "fresh bind must mint the bridge token");
    live.ext.bindingProof = recordCreatedBinding(bound.body, { tenant: live.extTenant, youtrackUrl: EXT_YT_NET_URL,
      project: "acme/gamma", binder: "alice" });
    live.ext.serviceUrl = bound.body.install.serviceUrl;
    live.ext.bridgeToken = bound.body.install.serviceBridgeToken;
  }
  const ext = extAdmin();
  const apps = await ext.listApps();
  const existing = apps.find((item) => item.name === APP_NAME);
  if (existing) assert.equal(existing.id, live.ext.appId, "external app was not installed by this run; preserving it");
  const appId = existing?.id ?? await deployApp({ admin: ext, token: live.ext.serviceToken, hostUrl: EXT_YT_HOST_URL });
  live.ext.appId = appId;
  await ext.setAppSettings(appId, { serviceUrl: live.ext.serviceUrl, serviceBridgeToken: live.ext.bridgeToken });
  await ext.attachAppToProject(appId, live.ext.project.id);
}
async function extUserOnSpecAppPage(login) {
  const context = await live.browser.newContext();
  const page = await context.newPage();
  await protectOwnedBrowser(page);
  page.setDefaultTimeout(60_000);
  await browserLogin(page, login, EXT_USERS[login].password, EXT_YT_HOST_URL);
  await openSpecAppPage(page, EXT_YT_HOST_URL);
  return { context, page };
}

// -- Alice: agent configuration ---------------------------------------------

When("alice requests her agent configuration on the page", async function () {
  this.lastSnippet = await requestAgentConfig(this.alicePage);
});

Then("the page shows a ready .mcp.json for alice on her project", async function () {
  const server = this.lastSnippet?.mcpServers?.["omp-spec-kit"];
  assert.ok(server, `no mcpServers.omp-spec-kit in snippet: ${JSON.stringify(this.lastSnippet).slice(0, 200)}`);
  assert.match(server.url, /\/mcp$/u, `snippet url must point at /mcp: ${server.url}`);
  assert.match(server.headers?.Authorization ?? "", /^Bearer \S+/u, "snippet must carry a bearer token");
  assert.equal(server.headers?.["X-Spec-Project"], undefined, "no connection-wide project header in the snippet");
  assert.equal(this.lastSnippet.projectSelection?.mode, "git-repository", "selection uses Git identity");
  assert.equal(this.lastSnippet.projectSelection?.project, "stgmt/alpha", "the snippet names alice's project for per-call use");
  assert.equal(this.lastSnippet.projectSelection?.record, undefined, "no repo-local project record");
  await this.alicePage.screenshot({ path: path.join(ARTIFACTS, "live-widget-agent-alice.png"), fullPage: true }).catch(() => {});
});

Then("the generated token authenticates as alice against the live service", async function () {
  const headers = this.lastSnippet.mcpServers["omp-spec-kit"].headers;
  const token = headers.Authorization.replace(/^Bearer /u, "");
  const me = await serviceRest(token, "GET", "/me");
  assert.equal(me.status, 200, `snippet token rejected by /me: ${JSON.stringify(me.body).slice(0, 200)}`);
  assert.equal(me.body.login, "alice");
  assert.ok((me.body.scopes ?? []).includes("stgmt/alpha"), `alice scopes: ${JSON.stringify(me.body.scopes)}`);
  // A real MCP call with the exact header set the snippet prescribes.
  verifyOwnedGitRepository("stgmt/alpha");
  const response = await fetch(`${SERVICE_URL}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: headers.Authorization,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "spec_catalog", arguments: { project: this.lastSnippet.projectSelection.project, view: "specs" } } }),
  });
  const json = await response.json();
  assert.equal(json?.result?.structuredContent?.ok, true, `snippet token MCP call failed: ${JSON.stringify(json).slice(0, 300)}`);
});

// -- Mia: full tenant-member arc --------------------------------------------

Given("the external tenant is bound and its app is installed", async function () {
  await bindTenantAndInstallApp();
});

Given("mia is on the Spec Service app page on the external YouTrack", async function () {
  const { context, page } = await extUserOnSpecAppPage("mia");
  this.miaContext = context;
  this.miaPage = page;
});

Then("the page marks the tenant project repository as required", async function () {
  const frame = await widgetOnboardingFrame(this.miaPage);
  await frame.locator('[data-testid="repo-status-required"]').waitFor({ state: "attached", timeout: 15_000 });
  await this.miaPage.screenshot({ path: path.join(ARTIFACTS, "live-widget-mia-required.png"), fullPage: true }).catch(() => {});
});

When("mia binds the tenant repository on the page", async function () {
  verifyOwnedGitRepository("stgmt/alpha");
  assertOwnedBinding(await readIdpBindings(), live.ext.bindingProof);
  const frame = await widgetOnboardingFrame(this.miaPage);
  await frame.locator('[data-testid="repo-url"]').fill(EXT_REPO_URL);
  await frame.locator('[data-testid="repo-token"]').fill("e2e-unused-git-daemon");
  await frame.locator('[data-testid="repo-branch"]').fill("main");
  await frame.locator('[data-testid="repo-bind"]').click();
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const bound = await widgetOnboardingFrame(this.miaPage)
      .then((f) => f.locator('[data-testid="repo-status-active"]').count())
      .catch(() => 0);
    if (bound > 0) {
      live.ext.repoBound = true;
      return;
    }
    await this.miaPage.waitForTimeout(1_500);
  }
  throw new Error("widget never reached the bound state after mia's bind");
});

Then("the page shows the migration commit and document count", async function () {
  const frame = await widgetOnboardingFrame(this.miaPage);
  await frame.locator('[data-testid="migrated-commit"]').waitFor({ state: "attached", timeout: 30_000 });
  const commit = (await frame.locator('[data-testid="migrated-commit"]').innerText()).trim();
  assert.match(commit, /^[0-9a-f]{40}$/u, `migration commit must be a full SHA: ${commit}`);
  const documents = Number((await frame.locator('[data-testid="migrated-docs"]').innerText()).trim());
  assert.ok(documents > 0, `migrated document count must be positive: ${documents}`);
  await this.miaPage.screenshot({ path: path.join(ARTIFACTS, "live-widget-mia-migrated.png"), fullPage: true }).catch(() => {});
});

When("mia requests her agent configuration on the page", async function () {
  this.lastSnippet = await requestAgentConfig(this.miaPage);
});

Then("the page shows a ready .mcp.json pinned to the acme tenant", async function () {
  const server = this.lastSnippet?.mcpServers?.["omp-spec-kit"];
  assert.ok(server, `no mcpServers.omp-spec-kit in snippet: ${JSON.stringify(this.lastSnippet).slice(0, 200)}`);
  assert.match(server.url, /\/mcp$/u);
  assert.match(server.headers?.Authorization ?? "", /^Bearer \S+/u);
  assert.equal(server.headers?.["X-Spec-Idp"], live.extTenant, "snippet must pin the tenant so tokens resolve to the bound YouTrack");
  assert.equal(server.headers?.["X-Spec-Project"], undefined, "no connection-wide project header in the snippet");
  assert.equal(this.lastSnippet.projectSelection?.project, "acme/gamma");
});

Then("the generated token authenticates as mia with only the acme scope", async function () {
  const headers = this.lastSnippet.mcpServers["omp-spec-kit"].headers;
  const token = headers.Authorization.replace(/^Bearer /u, "");
  const me = await serviceRest(token, "GET", "/me");
  assert.equal(me.status, 200, `snippet token rejected by /me: ${JSON.stringify(me.body).slice(0, 200)}`);
  assert.equal(me.body.login, "mia");
  assert.equal(me.body.idp, live.extTenant);
  assert.deepEqual(me.body.scopes, ["acme/gamma"], `mia scopes must be the tenant's project only: ${JSON.stringify(me.body.scopes)}`);
  verifyOwnedGitRepository("stgmt/alpha");
  const response = await fetch(`${SERVICE_URL}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: headers.Authorization,
      "x-spec-idp": headers["X-Spec-Idp"],
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "spec_catalog", arguments: { project: this.lastSnippet.projectSelection.project, view: "specs" } } }),
  });
  const json = await response.json();
  const specs = json?.result?.structuredContent?.data?.specs ?? [];
  assert.ok(specs.includes("gamma-spec"), `mia's catalog must list her tenant spec: ${JSON.stringify(specs)}`);
  assert.ok(!specs.includes("alpha-spec"), `mia must not see the operator's specs: ${JSON.stringify(specs)}`);
  await this.miaPage.screenshot({ path: path.join(ARTIFACTS, "live-widget-mia-agent.png"), fullPage: true }).catch(() => {});
});

Then("the tenant specs are served from the tenant repository", async function () {
  // Migration copies the seeded corpus into the tenant's repo; after binding,
  // reads and writes resolve there — proven above by mia's scoped catalog.
  const tenant = await execFileAsync("docker", [
    "exec", verifyOwnedGitStorage().id, "git", `--git-dir=${EXT_REPO_PATH}`, "ls-tree", "-r", "--name-only", "spec-gamma-spec",
  ]);
  assert.match(tenant.stdout, /\.specs\/gamma-spec\//u, `tenant repo missing gamma-spec docs: ${tenant.stdout.slice(0, 300)}`);
});

// -- Oda: no scope groups ----------------------------------------------------

Given("oda is on the Spec Service app page on the external YouTrack", async function () {
  const { context, page } = await extUserOnSpecAppPage("oda");
  this.odaContext = context;
  this.odaPage = page;
});

Then("the page shows the no-access state and no onboarding controls", async function () {
  const frame = await widgetOnboardingFrame(this.odaPage);
  await frame.locator('[data-testid="no-access"]').waitFor({ state: "attached", timeout: 30_000 });
  assert.equal(await frame.locator('[data-testid="agent-mint"]').count(), 0, "no-access users must not see the token mint control");
  assert.equal(await frame.locator('[data-testid="repo-form"]').count(), 0, "no-access users must not see the repository form");
  await this.odaPage.screenshot({ path: path.join(ARTIFACTS, "live-widget-oda-noaccess.png"), fullPage: true }).catch(() => {});
});

// -- Noa: reader -------------------------------------------------------------

Given("the tenant repository is bound for the tenant project", async function () {
  assertOwnedBinding(await readIdpBindings(), live.ext.bindingProof);
  if (!live.ext.repoBound) {
    verifyOwnedGitRepository("stgmt/alpha");
    const response = await fetch(`${SERVICE_URL}/mcp`, { method: "POST", headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream",
      authorization: `Bearer ${live.ext.users.mia.token}`, "x-spec-idp": live.extTenant,
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
      name: "spec_repo", arguments: { action: "bind", project: "acme/gamma", repoUrl: EXT_REPO_URL,
        token: "e2e-unused-git-daemon", branch: "main" },
    } }) });
    const envelope = (await response.json())?.result?.structuredContent;
    assert.equal(envelope?.ok, true, `tenant repo bind failed: ${JSON.stringify(envelope?.error ?? envelope)}`);
  }
  const me = await serviceRest(live.ext.users.mia.token, "GET", "/me");
  assert.equal(me.status, 200, "tenant identity must be available");
  const binding = (me.body?.repos ?? []).find((entry) => entry.project === "acme/gamma");
  assert.equal(binding?.status, "active", "tenant repository must be active");
  assert.equal(binding?.repoUrl, EXT_REPO_URL, "tenant repository must match the run-owned fixture");
  live.ext.repoBound = true;
});

Given("noa is on the Spec Service app page on the external YouTrack", async function () {
  const { context, page } = await extUserOnSpecAppPage("noa");
  this.noaContext = context;
  this.noaPage = page;
});

Then("the Spec Service page lists gamma-spec for noa", async function () {
  // Same sync-tick caveat as mia's list — reload until the catalog catches up.
  const deadline = Date.now() + 45_000;
  let text = "";
  while (Date.now() < deadline) {
    const frame = await widgetOnboardingFrame(this.noaPage);
    text = await frame.locator('[data-testid="spec-list"]').innerText().catch(() => "");
    if (/gamma-spec/.test(text)) break;
    await this.noaPage.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await this.noaPage.waitForTimeout(1_500);
  }
  assert.match(text, /gamma-spec/, `reader must see the tenant spec, got: ${text}`);
});

Then("the page shows no repository bind controls for the reader", async function () {
  const frame = await widgetOnboardingFrame(this.noaPage);
  assert.equal(await frame.locator('[data-testid="repo-form"]').count(), 0, "a reader must not see the repository bind form");
  assert.equal(await frame.locator('[data-testid="repo-bind"]').count(), 0);
  await this.noaPage.screenshot({ path: path.join(ARTIFACTS, "live-widget-noa-reader.png"), fullPage: true }).catch(() => {});
});

When("noa requests her agent configuration on the page", async function () {
  this.lastSnippet = await requestAgentConfig(this.noaPage);
});


// -- Issue context card: read-only, no onboarding, no Spec Service door -----

/** Frame holding the read-only issue context card. */
async function issueCardFrame(page) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      const marker = await frame.locator('[data-testid="spec-panel"]').count().catch(() => 0);
      if (marker > 0) return frame;
    }
    await page.waitForTimeout(1_000);
  }
  throw new Error("issue spec context card did not render");
}

Then("the issue shows the read-only spec context and no Spec Service link", async function () {
  const frame = await issueCardFrame(this.alicePage);
  await frame.locator('[data-testid="spec-panel"]').waitFor({ state: "attached", timeout: 15_000 });
  const forbidden = [];
  for (const f of this.alicePage.frames()) {
    assert.equal(
      await f.locator('[data-testid="spec-app-link"]').count().catch(() => 0),
      0,
      "the issue view must not carry an Open Spec Service link",
    );
    for (const tid of ["wizard", "agent-panel", "agent-mint", "agent-mcp", "repo-form", "idp-form", "verify-form", "spec-list"]) {
      if (await f.locator(`[data-testid="${tid}"]`).count().catch(() => 0)) forbidden.push(tid);
    }
  }
  assert.deepEqual(forbidden, [], `onboarding controls must not render on issues: ${forbidden.join(", ")}`);
  await this.alicePage.screenshot({ path: path.join(ARTIFACTS, "live-issue-context.png"), fullPage: true }).catch(() => {});
});

Then("the Spec Service page renders its onboarding stepper", async function () {
  const frame = await widgetOnboardingFrame(this.alicePage);
  await frame.locator('[data-testid="wizard-step-agent"]').waitFor({ state: "attached", timeout: 15_000 });
  await this.alicePage.screenshot({ path: path.join(ARTIFACTS, "live-page-stepper.png"), fullPage: true }).catch(() => {});
});
