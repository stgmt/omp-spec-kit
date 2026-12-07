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

function fakeCtx() {
  const handlers = new Map();
  return {
    handlers,
    on(name, handler) {
      handlers.set(name, handler);
    },
    effect(factory) {
      const disposer = factory();
      if (typeof disposer === "function") disposer();
    },
    get(name) {
      if (name === "credentials") {
        return { describe: async () => ({ configured: true }) };
      }
      return undefined;
    },
    tools: {
      definitions: () => SPEC_TOOLS.map((name) => ({ name: `mcp__omp-spec-kit__${name}` })),
    },
    logger: { warn() {}, info() {} },
  };
}

function fakeAgent(root) {
  const messages = [];
  return {
    id: "session-1",
    session: { id: "session-1", header: { cwd: root } },
    messages,
    inject(message) {
      messages.push(message);
    },
  };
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
});