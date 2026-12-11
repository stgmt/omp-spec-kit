/**
 * Selling-video dogfood: the full onboarding journey recorded to video.
 * Headed Chrome + Playwright recordVideo (webm per context), visible
 * cursor + click ripple + per-action captions, chapter title cards,
 * ffmpeg concat → one mp4.
 *
 * First prepare a fresh run-owned contour, then bootstrap it with
 * `node tests/e2e/run-live.mjs --bootstrap-only` and run this script with
 * the same SPEC_AUTH_E2E_* environment. It refuses an unowned contour.
 * PowerShell, from the repository root:
 *   $owned = node --input-type=module -e 'import {prepareOwnedContour} from "./tests/e2e/lib/owned-contour.mjs"; console.log(JSON.stringify(await prepareOwnedContour()))' | ConvertFrom-Json
 *   $owned.PSObject.Properties | ForEach-Object { [Environment]::SetEnvironmentVariable($_.Name, $_.Value, "Process") }
 *   node tests/e2e/run-live.mjs --bootstrap-only
 *   node tests/e2e/dogfood-video.mjs
 *   node tests/e2e/spec-board-lineage.mjs  # optional, before cleanup
 *   node scripts/cleanup-owned-delivery.mjs
 *
 * Output: omp-spec-kit-onboarding.mp4 in a new %TEMP%/omp-spec-video-<id> directory.
 * The printed output directory is not removed by contour cleanup.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { browserLogin } from "./lib/browser.mjs";
import { ADMIN_PASSWORD, APP_NAME } from "./lib/bootstrap.mjs";
import { createYouTrackAdmin, withTemporaryPermanentToken } from "./lib/youtrack.mjs";
import {
  EXT_TENANT,
  EXT_USERS,
  EXT_YT_HOST_URL,
  ensureExtYoutrack,
  extAdmin,
  extBindBody,
} from "./lib/idp-fixture.mjs";
import { compose, SERVICE_URL } from "./lib/compose.mjs";
import { safeDockerEnvironment } from "./lib/owned-contour.mjs";
import { dogfoodFixtureSlugs, guardDogfoodMcp, prepareDogfoodVideo, protectDogfoodBrowser, verifyDogfoodTarget, verifyDogfoodUrl } from "./lib/dogfood-video-context.mjs";
import { seedDeliveryDemo } from "../helpers/delivery-demo.mjs";
import { projectDogfoodFixture } from "./lib/dogfood-projection.mjs";
import { provisionSpecProjection } from "../../skills/spec-stack-setup/provision-spec.mjs";
import { cardKey } from "../../src/adapters/youtrack-projection.js";
import { assertDogfoodLineage } from "./lib/dogfood-lineage.mjs";
import { concatDogfoodVideo } from "./lib/dogfood-video-output.mjs";

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
let VIDEO;
let VIDEO_SPECS;
let OUT;
let APP_ZIP_PATH;
const EXT_REPO_URL = "git://spec-git/acme-specs.git";
const EXT_REPO_PATH = "/srv/git/acme-specs.git";
const basicAuth = `Basic ${Buffer.from(`admin:${ADMIN_PASSWORD}`).toString("base64")}`;
const log = (msg) => console.log(`\x1b[35m[video]\x1b[0m ${msg}`);

const VP = { width: 1600, height: 900 };

/**
 * Synthetic pointer is invisible in recordings — draw our own: a red dot
 * that follows real mousemove events (CDP-dispatched, so iframes get them
 * too) plus a ripple on mousedown. Hides after a beat of inactivity so a
 * stale dot never lingers over the wrong frame.
 */
const CURSOR_JS = `(() => {
  let lastMove = 0;
  const ensure = () => {
    if (!document.body) return;
    let c = document.getElementById("__vc");
    if (!c) {
      c = document.createElement("div");
      c.id = "__vc";
      c.style.cssText = "position:fixed;z-index:2147483647;left:-60px;top:-60px;width:16px;height:16px;border-radius:50%;background:rgba(255,70,70,.92);border:2px solid #fff;box-shadow:0 1px 6px rgba(0,0,0,.6);pointer-events:none;transition:opacity .25s";
      document.body.appendChild(c);
      const s = document.createElement("style");
      s.textContent = "@keyframes __vr{from{transform:scale(.5);opacity:.95}to{transform:scale(2.4);opacity:0}}";
      document.head.appendChild(s);
      addEventListener("mousemove", (e) => {
        lastMove = Date.now();
        c.style.opacity = "1";
        c.style.left = (e.clientX - 10) + "px";
        c.style.top = (e.clientY - 10) + "px";
      }, true);
      addEventListener("mousedown", (e) => {
        const r = document.createElement("div");
        r.style.cssText = "position:fixed;z-index:2147483647;left:" + (e.clientX - 12) + "px;top:" + (e.clientY - 12) + "px;width:24px;height:24px;border-radius:50%;border:3px solid rgba(80,170,255,.95);pointer-events:none;animation:__vr .55s ease-out forwards";
        document.body.appendChild(r);
        setTimeout(() => r.remove(), 650);
      }, true);
    }
  };
  setInterval(ensure, 250);
})();`;

async function newRecording(browser, name) {
  const dir = path.join(OUT, name);
  await mkdir(dir);
  const context = await browser.newContext({ viewport: VP, recordVideo: { dir, size: VP }, acceptDownloads: true });
  await protectDogfoodBrowser(context, VIDEO);
  await context.addInitScript(CURSOR_JS);
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  await page.waitForTimeout(1_500); // headed window needs a beat to reach full size
  return { context, page, dir };
}

async function titleCard(page, title, sub = "", ms = 2600) {
  await page.setContent(`<body style="margin:0;font-family:system-ui"><div style="position:fixed;inset:0;background:#0b0e14;color:#e8ecf1;display:flex;flex-direction:column;align-items:center;justify-content:center">
    <div style="font-size:44px;font-weight:700;letter-spacing:-0.5px;max-width:1300px;text-align:center">${title}</div>
    ${sub ? `<div style="font-size:22px;color:#9aa4b2;margin-top:18px;max-width:1100px;text-align:center">${sub}</div>` : ""}
  </div></body>`);
  await page.waitForTimeout(ms);
}

/**
 * Quest log, top-left: the persona's plan and where they are in it.
 * Re-created after every navigation (DOM wipes) — call again on step change.
 */
async function questLog(page, goal, steps, current) {
  await page.evaluate(({ goal, steps, current }) => {
    let el = document.getElementById("dogfood-quest");
    if (!el && document.body) {
      el = document.createElement("div");
      el.id = "dogfood-quest";
      el.style.cssText = "position:fixed;right:18px;top:18px;z-index:2147483647;background:rgba(10,13,18,.93);color:#fff;font:500 15px/1.5 system-ui;padding:14px 20px;border-radius:10px;border-left:4px solid #4da3ff;min-width:310px;box-shadow:0 4px 18px rgba(0,0,0,.45);pointer-events:none";
      document.body.appendChild(el);
    }
    if (!el) return;
    el.innerHTML =
      `<div style="font-weight:700;font-size:13px;letter-spacing:.08em;color:#6fb4ff;text-transform:uppercase;margin-bottom:9px">${goal}</div>` +
      steps.map((s, i) =>
        `<div style="margin:4px 0;opacity:${i === current ? 1 : i < current ? 0.6 : 0.38};${i === current ? "font-weight:600" : ""}">` +
        `${i < current ? '<span style="color:#5fd98a">✓</span>' : i === current ? '<span style="color:#6fb4ff">▶</span>' : '<span style="color:#889">○</span>'} ${s}</div>`
      ).join("");
  }, { goal, steps, current });
}

/** The quest box sits top-right — the same corner YouTrack uses for action
 *  buttons ("Add app"), dropdown menus and card headers. Hide it while a
 *  beat clicks through that zone; navigation wipes it anyway. */
async function questOverlay(page, visible) {
  await page.evaluate((v) => {
    const el = document.getElementById("dogfood-quest");
    if (el) el.style.display = v ? "" : "none";
  }, visible);
}

let lastCap = "";
async function caption(page, text) {
  lastCap = text;
  await page.evaluate((t) => {
    let el = document.getElementById("dogfood-caption");
    if (!el) {
      el = document.createElement("div");
      el.id = "dogfood-caption";
      el.style.cssText =
        "position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:rgba(10,12,16,.92);color:#fff;font:600 19px/1.45 system-ui;padding:13px 28px;text-align:center;border-top:2px solid #4da3ff;pointer-events:none";
      document.body.appendChild(el);
      const st = document.createElement("style");
      st.id = "dogfood-caption-style";
      st.textContent = "@keyframes dogfoodCapWord{from{opacity:0;transform:translateY(7px) scale(.92)}to{opacity:1;transform:none}}";
      document.head.appendChild(st);
    }
    const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const lines = Array.isArray(t) ? t : [t];
    // Reels-style: words pop in one by one, fast enough to read along.
    let w = 0;
    el.innerHTML = lines.map((line, li) =>
      `<div style="${li === 0 ? "" : "font-weight:500;font-size:16.5px;color:#b8c4d4;margin-top:4px"}">` +
      String(line).split(/\s+/).filter(Boolean).map((word) =>
        `<span style="opacity:0;display:inline-block;animation:dogfoodCapWord .2s ${(w++) * 0.075}s forwards">${esc(word)}</span>`
      ).join(" ") +
      `</div>`
    ).join("");
  }, text);
}

