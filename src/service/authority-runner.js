import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { canonicalJson } from "../authoring/transactions.js";
import { isValidSpecSlug } from "../kernel/identity.js";
import { repositoryBindingId } from "./migration-snapshot.js";

const SCHEMA = "omp-spec-kit/authority-runner@1";
const HASH = /^[a-f0-9]{64}$/u;
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const active = new WeakMap();

function failure(code, message, details = {}) {
  return Object.assign(new Error(message), { code, ...details });
}
function valid(value, requestHash) {
  return value && value.schema === SCHEMA && value.requestHash === requestHash &&
    ["held", "released"].includes(value.state) && ["before-push", "pushing", "after-push"].includes(value.phase) &&
    typeof value.host === "string" && value.host.length > 0 && value.host.length <= 255 &&
    Number.isSafeInteger(value.pid) && value.pid > 0 && /^[a-f0-9]{32}$/u.test(value.nonce ?? "") &&
    typeof value.ref === "string" && /^refs\/heads\/[A-Za-z0-9._/-]+$/u.test(value.ref) &&
    OID.test(value.baseCommit ?? "") && OID.test(value.targetCommit ?? "") &&
    (value.targetTree === null || OID.test(value.targetTree ?? "")) &&
    ["spec", "archive"].includes(value.targetKind ?? "spec") &&
    ["none", "opaque", "bounded"].includes(value.pushMode) &&
    (value.tag === null || (value.tag && typeof value.tag.ref === "string" &&
      /^refs\/tags\/[A-Za-z0-9._/-]+$/u.test(value.tag.ref) && OID.test(value.tag.object ?? "")));
}
function deadLocal(value) {
  if (value.host !== hostname()) return false;
  try { process.kill(value.pid, 0); return false; }
  catch (error) { return error?.code === "ESRCH"; }
}
function diagnostic(value) {
  return { phase: value.phase, host: value.host, pid: value.pid, ref: value.ref,
    baseCommit: value.baseCommit, targetCommit: value.targetCommit,
    action: "Do not remove the lease blindly. On the recorded host, establish that the runner and every Git push child have stopped. Compare the exact remote ref with baseCommit and targetCommit; reconcile the recorded operation before a targeted confirm or cancel." };
}

async function landed(value, scope, worktree) {
  if (value.pushMode !== "bounded" || !OID.test(value.targetTree ?? "") || !isValidSpecSlug(scope?.spec ?? "") ||
      !worktree?.git || !worktree.cwd || repositoryBindingId(worktree.repoUrl ?? "") !== scope.repository) return false;
  try {
    await worktree.git.run(["merge-base", "--is-ancestor", value.baseCommit, value.targetCommit], { cwd: worktree.cwd });
    const refs = await worktree.git.lsRemote(value.ref, { cwd: worktree.cwd });
    if (!(refs instanceof Map) || refs.get(value.ref) !== value.targetCommit) return false;
    const treePath = value.targetKind === "archive" ? `.specs/archive/${scope.spec}` : `.specs/${scope.spec}`;
    if (await worktree.git.objectId(value.targetCommit, treePath, { cwd: worktree.cwd }) !== value.targetTree) return false;
    if (value.tag !== null) {
      const tags = await worktree.git.lsRemote(`${value.tag.ref}*`, { cwd: worktree.cwd });
      if (!(tags instanceof Map) || tags.get(value.tag.ref) !== value.tag.object ||
          tags.get(`${value.tag.ref}^{}`) !== value.targetCommit) return false;
    }
    const again = await worktree.git.lsRemote(value.ref, { cwd: worktree.cwd });
    if (!(again instanceof Map) || again.get(value.ref) !== value.targetCommit) return false;
    if (value.tag !== null) {
      const tags = await worktree.git.lsRemote(`${value.tag.ref}*`, { cwd: worktree.cwd });
      if (!(tags instanceof Map) || tags.get(value.tag.ref) !== value.tag.object ||
          tags.get(`${value.tag.ref}^{}`) !== value.targetCommit) return false;
    }
    return true;
  } catch { return false; }
}

