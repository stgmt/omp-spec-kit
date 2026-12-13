import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createStore } from "../../../src/service/ledger.js";

const scope = { project: "team/project", repository: "a".repeat(64), spec: "demo", topic: "work" };
for (const driver of ["sqlite", "jsonl"]) {
  test(`${driver}: scoped authority CAS preserves exact reviewer decision`, async (t) => {
    const dir = await mkdtemp(path.join(tmpdir(), "scoped-authority-"));
    let store = await createStore({ file: path.join(dir, "registry"), driver });
    t.after(async () => { await store.close(); await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
    const key = "b".repeat(64);
    assert.equal((await store.getScopedAuthority("migration-review", scope, key)).status, "missing");
    const first = await store.compareAndSetScopedAuthority("migration-review", scope, key, null, { status: "reviewed" });
    assert.equal(first.ok, true);
    assert.equal((await store.compareAndSetScopedAuthority("migration-review", scope, key, null, { status: "reviewed" })).reused, true);
    const second = await store.compareAndSetScopedAuthority("migration-review", scope, key, first.digest, { status: "reserved" });
    assert.equal(second.ok, true);
    assert.equal((await store.compareAndSetScopedAuthority("migration-review", scope, key, first.digest, { status: "reviewed" })).conflict, true);
    await store.close();
    store = await createStore({ file: path.join(dir, "registry"), driver });
    assert.equal((await store.getScopedAuthority("migration-review", scope, key)).value.status, "reserved");
    const branch = await store.compareAndSetScopedAuthority("branch-transfer", scope, key, null, { state: "intent" });
    assert.equal(branch.ok, true);
    assert.equal((await store.getScopedAuthority("branch-transfer", scope, key)).value.state, "intent");
  });

  test(`${driver}: guarded CAS cannot transfer a revoked source decision`, async (t) => {
    const dir = await mkdtemp(path.join(tmpdir(), "scoped-authority-guards-"));
    const file = path.join(dir, "registry");
    const first = await createStore({ file, driver });
    const second = await createStore({ file, driver });
    t.after(async () => { await first.close(); await second.close(); await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
    const source = { ...scope, topic: "source" }, target = { ...scope, topic: null }, key = "c".repeat(64);
    const accepted = await first.compareAndSetScopedAuthority("bdd", source, key, null, { state: "accepted" });
    assert.equal(accepted.ok, true);
    const revoked = await second.compareAndSetScopedAuthority("bdd", source, key, accepted.digest, { state: "revoked" });
    assert.equal(revoked.ok, true);
    const stale = await first.compareAndSetScopedAuthorityWithGuards({
      guards: [{ kind: "bdd", scope: source, key, expectedDigest: accepted.digest }],
      kind: "bdd", scope: target, key, expectedDigest: null, value: { state: "accepted" },
    });
    assert.equal(stale.conflict, true);
    assert.equal((await first.getScopedAuthority("bdd", target, key)).status, "missing");
    const transfer = await first.compareAndSetScopedAuthorityWithGuards({
      guards: [{ kind: "bdd", scope: source, key, expectedDigest: revoked.digest }],
      kind: "bdd", scope: target, key, expectedDigest: null, value: { state: "rejected" },
    });
    assert.equal(transfer.ok, true);
  });

  test(`${driver}: corrupted authority is unavailable, never missing`, async (t) => {
    const dir = await mkdtemp(path.join(tmpdir(), "scoped-authority-corrupt-"));
    const store = await createStore({ file: path.join(dir, "registry"), driver });
    t.after(async () => { await store.close(); await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
    const source = { ...scope, topic: "source" }, target = { ...scope, topic: null }, key = "e".repeat(64);
    assert.equal((await store.compareAndSetScopedAuthority("bdd", source, key, null, { state: "accepted" })).ok, true);
    if (driver === "sqlite") {
      store.db.prepare("UPDATE scoped_authority_records SET value_sha256=? WHERE kind=? AND record_key=?").run("invalid", "bdd", key);
    } else {
      await writeFile(store.authorityPath("scoped-bdd", source, key), "{not-valid-json");
    }
    assert.equal((await store.getScopedAuthority("bdd", source, key)).status, "unavailable");
    const attempted = await store.compareAndSetScopedAuthorityWithGuards({
      guards: [{ kind: "bdd", scope: source, key, expectedDigest: null }],
      kind: "bdd", scope: target, key, expectedDigest: null, value: { state: "accepted" },
    });
    assert.equal(attempted.ok, false);
    assert.equal(attempted.code, "AUTHORITY_UNAVAILABLE");
    assert.equal((await store.getScopedAuthority("bdd", target, key)).status, "missing");
  });
}

test("JSONL guarded CAS holds both scope locks until the target is durable", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "scoped-authority-held-"));
  const file = path.join(dir, "registry");
  const first = await createStore({ file, driver: "jsonl" });
  const second = await createStore({ file, driver: "jsonl" });
  t.after(async () => { await first.close(); await second.close(); await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  const source = { ...scope, topic: "source" }, target = { ...scope, topic: null }, key = "d".repeat(64);
  const accepted = await first.compareAndSetScopedAuthority("bdd", source, key, null, { state: "accepted" });
  let started, release;
  const waiting = new Promise((resolve) => { started = resolve; });
  const blocked = new Promise((resolve) => { release = resolve; });
  const original = first.persistAuthority.bind(first);
  first.persistAuthority = async (filename, value) => { started(); await blocked; return original(filename, value); };
  const transfer = first.compareAndSetScopedAuthorityWithGuards({
    guards: [{ kind: "bdd", scope: source, key, expectedDigest: accepted.digest }],
    kind: "bdd", scope: target, key, expectedDigest: null, value: { state: "accepted" },
  });
  await waiting;
  let revoked = false;
  const revoke = second.compareAndSetScopedAuthority("bdd", source, key, accepted.digest, { state: "revoked" })
    .then((result) => { revoked = true; return result; });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(revoked, false);
  release();
  assert.equal((await transfer).ok, true);
  assert.equal((await revoke).ok, true);
  assert.equal((await first.getScopedAuthority("bdd", target, key)).value.state, "accepted");
  assert.equal((await first.getScopedAuthority("bdd", source, key)).value.state, "revoked");
});