/** Smooth glide of the visible cursor to the element's centre; returns the point. */
async function glide(page, loc) {
  await loc.scrollIntoViewIfNeeded().catch(() => {});
  const box = await loc.boundingBox().catch(() => null);
  if (!box) return null;
  const pt = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(pt.x, pt.y, { steps: 30 });
  await page.waitForTimeout(450);
  return pt;
}

/** Click at the point the cursor glided to — mouse.down/up, no Playwright
 *  internal move, so the pointer only ever travels A→B on camera. */
async function press(page, pt) {
  if (!pt) return;
  await page.mouse.down();
  await page.waitForTimeout(70);
  await page.mouse.up();
}

/** Visible click: glide, flash the target, click, settle. Throws when the
 *  target has no box — silent misses hid the admin-nav bug. */
async function vclick(page, loc, { settle = 500, optional = false } = {}) {
  const pt = await glide(page, loc);
  if (!pt && !optional) throw new Error("vclick: target has no bounding box");
  await loc.evaluate((el) => {
    el.style.outline = "3px solid #50aaff";
    el.style.outlineOffset = "2px";
    setTimeout(() => { el.style.outline = ""; el.style.outlineOffset = ""; }, 900);
  }).catch(() => {});
  await press(page, pt);
  await page.waitForTimeout(settle);
}

/** Visible typing: glide, click to focus, keystroke-per-keystroke input.
 *  `hint` pins a "где взять" tooltip above the field while typing. */
async function vtype(page, loc, text, { delay = 80, hint } = {}) {
  const pt = await glide(page, loc);
  const base = lastCap;
  if (hint) await caption(page, [...(Array.isArray(base) ? base : [base]), `поле — где взять: ${hint}`]);
  await press(page, pt);
  await loc.pressSequentially(text, { delay });
  await page.waitForTimeout(350);
  if (hint) await caption(page, base);
}

async function frameWith(page, selector, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      if (await frame.locator(selector).count().catch(() => 0)) return frame;
    }
    await page.waitForTimeout(800);
  }
  throw new Error(`frame with ${selector} did not render`);
}

function mcpTransportFromSnippet(snippet) {
  const server = snippet.mcpServers["omp-spec-kit"];
  const url = new URL(server.url);
  if (url.hostname === "spec-registryd") {
    url.hostname = "127.0.0.1";
    url.port = new URL(SERVICE_URL).port;
  }
  assert.equal(url.origin, SERVICE_URL, "MCP snippet must address this run's registry service");
  assert.equal(url.pathname, "/mcp");
  verifyDogfoodUrl(VIDEO, url);
  return new StreamableHTTPClientTransport(url, { requestInit: { headers: server.headers } });
}
async function mcpCallWithSnippet(snippet, toolName, args) {
  const transport = mcpTransportFromSnippet(snippet);
  const client = guardDogfoodMcp(new Client({ name: "dogfood-video", version: "1.0.0" }, { capabilities: {} }), VIDEO);
  await client.connect(transport);
  try {
    const tools = await client.listTools();
    const result = await client.callTool({ name: toolName, arguments: args });
    return { tools: tools.tools.length, result };
  } finally {
    await client.close();
  }
}

async function mcpSession(snippet) {
  const transport = mcpTransportFromSnippet(snippet);
  const client = guardDogfoodMcp(new Client({ name: "dogfood-video-agent", version: "1.0.0" }, { capabilities: {} }), VIDEO);
  await client.connect(transport);
  return client;
}

/** Terminal-styled page: real MCP calls shown as a live agent session. */
async function termInit(page, subtitle) {
  await page.setContent(`<body style="margin:0;background:#0b0e14;font-family:ui-monospace,Consolas,monospace">
    <div style="max-width:1180px;margin:70px auto;background:#0d1117;border:1px solid #2a3140;border-radius:12px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.5)">
      <div style="background:#161b24;padding:11px 18px;color:#8b93a5;font-size:13.5px;display:flex;gap:8px;align-items:center">
        <span style="width:11px;height:11px;border-radius:50%;background:#ff5f57;display:inline-block"></span>
        <span style="width:11px;height:11px;border-radius:50%;background:#febc2e;display:inline-block"></span>
        <span style="width:11px;height:11px;border-radius:50%;background:#28c840;display:inline-block"></span>
        <span style="margin-left:10px">${subtitle}</span>
      </div>
      <div id="term" style="padding:22px 26px;color:#d6deeb;font-size:15.5px;line-height:1.75;min-height:640px"></div>
    </div></body>`);
}

async function termCmd(page, cmd, note) {
  if (note) {
    await page.evaluate((n) => {
      const el = document.createElement("div");
      el.style.color = "#6a737d";
      el.style.marginTop = "10px";
      el.textContent = `# ${n}`;
      document.getElementById("term").appendChild(el);
    }, note);
    await page.waitForTimeout(500);
  }
  await page.evaluate(async (c) => {
    const el = document.createElement("div");
    el.innerHTML = `<span style="color:#4da3ff">$&nbsp;</span><span style="color:#7ee787"></span>`;
    const span = el.querySelector("span:last-child");
    document.getElementById("term").appendChild(el);
    for (const ch of c) {
      span.textContent += ch;
      await new Promise((r) => setTimeout(r, 40));
    }
  }, cmd);
  await page.waitForTimeout(300);
}

async function termOut(page, lines, color = "#8b93a5") {
  await page.evaluate(({ lines, color }) => {
    for (const t of lines) {
      const el = document.createElement("div");
      el.style.color = color;
      el.style.whiteSpace = "pre-wrap";
      el.textContent = t;
      document.getElementById("term").appendChild(el);
    }
  }, { lines, color });
  await page.waitForTimeout(900);
}

/* ── Agent IDE surface ────────────────────────────────────────────────
 * A Claude-Code-like coding agent: file tree + editor + chat. Every tool
 * call rendered here is a REAL call — the page is a shell, the work is
 * done by the actual MCP session and YouTrack REST underneath. */

async function agentInit(page, subtitle) {
  await page.setContent(`<body style="margin:0;background:#0b0e14;font-family:system-ui">
    <div style="position:fixed;inset:0;display:flex;flex-direction:column">
      <div style="background:#161b24;padding:10px 20px;color:#8b93a5;font-size:13.5px;display:flex;gap:8px;align-items:center;border-bottom:1px solid #2a3140">
        <span style="width:11px;height:11px;border-radius:50%;background:#ff5f57;display:inline-block"></span>
        <span style="width:11px;height:11px;border-radius:50%;background:#febc2e;display:inline-block"></span>
        <span style="width:11px;height:11px;border-radius:50%;background:#28c840;display:inline-block"></span>
        <span style="margin-left:12px">${subtitle}</span>
      </div>
      <div style="flex:1;display:flex;min-height:0">
        <div id="files" style="width:210px;border-right:1px solid #2a3140;padding:14px 12px;font:13px/1.9 ui-monospace,Consolas,monospace;color:#8b93a5"></div>
        <div id="editor" style="flex:1;padding:14px 20px;font:12.5px/1.6 ui-monospace,Consolas,monospace;color:#c9d4e3;overflow:hidden;white-space:pre-wrap"></div>
      </div>
      <div id="chat" style="height:46%;border-top:1px solid #2a3140;padding:14px 22px;overflow:hidden;font-size:14.5px;line-height:1.65;color:#d6deeb"></div>
      <div style="border-top:1px solid #2a3140;padding:10px 22px;display:flex;gap:10px;align-items:center">
        <span style="color:#4da3ff;font-family:ui-monospace,monospace">&gt;</span>
        <span id="input" style="font-family:ui-monospace,monospace;color:#e8ecf1;font-size:14px"></span>
        <span style="color:#4da3ff;animation:__blink 1s steps(1) infinite">▌</span>
      </div>
    </div>
    <style>@keyframes __blink{50%{opacity:0}}</style></body>`);
  await page.evaluate(() => {
    const files = document.getElementById("files");
    for (const f of ["acme-portal/", "  .mcp.json", "  src/", "  package.json", "  README.md"]) {
      const el = document.createElement("div");
      el.textContent = f;
      if (f.includes(".mcp.json")) el.style.cssText = "color:#e8ecf1;background:#1c2433;border-radius:5px;padding:0 6px;margin-left:-6px";
      files.appendChild(el);
    }
  });
}

