import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import { apply } from "../../hosts/dsh/omp-spec-kit-dsh/lib/session.js";
import { writeBinding } from "../../hosts/dsh/omp-spec-kit-dsh/lib/binding.js";
import { SPEC_TOOLS } from "../../hosts/dsh/omp-spec-kit-dsh/lib/tool-names.js";
import { bindingOptions, cleanupTempDirs, gitWorkspace, tempDir, workspace, writeJson } from "./helpers.mjs";

after(cleanupTempDirs);

function legacy(root, project) {
  writeJson(path.join(root, ".omp-spec-kit", "project.json"), {
    schema: "omp-spec-kit/project-binding@1",
    project,
  });
}

function fakeCtx({ credentialsConfigured = true, toolCount = SPEC_TOOLS.length, warnings = [] } = {}) {
  const handlers = new Map();
  return {
    handlers,
    warnings,
    on(name, handler) {
      handlers.set(name, handler);
    },
    effect(factory) {
      const disposer = factory();
      if (typeof disposer === "function") disposer();
    },
    get(name) {
      if (name === "credentials") {
        return { describe: async () => ({ configured: credentialsConfigured }) };
      }
      return undefined;
    },
    tools: {
      definitions: () => SPEC_TOOLS.slice(0, toolCount).map((name) => ({ name: `mcp__omp-spec-kit__${name}` })),
    },
    logger: { warn(message) { warnings.push(message); }, info() {} },
  };
}

function fakeAgent(root, { throwOnInjectCalls = new Set() } = {}) {
  const messages = [];
  let injectCalls = 0;
  return {
    id: "session-1",
    session: { id: "session-1", header: { cwd: root } },
    messages,
    inject(message) {
      injectCalls += 1;
      if (throwOnInjectCalls.has(injectCalls)) throw new Error("transient inject failure");
      messages.push(message);
    },
  };
}

async function flushDiagnose() {
  for (let index = 0; index < 5; index += 1) await new Promise((resolve) => setImmediate(resolve));
}

function setupMessages(agent) {
  return agent.messages.filter((message) => message.content[0].text.includes("SPEC_SETUP_REQUIRED"));
}

