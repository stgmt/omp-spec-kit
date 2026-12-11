import { canonicalJson, sha256 } from "../authoring/transactions.js";
import { semanticReviewRegion } from "../authoring/semantic-review.js";
import { repositoryBindingId } from "./migration-snapshot.js";
import { specBranchName, specWorkBranchName } from "./spec-binding.js";
import { assertAuthorityRunnerLease } from "./authority-runner.js";

const CURRENT = sha256("omp-spec-kit/semantic-authority/current/v1");
const BARRIER = sha256("omp-spec-kit/semantic-authority/barrier/v1");
const DIGEST = /^[a-f0-9]{64}$/u;
const GIT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const schema = "omp-spec-kit/semantic-authority@1";
const reservationSchema = "omp-spec-kit/semantic-reservation@1";
const barrierSchema = "omp-spec-kit/semantic-barrier@1";

export function semanticAuthorityKey() { return CURRENT; }
function scoped(project, spec, topic, worktree) {
  if (!worktree?.repoUrl || !worktree?.git || !worktree?.cwd) throw new Error("semantic review worktree unavailable");
  return { project, repository: repositoryBindingId(worktree.repoUrl), spec, topic };
}
function validRecord(value, scope) {
  return value?.schema === schema && canonicalJson(value.scope) === canonicalJson(scope) &&
    DIGEST.test(value.sectionSha256 ?? "") && DIGEST.test(value.reviewer ?? "") &&
    DIGEST.test(value.requestHash ?? "") && GIT_ID.test(value.commit ?? "");
}

// A Git section is trusted only when a durable service-owned record matches
// it. Invalid and unavailable records never fall back to the raw Git text.
export async function readSemanticReviewAuthority({ store, project, spec, topic = null, worktree }) {
  try {
    if (typeof store?.getScopedAuthority !== "function" || !worktree?.head) return { status: "unavailable" };
    const scope = scoped(project, spec, topic, worktree);
    const barrier = await store.getScopedAuthority("semantic", scope, BARRIER);
    if (barrier.status === "unavailable") return { status: "unavailable", scope, key: CURRENT };
    if (barrier.status === "present") {
      if (barrier.value?.schema !== barrierSchema || canonicalJson(barrier.value.scope) !== canonicalJson(scope) ||
          !["held", "released"].includes(barrier.value.state)) return { status: "unavailable", scope, key: CURRENT };
      if (barrier.value.state === "held") return { status: "pending", scope, key: CURRENT, map: null };
    }
    const entry = await store.getScopedAuthority("semantic", scope, CURRENT);
    if (entry.status === "missing") return { status: "missing", scope, key: CURRENT, digest: null, map: null };
    if (entry.status !== "present") return { status: "unavailable", scope, key: CURRENT };
    if (!validRecord(entry.value, scope)) return { status: "invalid", scope, key: CURRENT, digest: entry.digest, map: null };
    const text = await worktree.git.show(worktree.head, `.specs/${spec}/README.md`, { cwd: worktree.cwd });
    const region = semanticReviewRegion(text);
    if (!region.map || typeof region.material !== "string" || sha256(region.material) !== entry.value.sectionSha256) {
      return { status: "invalid", scope, key: CURRENT, digest: entry.digest, map: null };
    }
    await worktree.git.run(["merge-base", "--is-ancestor", entry.value.commit, worktree.head], { cwd: worktree.cwd });
    return { status: "trusted", scope, key: CURRENT, digest: entry.digest, map: region.map, receipt: entry.value };
  } catch { return { status: "unavailable" }; }
}

export async function trustedSemanticReview(args) {
  const result = await readSemanticReviewAuthority(args);
  return result.status === "trusted" ? result.map : null;
}