/** Renders a file in the editor pane (syntax-tinted JSON). */
async function agentShowFile(page, name, content) {
  await page.evaluate(({ name, content }) => {
    document.getElementById("editor").innerHTML =
      `<div style="color:#6b7688;font-size:12px;margin-bottom:8px;border-bottom:1px solid #2a3140;padding-bottom:6px">${name} — workspace</div>` +
      content.replace(/&/g, "&amp;").replace(/</g, "&lt;")
        .replace(/"([^"]+)":/g, '<span style="color:#7ee787">"$1"</span>:')
        .replace(/: "([^"]*)"/g, ': <span style="color:#a5d6ff">"$1"</span>');
  }, { name, content });
  await page.waitForTimeout(600);
}

function chatBlock(who, html) {
  const styles = {
    user: "background:#182236;border:1px solid #2d4266;border-radius:10px;padding:8px 14px;margin:8px 0;color:#dce7f7",
    agent: "background:#121a18;border:1px solid #2a4a3c;border-radius:10px;padding:8px 14px;margin:8px 0;color:#d3e8dc",
    sys: "color:#6b7688;font-family:ui-monospace,monospace;font-size:12.5px;margin:6px 0",
    tool: "font-family:ui-monospace,Consolas,monospace;font-size:12.5px;color:#9db4d0;border-left:2px solid #35507a;padding:4px 12px;margin:6px 0;white-space:pre-wrap",
  };
  return `<div style="${styles[who]}">${html}</div>`;
}

async function agentAppend(page, who, html) {
  const block = chatBlock(who, html);
  await page.evaluate((markup) => {
    const el = document.createElement("div");
    el.innerHTML = markup;
    const node = el.firstChild;
    document.getElementById("chat").appendChild(node);
    node.scrollIntoView({ block: "end" });
  }, block);
  await page.waitForTimeout(700);
}

/** Types the user's prompt into the input line, then sends it. */
async function agentPrompt(page, text) {
  await page.evaluate(async (t) => {
    const input = document.getElementById("input");
    for (const ch of t) {
      input.textContent += ch;
      await new Promise((r) => setTimeout(r, 26));
    }
    await new Promise((r) => setTimeout(r, 500));
    input.textContent = "";
  }, text);
  await agentAppend(page, "user", `<b>Вы:</b> ${text.replace(/</g, "&lt;")}`);
}

/**
 * Finds the user's CURRENT password off-camera: bootstrap-provisioned users
 * rotate to `<password>b` on their first browser login (forced change), so
 * the plain value shows a visible "incorrect" frame when tried first.
 * If neither works yet, a warm-up login consumes the rotation off-camera.
 */