describe("DSH session wiring", () => {
  it("injects the binding on agent/created and refreshes it on a workspace change", () => {
    const base = tempDir("dsh-session-binding-");
    const root = gitWorkspace("github.com/owner/first");
    const options = bindingOptions(base);
    legacy(root, "owner/first");
    const ctx = fakeCtx();
    apply(ctx, options);
    assert.equal(ctx.handlers.has("agent/created"), true);
    assert.equal(ctx.handlers.has("agent/session-start"), false);

    const agent = fakeAgent(root);
    ctx.handlers.get("agent/created")({ agent, source: "startup" });
    assert.equal(agent.messages.length, 1);
    assert.match(agent.messages[0].content[0].text, /"project": "owner\/first"/u);
    assert.equal(agent.messages[0].source.kind, "plugin:omp-spec-kit");

    ctx.handlers.get("session/event")(agent.session, { type: "working-directory/change" });
    assert.equal(agent.messages.length, 1, "unchanged binding must not republish");

    writeBinding(root, "owner/second", options);
    ctx.handlers.get("session/event")(agent.session, { type: "working-directory/change" });
    assert.equal(agent.messages.length, 2);
    assert.match(agent.messages[1].content[0].text, /"project": "owner\/second"/u);

    ctx.handlers.get("agent/disposed")({ agent });
  });

  it("keeps a PROJECT_REQUIRED context for an unbound workspace", () => {
    const root = workspace();
    const ctx = fakeCtx();
    apply(ctx);
    const agent = fakeAgent(root);
    ctx.handlers.get("agent/created")({ agent, source: "startup" });
    assert.equal(agent.messages.length, 1);
    assert.match(agent.messages[0].content[0].text, /PROJECT_REQUIRED/u);
  });

  it("does not throw when the optional services are absent", () => {
    const root = tempDir("dsh-session-empty-");
    const ctx = fakeCtx();
    ctx.tools = undefined;
    ctx.get = () => undefined;
    apply(ctx);
    const agent = fakeAgent(root);
    assert.doesNotThrow(() => ctx.handlers.get("agent/created")({ agent, source: "startup" }));
  });

  it("injects SPEC_SETUP_REQUIRED into the agent when the registry token is missing", async () => {
    const root = gitWorkspace("github.com/owner/first");
    legacy(root, "owner/first");
    const ctx = fakeCtx({ credentialsConfigured: false });
    apply(ctx);
    const agent = fakeAgent(root);
    ctx.handlers.get("agent/created")({ agent, source: "startup" });
    await flushDiagnose();
    const setups = setupMessages(agent);
    assert.equal(setups.length, 1);
    const text = setups[0].content[0].text;
    assert.match(text, /OMP_SPEC_REGISTRY_TOKEN is not configured/u);
    assert.match(text, /credential store/u);
    assert.match(text, /docs\/registry-access\.md#owner-administration-api/u);
    assert.match(text, /must not ask anyone to paste a token into chat/u);
    assert.doesNotMatch(text, /rst_/u);
    assert.equal(setups[0].source.kind, "plugin:omp-spec-kit");

    ctx.handlers.get("agent/created")({ agent, source: "startup" });
    await flushDiagnose();
    assert.equal(setupMessages(agent).length, 1, "the same setup problem is injected once");
    ctx.handlers.get("agent/disposed")({ agent });
  });

  it("injects rotation guidance when credentials exist but no spec tools registered", async () => {
    const root = gitWorkspace("github.com/owner/first");
    legacy(root, "owner/first");
    const ctx = fakeCtx({ toolCount: 0 });
    apply(ctx);
    const agent = fakeAgent(root);
    ctx.handlers.get("agent/created")({ agent, source: "startup" });
    await flushDiagnose();
    const setups = setupMessages(agent);
    assert.equal(setups.length, 1);
    const text = setups[0].content[0].text;
    assert.match(text, /MCP tools 0\/9/u);
    assert.match(text, /rotate\/reissue/u);
    assert.match(text, /restart DSH/u);
    ctx.handlers.get("agent/disposed")({ agent });
  });

  it("injects no setup message when credentials, tools and binding are ready", async () => {
    const root = gitWorkspace("github.com/owner/first");
    legacy(root, "owner/first");
    const ctx = fakeCtx();
    apply(ctx);
    const agent = fakeAgent(root);
    ctx.handlers.get("agent/created")({ agent, source: "startup" });
    await flushDiagnose();
    assert.equal(agent.messages.length, 1, "only the binding context is injected");
    assert.equal(setupMessages(agent).length, 0);
    ctx.handlers.get("agent/disposed")({ agent });
  });

  it("retries setup injection after a failed inject", async () => {
    const root = gitWorkspace("github.com/owner/first");
    legacy(root, "owner/first");
    const ctx = fakeCtx({ credentialsConfigured: false });
    apply(ctx);
    // Inject call 1 is the binding context; call 2 is the first setup
    // injection and throws. A failed delivery must not be deduplicated.
    const agent = fakeAgent(root, { throwOnInjectCalls: new Set([2]) });
    assert.doesNotThrow(() => ctx.handlers.get("agent/created")({ agent, source: "startup" }));
    await flushDiagnose();
    assert.equal(setupMessages(agent).length, 0);
    assert.ok(ctx.warnings.some((message) => message.includes("setup injection failed")));

    ctx.handlers.get("agent/created")({ agent, source: "startup" });
    await flushDiagnose();
    assert.equal(setupMessages(agent).length, 1, "the next diagnose retries the undelivered setup message");
    ctx.handlers.get("agent/disposed")({ agent });
  });
});