// Only this module can create a lease capability. All server paths involved in
// one request must use the same scope/requestHash and run the push through it.
export async function assertAuthorityRunnerLease(lease, { store, scope, requestHash }) {
  const state = active.get(lease);
  if (!state || state.store !== store || state.requestHash !== requestHash || canonicalJson(state.scope) !== canonicalJson(scope)) {
    throw failure("AUTHORITY_RUNNER_INVALID", "The exact authority runner lease is required");
  }
  const current = await store.getScopedAuthority("authority-runner", scope, requestHash);
  if (current?.status !== "present" || current.digest !== state.digest || !valid(current.value, requestHash) ||
      current.value.state !== "held" || current.value.nonce !== state.value.nonce) {
    throw failure("AUTHORITY_RUNNER_INVALID", "Authority runner lease changed or is unavailable");
  }
  return state.value.phase;
}

export async function withAuthorityRunnerLease({ store, scope, requestHash, ref, baseCommit, targetCommit,
  targetTree = null, targetKind = "spec", worktree = null, tag = null }, operation) {
  if (!HASH.test(requestHash ?? "") || typeof operation !== "function" || !store?.getScopedAuthority ||
      !store?.compareAndSetScopedAuthority || typeof ref !== "string" || !/^refs\/heads\/[A-Za-z0-9._/-]+$/u.test(ref) ||
      !OID.test(baseCommit ?? "") || !OID.test(targetCommit ?? "") ||
      !(targetTree === null || OID.test(targetTree ?? "")) ||
      !["spec", "archive"].includes(targetKind) || (tag !== null && targetKind !== "spec") ||
      !(tag === null || (tag && typeof tag.ref === "string" && /^refs\/tags\/[A-Za-z0-9._/-]+$/u.test(tag.ref) && OID.test(tag.object ?? "")))) {
    throw failure("AUTHORITY_RUNNER_INVALID", "Authority runner lease arguments are invalid");
  }
  if (tag !== null) tag = { ref: tag.ref, object: tag.object };
  let acquired = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let recovered = false;
    const existing = await store.getScopedAuthority("authority-runner", scope, requestHash);
    if (!existing || existing.status === "unavailable") throw failure("AUTHORITY_RUNNER_UNAVAILABLE", "Authority runner store is unavailable");
    if (existing.status === "present") {
      if (!valid(existing.value, requestHash)) throw failure("AUTHORITY_RUNNER_UNAVAILABLE", "Stored authority runner lease is invalid");
      // A publication runner binds its tag only after creating the tag object.
      // Recover that service-owned binding on an exact replay; landed() still
      // verifies the remote commit, tag object and tree before any recovery.
      if (worktree && targetTree === null && tag === null && existing.value.pushMode === "bounded") {
        targetTree = existing.value.targetTree;
        tag = existing.value.tag;
      }
      if (existing.value.ref !== ref || existing.value.baseCommit !== baseCommit || existing.value.targetCommit !== targetCommit ||
          existing.value.targetTree !== targetTree || (existing.value.targetKind ?? "spec") !== targetKind || canonicalJson(existing.value.tag) !== canonicalJson(tag)) {
        throw failure("AUTHORITY_RUNNER_CONFLICT", "The request is already bound to a different Git operation");
      }
      if (existing.value.state === "held") {
        if (existing.value.phase === "pushing") {
          if (!deadLocal(existing.value) || !(await landed(existing.value, scope, worktree))) {
            throw failure("AUTHORITY_RUNNER_RECONCILE_REQUIRED", "A Git push has an unknown outcome", diagnostic(existing.value));
          }
          recovered = true;
        }
        if (!recovered && !deadLocal(existing.value)) throw failure("AUTHORITY_RUNNER_BUSY", "Another runner owns this authority operation", diagnostic(existing.value));
      }
    }
    const value = { schema: SCHEMA, state: "held", phase: recovered ? "after-push" : "before-push", host: hostname(), pid: process.pid,
      nonce: randomBytes(16).toString("hex"), requestHash, ref, baseCommit, targetCommit, targetTree, tag, ...(targetKind === "archive" ? { targetKind } : {}),
      pushMode: recovered ? "bounded" : "none" };
    const saved = await store.compareAndSetScopedAuthority("authority-runner", scope, requestHash, existing.digest ?? null, value);
    if (saved?.ok) { acquired = { store, scope: { ...scope }, requestHash, value, digest: saved.digest }; break; }
    if (!saved?.conflict) throw failure("AUTHORITY_RUNNER_UNAVAILABLE", "Cannot persist authority runner lease");
  }
  if (!acquired) throw failure("AUTHORITY_RUNNER_BUSY", "Authority runner lease changed concurrently");
  const lease = Object.freeze({
    // After a rejected push the clone was rebased onto the moved remote:
    // rebind this lease to the new base/target so the retry push can run
    // under the same durable lease instead of dying on the phase gate.
    // The remote tip must still equal the recorded new base.
    async resetPushForReconcile({ rebasedOnto, targetCommit: newTarget, targetTree: newTree } = {}) {
      await assertAuthorityRunnerLease(lease, { store, scope, requestHash });
      if (!["pushing", "before-push"].includes(acquired.value.phase) || !OID.test(rebasedOnto ?? "") ||
          !OID.test(newTarget ?? "") || !OID.test(newTree ?? "") || !worktree?.git || !worktree?.cwd) {
        throw failure("AUTHORITY_RUNNER_INVALID", "Push cannot be reset for reconcile");
      }
      const remote = await worktree.git.runBounded(["ls-remote", "origin", ref], { cwd: worktree.cwd, timeoutMs: 5_000 });
      const remoteTip = remote.stdout.split(/\r?\n/u).filter(Boolean).map((line) => line.split("\t")).find(([, name]) => name === ref)?.[0];
      if (remoteTip !== rebasedOnto) throw failure("AUTHORITY_RUNNER_CONFLICT", "The remote tip changed again during reconcile");
      // The reconciled target may be a CHAIN (replayed clone-local commits
      // plus the bot commit) rebased onto the moved tip: require ancestry,
      // not sole parentage.
      try { await worktree.git.run(["merge-base", "--is-ancestor", rebasedOnto, newTarget], { cwd: worktree.cwd }); }
      catch { throw failure("AUTHORITY_RUNNER_CONFLICT", "The reconciled target does not descend from the recorded remote tip"); }
      const treePath = targetKind === "archive" ? `.specs/archive/${scope.spec}` : `.specs/${scope.spec}`;
      if (await worktree.git.objectId(newTarget, treePath, { cwd: worktree.cwd }).catch(() => null) !== newTree) {
        throw failure("AUTHORITY_RUNNER_CONFLICT", "The reconciled target tree does not match");
      }
      const reset = { ...acquired.value, phase: "before-push", pushMode: "none", baseCommit: rebasedOnto, targetCommit: newTarget, targetTree: newTree };
      const saved = await store.compareAndSetScopedAuthority("authority-runner", scope, requestHash, acquired.digest, reset);
      if (!saved?.ok) throw failure("AUTHORITY_RUNNER_UNAVAILABLE", "Cannot persist reconcile reset");
      acquired.value = reset; acquired.digest = saved.digest;
      baseCommit = rebasedOnto; targetCommit = newTarget; targetTree = newTree;
      return true;
    },
    async runPush(push) {
      if (typeof push !== "function") throw failure("AUTHORITY_RUNNER_INVALID", "A push operation is required");
      await assertAuthorityRunnerLease(lease, { store, scope, requestHash });
      if (acquired.value.phase !== "before-push") throw failure("AUTHORITY_RUNNER_INVALID", "Push was already started");
      const pushing = { ...acquired.value, phase: "pushing", pushMode: "opaque" };
      const started = await store.compareAndSetScopedAuthority("authority-runner", scope, requestHash, acquired.digest, pushing);
      if (!started?.ok) throw failure("AUTHORITY_RUNNER_UNAVAILABLE", "Cannot persist Git push start");
      acquired.value = pushing; acquired.digest = started.digest;
      // A rejection need not prove that a spawned child has stopped. Leave
      // the durable pushing lease in place until an operator reconciles it.
      const result = await push();
      const finished = { ...acquired.value, phase: "after-push" };
      const saved = await store.compareAndSetScopedAuthority("authority-runner", scope, requestHash, acquired.digest, finished);
      if (!saved?.ok) throw failure("AUTHORITY_RUNNER_RECONCILE_REQUIRED", "Git push completed but its runner phase could not be persisted", diagnostic(acquired.value));
      acquired.value = finished; acquired.digest = saved.digest;
      return result;
    },
    async runPublicationPush({ git, cwd, tag, timeoutMs = 30_000 }) {
      if (!worktree || git !== worktree.git || cwd !== worktree.cwd || repositoryBindingId(worktree.repoUrl ?? "") !== scope.repository ||
          typeof git.runBounded !== "function" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000 || !tag || !OID.test(tag.object ?? "") ||
          typeof tag.ref !== "string" || !tag.ref.startsWith(`refs/tags/spec/${scope.project}/${scope.spec}/`) ||
          !/^refs\/tags\/[A-Za-z0-9._/-]+$/u.test(tag.ref)) {
        throw failure("AUTHORITY_RUNNER_INVALID", "A bound publication worktree and exact tag are required");
      }
      await assertAuthorityRunnerLease(lease, { store, scope, requestHash });
      if (acquired.value.phase !== "before-push") throw failure("AUTHORITY_RUNNER_INVALID", "Push was already started");
      if (await git.revParse(`${tag.object}^{}`, { cwd }) !== targetCommit) throw failure("AUTHORITY_RUNNER_INVALID", "Publication tag does not name the reserved target");
      await git.run(["merge-base", "--is-ancestor", baseCommit, targetCommit], { cwd });
      const targetTree = await git.objectId(targetCommit, `.specs/${scope.spec}`, { cwd });
      if (!OID.test(targetTree ?? "")) throw failure("AUTHORITY_RUNNER_INVALID", "Publication target tree is unavailable");
      const pushing = { ...acquired.value, phase: "pushing", pushMode: "bounded", targetTree, tag: { ref: tag.ref, object: tag.object } };
      const args = ["push", "--porcelain", "--atomic", `--force-with-lease=${ref}:${baseCommit}`,
        `--force-with-lease=${tag.ref}:`, "origin", `${targetCommit}:${ref}`, `${tag.object}:${tag.ref}`];
      let result;
      try {
        result = await git.runBounded(args, { cwd, timeoutMs, beforeSpawn: async () => {
          const started = await store.compareAndSetScopedAuthority("authority-runner", scope, requestHash, acquired.digest, pushing);
          if (!started?.ok) throw failure("AUTHORITY_RUNNER_UNAVAILABLE", "Cannot persist Git push start");
          acquired.value = pushing; acquired.digest = started.digest;
        } });
        if (acquired.value.phase !== "pushing") throw failure("AUTHORITY_RUNNER_INVALID", "Git push did not acquire its durable barrier");
      }
      catch (error) {
        if (acquired.value.phase !== "pushing") throw error;
        if (error?.exitCode === "TIMEOUT_BEFORE_SPAWN") {
          // GitClient reports this only after its queued hook has returned
          // and before any child was created. Restore this lease if possible.
          const stopped = { ...acquired.value, phase: "before-push", pushMode: "none", targetTree: null, tag: null };
          const saved = await store.compareAndSetScopedAuthority("authority-runner", scope, requestHash, acquired.digest, stopped);
          if (saved?.ok) { acquired.value = stopped; acquired.digest = saved.digest; error.verifiedNoPush = true; }
          throw error;
        }
        if (await landed(acquired.value, scope, worktree)) {
          const finished = { ...acquired.value, phase: "after-push" };
          const saved = await store.compareAndSetScopedAuthority("authority-runner", scope, requestHash, acquired.digest, finished);
          if (!saved?.ok) throw failure("AUTHORITY_RUNNER_RECONCILE_REQUIRED", "Git push completed but its runner phase could not be persisted", diagnostic(acquired.value));
          acquired.value = finished; acquired.digest = saved.digest;
          return { reconciled: true };
        }
        // Only a completed child with explicit negative Git protocol results
        // for BOTH atomic refs can establish a rejected push. A timeout, lost
        // response, or partial result keeps the durable barrier in place.
        const lines = typeof error?.stdout === "string" ? error.stdout.split(/\r?\n/u) : [];
        const statusLines = lines.filter((line) => /^[ =*+!\-]\t/u.test(line));
        const output = lines.filter((line) => line.length > 0);
        const rejected = (source, target, reason) => statusLines.some((line) => {
          const fields = line.split("\t");
          return fields.length === 3 && fields[0] === "!" && fields[1] === `${source}:${target}` &&
            fields[2] === reason;
        });
        const remoteRejected = rejected(targetCommit, ref, "[remote rejected] (atomic transaction failed)") &&
          rejected(tag.object, tag.ref, "[remote rejected] (atomic transaction failed)");
        const staleTag = rejected(targetCommit, ref, "[rejected] (atomic push failed)") &&
          rejected(tag.object, tag.ref, "[rejected] (stale info)");
        let confirmed = Number.isInteger(error?.exitCode) && error.exitCode !== 0 && statusLines.length === 2 &&
          output.length === 4 && /^To .+$/u.test(output[0]) && output.at(-1) === "Done" && (remoteRejected || staleTag);
        const probe = async () => {
          const remote = await git.runBounded(["ls-remote", "origin", ref, tag.ref], { cwd, timeoutMs: 5_000 });
          return new Map(remote.stdout.split(/\r?\n/u).filter(Boolean).map((line) => { const [sha, name] = line.split("\t"); return [name, sha]; }));
        };
        if (confirmed) {
          try {
            for (let check = 0; check < 2; check += 1) {
              const refs = await probe();
              if (refs.get(ref) !== baseCommit || !OID.test(refs.get(tag.ref) ?? "") || refs.get(tag.ref) === tag.object) confirmed = false;
            }
          } catch { confirmed = false; }
        }
        if (confirmed) {
          const stopped = { ...acquired.value, phase: "before-push", pushMode: "none", targetTree: null, tag: null };
          const saved = await store.compareAndSetScopedAuthority("authority-runner", scope, requestHash, acquired.digest, stopped);
          if (saved?.ok) { acquired.value = stopped; acquired.digest = saved.digest; error.verifiedAtomicRejection = true; }
        }
        if (!confirmed && Number.isInteger(error?.exitCode) && error.exitCode !== 0) {
          // Settled child rejection without the strict porcelain shape
          // (e.g. pre-receive hook decline): a double probe proving both
          // refs unchanged is conclusive proof nothing landed.
          try {
            let intact = true;
            for (let check = 0; check < 2; check += 1) {
              const refs = await probe();
              if (refs.get(ref) !== baseCommit || refs.get(tag.ref) !== undefined) intact = false;
            }
            if (intact) {
              const stopped = { ...acquired.value, phase: "before-push", pushMode: "none", targetTree: null, tag: null };
              const saved = await store.compareAndSetScopedAuthority("authority-runner", scope, requestHash, acquired.digest, stopped);
              if (saved?.ok) { acquired.value = stopped; acquired.digest = saved.digest; error.verifiedAtomicRejection = true; }
            }
          } catch {}
        }
        throw error;
      }
      const finished = { ...acquired.value, phase: "after-push" };
      const saved = await store.compareAndSetScopedAuthority("authority-runner", scope, requestHash, acquired.digest, finished);
      if (!saved?.ok) throw failure("AUTHORITY_RUNNER_RECONCILE_REQUIRED", "Git push completed but its runner phase could not be persisted", diagnostic(acquired.value));
      acquired.value = finished; acquired.digest = saved.digest;
      return result;
    },
    async runBoundedPush({ git, cwd }) {
      if (!git || git !== worktree?.git || cwd !== worktree?.cwd || typeof git.runBounded !== "function" || typeof cwd !== "string" || !cwd ||
          !worktree?.repoUrl || repositoryBindingId(worktree.repoUrl) !== scope.repository || !OID.test(targetTree ?? "")) {
        throw failure("AUTHORITY_RUNNER_INVALID", "A bound Git worktree and target tree are required");
      }
      await assertAuthorityRunnerLease(lease, { store, scope, requestHash });
      if (acquired.value.phase !== "before-push") throw failure("AUTHORITY_RUNNER_INVALID", "Push was already started");
      try { await git.run(["merge-base", "--is-ancestor", baseCommit, targetCommit], { cwd }); }
      catch { throw failure("AUTHORITY_RUNNER_CONFLICT", "The reserved target does not descend from the exact base"); }
      const treePath = targetKind === "archive" ? `.specs/archive/${scope.spec}` : `.specs/${scope.spec}`;
      if (await git.objectId(targetCommit, treePath, { cwd }).catch(() => null) !== targetTree) {
        throw failure("AUTHORITY_RUNNER_CONFLICT", "The reserved target tree does not match the exact commit");
      }
      const pushing = { ...acquired.value, phase: "pushing", pushMode: "bounded" };
      const started = await store.compareAndSetScopedAuthority("authority-runner", scope, requestHash, acquired.digest, pushing);
      if (!started?.ok) throw failure("AUTHORITY_RUNNER_UNAVAILABLE", "Cannot persist Git push start");
      acquired.value = pushing; acquired.digest = started.digest;
      const args = tag === null
        ? ["push", `--force-with-lease=${ref}:${baseCommit}`, "origin", `${targetCommit}:${ref}`]
        : ["push", "--atomic", `--force-with-lease=${ref}:${baseCommit}`, `--force-with-lease=${tag.ref}:`,
          "origin", `${targetCommit}:${ref}`, `${tag.object}:${tag.ref}`];
      let result;
      try { result = await git.runBounded(args, { cwd, timeoutMs: 30_000 }); }
      catch (error) {
        if (!(await landed(acquired.value, scope, worktree))) {
          // Settled rejection with nothing landed (remote still at base)
          // is conclusive: restore before-push so a same-request retry can
          // resume instead of stranding the lease in "pushing" forever.
          // TIMEOUT outcomes stay uncertain and keep the barrier.
          if (Number.isInteger(error?.exitCode) && error.exitCode !== 0) {
            const remote = await git.lsRemote(ref, { cwd }).catch(() => null);
            const tagRemote = tag === null ? null : await git.lsRemote(tag.ref, { cwd }).catch(() => null);
            if (remote?.get(ref) === baseCommit && (tag === null || (tagRemote instanceof Map && tagRemote.get(tag.ref) === undefined))) {
              const stopped = { ...acquired.value, phase: "before-push", pushMode: "none" };
              const saved = await store.compareAndSetScopedAuthority("authority-runner", scope, requestHash, acquired.digest, stopped);
              if (saved?.ok) { acquired.value = stopped; acquired.digest = saved.digest; error.verifiedAtomicRejection = true; }
            }
          }
          throw error;
        }
        result = { reconciled: true };
      }
      const finished = { ...acquired.value, phase: "after-push" };
      const saved = await store.compareAndSetScopedAuthority("authority-runner", scope, requestHash, acquired.digest, finished);
      if (!saved?.ok) throw failure("AUTHORITY_RUNNER_RECONCILE_REQUIRED", "Git push completed but its runner phase could not be persisted", diagnostic(acquired.value));
      acquired.value = finished; acquired.digest = saved.digest;
      return result;
    },
  });
  active.set(lease, acquired);
  let result, caught;
  try { result = await operation(lease); } catch (error) { caught = error; }
  if (acquired.value.phase === "pushing") {
    active.delete(lease);
    throw failure("AUTHORITY_RUNNER_RECONCILE_REQUIRED", "A Git push has an unknown outcome", diagnostic(acquired.value));
  }
  const released = { ...acquired.value, state: "released" };
  const saved = await store.compareAndSetScopedAuthority("authority-runner", scope, requestHash, acquired.digest, released);
  active.delete(lease);
  if (!saved?.ok) throw failure("AUTHORITY_RUNNER_UNAVAILABLE", "Authority runner lease release was not persisted");
  if (caught) throw caught;
  return result;
}