async function currentPassword(browser, login, password, baseUrl) {
  const probe = async (candidate) => {
    const r = await fetch(`${baseUrl}/api/users/me?fields=login`, {
      headers: { authorization: `Basic ${Buffer.from(`${login}:${candidate}`).toString("base64")}` },
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    return r && r.ok;
  };
  if (await probe(`${password}b`)) return `${password}b`;
  if (await probe(password)) {
    // Consume a pending rotation off-camera if there is one. Provisioned
    // users carry passwordChangeRequired; the wizard-created admin does
    // not, so re-probe afterwards and return whichever value truly works.
    const ctx = await browser.newContext();
    await protectDogfoodBrowser(ctx, VIDEO);
    const warm = await ctx.newPage();
    await browserLogin(warm, login, password, baseUrl).catch(() => {});
    await ctx.close();
    return (await probe(`${password}b`)) ? `${password}b` : password;
  }
  return password;
}

/** On-camera login — the viewer watches credentials being typed. */
async function vLogin(page, login, password, baseUrl, whoLine, quest = null) {
  await caption(page, whoLine);
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" }); // YouTrack redirects to /login itself
  if (quest) await questLog(page, quest.goal, quest.steps, quest.current); // DOM wiped by goto — re-inject
  const user = page.locator("#username, input[name='username']").first();
  await user.waitFor({ state: "visible", timeout: 30_000 });
  await page.mouse.move(VP.width / 2, VP.height * 0.55, { steps: 25 }); // cursor drifts on-screen instead of spawning at 0,0
  await page.waitForTimeout(700);
  await vtype(page, user, login);
  await vtype(page, page.locator("#password, input[name='password']").first(), password, { delay: 70 });
  await vclick(page, page.getByRole("button", { name: /log in/i }).first(), { settle: 1_000 });
  await page.waitForTimeout(2_500);
  if (page.url().includes("/hub/auth/restore")) {
    // Forced rotation shouldn't appear (probed off-camera) — handle if it
    // does: YouTrack demands a NEW password, so rotate to `<pw>b` like the
    // bootstrap helper does, then log in again if no session was granted.
    const rotated = `${password}b`;
    await vtype(page, page.locator("#password"), rotated);
    await vtype(page, page.locator("#passwordRepeat"), rotated);
    await vclick(page, page.getByRole("button", { name: /change password/i }).first(), { settle: 4_000 });
    const granted = await page.evaluate(() => Object.keys(localStorage).some((k) => k.endsWith("-token"))).catch(() => false);
    if (!granted) {
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      const u2 = page.locator("#username, input[name='username']").first();
      await u2.waitFor({ state: "visible", timeout: 30_000 });
      await vtype(page, u2, login);
      await vtype(page, page.locator("#password, input[name='password']").first(), rotated, { delay: 70 });
      await vclick(page, page.getByRole("button", { name: /log in/i }).first(), { settle: 2_500 });
    }
  }
  // First-ever login lands on /welcome with the JetBrains survey — the
  // session token is not stored until it's dismissed and the app loads.
  // The survey renders a beat late, so retry the dismissal in the poll.
  const deadline = Date.now() + 30_000;
  for (;;) {
    const authed = await page.evaluate(() => Object.keys(localStorage).some((k) => k.endsWith("-token"))).catch(() => false);
    if (authed) break;
    if (Date.now() > deadline) throw new Error(`visible login failed for ${login}`);
    await dismissSurveys(page);
    await page.waitForTimeout(800);
  }
  if (quest) await questLog(page, quest.goal, quest.steps, quest.current);
  if (lastCap) await caption(page, lastCap); // SPA navigation wiped it — restore
  await page.mouse.move(VP.width * 0.5, VP.height * 0.45, { steps: 20 }); // respawn the cursor on the new page
  await page.waitForTimeout(2_000); // let the post-login SPA settle
}

/**
 * JetBrains' first-login survey ("Tell us a bit about yourself") blocks the
 * UI in every fresh browser profile — a person would close it, so we do:
 * visible click on the corner ✕, Escape as fallback.
 */
async function dismissSurveys(page) {
  const survey = page.getByText(/tell us a bit about yourself/i).first();
  if (!(await survey.isVisible().catch(() => false))) return false;
  await caption(page, "Опрос JetBrains при первом входе — закрываем крестиком");
  // Walk up from the heading to the white card, click the corner ✕ by coords.
  const corner = await survey.evaluate((el) => {
    let n = el;
    for (let i = 0; i < 8 && n.parentElement; i += 1) {
      const r = n.parentElement.getBoundingClientRect();
      if (r.width > window.innerWidth * 0.75 || r.height > window.innerHeight * 0.8) break;
      n = n.parentElement;
    }
    const r = n.getBoundingClientRect();
    return { x: r.x + r.width - 26, y: r.y + 40 };
  }).catch(() => null);
  if (corner) {
    await page.mouse.move(corner.x, corner.y, { steps: 20 });
    await page.waitForTimeout(450);
    await page.mouse.click(corner.x, corner.y);
    await page.waitForTimeout(900);
    if (!(await survey.isVisible().catch(() => false))) return true;
  }
  const xBtn = page.locator('button[aria-label*="lose" i], button[title*="lose" i]').first();
  if (await xBtn.isVisible().catch(() => false)) {
    await vclick(page, xBtn, { settle: 600 }).catch(() => {});
    if (!(await survey.isVisible().catch(() => false))) return true;
  }
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);
  return !(await survey.isVisible().catch(() => false));
}

/** Creates the first issue through the UI — a clean YouTrack has none.
 *  Issues → New issue button → summary → Create. */
/** Navigates the way a person does: sidebar Issues → click the issue row. */
async function openIssue(page, idReadable, cap, quest = null) {
  await caption(page, cap);
  if (await dismissSurveys(page)) await caption(page, cap);
  if (quest) await questLog(page, quest.goal, quest.steps, quest.current);
  const nav = page.getByRole("link", { name: /^Issues$/ }).first();
  if (await nav.isVisible().catch(() => false)) {
    await vclick(page, nav, { settle: 1_800 });
  }
  if (await dismissSurveys(page)) {
    await caption(page, cap);
    if (quest) await questLog(page, quest.goal, quest.steps, quest.current);
  }
  const link = page.getByRole("link", { name: idReadable, exact: true }).first();
  await link.waitFor({ state: "visible", timeout: 30_000 });
  await vclick(page, link, { settle: 2_200 });
}

/** REST helper for the customer YouTrack (admin basic auth). */
async function extRest(method, route, body) {
  verifyDogfoodUrl(VIDEO, `${EXT_YT_HOST_URL}${route}`);
  const r = await fetch(`${EXT_YT_HOST_URL}${route}`, {
    method,
    headers: { authorization: basicAuth, "content-type": "application/json", accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

/**
 * The sync projection target on the customer YouTrack: a dedicated SPEC
 * project plus the fields the projection writes (SpecId/SpecKind/etc.).
 * `spec-graph-sync --provision` tops up link types and enum values, but the
 * project and its fields are one-time admin work — exactly what a customer
 * admin does once, so it lives in pre-stage, not on camera.
 */
/** Shared setup provisioner supplies every supported SpecKind and Type. */

/** The synthetic owner accepts only the exact checked-in demo fixture.
 * seedDeliveryDemo reads every document at one snapshot, uses guided typed
 * authoring and makes an explicitly test-only review before creating tasks. */
async function seedVideoFixture(mcp, spec) {
  const call = async (name, args) => {
    const result = await mcp.callTool({ name, arguments: args });
    return result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? "{}");
  };
  let proof;
  const result = await seedDeliveryDemo({ call, project: "acme/gamma", spec, onCreated: (created) => { proof = created; } });
  assert.deepEqual(result.pendingReviews ?? [], []);
  assert.equal(proof?.spec, spec, "video fixture must be created by this run");
  VIDEO.fixtureProofs.push(proof);
  log("synthetic fixture " + spec + " reviewed by test owner (not a user approval)");
}

async function serviceRest(token, method, route, body) {
  verifyDogfoodUrl(VIDEO, `${SERVICE_URL}${route}`);
  const response = await fetch(`${SERVICE_URL}${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

/**
 * The customer's side of the story that runs in CI, not in the UI: clone the
 * specs repo and project the graph into their YouTrack (spec-graph-sync).
 * Runs off-camera with a caption — a cron job, not a person.
 */
async function runProjectionSync(extA, adminUserId, extServiceIds, reviewerToken, projectId) {
  const syncToken = (await extA.createPermanentToken({ userId: adminUserId, name: "video-sync", serviceIds: extServiceIds })).token;
  return projectDogfoodFixture({ context: VIDEO, trackerToken: syncToken, registryToken: reviewerToken, projectId });
}
async function collectVideos(dir) {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".webm")).map((f) => path.join(dir, f));
  files.sort();
  return files;
}

async function main() {
  VIDEO = await prepareDogfoodVideo();
  VIDEO.fixtureProofs = [];
  VIDEO_SPECS = dogfoodFixtureSlugs(VIDEO.owner.id);
  OUT = VIDEO.scratch;
  log(`video output (preserved after cleanup): ${VIDEO.outputFile}`);
  const zip = (await readdir(path.join(REPO_ROOT, "dist"))).filter((f) => f.startsWith(APP_NAME + "-") && f.endsWith(".zip")).sort().pop();
  assert.ok(zip, "build the app ZIP before recording");
  APP_ZIP_PATH = path.join(REPO_ROOT, "dist", zip);
  const beforeMutation = (url) => verifyDogfoodUrl(VIDEO, url);
  const admin = createYouTrackAdmin({ login: "admin", password: ADMIN_PASSWORD, beforeMutation });
  const app = await admin.appByName(APP_NAME).catch(() => null);
  assert.ok(app, "spec-graph-app must be installed on the operator YouTrack");

  // Pre-stage the tenant world so the story flows without dead air. The
  // customer YouTrack already exists — the demo shows only OUR app install.
  log("pre-staging ext YouTrack + ACME project + tenant repo");
  compose(["up", "-d", "youtrack-ext"]);
  verifyDogfoodTarget(VIDEO, "youtrack-ext");
  const ext = await ensureExtYoutrack({ logger: log, beforeMutation });
  const extA = extAdmin({ beforeMutation });
  const extProject = await extA.createProject({ name: "Acme E2E", shortName: "ACME", leaderId: (await extA.meNative()).id });
  const hubProjectId = await extA.hubProjectId("ACME");
  for (const login of ["mia", "noa", "oda"]) {
    await extA.addUserToProjectTeam({ hubProjectId, userId: ext.users[login].id });
  }
  // Clean tenant: the app must be ABSENT — the video installs the ZIP on
  // camera. The project has the customer's own backlog (nothing about
  // spec-kit) — mia just opens her normal task and the panel is there.
  const extApp = await extA.appByName(APP_NAME).catch(() => null);
  assert.equal(extApp, null, "the external fixture must not already contain the app");
  // The system-wide banner persists across runs — reset it so clip 1 shows
  // the admin enabling it from a clean slate and Mia meets it on camera.
  await extRest("POST", "/api/admin/globalSettings/appearanceSettings", { globalBanner: "", globalBannerEnabled: false });
  const seededIssues = [];
  for (const summary of ["Подготовить демонстрационную спеку", "Проверить демонстрационный граф"]) {
    const created = await extRest("POST", "/api/issues?fields=idReadable", { summary, project: { id: extProject.id } });
    assert.equal(created.status, 200, "seed issue failed: " + created.status);
    seededIssues.push(created.body.idReadable);
  }

  // This is a new repository under the verified bind mount; never reset or
  // delete a repository, including on a repeated or ambiguous run.
  verifyDogfoodTarget(VIDEO, "spec-git");
  await mkdir(VIDEO.repoPath, { mode: 0o777 });
  if (process.platform !== "win32") await chmod(VIDEO.repoPath, 0o777);
  assert.equal(await realpath(VIDEO.repoPath), VIDEO.repoPath, "tenant repository is not a real owned directory");
  const gitTarget = verifyDogfoodTarget(VIDEO, "spec-git");
  await execFileAsync("docker", ["exec", gitTarget.gitContainerId, "git", "init", "--bare",
    "--initial-branch=main", EXT_REPO_PATH], { env: safeDockerEnvironment() });

  // Vendor-side step, off-camera — binding the customer's IdP is the
  // operator's job, not the customer's. One REST call binds their YouTrack
  // AND their specs repo (server migrates it). The response carries the
  // one-time install block the admin pastes into the app settings on camera.
  const carol = await admin.findUserByLogin("carol");
  const serviceIds = [await admin.youtrackServiceId(), await admin.hubServiceId()];
  const bindRes = await withTemporaryPermanentToken(admin, { userId: carol.id, name: "video-owner", serviceIds },
    (token) => serviceRest(token, "POST", "/idp/bind", {
      ...extBindBody({ serviceToken: ext.serviceToken }),
      repo: { url: EXT_REPO_URL, token: "e2e-unused-git-daemon", branch: "main" },
    }));
  assert.equal(bindRes.status, 200, `idp/bind failed: ${JSON.stringify(bindRes.body).slice(0, 300)}`);
  assert.ok(bindRes.body?.install?.serviceBridgeToken, "idp/bind returned no install block");
  assert.ok(bindRes.body?.repos?.["acme/gamma"]?.migrated?.commit, `repo bind did not migrate: ${JSON.stringify(bindRes.body?.repos)}`);
  const install = { serviceUrl: bindRes.body.install.serviceUrl, bridgeToken: bindRes.body.install.serviceBridgeToken };

  // The SPEC projection target exists on any real customer instance once
  // the sync is adopted — project + fields are plain admin REST work.
  const projectionProject = await provisionSpecProjection(extA);
  const specHub = (await extRest("GET", "/hub/api/rest/projects?query=SPEC&fields=id,key,name")).body?.projects?.find((p) => p.key === "SPEC");
  if (!specHub) throw new Error("SPEC Hub project was not provisioned");
  for (const login of ["mia", "noa"]) await extA.addUserToProjectTeam({ hubProjectId: specHub.id, userId: ext.users[login].id });

  // An explicit synthetic owner reviews only newly-created, exact demo
  // fixtures inside this fresh contour. This is never a real user decision.
  const extServiceIds = [await extA.youtrackServiceId(), await extA.hubServiceId()];
  const reviewer = await extA.createUser({ login: "video-fixture-owner", password: "FixtureOwner!2026", email: "video-fixture-owner@example.invalid" });
  await extA.addUserToGroup(ext.groups["ext-spec-users"].id, reviewer.id);
  await extA.addUserToGroup(ext.groups["ext-spec-owners"].id, reviewer.id);
  const reviewerToken = (await extA.createPermanentToken({ userId: reviewer.id, name: "video-fixture-owner", serviceIds: extServiceIds })).token;
  const reviewerSnippet = { mcpServers: { "omp-spec-kit": { url: SERVICE_URL + "/mcp",
    headers: { Authorization: "Bearer " + reviewerToken, "X-Spec-Idp": EXT_TENANT } } } };
  const fixtureMcp = await mcpSession(reviewerSnippet);
  try {
    await seedVideoFixture(fixtureMcp, VIDEO_SPECS.existing);
  } finally {
    await fixtureMcp.close();
  }
  const browser = await chromium.launch({ channel: "chrome", headless: false, slowMo: 160 });
  const parts = [];
  try {
    // ══ Part 1 — install the app ZIP into the customer's own YouTrack ════
    {
      const { context, page, dir } = await newRecording(browser, "01-admin");
      await titleCard(page, "omp-spec-kit — подключаем к своему YouTrack", "Свой YouTrack + ZIP из релиза — ставится за пару минут", 3800);

      // Show the status of the verified, already bootstrapped run-owned stack.
      {
        // Child processes inherit this shell's proxy env — strip it so the
        // curls we show hit localhost directly (same as a plain terminal).
        const noProxyEnv = { ...process.env, HTTP_PROXY: "", HTTPS_PROXY: "", http_proxy: "", https_proxy: "" };
        const { stdout: psTable } = compose(["ps", "--format", "table {{.Service}}\\t{{.Status}}\\t{{.Ports}}"]);
        const ytCode = (await execFileAsync("curl", ["-s", "-o", "NUL", "-w", "%{http_code}", EXT_YT_HOST_URL], { env: noProxyEnv }).catch(() => ({ stdout: "000" }))).stdout.trim();
        const svcCode = (await execFileAsync("curl", ["-s", "-o", "NUL", "-w", "%{http_code}", `${SERVICE_URL}/mcp`], { env: noProxyEnv }).catch(() => ({ stdout: "000" }))).stdout.trim();
        const gitProof = verifyDogfoodTarget(VIDEO, "spec-git");
        const gitRefs = (await execFileAsync("docker", ["exec", gitProof.gitContainerId, "git",
          "--git-dir=" + EXT_REPO_PATH, "show-ref"], { env: safeDockerEnvironment() })).stdout;
        await termInit(page, "terminal — проверяем изолированный стенд");
        await page.waitForTimeout(600); // setContent wiped the cursor element — let the injector respawn
        await caption(page, [
          "Стенд — локальный docker-compose: YouTrack, git с спеками, сервис реестра",
          "Проверяем подготовленный контур этой записи",
        ]);
        await termCmd(page, "cd tests/e2e", "стек описан одним compose.yml — работаем из его директории");
        await termCmd(page, "docker compose -p " + VIDEO.owner.project + " ps", "проверяем отдельный контур этой записи");
        await termOut(page, psTable.trimEnd().split("\n"));
        await termOut(page, ["# youtrack — внутренний IdP сервиса (авторизация), youtrack-ext — демо-инстанс из демо"], "#6a737d");
        await termCmd(page, `curl -s -o NUL -w "%{http_code}" ${EXT_YT_HOST_URL}`, "YouTrack отвечает на выделенном порту?");
        await termOut(page, [`${ytCode}   ← YouTrack на ${EXT_YT_HOST_URL}`], ytCode === "200" ? "#5fd98a" : "#ff7a7a");
        await termCmd(page, `curl -s -o NUL -w "%{http_code}" ${SERVICE_URL}/mcp`, "реестр отвечает на выделенном порту? /mcp ждёт POST");
        await termOut(page, [`${svcCode}   ← spec-registryd на ${SERVICE_URL}`], svcCode === "405" || svcCode === "200" ? "#5fd98a" : "#ff7a7a");
        await termCmd(page, "docker exec " + gitProof.gitContainerId.slice(0, 12) + " git --git-dir=" + EXT_REPO_PATH + " show-ref", "Git не публикует порт на хост; читаем refs внутри контейнера");
        await termOut(page, gitRefs.trimEnd().split("\n"));
        await termOut(page, [
          "✓ отдельный контур отвечает: YouTrack и реестр на выделенных портах, Git внутри сети",
        ], "#5fd98a");
        await page.waitForTimeout(1_600);
      }

      const adminQuest = {
        goal: "Часть 1 · Подключение omp-spec-kit к YouTrack",
        steps: ["Войти под администратором", "Скачать ZIP с релиза на GitHub", "Apps → Add app → Upload ZIP", "serviceUrl + bridgeToken — выдал сервис при привязке", "Включить для проекта ACME", "Системный баннер-подсказка"],
      };
      const extAdminPw = await currentPassword(browser, "admin", ADMIN_PASSWORD, EXT_YT_HOST_URL);
      await vLogin(page, "admin", extAdminPw, EXT_YT_HOST_URL, "Входим под администратором — приложения ставит админ", { ...adminQuest, current: 0 });
      await dismissSurveys(page);

      // Where the ZIP comes from: the public GitHub release of omp-spec-kit.
      // Show the latest release tag + the app asset, and really download it —
      // the customer gets exactly this file, not a hand-built artifact.
      await questLog(page, adminQuest.goal, adminQuest.steps, 1);
      await caption(page, [
        "Откуда берётся ZIP: релизы omp-spec-kit на GitHub",
        "github.com/stgmt/omp-spec-kit/releases/latest — открываем",
      ]);
      await page.goto("https://github.com/stgmt/omp-spec-kit/releases/latest", { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(3_500); // GitHub hydrates the release card lazily
      await questLog(page, adminQuest.goal, adminQuest.steps, 1);
      const zipAsset = page.locator('a[href*="spec-graph-app"][href$=".zip"]').first();
      // Assets live in a lazy include-fragment — scroll to it, expand if needed.
      for (let i = 0; i < 8 && !(await zipAsset.count()); i++) {
        await page.mouse.move(780, 500);
        await page.mouse.wheel(0, 450);
        await page.waitForTimeout(900);
      }
      if (!(await zipAsset.count())) {
        const summary = page.locator("details summary, details .Details-content--title, summary:has-text('Assets')").filter({ hasText: /assets/i }).first();
        if (await summary.count()) await summary.click().catch(() => {});
      }
      await zipAsset.waitFor({ state: "visible", timeout: 30_000 });
      await zipAsset.scrollIntoViewIfNeeded().catch(() => {});
      await caption(page, [
        "Релизы omp-spec-kit → Assets → spec-graph-app-*.zip — на проде файл берут отсюда",
        "В записи ставим свежую сборку из dist/ — на шаг новее опубликованного релиза",
      ]);
      const zipBox = await zipAsset.boundingBox().catch(() => null);
      if (zipBox) {
        await page.mouse.move(zipBox.x + zipBox.width / 2, zipBox.y + zipBox.height / 2, { steps: 30 });
        await page.waitForTimeout(1_400);
      }
      const [dl] = await Promise.all([
        page.waitForEvent("download", { timeout: 15_000 }).catch(() => null),
        zipAsset.click().catch(() => {}),
      ]);
      await page.waitForTimeout(2_200); // let Chrome's download bubble be seen
      if (dl) log(`github release asset downloaded: ${dl.suggestedFilename()}`);
      await page.goto(EXT_YT_HOST_URL + "/", { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(1_800);
      await dismissSurveys(page);
      await questLog(page, adminQuest.goal, adminQuest.steps, 2);
      await caption(page, [
        "Меню Administration → раздел Apps — сюда ставятся приложения",
        "Add app → Upload ZIP — выбираем ZIP, который только что скачали с релиза",
      ]);
      await vclick(page, page.locator('div[data-test="ring-dropdown administration"]'), { settle: 1_200 });
      await vclick(page, page.locator('a[href*="admin/apps"]').first(), { settle: 2_000 });
      await caption(page, [
        `Upload ZIP → ${APP_ZIP_FILE} — обычный системный диалог выбора файла`,
        "После загрузки YouTrack сам открывает карточку приложения",
      ]);
      // The Add-app button and its dropdown live top-right — exactly under
      // the quest box. Hide it for the upload beat so the install is seen.
      await questOverlay(page, false);
      await vclick(page, page.getByRole("button", { name: /add app/i }).first(), { settle: 800 });
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser", { timeout: 15_000 }),
        vclick(page, page.getByRole("button", { name: /upload zip file/i }).first(), { settle: 200 }),
      ]);
      await chooser.setFiles(APP_ZIP_PATH);
      // The "is uploaded!" toast text is not reliable across versions — the
      // card selection (?selected=<appId>) is the durable confirmation.
      await page.waitForURL(/[?&]selected=\d+-/, { timeout: 60_000 });
      await page.waitForTimeout(2_000); // let the opened card be seen
      await questOverlay(page, true);
      await caption(page, [
        "Карточка Spec Service открылась — приложение установлено. Теперь настройки",
        "Вкладка Settings — два поля из install-блока, который сервис показал один раз при привязке YouTrack",
      ]);
      await questLog(page, adminQuest.goal, adminQuest.steps, 3);
      const settingsTab = page.locator('a[data-test="ring-link"], button[data-test="ring-link"]').filter({ hasText: /^Settings/ }).first();
      await vclick(page, settingsTab, { settle: 1_200 });
      await vtype(page, page.locator('input[name="serviceUrl"]'), install.serviceUrl, { delay: 40, hint: "адрес spec-registryd — из install-блока при привязке IdP" });
      await vtype(page, page.locator('input[name="serviceBridgeToken"]'), install.bridgeToken, { delay: 20, hint: "bridge-секрет приложение↔сервис — не юзерский токен; показывается один раз" });
      await vclick(page, page.getByRole("button", { name: /^save$/i }).first(), { settle: 1_200 });
      await questLog(page, adminQuest.goal, adminQuest.steps, 4);
      await caption(page, [
        "Вкладка Projects → Manage projects — включаем приложение для ACME",
        "Без этого виджет не появится в задачах проекта",
      ]);
      const projectsTab = page.locator('a[data-test="ring-link"], button[data-test="ring-link"]').filter({ hasText: /^Projects/ }).first();
      await vclick(page, projectsTab, { settle: 1_200 });
      await vclick(page, page.locator('[data-test="manage-ptojects"]'), { settle: 900 });
      const dlg = page.locator('[role="dialog"], [data-test="ring-dialog-container"]').filter({ hasText: /manage projects/i }).first();
      await dlg.waitFor({ state: "visible", timeout: 15_000 });
      const acmeRow = dlg.locator("button, [role='checkbox'], li, label").filter({ hasText: /Acme E2E/i }).first();
      await vclick(page, (await acmeRow.boundingBox()) ? acmeRow : dlg.getByText(/Acme E2E/i).first(), { settle: 400 });
      await vclick(page, dlg.locator('[data-test="ok-button"], button:has-text("Save")').first(), { settle: 1_200 });
      await questLog(page, adminQuest.goal, adminQuest.steps, 5);
      await caption(page, [
        "Опционально: нативный системный баннер YouTrack — подсказка всей команде",
        "Включает админ в Global Settings — API уведомлений у приложений нет, делается вручную",
      ]);
      await page.goto(`${EXT_YT_HOST_URL}/admin/settings`, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(5_000);
      const bannerCb = page.locator('input[ng-model="settings.appearanceSettings.globalBannerEnabled"]');
      await bannerCb.waitFor({ state: "attached", timeout: 30_000 });
      // The ring checkbox input is visually hidden (zero-layout box) — glide
      // to the section label for the camera, then DOM-click the input; a real
      // mouse press lands on the icon overlay and never reaches it.
      const bannerRowLabel = page.getByText("System-wide banner", { exact: true }).first();
      await bannerRowLabel.scrollIntoViewIfNeeded().catch(() => {});
      await page.waitForTimeout(800);
      // Idempotent: a previous recording may have left the banner enabled —
      // click only when it is off, else the toggle disables it on camera.
      let bannerDirty = false;
      if (!(await bannerCb.isChecked().catch(() => false))) {
        await glide(page, bannerRowLabel).catch(() => {});
        await bannerCb.evaluate((el) => el.click());
        await page.waitForTimeout(1_200);
        bannerDirty = true;
      }
      const bannerTa = page.locator('textarea[ng-model="settings.appearanceSettings.globalBanner"]');
      await bannerTa.waitFor({ state: "visible", timeout: 15_000 });
      const bannerText = "Spec Service подключён — настройте ИИ-агентов: главное меню → Spec Service";
      // pressSequentially appends — re-recordings must clear the field first.
      if ((await bannerTa.inputValue()) !== bannerText) {
        await bannerTa.fill("");
        await vtype(page, bannerTa, bannerText, { delay: 18 });
        bannerDirty = true;
      }
      // Global Settings renders Save only while the form is dirty — an
      // already-configured banner (re-recording) shows no button at all.
      if (bannerDirty) {
        const saves = page.getByRole("button", { name: /^save$/i });
        let saveBtn = null;
        for (let i = 0; i < await saves.count(); i++) {
          if (await saves.nth(i).boundingBox().catch(() => null)) { saveBtn = saves.nth(i); break; }
        }
        if (saveBtn) await vclick(page, saveBtn, { settle: 1_800 });
        else await saves.first().evaluate((el) => el.click());
      }
      await caption(page, "Баннер — стандартная фича YouTrack, видна всем на каждой странице");
      await page.waitForTimeout(1_600);
      await caption(page, "Приложение установлено и настроено — дальше работает разработчик");
      await page.waitForTimeout(1_600);
      await context.close();
      parts.push(...await collectVideos(dir));
    }

    // ══ Part 2 — Mia: banner → Spec Service page → .mcp.json → agent ══
    {
      const { context, page, dir } = await newRecording(browser, "02-mia");
      await titleCard(page, "Часть 2 — начало работы", "Меню Spec Service → .mcp.json → агент пишет спеки", 3600);

      const miaQuest = {
        goal: "Часть 2 · Начало работы",
        steps: ["Войти в свой YouTrack", "Баннер → меню Spec Service", "Страница: репозиторий уже привязан", "Получить свой .mcp.json", "Задача: только контекст", "Подключить MCP в агенте", "Промпт: задача → спека → публикация"],
      };
      const miaPw = await currentPassword(browser, "mia", EXT_USERS.mia.password, EXT_YT_HOST_URL);
      await vLogin(page, "mia", miaPw, EXT_YT_HOST_URL, "Входим в YouTrack", { ...miaQuest, current: 0 });
      // The discovery hook is the admin-configured system banner from part 1 —
      // the native YouTrack mechanism. App-side notifications don't exist.
      await caption(page, [
        "Сверху — тот самый баннер из части 1: «настройте ИИ-агентов → Spec Service»",
      ]);
      await page.waitForTimeout(2_600);
      await questLog(page, miaQuest.goal, miaQuest.steps, 1);
      await caption(page, "Главное меню → Spec Service — у приложения своя страница в YouTrack");
      const navLink = page.locator('a[href*="app/spec-graph-app/spec-app"]').first();
      if (!(await navLink.isVisible().catch(() => false))) {
        const more = page.locator('button:has-text("More"), [role="button"]:has-text("More"), a:has-text("More")').first();
        if (await more.count()) await vclick(page, more, { settle: 1_200 });
      }
      await vclick(page, navLink, { settle: 3_000 });
      const frame = await frameWith(page, '[data-testid="wizard"], [data-testid="no-access"]');
      await page.waitForTimeout(1_200);
      // Vendor bound the tenant repo inside the IdP Bind — the page already
      // shows acme/gamma → acme-specs.git as active, nothing to configure here.
      await frame.locator('[data-testid="repo-status-active"]').waitFor({ state: "attached", timeout: 30_000 });
      const boundRow = await frame.locator('[data-testid="repo-list"]').innerText();
      assert.match(boundRow, /acme\/gamma[\s\S]*acme-specs\.git/);
      await page.waitForTimeout(1_800);

      await questLog(page, miaQuest.goal, miaQuest.steps, 2);
      await caption(page, [
        "acme/gamma → acme-specs.git [active] — репозиторий спек привязан заранее, Мии настраивать нечего",
        `В проекте доступны gamma-spec и тестовая спека ${VIDEO_SPECS.existing}`,
      ]);
      await page.waitForTimeout(3_000);

      const { stdout: landed } = await execFileAsync("docker", [
        "exec", verifyDogfoodTarget(VIDEO, "spec-git").gitContainerId, "git", `--git-dir=${EXT_REPO_PATH}`,
        "show", "spec-gamma-spec:.specs/gamma-spec/README.md",
      ], { env: safeDockerEnvironment() });
      assert.match(landed, /Gamma Spec/i);

      await questLog(page, miaQuest.goal, miaQuest.steps, 3);
      await caption(page, [
        "Жмём «Get my .mcp.json» — страница генерирует готовый конфиг с токеном",
        "url сервиса + Bearer + X-Spec-Idp: acme — агент увидит только проект acme/gamma, чужие спеки недоступны",
      ]);
      await vclick(page, frame.locator('[data-testid="agent-mint"]'), { settle: 800 });
      await frame.locator('[data-testid="agent-mcp"]').waitFor({ state: "visible", timeout: 60_000 });
      await frame.locator('[data-testid="agent-mcp"]').scrollIntoViewIfNeeded().catch(() => {});
      const miaSnippet = JSON.parse(await frame.locator('[data-testid="agent-mcp"]').innerText());
      assert.equal(miaSnippet.mcpServers["omp-spec-kit"].headers["X-Spec-Idp"], EXT_TENANT);
      assert.equal(miaSnippet.mcpServers["omp-spec-kit"].headers["X-Spec-Project"], undefined, "no connection-wide project header");
      assert.equal(miaSnippet.projectSelection.project, "acme/gamma");
      await page.waitForTimeout(2_800);

      const miaMcp = await mcpCallWithSnippet(miaSnippet, "spec_catalog", { project: miaSnippet.projectSelection.project, view: "specs" });
      const catalog = JSON.stringify(miaMcp.result.structuredContent ?? miaMcp.result);
      assert.match(catalog, /gamma-spec/);
      assert.doesNotMatch(catalog, /alpha-spec/);
      await page.waitForTimeout(1_200);

      // Her real task meanwhile: the issue widget is now a thin context
      // card — repo state plus a link to the page. Anti-slop assert: no
      // onboarding controls may exist on an issue page anymore.
      await questLog(page, miaQuest.goal, miaQuest.steps, 4);
      await openIssue(page, seededIssues[0], "А в самой задаче — только traceability-панель; онбординг живёт в Administration → Integrations", { ...miaQuest, current: 4 });
      const issueFrame = await frameWith(page, '[data-testid="spec-panel"]', 30_000);
      await issueFrame.locator('[data-testid="spec-panel"]').waitFor({ state: "attached", timeout: 30_000 });
      for (const f of page.frames()) {
        assert.equal(await f.locator('[data-testid="spec-app-link"]').count(), 0, "issue page must not carry an Open Spec Service gate");
        for (const banned of ["wizard", "agent-panel", "agent-mint", "agent-mcp", "repo-form", "idp-form"]) {
          assert.equal(await f.locator(`[data-testid="${banned}"]`).count(), 0, `issue page must not contain ${banned}`);
        }
      }
      await caption(page, [
        "В задаче нет карточки Spec Service и ссылки «Open Spec Service»",
        "Единственный вход в настройку — Administration → Integrations → Spec Service",
      ]);
      await page.waitForTimeout(2_400);

      // ── IDE: paste the snippet, reload MCP, drive the agent ──────────
      await questLog(page, miaQuest.goal, miaQuest.steps, 5);
      await agentInit(page, "IDE · acme-workspace — агент с MCP");
      await page.waitForTimeout(500); // setContent wiped the cursor element — let the injector respawn it
      await page.mouse.move(VP.width * 0.35, VP.height * 0.4, { steps: 20 });
      await caption(page, [
        "В IDE: вставляем .mcp.json со страницы Spec Service в конфиг агента — как есть, без правок",
        "Сохраняем → перезагружаем MCP",
      ]);
      await agentShowFile(page, ".mcp.json", JSON.stringify(miaSnippet, null, 2));
      await page.waitForTimeout(2_200);

      // Real MCP session under mia's minted token — the tool list is what
      // the agent actually got after reload.
      const agent = await mcpSession(miaSnippet);
      const tools = await agent.listTools();
      const toolNames = tools.tools.map((t) => t.name);
      await agentAppend(page, "sys", `⟳ MCP servers reloaded`);
      await agentAppend(page, "sys", `✓ omp-spec-kit — ${toolNames.length} tools: ${toolNames.join(", ")}`);
      await caption(page, [
        "После reload поднялся omp-spec-kit — список инструментов вернул сам сервис",
        "Сессия идёт по токену Мии — сервис видит её, а не админа",
      ]);
      await page.waitForTimeout(1_600);

      const issueId = seededIssues[0];
      await questLog(page, miaQuest.goal, miaQuest.steps, 6);
      await caption(page, [
        `Промпт: разбери задачу ${issueId} из YouTrack и собери по ней спеку`,
        "Агент сам прочитает задачу, посмотрит граф спек и предложит план",
      ]);
      await agentPrompt(page, `Возьми задачу ${issueId} из YouTrack — ${EXT_YT_HOST_URL}/issue/${issueId} — и сделай по ней спеку: посмотри, что рядом по домену, и предложи план работ.`);

      // The agent's YouTrack read: a real REST fetch, rendered as a tool call.
      const issueRes = await extRest("GET", `/api/issues/${issueId}?fields=idReadable,summary,description`);
      const issue = issueRes.body;
      assert.ok(issue?.idReadable, `issue ${issueId} not found via REST: ${issueRes.status}`);
      await agentAppend(page, "tool",
        `<span style="color:#6fb4ff">→ youtrack REST</span>  GET /api/issues/${issueId}\n` +
        `<span style="color:#8b93a5">   ${(issue.summary ?? "").replace(/</g, "&lt;")}</span>`);
      const catalogRes = await agent.callTool({ name: "spec_catalog", arguments: { project: "acme/gamma", view: "specs" } });
      const catalogJson = catalogRes.structuredContent ?? JSON.parse(catalogRes.content[0].text);
      const catalogSpecs = ((catalogJson?.data?.specs) ?? []).map((s) => s.slug ?? s).join(", ");
      await agentAppend(page, "tool",
        `<span style="color:#6fb4ff">→ spec_catalog</span>  { project: "acme/gamma", view: "specs" }\n` +
        `<span style="color:#8b93a5">   ${catalogSpecs} — её проект, чужих спек тут нет</span>`);
      const graphRes = await agent.callTool({ name: "spec_graph", arguments: {
        project: "acme/gamma", view: "edges", canonicalId: `${VIDEO_SPECS.existing}:FR-1` } });
      const graphJson = graphRes.structuredContent ?? JSON.parse(graphRes.content[0].text);
      const graphEdges = ((graphJson?.data?.edges) ?? []).slice(0, 4);
      const edgeLines = graphEdges.map((e) => "   " + e.from + "  —" + e.type + "→  " + e.to).join("\n") || "   (нет рёбер)";
      await agentAppend(page, "tool", '<span style="color:#6fb4ff">→ spec_graph</span>  edges ' + VIDEO_SPECS.existing + ':FR-1\n' +
        '<span style="color:#8b93a5">' + edgeLines + "</span>");
      await agentAppend(page, "agent", "<b>Агент:</b> Проверим соседнюю демонстрационную спеку и создадим новый тестовый пример.");
      try {
        await caption(page, [
          "Далее создаётся только проверенный тестовый шаблон внутри изолированного стенда",
          "Тестовый владелец утверждает его после чтения документов; это не решение реального пользователя",
        ]);
        const reviewerMcp = await mcpSession(reviewerSnippet);
        try {
          await agentAppend(page, "sys", "Тестовая фикстура: spec_branch, гайды, типизированные операции и проверка документов.");
          await seedVideoFixture(reviewerMcp, VIDEO_SPECS.created);
          await seedVideoFixture(reviewerMcp, VIDEO_SPECS.roadmap);
          await agentAppend(page, "sys", "Тестовый владелец проверил точный шаблон и подтвердил его ревью. После этого созданы задачи.");
        } finally {
          await reviewerMcp.close();
        }
        const headProof = verifyDogfoodTarget(VIDEO, "spec-git");
        const { stdout: head } = await execFileAsync("docker", [
          "exec", headProof.gitContainerId, "git", "--git-dir=" + EXT_REPO_PATH,
          "log", "--format=%h %s", "-1", `spec-${VIDEO_SPECS.created}`,
        ], { env: safeDockerEnvironment() });
        await agentAppend(page, "agent", "<b>Тестовая фикстура создана:</b> " + VIDEO_SPECS.created + ". Последний коммит: <code>" + head.trim().slice(0, 60) + "</code>");

        // Wait for the actual hosted graph to contain every cross-spec edge.
        // A successful seeder response alone is not evidence of the chain.
        const deadline = Date.now() + 60_000;
        for (;;) {
          const response = await agent.callTool({ name: "spec_graph", arguments: { project: "acme/gamma", view: "board", specSlugs: [] } });
          const result = response.structuredContent ?? JSON.parse(response.content?.[0]?.text ?? "{}");
          try {
            assert.equal(result.ok, true, JSON.stringify(result.error ?? result));
            assertDogfoodLineage(result.data, VIDEO_SPECS);
            break;
          } catch (error) {
            if (Date.now() >= deadline) throw error;
            await new Promise((resolve) => setTimeout(resolve, 2_000));
          }
        }

        // Proof beats for the spec-minded viewer: the document as it lies in
        // the repo, and who authored every commit — real reads, not narration.
        const frDoc = await agent.callTool({ name: "spec_documents", arguments: { action: "read", project: "acme/gamma", spec: VIDEO_SPECS.created, doc: "FR.md" } });
        const frJson = frDoc.structuredContent ?? JSON.parse(frDoc.content[0].text);
        const frText = frJson?.data?.content ?? "";
        await agentAppend(page, "tool", `<span style="color:#6fb4ff">→ spec_documents</span>  read ${VIDEO_SPECS.created} / FR.md`);
        await agentShowFile(page, `${VIDEO_SPECS.created}/.specs/FR.md`, frText || "(пусто)");
        await caption(page, [
          "FR-1 прочитан из демонстрационного шаблона; это пример, а не требование пользователя",
        ]);
        await page.waitForTimeout(3_000);
        const { stdout: gitlog } = await execFileAsync("docker", [
          "exec", verifyDogfoodTarget(VIDEO, "spec-git").gitContainerId, "git", `--git-dir=${EXT_REPO_PATH}`,
          "log", "--format=%h %an · %s", "-4", `spec-${VIDEO_SPECS.created}`,
        ], { env: safeDockerEnvironment() });
        await agentAppend(page, "tool",
          `<span style="color:#6fb4ff">→ git log</span>  acme-specs.git\n` +
          `<span style="color:#8b93a5">${gitlog.trim().split("\n").map((l) => "   " + l).join("\n")}</span>`);
        await caption(page, [
          "git log: каждая правка — коммит от бота сервиса, руками в .specs никто не пушит",
        ]);
        await page.waitForTimeout(2_200);
      } finally {
        await agent.close();
      }

      // Off-camera CI beat: the repo → tracker projection. Captioned as
      // such — no person does this in the UI.
      await caption(page, [
        "За кадром: реальные адаптеры читают граф через MCP и проецируют его в тестовый YouTrack",
        "карточки SPEC-* + снапшот SPEC:SYNC-STATE — виджеты читают только закоммиченное",
      ]);
      const adminUser = await extA.findUserByLogin("admin");
      const syncOut = await runProjectionSync(extA, adminUser.id, extServiceIds, reviewerToken, projectionProject.id);
      log(`projection sync: ${syncOut.outcome}, ${syncOut.plan.issues.length} cards`);
      await page.waitForTimeout(1_400);
      await context.close();
      parts.push(...await collectVideos(dir));
    }

    // ══ Part 3 — the dashboard: roadmap → requirement → task ══════════
    {
      const { context, page, dir } = await newRecording(browser, "03-board");
      await titleCard(page, "Часть 3 — где это видно в YouTrack", "Дашборд: связи тестового роадмапа, требований и задач", 3600);

      const boardQuest = {
        goal: "Часть 3 · Трассировка",
        steps: ["Войти в свой YouTrack", "Dashboards → новый дашборд", "Add widget → Spec Board", "Цепочка: роадмап → требование → задача"],
      };
      const miaPw2 = await currentPassword(browser, "mia", EXT_USERS.mia.password, EXT_YT_HOST_URL);
      await vLogin(page, "mia", miaPw2, EXT_YT_HOST_URL, "Входим обратно в YouTrack", { ...boardQuest, current: 0 });
      await dismissSurveys(page);
      await questLog(page, boardQuest.goal, boardQuest.steps, 1);
      await caption(page, "Dashboards → New dashboard — собираем свой вид");
      // Dashboard toolbar buttons sit top-right, under the quest box.
      await questOverlay(page, false);
      await vclick(page, page.locator('[data-test="ring-link dashboard-button"]'), { settle: 2_000 });
      await vclick(page, page.locator('[data-test="new-dashboard-button"]'), { settle: 1_000 });
      const nameInput = page.locator('[data-test="dashboard-name-input"]');
      await nameInput.waitFor({ state: "visible", timeout: 15_000 });
      await vtype(page, nameInput, "Specs — трассировка", { delay: 40 });
      await page.waitForTimeout(800);
      await vclick(page, page.locator('[data-test="create-button"]'), { settle: 2_000 });
      await questLog(page, boardQuest.goal, boardQuest.steps, 2);
      await caption(page, "Add widget → Spec Board — виджет нашего приложения");
      await vclick(page, page.locator('[data-test="add-widget-button"]'), { settle: 1_800 });
      const boardItem = page.locator('[data-test*="ring-list-item"]').filter({ hasText: /^Spec Board/ }).first();
      await boardItem.waitFor({ state: "visible", timeout: 15_000 });
      await vclick(page, boardItem, { settle: 2_500 });
      await page.waitForTimeout(3_000); // widget iframe loads the snapshot
      await questOverlay(page, true);
      // defaultDimensions (12fr x 8fr) in the app manifest makes the widget
      // land at full dashboard width on its own — no manual resize needed.
      await caption(page, [
        "Виджет заявляет свой размер в манифесте — сразу разворачивается на весь дашборд",
        "defaultDimensions: 12fr × 8fr — никакого ручного ресайза",
      ]);
      await page.waitForTimeout(2_500);
      await questLog(page, boardQuest.goal, boardQuest.steps, 3);
      await page.waitForTimeout(1_500); // the final step marker registers
      await questOverlay(page, false);  // the trace beats need the full canvas

      // Widget card identities are project-qualified using the shared cardKey.
      // a card runs highlightLineage: upstream+downstream light up, the rest
      // dim; clicking pins the focus and opens the link drawer.
      const widget = await (async () => {
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
          for (const f of page.frames()) {
            if (await f.locator(`[data-id="${cardKey("acme/gamma", `${VIDEO_SPECS.created}:TASK-1`)}"]`).count().catch(() => 0)) return f;
          }
          await page.waitForTimeout(800);
        }
        return null;
      })();
      assert.ok(widget, "the new demo task must appear on the committed board");

      await caption(page, [
        "Наводишь на карточку — её цепочка подсвечивается, остальное гаснет",
        "Все связи — из закоммиченного снапшота: то, что агент только что записал",
      ]);
      if (widget) {
        const hoverCard = async (spec, id) => {
          const card = widget.locator(`[data-id="${cardKey("acme/gamma", `${spec}:${id}`)}"]`).first();
          if (await card.count().catch(() => 0)) {
            await card.scrollIntoViewIfNeeded().catch(() => {});
            const box = await card.boundingBox().catch(() => null);
            if (box) {
              await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 28 });
              await page.waitForTimeout(1_700);
            }
          }
        };
        await hoverCard(VIDEO_SPECS.roadmap, "ROADMAP");
        await hoverCard(VIDEO_SPECS.roadmap, "TASK-2");
        await hoverCard(VIDEO_SPECS.created, "FR-1");
        await hoverCard(VIDEO_SPECS.created, "TASK-1");
        await hoverCard(VIDEO_SPECS.existing, "FR-1");
        await hoverCard(VIDEO_SPECS.existing, "TASK-1");

        await caption(page, [
          "Клик по карточке — справа панель связей: кто покрывает, кто реализует",
          "Задача тестового роадмапа ссылается на требование другой тестовой спеки",
        ]);
        await vclick(page, widget.locator(`[data-id="${cardKey("acme/gamma", `${VIDEO_SPECS.created}:TASK-1`)}"]`).first(), { settle: 2_000 });
        await page.waitForTimeout(2_200);
        await vclick(page, widget.locator(`[data-id="${cardKey("acme/gamma", `${VIDEO_SPECS.roadmap}:ROADMAP`)}"]`).first(), { settle: 2_000 });
        await page.waitForTimeout(1_500);

        // Camera pan across the canvas — the board is wider than the widget:
        // NFR/AC lanes live to the right of the FR column.
        await caption(page, [
          "Канвас шире экрана — двигаем вправо: NFR, AC и остальные линии",
          "zoom −/+ и скролл — обычная навигация по доске",
        ]);
        const pan = async (to) => {
          await widget.evaluate(async (target) => {
            const board = document.getElementById("v1-board");
            if (!board) return;
            const max = board.scrollWidth - board.clientWidth;
            const goal = Math.max(0, Math.min(max, target * max));
            const from = board.scrollLeft;
            for (let i = 1; i <= 45; i++) {
              board.scrollLeft = from + (goal - from) * i / 45;
              await new Promise((r) => setTimeout(r, 33));
            }
          }, to);
        };
        await pan(1);
        await page.waitForTimeout(1_800);
        await pan(0);
        await page.waitForTimeout(1_200);
      }
      await page.waitForTimeout(4_000);
      await page.screenshot({ path: path.join(dir, "board-final.png") });
      await context.close();
      parts.push(...await collectVideos(dir));
    }
  } finally {
    await browser.close();
  }

  log(`concatenating ${parts.length} clips → mp4`);
  const outFile = VIDEO.outputFile;
  await concatDogfoodVideo(VIDEO, parts);
  console.log(`\n\x1b[32mVIDEO READY:\x1b[0m ${outFile}`);
  console.log(`Output survives contour cleanup: ${VIDEO.outputDir}`);
}

main().catch((error) => {
  console.error(`\x1b[31mVIDEO FAILED:\x1b[0m ${error.stack || error}`);
  process.exitCode = 1;
});