export async function readSemanticReviewReservation({ store, project, spec, topic = null, worktree, requestHash }) {
  try {
    if (!DIGEST.test(requestHash ?? "") || typeof store?.getScopedAuthority !== "function") return { status: "unavailable" };
    const scope = scoped(project, spec, topic, worktree);
    const entry = await store.getScopedAuthority("semantic-transfer", scope, requestHash);
    if (entry.status !== "present") return entry;
    const value = entry.value;
    if (value?.schema !== reservationSchema || canonicalJson(value.scope) !== canonicalJson(scope) ||
        value.requestHash !== requestHash || !["pending", "locked", "confirmed", "cancelling", "cancelled"].includes(value.state) ||
        !GIT_ID.test(value.baseCommit ?? "") || !GIT_ID.test(value.targetCommit ?? "") ||
        !GIT_ID.test(value.targetTree ?? "") || !DIGEST.test(value.reviewer ?? "") ||
        !DIGEST.test(value.sectionSha256 ?? "") || !(value.expectedDigest === null || DIGEST.test(value.expectedDigest ?? ""))) {
      return { status: "unavailable" };
    }
    return { ...entry, scope };
  } catch { return { status: "unavailable" }; }
}

// Recovery may need the pre-merge source and target maps while the normal
// read path is intentionally blocked by this operation's durable barriers.
export async function readReservedSemanticState({ store, project, spec, topic = null, worktree, requestHash, reviewer, participant }) {
  try {
    const reservation = await readSemanticReviewReservation({ store, project, spec, topic, worktree, requestHash });
    if (reservation.status !== "present" || reservation.value.state !== "locked" ||
        reservation.value.reviewer !== reviewer || !["source", "target"].includes(participant)) {
      return { ok: false, code: "SEMANTIC_REVIEW_RESERVATION_MISSING" };
    }
    const pending = reservation.value;
    const scope = participant === "source" ? pending.sourceGuard?.scope : reservation.scope;
    const digest = participant === "source" ? pending.sourceGuard?.expectedDigest : pending.expectedDigest;
    const head = participant === "source" ? pending.sourceHead : pending.baseCommit;
    if (!scope || !GIT_ID.test(head ?? "")) return { ok: false, code: "SEMANTIC_REVIEW_SCOPE_MISMATCH" };
    const barrier = pending.barriers?.find((item) => canonicalJson(item.scope) === canonicalJson(scope));
    const liveBarrier = await store.getScopedAuthority("semantic", scope, BARRIER);
    if (!barrier || liveBarrier.status !== "present" || liveBarrier.digest !== barrier.digest ||
        liveBarrier.value?.state !== "held" || liveBarrier.value.requestHash !== requestHash) {
      return { ok: false, code: "SEMANTIC_REVIEW_CONFLICT" };
    }
    if (participant === "source") {
      const ref = `refs/heads/${specWorkBranchName(spec, scope.topic)}`;
      const refs = await worktree.git.lsRemote(ref, { cwd: worktree.cwd });
      if (!(refs instanceof Map) || refs.get(ref) !== head) return { ok: false, code: "SEMANTIC_REVIEW_SOURCE_CHANGED" };
    }
    const authority = await store.getScopedAuthority("semantic", scope, CURRENT);
    let sourceValue = authority.value;
    if (participant === "target" && authority.status === "present" && authority.digest !== digest) {
      const completedValue = { schema, scope, sectionSha256: pending.sectionSha256, commit: pending.targetCommit,
        reviewer: pending.reviewer, requestHash };
      if (canonicalJson(authority.value) !== canonicalJson(completedValue)) return { ok: false, code: "SEMANTIC_REVIEW_CONFLICT" };
      sourceValue = pending.priorAuthority;
      if (digest === null && sourceValue === null) return { ok: true, map: null, digest: null, head };
      if (!sourceValue || sha256(canonicalJson(sourceValue)) !== digest) return { ok: false, code: "SEMANTIC_REVIEW_CONFLICT" };
    } else if (digest === null && authority.status === "missing") return { ok: true, map: null, digest: null, head };
    else if (authority.status !== "present" || authority.digest !== digest) return { ok: false, code: "SEMANTIC_REVIEW_CONFLICT" };
    if (!validRecord(sourceValue, scope)) {
      return { ok: false, code: "SEMANTIC_REVIEW_CONFLICT" };
    }
    const text = await worktree.git.show(head, `.specs/${spec}/README.md`, { cwd: worktree.cwd });
    const region = semanticReviewRegion(text);
    if (!region.map || typeof region.material !== "string" || sha256(region.material) !== sourceValue.sectionSha256) {
      return { ok: false, code: "SEMANTIC_REVIEW_CONFLICT" };
    }
    await worktree.git.run(["merge-base", "--is-ancestor", sourceValue.commit, head], { cwd: worktree.cwd });
    return { ok: true, map: region.map, digest, head };
  } catch { return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" }; }
}

// Reserve the exact owner operation before pushing. The guarded CAS makes the
// prior decision and (for branch transfer) its source decision part of the
// same atomic precondition.
export async function reserveSemanticReview({ store, project, spec, topic = null, worktree, requestHash,
  reviewer, baseCommit, targetCommit, targetTree, expectedDigest, sourceGuard = null, sourceHead = null, response = null, worktreeDigest = null, lease }) {
  try {
    if (typeof store?.compareAndSetScopedAuthorityWithGuards !== "function" ||
        !DIGEST.test(requestHash ?? "") || !DIGEST.test(reviewer ?? "") ||
        !GIT_ID.test(baseCommit ?? "") || !GIT_ID.test(targetCommit ?? "") || !GIT_ID.test(targetTree ?? "") ||
        !(expectedDigest === null || DIGEST.test(expectedDigest ?? "")) ||
        !(worktreeDigest === null || DIGEST.test(worktreeDigest ?? ""))) return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" };
    const scope = scoped(project, spec, topic, worktree);
    await assertAuthorityRunnerLease(lease, { store, scope, requestHash });
    const text = await worktree.git.show(targetCommit, `.specs/${spec}/README.md`, { cwd: worktree.cwd });
    const region = semanticReviewRegion(text);
    if (!region.map || typeof region.material !== "string" ||
        await worktree.git.objectId(targetCommit, `.specs/${spec}`, { cwd: worktree.cwd }) !== targetTree) {
      return { ok: false, code: "SEMANTIC_REVIEW_TARGET_MISMATCH" };
    }
    if (sourceGuard && (sourceGuard.kind !== "semantic" || sourceGuard.key !== CURRENT ||
        sourceGuard.scope?.project !== scope.project || sourceGuard.scope?.repository !== scope.repository ||
        sourceGuard.scope?.spec !== scope.spec || !GIT_ID.test(sourceHead ?? "") ||
        typeof sourceGuard.scope.topic !== "string" || canonicalJson(sourceGuard.scope) === canonicalJson(scope))) {
      return { ok: false, code: "SEMANTIC_REVIEW_SCOPE_MISMATCH" };
    }
    if (sourceGuard) {
      const sourceRef = `refs/heads/${specWorkBranchName(spec, sourceGuard.scope.topic)}`;
      const refs = await worktree.git.lsRemote(sourceRef, { cwd: worktree.cwd });
      if (!(refs instanceof Map) || refs.get(sourceRef) !== sourceHead) return { ok: false, code: "SEMANTIC_REVIEW_SOURCE_CHANGED" };
    }
    let existing = await readSemanticReviewReservation({ store, project, spec, topic, worktree, requestHash });
    let priorAuthority = existing.status === "present" ? existing.value.priorAuthority : null;
    if (existing.status === "missing") {
      const prior = await store.getScopedAuthority("semantic", scope, CURRENT);
      if (prior.status === "unavailable" || (prior.status === "missing" ? null : prior.digest) !== expectedDigest) {
        return { ok: false, code: "SEMANTIC_REVIEW_CONFLICT" };
      }
      priorAuthority = prior.status === "present" ? prior.value : null;
    }
    const value = { schema: reservationSchema, scope, requestHash, reviewer, baseCommit, targetCommit, targetTree,
      expectedDigest, priorAuthority, sectionSha256: sha256(region.material), sourceGuard, sourceHead, response,
      ...(worktreeDigest === null ? {} : { worktreeDigest }), state: "pending" };
    if (existing.status === "missing") {
      const guards = [{ kind: "semantic", scope, key: CURRENT, expectedDigest }, ...(sourceGuard ? [sourceGuard] : [])];
      const reserved = await store.compareAndSetScopedAuthorityWithGuards({ guards, kind: "semantic-transfer", scope,
        key: requestHash, expectedDigest: null, value });
      if (!reserved.ok) return { ok: false, code: reserved.conflict ? "SEMANTIC_REVIEW_CONFLICT" : "SEMANTIC_REVIEW_UNAVAILABLE" };
      existing = await readSemanticReviewReservation({ store, project, spec, topic, worktree, requestHash });
    }
    if (existing.status !== "present") return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" };
    if (existing.value.state === "cancelled") {
      // An exactly rejected push may be retried only for the same owner,
      // target and previously observed authority. A later review or a
      // different proposal invalidates this replay via the guarded CAS.
      const { barriers: ignored, cancelBarriers: ignoredCancel, restoredWorktreeDigest: ignoredRestored,
        worktreeDigest: ignoredWorktree, ...prior } = existing.value;
      const { worktreeDigest: nextWorktree, ...comparable } = value;
      if (canonicalJson({ ...prior, state: "pending" }) !== canonicalJson(comparable)) {
        return { ok: false, code: "SEMANTIC_REVIEW_REQUEST_CONFLICT" };
      }
      const guards = [{ kind: "semantic", scope, key: CURRENT, expectedDigest }, ...(sourceGuard ? [sourceGuard] : [])];
      const reopened = await store.compareAndSetScopedAuthorityWithGuards({ guards, kind: "semantic-transfer", scope,
        key: requestHash, expectedDigest: existing.digest, value });
      if (!reopened.ok) return { ok: false, code: reopened.conflict ? "SEMANTIC_REVIEW_CONFLICT" : "SEMANTIC_REVIEW_UNAVAILABLE" };
      existing = await readSemanticReviewReservation({ store, project, spec, topic, worktree, requestHash });
      if (existing.status !== "present") return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" };
    }
    const { barriers: ignoredBarriers, ...stored } = existing.value;
    if (canonicalJson({ ...stored, state: "pending" }) !== canonicalJson(value)) {
      return { ok: false, code: "SEMANTIC_REVIEW_REQUEST_CONFLICT" };
    }
    if (existing.value.state === "confirmed") return { ok: false, code: "SEMANTIC_REVIEW_ALREADY_CONFIRMED" };
    if (existing.value.state === "locked") {
      if (!Array.isArray(existing.value.barriers) || !existing.value.barriers.length) return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" };
      for (const barrier of existing.value.barriers) {
        const current = await store.getScopedAuthority("semantic", barrier.scope, BARRIER);
        if (current.status !== "present" || current.digest !== barrier.digest || current.value?.state !== "held" ||
            current.value.requestHash !== requestHash) return { ok: false, code: "SEMANTIC_REVIEW_CONFLICT" };
      }
      const currentTarget = await store.getScopedAuthority("semantic", scope, CURRENT);
      if ((currentTarget.status === "missing" ? null : currentTarget.status === "present" ? currentTarget.digest : undefined) !== expectedDigest) {
        return { ok: false, code: "SEMANTIC_REVIEW_CONFLICT" };
      }
      if (sourceGuard) {
        const currentSource = await store.getScopedAuthority("semantic", sourceGuard.scope, CURRENT);
        if ((currentSource.status === "missing" ? null : currentSource.status === "present" ? currentSource.digest : undefined) !== sourceGuard.expectedDigest) {
          return { ok: false, code: "SEMANTIC_REVIEW_CONFLICT" };
        }
      }
      return { ok: true, reused: true, reservation: existing.value };
    }
    const participants = [
      { scope, expectedDigest },
      ...(sourceGuard ? [{ scope: sourceGuard.scope, expectedDigest: sourceGuard.expectedDigest }] : []),
    ].sort((a, b) => canonicalJson(a.scope).localeCompare(canonicalJson(b.scope)));
    const barriers = [];
    for (const participant of participants) {
      const barrier = { schema: barrierSchema, scope: participant.scope, requestHash, reviewer,
        targetScope: scope, baseCommit, targetCommit, targetTree, state: "held" };
      const current = await store.getScopedAuthority("semantic", participant.scope, BARRIER);
      if (current.status === "unavailable") return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" };
      if (current.status === "present" && current.value?.state === "held") {
        if (canonicalJson(current.value) !== canonicalJson(barrier)) return { ok: false, code: "SEMANTIC_REVIEW_BUSY" };
        barriers.push({ scope: participant.scope, digest: current.digest });
        continue;
      }
      if (current.status === "present" && (current.value?.schema !== barrierSchema || current.value.state !== "released")) {
        return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" };
      }
      const acquired = await store.compareAndSetScopedAuthorityWithGuards({ guards: [
        { kind: "semantic", scope: participant.scope, key: CURRENT, expectedDigest: participant.expectedDigest },
        { kind: "semantic-transfer", scope, key: requestHash, expectedDigest: existing.digest },
      ], kind: "semantic", scope: participant.scope, key: BARRIER,
      expectedDigest: current.status === "present" ? current.digest : null, value: barrier });
      if (!acquired.ok) return { ok: false, code: acquired.conflict ? "SEMANTIC_REVIEW_CONFLICT" : "SEMANTIC_REVIEW_UNAVAILABLE" };
      barriers.push({ scope: participant.scope, digest: acquired.digest });
    }
    const locked = { ...value, state: "locked", barriers };
    const acquired = await store.compareAndSetScopedAuthorityWithGuards({
      guards: barriers.map((barrier) => ({ kind: "semantic", scope: barrier.scope, key: BARRIER, expectedDigest: barrier.digest })),
      kind: "semantic-transfer", scope, key: requestHash, expectedDigest: existing.digest, value: locked,
    });
    return acquired.ok ? { ok: true, reused: acquired.reused, reservation: locked }
      : { ok: false, code: acquired.conflict ? "SEMANTIC_REVIEW_CONFLICT" : "SEMANTIC_REVIEW_UNAVAILABLE" };
  } catch { return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" }; }
}

// Record the exact raw checkout after a verified rejected push was restored.
// If the process stops before this durable step, later recovery stays closed.
export async function recordSemanticWorktreeReset({ store, project, spec, topic = null, worktree, requestHash,
  reviewer, priorWorktreeDigest, restoredWorktreeDigest, lease }) {
  try {
    if (!DIGEST.test(priorWorktreeDigest ?? "") || !DIGEST.test(restoredWorktreeDigest ?? "")) return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" };
    const entry = await readSemanticReviewReservation({ store, project, spec, topic, worktree, requestHash });
    if (entry.status !== "present" || entry.value.state !== "cancelled" || entry.value.reviewer !== reviewer ||
        entry.value.worktreeDigest !== priorWorktreeDigest) return { ok: false, code: "SEMANTIC_REVIEW_CONFLICT" };
    await assertAuthorityRunnerLease(lease, { store, scope: entry.scope, requestHash });
    const ref = `refs/heads/${topic === null ? specBranchName(spec) : specWorkBranchName(spec, topic)}`;
    const remote = async () => (await worktree.git.lsRemote(ref, { cwd: worktree.cwd })).get(ref);
    if (await remote() !== entry.value.baseCommit || await remote() !== entry.value.baseCommit) return { ok: false, code: "SEMANTIC_REVIEW_REMOTE_MISMATCH" };
    return await store.compareAndSetScopedAuthorityWithGuards({
      guards: [{ kind: "semantic", scope: entry.scope, key: CURRENT, expectedDigest: entry.value.expectedDigest }],
      kind: "semantic-transfer", scope: entry.scope, key: requestHash, expectedDigest: entry.digest,
      value: { ...entry.value, restoredWorktreeDigest },
    });
  } catch { return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" }; }
}

// A pending record is not authority. Verify the actual remote ref twice and
// atomically compare both the reservation and the previous authority before
// recording the new decision. A late retry cannot overwrite a newer revoke.
export async function confirmSemanticReview({ store, project, spec, topic = null, worktree, requestHash, reviewer, lease }) {
  try {
    const entry = await readSemanticReviewReservation({ store, project, spec, topic, worktree, requestHash });
    if (entry.status !== "present" || entry.value.reviewer !== reviewer) return { ok: false, code: "SEMANTIC_REVIEW_RESERVATION_MISSING" };
    const { value: pending, scope } = entry;
    await assertAuthorityRunnerLease(lease, { store, scope, requestHash });
    if (!["locked", "confirmed"].includes(pending.state) || !Array.isArray(pending.barriers) || !pending.barriers.length) {
      return { ok: false, code: "SEMANTIC_REVIEW_RESERVATION_INCOMPLETE" };
    }
    const ref = `refs/heads/${topic === null ? specBranchName(spec) : specWorkBranchName(spec, topic)}`;
    const remote = async () => (await worktree.git.lsRemote(ref, { cwd: worktree.cwd })).get(ref);
    if (await remote() !== pending.targetCommit ||
        await worktree.git.objectId(pending.targetCommit, `.specs/${spec}`, { cwd: worktree.cwd }) !== pending.targetTree ||
        await remote() !== pending.targetCommit) return { ok: false, code: "SEMANTIC_REVIEW_REMOTE_MISMATCH" };
    const value = { schema, scope, sectionSha256: pending.sectionSha256, commit: pending.targetCommit,
      reviewer: pending.reviewer, requestHash };
    let confirmedDigest = entry.digest;
    let authorityDigest;
    if (pending.state === "locked") {
      const guards = [{ kind: "semantic-transfer", scope, key: requestHash, expectedDigest: entry.digest },
        ...pending.barriers.map((barrier) => ({ kind: "semantic", scope: barrier.scope, key: BARRIER, expectedDigest: barrier.digest })),
        ...(pending.sourceGuard ? [pending.sourceGuard] : [])];
      const recorded = await store.compareAndSetScopedAuthorityWithGuards({ guards, kind: "semantic", scope,
        key: CURRENT, expectedDigest: pending.expectedDigest, value });
      if (!recorded.ok) return { ok: false, code: recorded.conflict ? "SEMANTIC_REVIEW_CONFLICT" : "SEMANTIC_REVIEW_UNAVAILABLE" };
      authorityDigest = recorded.digest;
      const finished = await store.compareAndSetScopedAuthorityWithGuards({ guards: [
        { kind: "semantic", scope, key: CURRENT, expectedDigest: authorityDigest },
        ...pending.barriers.map((barrier) => ({ kind: "semantic", scope: barrier.scope, key: BARRIER, expectedDigest: barrier.digest })),
      ], kind: "semantic-transfer", scope, key: requestHash, expectedDigest: entry.digest, value: { ...pending, state: "confirmed" } });
      if (!finished.ok) return { ok: false, code: finished.conflict ? "SEMANTIC_REVIEW_CONFLICT" : "SEMANTIC_REVIEW_UNAVAILABLE" };
      confirmedDigest = finished.digest;
    } else {
      const current = await store.getScopedAuthority("semantic", scope, CURRENT);
      if (current.status !== "present" || canonicalJson(current.value) !== canonicalJson(value)) {
        return { ok: false, code: "SEMANTIC_REVIEW_CONFLICT" };
      }
      authorityDigest = current.digest;
    }
    for (const barrier of pending.barriers) {
      const current = await store.getScopedAuthority("semantic", barrier.scope, BARRIER);
      if (current.status !== "present") return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" };
      if (current.value?.requestHash !== requestHash) continue; // a later operation owns this scope
      if (current.value.state === "released") continue;
      if (current.value.state !== "held" || current.digest !== barrier.digest) return { ok: false, code: "SEMANTIC_REVIEW_CONFLICT" };
      const released = await store.compareAndSetScopedAuthorityWithGuards({ guards: [
        { kind: "semantic-transfer", scope, key: requestHash, expectedDigest: confirmedDigest },
        { kind: "semantic", scope, key: CURRENT, expectedDigest: authorityDigest },
      ], kind: "semantic", scope: barrier.scope, key: BARRIER, expectedDigest: current.digest,
      value: { ...current.value, state: "released" } });
      if (!released.ok) return { ok: false, code: released.conflict ? "SEMANTIC_REVIEW_CONFLICT" : "SEMANTIC_REVIEW_UNAVAILABLE" };
    }
    return { ok: true, reused: pending.state === "confirmed", response: pending.response };
  } catch { return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" }; }
}

// Cancel only under the exact runner lease, after its push child has not been
// started or has finished, and after the remote twice proves the old base.
// A persisted cancelling state lets the same request finish partial cleanup.
export async function cancelSemanticReview({ store, project, spec, topic = null, worktree, requestHash, reviewer, lease }) {
  try {
    let entry = await readSemanticReviewReservation({ store, project, spec, topic, worktree, requestHash });
    if (entry.status !== "present" || entry.value.reviewer !== reviewer) return { ok: false, code: "SEMANTIC_REVIEW_RESERVATION_MISSING" };
    const scope = entry.scope;
    const phase = await assertAuthorityRunnerLease(lease, { store, scope, requestHash });
    if (phase === "pushing") return { ok: false, code: "AUTHORITY_RUNNER_RECONCILE_REQUIRED" };
    if (entry.value.state === "confirmed") return { ok: false, code: "SEMANTIC_REVIEW_ALREADY_CONFIRMED" };
    if (entry.value.state === "cancelled") return { ok: true, reused: true };
    const ref = `refs/heads/${topic === null ? specBranchName(spec) : specWorkBranchName(spec, topic)}`;
    const remote = async () => (await worktree.git.lsRemote(ref, { cwd: worktree.cwd })).get(ref);
    if (await remote() !== entry.value.baseCommit || await remote() !== entry.value.baseCommit) {
      return { ok: false, code: "SEMANTIC_REVIEW_REMOTE_MISMATCH" };
    }
    if (entry.value.state !== "cancelling") {
      const scopes = [scope, ...(entry.value.sourceGuard ? [entry.value.sourceGuard.scope] : [])];
      const owned = [];
      for (const participantScope of scopes) {
        const barrier = await store.getScopedAuthority("semantic", participantScope, BARRIER);
        if (barrier.status === "unavailable") return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" };
        if (barrier.status === "present" && barrier.value?.state === "held" && barrier.value.requestHash === requestHash) {
          owned.push({ scope: participantScope, digest: barrier.digest });
        }
      }
      const cancelling = { ...entry.value, state: "cancelling", cancelBarriers: owned };
      const marked = await store.compareAndSetScopedAuthorityWithGuards({
        guards: owned.map((barrier) => ({ kind: "semantic", scope: barrier.scope, key: BARRIER, expectedDigest: barrier.digest })),
        kind: "semantic-transfer", scope, key: requestHash, expectedDigest: entry.digest, value: cancelling,
      });
      if (!marked.ok) return { ok: false, code: marked.conflict ? "SEMANTIC_REVIEW_CONFLICT" : "SEMANTIC_REVIEW_UNAVAILABLE" };
      entry = { ...entry, value: cancelling, digest: marked.digest };
    }
    for (const barrier of entry.value.cancelBarriers ?? []) {
      const current = await store.getScopedAuthority("semantic", barrier.scope, BARRIER);
      if (current.status !== "present") return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" };
      if (current.value?.requestHash !== requestHash || current.value.state === "released") continue;
      if (current.value.state !== "held" || current.digest !== barrier.digest) return { ok: false, code: "SEMANTIC_REVIEW_CONFLICT" };
      const released = await store.compareAndSetScopedAuthorityWithGuards({
        guards: [{ kind: "semantic-transfer", scope, key: requestHash, expectedDigest: entry.digest }],
        kind: "semantic", scope: barrier.scope, key: BARRIER, expectedDigest: current.digest,
        value: { ...current.value, state: "released" },
      });
      if (!released.ok) return { ok: false, code: released.conflict ? "SEMANTIC_REVIEW_CONFLICT" : "SEMANTIC_REVIEW_UNAVAILABLE" };
    }
    const cancelled = await store.compareAndSetScopedAuthority("semantic-transfer", scope, requestHash, entry.digest,
      { ...entry.value, state: "cancelled" });
    return cancelled.ok ? { ok: true, reused: cancelled.reused }
      : { ok: false, code: cancelled.conflict ? "SEMANTIC_REVIEW_CONFLICT" : "SEMANTIC_REVIEW_UNAVAILABLE" };
  } catch { return { ok: false, code: "SEMANTIC_REVIEW_UNAVAILABLE" }; }
}

// Older internal callers must migrate to reserve/confirm. Blind post-push
// journal writes can resurrect a later revoked decision.
export async function recordTrustedSemanticReview() {
  throw new Error("semantic review requires a pre-push reservation and guarded confirmation");
}
