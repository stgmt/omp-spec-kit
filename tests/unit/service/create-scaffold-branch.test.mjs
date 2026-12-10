import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { sha256 } from "../../../src/authoring/transactions.js";
import { createWritePipeline } from "../../../src/service/writepath.js";

const SPEC = "new-spec";
const DOCUMENTS = Object.freeze({
  "README.md": Buffer.from(`# ${SPEC}\n\nStatus: DRAFT\n`),
  "REQUIREMENTS.md": Buffer.from(`# ${SPEC}\n\nStatus: DRAFT\n`),
});

function successReceipt() {
  return {
    ok: true,
    data: {
      outcome: "APPLIED",
      receipt: {
        changedDocuments: Object.entries(DOCUMENTS).map(([document, bytes]) => ({
          path: `.specs/${SPEC}/${document}`,
          afterSha256: sha256(bytes),
        })),
      },
    },
  };
}

async function fixture({ ensureCanonical, receipt = null }) {
  const root = await mkdtemp(path.join(tmpdir(), "create-scaffold-"));
  const calls = { ensure: [], refresh: 0, forget: 0, serviceFor: 0 };
  const mounts = {
    withProjectLock: async (_project, run) => run(() => {}),
    migrating: () => false,
    worktreeFor: async () => {
      throw Object.assign(new Error("branch is missing"), { code: "SPEC_BRANCH_MISSING" });
    },
    projectRoot: async () => root,
    serviceFor: () => {
      calls.serviceFor += 1;
      return {
        runQuery: async () => {
          const target = path.join(root, ".specs", SPEC);
          await mkdir(target, { recursive: true });
          for (const [document, bytes] of Object.entries(DOCUMENTS)) await writeFile(path.join(target, document), bytes);
          return receipt ?? successReceipt();
        },
        forgetApplied: () => { calls.forget += 1; },
      };
    },
    refreshProject: async () => { calls.refresh += 1; },
  };
  const pipeline = createWritePipeline({
    mounts,
    claims: { get: () => null },
    identity: { login: "alice", name: "Alice", email: "alice@example.invalid" },
    logger: () => {},
    branchManager: {
      ensureCanonical: async (input) => {
        calls.ensure.push(input);
        return ensureCanonical(input);
      },
    },
  });
  return { root, calls, pipeline };
}

function call(pipeline, overrides = {}) {
  return pipeline.specPatch({
    args: { intent: "createSpec", spec: SPEC, reason: "bootstrap a scaffold", dryRun: false, ...overrides.args },
    ctx: { identity: { login: "alice" }, role: "writer" },
    project: "acme/one",
    force: false,
    requestId: "create-scaffold-1",
    schemaVersion: "spec-kernel@2",
    ...overrides.top,
  });
}

test("a failed branch creation after a validated scaffold is a retryable CONFLICT, never APPLIED", async () => {
  const { root, calls, pipeline } = await fixture({
    ensureCanonical: () => ({ ok: false, error: { code: "SPEC_EXISTS" } }),
  });
  try {
    const result = await call(pipeline);
    assert.equal(result.envelope.ok, false);
    assert.equal(result.envelope.error.code, "CONFLICT");
    assert.equal(result.envelope.error.retryable, true);
    assert.equal(result.envelope.error.causeCode, "SPEC_EXISTS");
    assert.equal(calls.ensure.length, 1);
    assert.deepEqual(calls.ensure[0].specFiles.map(({ document }) => document).sort(), ["README.md", "REQUIREMENTS.md"]);
    assert.equal(calls.forget, 1, "the APPLIED memo must not survive a branch that was never published");
    assert.equal(calls.refresh, 1, "the read root must be rebuilt from the branches that exist");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

test("a rejecting branch publication is a retryable CONFLICT with the same cleanup", async () => {
  const { root, calls, pipeline } = await fixture({
    ensureCanonical: () => {
      throw Object.assign(new Error("push rejected"), { code: "GIT_PUSH_FAILED" });
    },
  });
  try {
    const result = await call(pipeline);
    assert.equal(result.envelope.ok, false);
    assert.equal(result.envelope.error.code, "CONFLICT");
    assert.equal(result.envelope.error.causeCode, "GIT_PUSH_FAILED");
    assert.equal(result.envelope.error.retryable, true);
    assert.equal(calls.ensure.length, 1);
    assert.equal(calls.forget, 1);
    assert.equal(calls.refresh, 1);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

test("a validated scaffold reaches the branch with the exact bytes that were applied", async () => {
  const { root, calls, pipeline } = await fixture({ ensureCanonical: () => ({ ok: true }) });
  try {
    const result = await call(pipeline);
    assert.equal(result.envelope.ok, true, JSON.stringify(result.envelope.error));
    assert.equal(result.envelope.data.outcome, "APPLIED");
    assert.equal(calls.ensure.length, 1);
    assert.equal(calls.ensure[0].specFiles.length, 2);
    const readme = calls.ensure[0].specFiles.find(({ document }) => document === "README.md");
    assert.deepEqual(readme.bytes, DOCUMENTS["README.md"]);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

test("createSpec refuses a work-branch topic before touching a corpus or a branch", async () => {
  const { root, calls, pipeline } = await fixture({ ensureCanonical: () => ({ ok: true }) });
  try {
    const result = await call(pipeline, { args: { topic: "work" } });
    assert.equal(result.envelope.ok, false);
    assert.equal(result.envelope.error.code, "INVALID_REQUEST");
    assert.equal(result.envelope.error.parameter, "topic");
    assert.equal(calls.serviceFor, 0);
    assert.equal(calls.ensure.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

test("a receipt whose hash belongs to other bytes is refused before publication", async () => {
  const forged = successReceipt();
  forged.data.receipt.changedDocuments[0].afterSha256 = "0".repeat(64);
  const { root, calls, pipeline } = await fixture({ ensureCanonical: () => ({ ok: true }), receipt: forged });
  try {
    const result = await call(pipeline);
    assert.equal(result.envelope.ok, false);
    assert.equal(result.envelope.error.code, "INTERNAL_ERROR");
    assert.equal(result.envelope.error.causeCode, "SCAFFOLD_CREATE_FAILED");
    assert.equal(result.envelope.error.retryable, true);
    assert.equal(calls.ensure.length, 0);
    assert.equal(calls.forget, 1);
    assert.equal(calls.refresh, 1);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

test("a receipt outside the created specification is refused before publication", async () => {
  const outside = successReceipt();
  outside.data.receipt.changedDocuments[0].path = ".specs/other-spec/README.md";
  const { root, calls, pipeline } = await fixture({ ensureCanonical: () => ({ ok: true }), receipt: outside });
  try {
    const result = await call(pipeline);
    assert.equal(result.envelope.ok, false);
    assert.equal(result.envelope.error.code, "INTERNAL_ERROR");
    assert.equal(result.envelope.error.causeCode, "SCAFFOLD_CREATE_FAILED");
    assert.equal(calls.ensure.length, 0);
    assert.equal(calls.forget, 1);
    assert.equal(calls.refresh, 1);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});
