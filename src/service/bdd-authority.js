import { coverageRegion, validateStoredCoverageMap } from "../authoring/bdd-coverage.js";
import { canonicalJson, sha256 } from "../authoring/transactions.js";
import { repositoryBindingId } from "./migration-snapshot.js";
import { authorityScope } from "./authority-scope.js";
import { specBranchName, specWorkBranchName } from "./spec-binding.js";
import { assertAuthorityRunnerLease } from "./authority-runner.js";

// This is service-internal authority. Callers must authenticate the project
// owner, validate the BDD map against the exact graph and reserve the operation
// before pushing. Neither an MCP parameter nor a Git trailer is authority.
const KEY = "0".repeat(64);
const DIGEST = /^[a-f0-9]{64}$/u;
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const SCHEMA = "omp-spec-kit/bdd-authority@1";
const MAX_DECISIONS = 10000;
const names = ["project", "repository", "spec", "topic"];

function scoped({ project, spec, topic, worktree }) {
  if (typeof project !== "string" || !project || typeof spec !== "string" || !spec ||
      !(topic === null || (typeof topic === "string" && topic)) ||
      !worktree?.git || typeof worktree.cwd !== "string" || !worktree.cwd ||
      typeof worktree.repoUrl !== "string" || !worktree.repoUrl) return null;
  return authorityScope({ project, spec, topic, worktree });
}
function validDecision(decision) {
  const fields = ["commit", "requestHash", "reviewer", "sectionSha256", "state", ...(decision?.state === "pending" ? ["fingerprint"] : [])];
  return decision && Object.keys(decision).sort().join(",") === fields.sort().join(",") &&
    ["approved", "revoked", "pending", "legacy", "empty", "untrusted"].includes(decision.state) && DIGEST.test(decision.sectionSha256 ?? "") &&
    OID.test(decision.commit ?? "") && DIGEST.test(decision.reviewer ?? "") && DIGEST.test(decision.requestHash ?? "") &&
    (decision.state !== "pending" || DIGEST.test(decision.fingerprint ?? ""));
}
function validRecord(record, scope) {
  if (!record || Object.keys(record).sort().join(",") !== "decisions,schema,scope" || record.schema !== SCHEMA ||
      !record.scope || Object.keys(record.scope).sort().join(",") !== [...names].sort().join(",") ||
      canonicalJson(record.scope) !== canonicalJson(scope) || !Array.isArray(record.decisions) ||
      !record.decisions.length || record.decisions.length > MAX_DECISIONS ||
      !record.decisions.every(validDecision)) return false;
  return new Set(record.decisions.map(({ requestHash }) => requestHash)).size === record.decisions.length;
}
function section(text) {
  const result = coverageRegion(text);
  if (result.material === null) return { status: "missing" };
  if (!result.map || validateStoredCoverageMap(result.map)) return { status: "invalid" };
  return { status: "valid", map: result.map, sectionSha256: sha256(result.material) };
}
async function remoteHead(worktree, spec, topic) {
  const branch = topic === null ? specBranchName(spec) : specWorkBranchName(spec, topic);
  const ref = `refs/heads/${branch}`;
  const refs = await worktree.git.lsRemote(ref, { cwd: worktree.cwd });
  return refs instanceof Map ? refs.get(ref) ?? null : null;
}

// A canonical pre-journal map is reported as legacy, never as verified.
// After the first journal decision, any absent/modified/stale section is
// invalid and MUST NOT fall back to the raw Git block.
export async function readBddCoverageAuthority({ store, project, spec, topic = null, worktree }) {
  const scope = scoped({ project, spec, topic, worktree });
  if (!scope || !OID.test(worktree?.head ?? "") || typeof store?.getScopedAuthority !== "function") {
    return { status: "unavailable" };
  }
  try {
    const stored = await store.getScopedAuthority("bdd", scope, KEY);
    if (!stored || stored.status === "unavailable") return { status: "unavailable" };
    if (!["present", "missing"].includes(stored.status)) return { status: "unavailable" };
    const text = await worktree.git.show(worktree.head, `.specs/${spec}/ACCEPTANCE_CRITERIA.md`, { cwd: worktree.cwd });
    const current = section(text);
    if (stored.status === "missing") {
      if (current.status === "invalid") return { status: "invalid", reason: "malformed" };
      return topic === null && current.status === "valid"
        ? { status: "legacy", map: current.map, authorityDigest: null }
        : { status: "missing", authorityDigest: null };
    }
    if (!validRecord(stored.value, scope) || !DIGEST.test(stored.digest ?? "")) {
      return { status: "invalid", reason: "malformed-authority" };
    }
    const decision = stored.value.decisions.at(-1);
    if (decision.state === "revoked") return { status: "invalid", reason: "revoked", authorityDigest: stored.digest };
    if (decision.state === "pending") return { status: "invalid", reason: "pending", authorityDigest: stored.digest };
    if (decision.state === "empty") return current.status === "missing"
      ? { status: "missing", authorityDigest: stored.digest }
      : { status: "invalid", reason: "section-mismatch", authorityDigest: stored.digest };
    if (current.status !== "valid" || current.sectionSha256 !== decision.sectionSha256) {
      return { status: "invalid", reason: "section-mismatch", authorityDigest: stored.digest };
    }
    try { await worktree.git.run(["merge-base", "--is-ancestor", decision.commit, worktree.head], { cwd: worktree.cwd }); }
    catch { return { status: "invalid", reason: "commit-mismatch", authorityDigest: stored.digest }; }
    if (decision.state === "legacy") return { status: "legacy", map: current.map, authorityDigest: stored.digest };
    if (decision.state === "untrusted") return { status: "missing", authorityDigest: stored.digest };
    return { status: "trusted", map: current.map, receipt: decision, authorityDigest: stored.digest };
  } catch { return { status: "unavailable" }; }
}

export async function trustedBddCoverage(args) {
  const result = await readBddCoverageAuthority(args);
  return result.status === "trusted" ? result.map : null;
}

async function record({ store, project, spec, topic = null, worktree, commit, reviewer,
  requestHash, expectedDigest, state, guards = [] }) {
  const scope = scoped({ project, spec, topic, worktree });
  if (!scope || !OID.test(commit ?? "") || !DIGEST.test(reviewer ?? "") || !DIGEST.test(requestHash ?? "") ||
      !(expectedDigest === null || DIGEST.test(expectedDigest ?? "")) ||
      typeof store?.getScopedAuthority !== "function" || typeof store?.compareAndSetScopedAuthority !== "function") {
    return { ok: false, code: "BDD_AUTHORITY_INVALID" };
  }
  try {
    if (await remoteHead(worktree, spec, topic) !== commit) return { ok: false, code: "BDD_REMOTE_MISMATCH" };
    const text = await worktree.git.show(commit, `.specs/${spec}/ACCEPTANCE_CRITERIA.md`, { cwd: worktree.cwd });
    const currentSection = section(text);
    if (currentSection.status !== "valid") return { ok: false, code: "BDD_COVERAGE_INVALID" };
    const stored = await store.getScopedAuthority("bdd", scope, KEY);
    if (!stored || stored.status === "unavailable") return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" };
    if (!["present", "missing"].includes(stored.status)) return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" };
    if (stored.status === "present" && !validRecord(stored.value, scope)) return { ok: false, code: "BDD_AUTHORITY_INVALID" };
    const previous = stored.status === "present" ? stored.value.decisions : [];
    if (previous.at(-1)?.state === "pending") return { ok: false, code: "BDD_TRANSFER_PENDING" };
    const decision = { state, sectionSha256: currentSection.sectionSha256, commit, reviewer, requestHash };
    const prior = previous.find((item) => item.requestHash === requestHash);
    if (prior) {
      if (prior !== previous.at(-1) || canonicalJson(prior) !== canonicalJson(decision)) {
        return { ok: false, code: "BDD_REQUEST_REPLAYED" };
      }
      return { ok: true, receipt: prior, authorityDigest: stored.digest, reused: true };
    }
    if ((stored.digest ?? null) !== expectedDigest) return { ok: false, code: "BDD_AUTHORITY_CONFLICT" };
    if (previous.length >= MAX_DECISIONS) return { ok: false, code: "BDD_AUTHORITY_FULL" };
    if (previous.length) {
      try { await worktree.git.run(["merge-base", "--is-ancestor", previous.at(-1).commit, commit], { cwd: worktree.cwd }); }
      catch { return { ok: false, code: "BDD_COMMIT_MISMATCH" }; }
    }
    if (await remoteHead(worktree, spec, topic) !== commit) return { ok: false, code: "BDD_REMOTE_MISMATCH" };
    const next = { schema: SCHEMA, scope, decisions: [...previous, decision] };
    if (guards.length && typeof store.compareAndSetScopedAuthorityWithGuards !== "function") {
      return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" };
    }
    const written = guards.length
      ? await store.compareAndSetScopedAuthorityWithGuards({ guards, kind: "bdd", scope, key: KEY, expectedDigest, value: next })
      : await store.compareAndSetScopedAuthority("bdd", scope, KEY, expectedDigest, next);
    if (!written?.ok) return { ok: false, code: written?.conflict ? "BDD_AUTHORITY_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
    return { ok: true, receipt: decision, authorityDigest: written.digest, reused: written.reused === true };
  } catch { return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" }; }
}

export function recordTrustedBddCoverage(args) { return record({ ...args, state: "approved" }); }
export function revokeTrustedBddCoverage(args) { return record({ ...args, state: "revoked" }); }

const REVIEW_SCHEMA = "omp-spec-kit/bdd-review@1";
const reviewNames = ["project", "repository", "spec", "topic", "requestHash", "reviewer",
  "baseCommit", "targetCommit", "targetTree", "expectedDigest", "response"];
function reviewEntry(entry) {
  if (!entry || typeof entry.project !== "string" || !entry.project || !DIGEST.test(entry.repository ?? "") ||
      typeof entry.spec !== "string" || !entry.spec || !(entry.topic === null || (typeof entry.topic === "string" && entry.topic)) ||
      !["requestHash", "reviewer"].every((key) => DIGEST.test(entry[key] ?? "")) ||
      !["baseCommit", "targetCommit", "targetTree"].every((key) => OID.test(entry[key] ?? "")) ||
      !(entry.expectedDigest === null || DIGEST.test(entry.expectedDigest ?? "")) ||
      !(entry.response === undefined || entry.response === null || (typeof entry.response === "object" && !Array.isArray(entry.response))) ||
      (entry.response && Buffer.byteLength(canonicalJson(entry.response), "utf8") > 1024 * 1024)) return null;
  return Object.fromEntries(reviewNames.map((key) => [key, key === "response" ? entry.response ?? null : entry[key]]));
}
function validReview(value, entry) {
  return value && value.schema === REVIEW_SCHEMA && ["intent", "pending", "confirmed", "cancelled"].includes(value.state) &&
    (DIGEST.test(value.pendingDigest ?? "") || (value.pendingDigest === null && ["intent", "cancelled"].includes(value.state))) &&
    Object.keys(value).sort().join(",") === [...reviewNames, "schema", "state", "pendingDigest"].sort().join(",") &&
    canonicalJson(reviewEntry(value)) === canonicalJson(entry);
}

// Owner approval of a topic/canonical BDD map uses a durable barrier before
// push. The caller must first compile the owner's decision against the exact
// target graph; these functions do not accept an MCP-supplied approval flag.
export async function reserveBddReview({ store, worktree, lease, ...input }) {
  const entry = reviewEntry(input);
  if (!entry || !worktree?.git || repositoryBindingId(worktree.repoUrl ?? "") !== entry.repository ||
      typeof store?.getScopedAuthority !== "function" || typeof store?.compareAndSetScopedAuthority !== "function") {
    return { ok: false, code: "BDD_REVIEW_INVALID" };
  }
  const scope = Object.fromEntries(names.map((key) => [key, entry[key]]));
  try {
    const phase = await assertAuthorityRunnerLease(lease, { store, scope, requestHash: entry.requestHash });
    if (phase === "pushing") return { ok: false, code: "AUTHORITY_RUNNER_RECONCILE_REQUIRED" };
    let reservation = await store.getScopedAuthority("bdd-review", scope, entry.requestHash);
    if (!reservation || reservation.status === "unavailable") return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" };
    if (reservation.status === "present") {
      if (!validReview(reservation.value, entry) || reservation.value.state === "cancelled") return { ok: false, code: "BDD_REVIEW_CONFLICT" };
      if (reservation.value.state === "confirmed") return { ok: false, code: "BDD_REVIEW_ALREADY_CONFIRMED" };
      if (reservation.value.state === "pending") {
        if (phase !== "before-push" || await remoteHead(worktree, entry.spec, entry.topic) !== entry.baseCommit ||
            await worktree.git.objectId(entry.targetCommit, `.specs/${entry.spec}`, { cwd: worktree.cwd }) !== entry.targetTree) {
          return { ok: false, code: "BDD_REVIEW_TARGET_MISMATCH" };
        }
        const current = await store.getScopedAuthority("bdd", scope, KEY);
        if (!current || current.status === "unavailable") return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" };
        const marker = current.value?.decisions?.at(-1);
        if (current.status !== "present" || current.digest !== reservation.value.pendingDigest ||
            !validRecord(current.value, scope) || marker?.state !== "pending" ||
            marker.requestHash !== entry.requestHash || marker.fingerprint !== sha256(canonicalJson(entry))) {
          return { ok: false, code: "BDD_REVIEW_CONFLICT" };
        }
        return { ok: true, state: "pending", digest: reservation.digest, reused: true };
      }
    } else {
      const intent = { schema: REVIEW_SCHEMA, ...entry, pendingDigest: null, state: "intent" };
      const created = await store.compareAndSetScopedAuthority("bdd-review", scope, entry.requestHash, null, intent);
      if (!created?.ok) return { ok: false, code: created?.conflict ? "BDD_REVIEW_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
      reservation = { status: "present", digest: created.digest, value: intent };
    }
    if (await remoteHead(worktree, entry.spec, entry.topic) !== entry.baseCommit ||
        await worktree.git.objectId(entry.targetCommit, `.specs/${entry.spec}`, { cwd: worktree.cwd }) !== entry.targetTree) {
      return { ok: false, code: "BDD_REVIEW_TARGET_MISMATCH" };
    }
    try { await worktree.git.run(["merge-base", "--is-ancestor", entry.baseCommit, entry.targetCommit], { cwd: worktree.cwd }); }
    catch { return { ok: false, code: "BDD_REVIEW_TARGET_MISMATCH" }; }
    const text = await worktree.git.show(entry.targetCommit, `.specs/${entry.spec}/ACCEPTANCE_CRITERIA.md`, { cwd: worktree.cwd });
    const target = section(text);
    if (target.status !== "valid") return { ok: false, code: "BDD_COVERAGE_INVALID" };
    const current = await store.getScopedAuthority("bdd", scope, KEY);
    if (!current || current.status === "unavailable") return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" };
    if (current.status === "present" && !validRecord(current.value, scope)) return { ok: false, code: "BDD_AUTHORITY_INVALID" };
    const previous = current.status === "present" ? current.value.decisions : [];
    const fingerprint = sha256(canonicalJson(entry));
    let pendingDigest = current.digest ?? null;
    if (previous.at(-1)?.state === "pending") {
      if (previous.at(-1).requestHash !== entry.requestHash || previous.at(-1).fingerprint !== fingerprint) {
        return { ok: false, code: "BDD_REVIEW_CONFLICT" };
      }
    } else {
      if (pendingDigest !== entry.expectedDigest || previous.some((item) => item.requestHash === entry.requestHash)) {
        return { ok: false, code: "BDD_REVIEW_CONFLICT" };
      }
      if (previous.length >= MAX_DECISIONS) return { ok: false, code: "BDD_AUTHORITY_FULL" };
      if (previous.length) {
        try { await worktree.git.run(["merge-base", "--is-ancestor", previous.at(-1).commit, entry.baseCommit], { cwd: worktree.cwd }); }
        catch { return { ok: false, code: "BDD_COMMIT_MISMATCH" }; }
      }
      const marker = { state: "pending", sectionSha256: target.sectionSha256, commit: entry.baseCommit,
        reviewer: entry.reviewer, requestHash: entry.requestHash, fingerprint };
      const frozen = await store.compareAndSetScopedAuthority("bdd", scope, KEY, entry.expectedDigest,
        { schema: SCHEMA, scope, decisions: [...previous, marker] });
      if (!frozen?.ok) return { ok: false, code: frozen?.conflict ? "BDD_REVIEW_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
      pendingDigest = frozen.digest;
    }
    const saved = await store.compareAndSetScopedAuthority("bdd-review", scope, entry.requestHash, reservation.digest,
      { schema: REVIEW_SCHEMA, ...entry, pendingDigest, state: "pending" });
    if (!saved?.ok) return { ok: false, code: saved?.conflict ? "BDD_REVIEW_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
    return { ok: true, state: "pending", digest: saved.digest, reused: saved.reused === true };
  } catch { return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" }; }
}

export async function confirmBddReview({ store, project, repository, spec, topic = null, requestHash, reviewer, worktree, lease }) {
  const scope = { project, repository, spec, topic };
  if (!DIGEST.test(repository ?? "") || !DIGEST.test(requestHash ?? "") || !DIGEST.test(reviewer ?? "") ||
      !worktree?.git || repositoryBindingId(worktree.repoUrl ?? "") !== repository) return { ok: false, code: "BDD_REVIEW_INVALID" };
  try {
    const phase = await assertAuthorityRunnerLease(lease, { store, scope, requestHash });
    if (phase === "pushing") return { ok: false, code: "AUTHORITY_RUNNER_RECONCILE_REQUIRED" };
    const saved = await store.getScopedAuthority("bdd-review", scope, requestHash);
    if (!saved || saved.status !== "present") return { ok: false, code: saved?.status === "missing" ? "BDD_REVIEW_MISSING" : "BDD_AUTHORITY_UNAVAILABLE" };
    const entry = reviewEntry(saved.value);
    if (!entry || !validReview(saved.value, entry) || canonicalJson(scope) !== canonicalJson(Object.fromEntries(names.map((key) => [key, entry[key]]))) ||
        entry.requestHash !== requestHash || entry.reviewer !== reviewer || saved.value.state === "cancelled") return { ok: false, code: "BDD_REVIEW_CONFLICT" };
    if (await remoteHead(worktree, spec, topic) !== entry.targetCommit ||
        await worktree.git.objectId(entry.targetCommit, `.specs/${spec}`, { cwd: worktree.cwd }) !== entry.targetTree) {
      return { ok: false, code: "BDD_REVIEW_TARGET_MISMATCH" };
    }
    const target = await readBddCoverageAuthority({ store, project, spec, topic, worktree: { ...worktree, head: entry.targetCommit } });
    if (target.status === "trusted" && target.receipt.requestHash === requestHash && target.receipt.reviewer === reviewer &&
        target.receipt.commit === entry.targetCommit) {
      if (saved.value.state === "confirmed") return { ok: true, receipt: target.receipt, reused: true };
      const confirmed = await store.compareAndSetScopedAuthority("bdd-review", scope, requestHash, saved.digest,
        { ...saved.value, state: "confirmed" });
      return confirmed?.ok ? { ok: true, receipt: target.receipt, reused: true }
        : { ok: false, code: confirmed?.conflict ? "BDD_REVIEW_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
    }
    if (saved.value.state !== "pending") return { ok: false, code: "BDD_REVIEW_CONFLICT" };
    const text = await worktree.git.show(entry.targetCommit, `.specs/${spec}/ACCEPTANCE_CRITERIA.md`, { cwd: worktree.cwd });
    const region = section(text);
    if (region.status !== "valid") return { ok: false, code: "BDD_COVERAGE_INVALID" };
    const current = await store.getScopedAuthority("bdd", scope, KEY);
    if (!current || current.status !== "present" || current.digest !== saved.value.pendingDigest || !validRecord(current.value, scope)) {
      return { ok: false, code: "BDD_REVIEW_CONFLICT" };
    }
    const marker = current.value.decisions.at(-1);
    if (marker.state !== "pending" || marker.requestHash !== requestHash || marker.fingerprint !== sha256(canonicalJson(entry)) ||
        marker.sectionSha256 !== region.sectionSha256) return { ok: false, code: "BDD_REVIEW_CONFLICT" };
    if (await remoteHead(worktree, spec, topic) !== entry.targetCommit) return { ok: false, code: "BDD_REVIEW_TARGET_MISMATCH" };
    const decision = { state: "approved", sectionSha256: region.sectionSha256, commit: entry.targetCommit, reviewer, requestHash };
    const written = await store.compareAndSetScopedAuthorityWithGuards({
      guards: [{ kind: "bdd-review", scope, key: requestHash, expectedDigest: saved.digest }],
      kind: "bdd", scope, key: KEY, expectedDigest: saved.value.pendingDigest,
      value: { schema: SCHEMA, scope, decisions: [...current.value.decisions.slice(0, -1), decision] },
    });
    if (!written?.ok) return { ok: false, code: written?.conflict ? "BDD_REVIEW_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
    const confirmed = await store.compareAndSetScopedAuthority("bdd-review", scope, requestHash, saved.digest,
      { ...saved.value, state: "confirmed" });
    if (!confirmed?.ok) return { ok: false, code: confirmed?.conflict ? "BDD_REVIEW_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
    return { ok: true, receipt: decision, reused: false };
  } catch { return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" }; }
}

export async function cancelBddReview({ store, worktree, lease, ...input }) {
  const entry = reviewEntry(input);
  if (!entry || !worktree?.git || repositoryBindingId(worktree.repoUrl ?? "") !== entry.repository) {
    return { ok: false, code: "BDD_REVIEW_INVALID" };
  }
  const scope = Object.fromEntries(names.map((key) => [key, entry[key]]));
  try {
    const phase = await assertAuthorityRunnerLease(lease, { store, scope, requestHash: entry.requestHash });
    if (phase === "pushing") return { ok: false, code: "AUTHORITY_RUNNER_RECONCILE_REQUIRED" };
    if (await remoteHead(worktree, entry.spec, entry.topic) !== entry.baseCommit) return { ok: false, code: "BDD_REVIEW_TARGET_MISMATCH" };
    const reservation = await store.getScopedAuthority("bdd-review", scope, entry.requestHash);
    if (!reservation || reservation.status === "unavailable") return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" };
    if (reservation.status === "present") {
      if (!validReview(reservation.value, entry)) return { ok: false, code: "BDD_REVIEW_CONFLICT" };
      if (reservation.value.state === "confirmed") return { ok: false, code: "BDD_REVIEW_ALREADY_CONFIRMED" };
      if (reservation.value.state === "cancelled") return { ok: true, reused: true };
    }
    const current = await store.getScopedAuthority("bdd", scope, KEY);
    if (!current || current.status === "unavailable") return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" };
    if (current.status === "present" && !validRecord(current.value, scope)) return { ok: false, code: "BDD_AUTHORITY_INVALID" };
    const last = current.status === "present" ? current.value.decisions.at(-1) : null;
    const fingerprint = sha256(canonicalJson(entry));
    const pending = last?.state === "pending" && last.requestHash === entry.requestHash && last.fingerprint === fingerprint;
    const restored = entry.expectedDigest === null && last?.requestHash === entry.requestHash &&
      last.commit === entry.baseCommit && ["legacy", "empty", "untrusted"].includes(last.state);
    if (!pending && !restored && (current.digest ?? null) !== entry.expectedDigest) return { ok: false, code: "BDD_REVIEW_CONFLICT" };
    if (pending) {
      const previous = current.value.decisions.slice(0, -1);
      if (!previous.length) {
        const text = await worktree.git.show(entry.baseCommit, `.specs/${entry.spec}/ACCEPTANCE_CRITERIA.md`, { cwd: worktree.cwd });
        const base = section(text);
        if (base.status === "invalid") return { ok: false, code: "BDD_AUTHORITY_INVALID" };
        previous.push({ state: base.status === "missing" ? "empty" : entry.topic === null ? "legacy" : "untrusted",
          sectionSha256: base.status === "valid" ? base.sectionSha256 : "0".repeat(64), commit: entry.baseCommit,
          reviewer: entry.reviewer, requestHash: entry.requestHash });
      }
      const released = await store.compareAndSetScopedAuthority("bdd", scope, KEY, current.digest,
        { schema: SCHEMA, scope, decisions: previous });
      if (!released?.ok) return { ok: false, code: released?.conflict ? "BDD_REVIEW_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
    }
    const cancelled = reservation.status === "present"
      ? await store.compareAndSetScopedAuthority("bdd-review", scope, entry.requestHash, reservation.digest,
        { ...reservation.value, state: "cancelled" })
      : await store.compareAndSetScopedAuthority("bdd-review", scope, entry.requestHash, null,
        { schema: REVIEW_SCHEMA, ...entry, pendingDigest: pending ? current.digest : "0".repeat(64), state: "cancelled" });
    if (!cancelled?.ok) return { ok: false, code: cancelled?.conflict ? "BDD_REVIEW_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
    return { ok: true, reused: false };
  } catch { return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" }; }
}

const TRANSFER_SCHEMA = "omp-spec-kit/bdd-transfer@1";
const transferNames = ["project", "repository", "spec", "topic", "requestHash", "reviewer", "sourceTopic",
  "sourceCommit", "sourceTree", "sourceAuthorityDigest", "baseCommit", "targetCommit", "targetTree", "expectedDigest"];
function transferEntry(entry) {
  if (!entry || typeof entry.project !== "string" || !entry.project || !DIGEST.test(entry.repository ?? "") ||
      typeof entry.spec !== "string" || !entry.spec || entry.topic !== null ||
      typeof entry.sourceTopic !== "string" || !entry.sourceTopic ||
      !["requestHash", "reviewer", "sourceAuthorityDigest"].every((key) => DIGEST.test(entry[key] ?? "")) ||
      !["sourceCommit", "sourceTree", "baseCommit", "targetCommit", "targetTree"].every((key) => OID.test(entry[key] ?? "")) ||
      !(entry.expectedDigest === null || DIGEST.test(entry.expectedDigest ?? ""))) return null;
  return Object.fromEntries(transferNames.map((key) => [key, entry[key]]));
}
function validTransfer(value, expected) {
  return value && value.schema === TRANSFER_SCHEMA && ["intent", "pending", "confirmed", "cancelled"].includes(value.state) &&
    (DIGEST.test(value.pendingDigest ?? "") || (value.pendingDigest === null && ["intent", "cancelled"].includes(value.state))) &&
    (DIGEST.test(value.sourcePendingDigest ?? "") || (value.sourcePendingDigest === null && ["intent", "cancelled"].includes(value.state))) &&
    Object.keys(value).sort().join(",") === [...transferNames, "schema", "state", "pendingDigest", "sourcePendingDigest"].sort().join(",") &&
    canonicalJson(transferEntry(value)) === canonicalJson(expected);
}

// Reserve only after owner authorization and validation of the candidate merge.
// A reservation is not a decision and cannot itself authorize a merge.
export async function reserveBddTransfer({ store, worktree, lease, ...input }) {
  const entry = transferEntry(input);
  if (!entry || !worktree?.git || repositoryBindingId(worktree.repoUrl ?? "") !== entry.repository ||
      typeof store?.getScopedAuthority !== "function" || typeof store?.compareAndSetScopedAuthority !== "function" ||
      typeof store?.compareAndSetScopedAuthorityWithGuards !== "function") {
    return { ok: false, code: "BDD_TRANSFER_INVALID" };
  }
  const scope = Object.fromEntries(names.map((key) => [key, entry[key]]));
  try {
    const phase = await assertAuthorityRunnerLease(lease, { store, scope, requestHash: entry.requestHash });
    if (phase === "pushing") return { ok: false, code: "AUTHORITY_RUNNER_RECONCILE_REQUIRED" };
    let current = await store.getScopedAuthority("bdd-transfer", scope, entry.requestHash);
    if (!current || current.status === "unavailable") return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" };
    if (current.status === "present") {
      if (!validTransfer(current.value, entry)) return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
      if (current.value.state === "cancelled") return { ok: false, code: "BDD_TRANSFER_CANCELLED" };
      if (current.value.state === "confirmed") return { ok: false, code: "BDD_TRANSFER_ALREADY_CONFIRMED" };
      if (current.value.state === "pending") {
        if (phase !== "before-push" || await remoteHead(worktree, entry.spec, null) !== entry.baseCommit ||
            await worktree.git.objectId(entry.targetCommit, `.specs/${entry.spec}`, { cwd: worktree.cwd }) !== entry.targetTree) {
          return { ok: false, code: "BDD_TRANSFER_SOURCE_MISMATCH" };
        }
        const reserved = await readReservedBddSource({ store, ...scope, requestHash: entry.requestHash,
          reviewer: entry.reviewer, worktree, lease });
        if (!reserved.ok || reserved.transferred) return { ok: false, code: reserved.code ?? "BDD_TRANSFER_CONFLICT" };
        return { ok: true, state: "pending", digest: current.digest, reused: true };
      }
    } else {
      const intent = { schema: TRANSFER_SCHEMA, ...entry, pendingDigest: null, sourcePendingDigest: null, state: "intent" };
      const created = await store.compareAndSetScopedAuthority("bdd-transfer", scope, entry.requestHash, null, intent);
      if (!created?.ok) return { ok: false, code: created?.conflict ? "BDD_TRANSFER_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
      current = { status: "present", digest: created.digest, value: intent };
    }
    if (await remoteHead(worktree, entry.spec, null) !== entry.baseCommit ||
        await remoteHead(worktree, entry.spec, entry.sourceTopic) !== entry.sourceCommit ||
        await worktree.git.objectId(entry.sourceCommit, `.specs/${entry.spec}`, { cwd: worktree.cwd }) !== entry.sourceTree ||
        await worktree.git.objectId(entry.targetCommit, `.specs/${entry.spec}`, { cwd: worktree.cwd }) !== entry.targetTree) {
      return { ok: false, code: "BDD_TRANSFER_SOURCE_MISMATCH" };
    }
    const fingerprint = sha256(canonicalJson(entry));
    const sourceScope = { ...scope, topic: entry.sourceTopic };
    const sourceStored = await store.getScopedAuthority("bdd", sourceScope, KEY);
    if (!sourceStored || sourceStored.status !== "present" || !validRecord(sourceStored.value, sourceScope)) {
      return { ok: false, code: "BDD_TRANSFER_SOURCE_UNTRUSTED" };
    }
    let sourcePendingDigest = sourceStored.digest;
    let sourceDecisions = sourceStored.value.decisions;
    let needsSourceFreeze = false;
    if (sourceDecisions.at(-1)?.state === "pending") {
      const marker = sourceDecisions.at(-1);
      const before = { schema: SCHEMA, scope: sourceScope, decisions: sourceDecisions.slice(0, -1) };
      if (marker.requestHash !== entry.requestHash || marker.fingerprint !== fingerprint ||
          sha256(canonicalJson(before)) !== entry.sourceAuthorityDigest || before.decisions.at(-1)?.state !== "approved") {
        return { ok: false, code: "BDD_TRANSFER_SOURCE_UNTRUSTED" };
      }
      sourceDecisions = before.decisions;
    } else {
      const source = await readBddCoverageAuthority({ store, project: entry.project, spec: entry.spec, topic: entry.sourceTopic,
        worktree: { ...worktree, head: entry.sourceCommit } });
      if (source.status !== "trusted" || source.authorityDigest !== entry.sourceAuthorityDigest) {
        return { ok: false, code: "BDD_TRANSFER_SOURCE_UNTRUSTED" };
      }
      needsSourceFreeze = true;
    }
    const sourceDecision = sourceDecisions.at(-1);
    const sourceText = await worktree.git.show(entry.sourceCommit, `.specs/${entry.spec}/ACCEPTANCE_CRITERIA.md`, { cwd: worktree.cwd });
    const sourceSection = section(sourceText);
    if (!sourceDecision || sourceDecision.state !== "approved" || sourceSection.status !== "valid" ||
        sourceSection.sectionSha256 !== sourceDecision.sectionSha256) return { ok: false, code: "BDD_TRANSFER_SOURCE_UNTRUSTED" };
    try { await worktree.git.run(["merge-base", "--is-ancestor", sourceDecision.commit, entry.sourceCommit], { cwd: worktree.cwd }); }
    catch { return { ok: false, code: "BDD_TRANSFER_SOURCE_UNTRUSTED" }; }
    const text = await worktree.git.show(entry.targetCommit, `.specs/${entry.spec}/ACCEPTANCE_CRITERIA.md`, { cwd: worktree.cwd });
    const target = section(text);
    if (target.status !== "valid" || target.sectionSha256 !== sourceDecision.sectionSha256) {
      return { ok: false, code: "BDD_TRANSFER_COVERAGE_MISMATCH" };
    }
    const targetJournal = await store.getScopedAuthority("bdd", scope, KEY);
    if (!targetJournal || targetJournal.status === "unavailable") return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" };
    if (targetJournal.status === "present" && !validRecord(targetJournal.value, scope)) return { ok: false, code: "BDD_AUTHORITY_INVALID" };
    const prior = targetJournal.status === "present" ? targetJournal.value.decisions : [];
    let pendingDigest = targetJournal.digest ?? null;
    if (prior.at(-1)?.state === "pending") {
      if (prior.at(-1).requestHash !== entry.requestHash || prior.at(-1).fingerprint !== fingerprint) {
        return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
      }
    } else {
      if (pendingDigest !== entry.expectedDigest || prior.some((item) => item.requestHash === entry.requestHash)) {
        return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
      }
      if (prior.length >= MAX_DECISIONS) return { ok: false, code: "BDD_AUTHORITY_FULL" };
    }
    if (needsSourceFreeze) {
      if (sourceDecisions.length >= MAX_DECISIONS) return { ok: false, code: "BDD_AUTHORITY_FULL" };
      const marker = { state: "pending", sectionSha256: sourceDecision.sectionSha256, commit: entry.sourceCommit,
        reviewer: entry.reviewer, requestHash: entry.requestHash, fingerprint };
      const frozen = await store.compareAndSetScopedAuthorityWithGuards({
        guards: [{ kind: "bdd", scope, key: KEY, expectedDigest: pendingDigest }],
        kind: "bdd", scope: sourceScope, key: KEY, expectedDigest: entry.sourceAuthorityDigest,
        value: { schema: SCHEMA, scope: sourceScope, decisions: [...sourceDecisions, marker] },
      });
      if (!frozen?.ok) return { ok: false, code: frozen?.conflict ? "BDD_TRANSFER_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
      sourcePendingDigest = frozen.digest;
    }
    if (prior.at(-1)?.state !== "pending") {
      const marker = { state: "pending", sectionSha256: sourceDecision.sectionSha256, commit: entry.baseCommit,
        reviewer: entry.reviewer, requestHash: entry.requestHash, fingerprint };
      const marked = await store.compareAndSetScopedAuthorityWithGuards({
        guards: [{ kind: "bdd", scope: sourceScope, key: KEY, expectedDigest: sourcePendingDigest }],
        kind: "bdd", scope, key: KEY, expectedDigest: entry.expectedDigest,
        value: { schema: SCHEMA, scope, decisions: [...prior, marker] },
      });
      if (!marked?.ok) return { ok: false, code: marked?.conflict ? "BDD_TRANSFER_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
      pendingDigest = marked.digest;
    }
    const value = { schema: TRANSFER_SCHEMA, ...entry, pendingDigest, sourcePendingDigest, state: "pending" };
    const saved = await store.compareAndSetScopedAuthority("bdd-transfer", scope, entry.requestHash, current.digest, value);
    if (!saved?.ok) return { ok: false, code: saved?.conflict ? "BDD_TRANSFER_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
    return { ok: true, state: "pending", digest: saved.digest, reused: saved.reused === true };
  } catch { return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" }; }
}

// Rollback is allowed only while the exact request owns its runner lease and
// the canonical remote is still at base. The lease prevents an in-flight push
// by another copy of the same operation from racing this check.
export async function cancelBddTransfer({ store, worktree, lease, ...input }) {
  const entry = transferEntry(input);
  if (!entry || !worktree?.git || repositoryBindingId(worktree.repoUrl ?? "") !== entry.repository) {
    return { ok: false, code: "BDD_TRANSFER_INVALID" };
  }
  const scope = Object.fromEntries(names.map((key) => [key, entry[key]]));
  const sourceScope = { ...scope, topic: entry.sourceTopic };
  try {
    const phase = await assertAuthorityRunnerLease(lease, { store, scope, requestHash: entry.requestHash });
    if (phase === "pushing") return { ok: false, code: "AUTHORITY_RUNNER_RECONCILE_REQUIRED" };
    if (await remoteHead(worktree, entry.spec, null) !== entry.baseCommit) return { ok: false, code: "BDD_TRANSFER_TARGET_MISMATCH" };
    const fingerprint = sha256(canonicalJson(entry));
    const reservation = await store.getScopedAuthority("bdd-transfer", scope, entry.requestHash);
    if (!reservation || reservation.status === "unavailable") return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" };
    if (reservation.status === "present") {
      if (!validTransfer(reservation.value, entry)) return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
      if (reservation.value.state === "confirmed") return { ok: false, code: "BDD_TRANSFER_ALREADY_CONFIRMED" };
      if (reservation.value.state === "cancelled") return { ok: true, reused: true };
    }
    const source = await store.getScopedAuthority("bdd", sourceScope, KEY);
    if (!source || source.status !== "present" || !validRecord(source.value, sourceScope)) return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" };
    const sourceLast = source.value.decisions.at(-1);
    const sourcePending = sourceLast.state === "pending" && sourceLast.requestHash === entry.requestHash && sourceLast.fingerprint === fingerprint;
    if (!sourcePending && source.digest !== entry.sourceAuthorityDigest) return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
    const target = await store.getScopedAuthority("bdd", scope, KEY);
    if (!target || target.status === "unavailable") return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" };
    if (target.status === "present" && !validRecord(target.value, scope)) return { ok: false, code: "BDD_AUTHORITY_INVALID" };
    const targetLast = target.status === "present" ? target.value.decisions.at(-1) : null;
    const targetPending = targetLast?.state === "pending" && targetLast.requestHash === entry.requestHash && targetLast.fingerprint === fingerprint;
    const restoredLegacy = entry.expectedDigest === null && targetLast?.requestHash === entry.requestHash &&
      targetLast.commit === entry.baseCommit && ["legacy", "empty"].includes(targetLast.state);
    // Another owner may have updated the canonical decision after the source
    // barrier was installed but before we acquired the target barrier. The
    // durable intent and before-push lease prove this request did not publish;
    // retain that newer decision and guard it while releasing only our source.
    const newerTargetBeforeBarrier = reservation.status === "present" && reservation.value.state === "intent" &&
      phase === "before-push" && target.status === "present" && targetLast?.state !== "pending";
    if (!targetPending && !restoredLegacy && (target.digest ?? null) !== entry.expectedDigest && !newerTargetBeforeBarrier) {
      return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
    }
    let targetDigest = target.digest ?? null;
    if (targetPending) {
      const previous = target.value.decisions.slice(0, -1);
      if (!previous.length) {
        const baseText = await worktree.git.show(entry.baseCommit, `.specs/${entry.spec}/ACCEPTANCE_CRITERIA.md`, { cwd: worktree.cwd });
        const base = section(baseText);
        if (base.status === "invalid") return { ok: false, code: "BDD_AUTHORITY_INVALID" };
        previous.push({ state: base.status === "valid" ? "legacy" : "empty",
          sectionSha256: base.status === "valid" ? base.sectionSha256 : "0".repeat(64), commit: entry.baseCommit,
          reviewer: entry.reviewer, requestHash: entry.requestHash });
      }
      const restored = await store.compareAndSetScopedAuthorityWithGuards({
        guards: sourcePending ? [{ kind: "bdd", scope: sourceScope, key: KEY, expectedDigest: source.digest }] : [],
        kind: "bdd", scope, key: KEY, expectedDigest: target.digest, value: { schema: SCHEMA, scope, decisions: previous },
      });
      if (!restored?.ok) return { ok: false, code: restored?.conflict ? "BDD_TRANSFER_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
      targetDigest = restored.digest;
    }
    if (sourcePending) {
      const original = { schema: SCHEMA, scope: sourceScope, decisions: source.value.decisions.slice(0, -1) };
      if (!validRecord(original, sourceScope) || sha256(canonicalJson(original)) !== entry.sourceAuthorityDigest) {
        return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
      }
      const released = await store.compareAndSetScopedAuthorityWithGuards({
        guards: [{ kind: "bdd", scope, key: KEY, expectedDigest: targetDigest }],
        kind: "bdd", scope: sourceScope, key: KEY, expectedDigest: source.digest, value: original,
      });
      if (!released?.ok) return { ok: false, code: released?.conflict ? "BDD_TRANSFER_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
    }
    if (reservation.status === "present") {
      const cancelled = await store.compareAndSetScopedAuthority("bdd-transfer", scope, entry.requestHash, reservation.digest,
        { ...reservation.value, state: "cancelled" });
      if (!cancelled?.ok) return { ok: false, code: cancelled?.conflict ? "BDD_TRANSFER_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
    } else {
      // A crash can happen between either barrier and reservation creation.
      // Record a tombstone so the exact cancelled request cannot start again.
      const cancelled = await store.compareAndSetScopedAuthority("bdd-transfer", scope, entry.requestHash, null,
        { schema: TRANSFER_SCHEMA, ...entry, pendingDigest: targetPending ? target.digest : "0".repeat(64),
          sourcePendingDigest: sourcePending ? source.digest : entry.sourceAuthorityDigest, state: "cancelled" });
      if (!cancelled?.ok) return { ok: false, code: cancelled?.conflict ? "BDD_TRANSFER_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
    }
    return { ok: true, reused: false };
  } catch { return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" }; }
}

async function finishConfirmedTransfer({ store, scope, entry, saved, worktree }) {
  const target = await readBddCoverageAuthority({ store, project: entry.project, spec: entry.spec, topic: null,
    worktree: { ...worktree, head: entry.targetCommit } });
  if (target.status !== "trusted" || target.receipt.requestHash !== entry.requestHash ||
      target.receipt.reviewer !== entry.reviewer || target.receipt.commit !== entry.targetCommit) {
    return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
  }
  const sourceScope = { ...scope, topic: entry.sourceTopic };
  const source = await store.getScopedAuthority("bdd", sourceScope, KEY);
  if (!source || source.status !== "present" || !validRecord(source.value, sourceScope)) {
    return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" };
  }
  const last = source.value.decisions.at(-1);
  if (last.state === "pending") {
    const original = { schema: SCHEMA, scope: sourceScope, decisions: source.value.decisions.slice(0, -1) };
    if (source.digest !== saved.value.sourcePendingDigest || last.requestHash !== entry.requestHash ||
        last.fingerprint !== sha256(canonicalJson(entry)) || sha256(canonicalJson(original)) !== entry.sourceAuthorityDigest ||
        !validRecord(original, sourceScope)) return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
    const released = await store.compareAndSetScopedAuthorityWithGuards({
      guards: [
        { kind: "bdd", scope, key: KEY, expectedDigest: target.authorityDigest },
        { kind: "bdd-transfer", scope, key: entry.requestHash, expectedDigest: saved.digest },
      ],
      kind: "bdd", scope: sourceScope, key: KEY, expectedDigest: source.digest, value: original,
    });
    if (!released?.ok) return { ok: false, code: released?.conflict ? "BDD_TRANSFER_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
  }
  const confirmed = await store.compareAndSetScopedAuthority("bdd-transfer", scope, entry.requestHash, saved.digest,
    { ...saved.value, state: "confirmed" });
  if (!confirmed?.ok) return { ok: false, code: confirmed?.conflict ? "BDD_TRANSFER_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
  return { ok: true, receipt: target.receipt, reused: false };
}

// Internal recovery/read path: a frozen topic is not generally trusted by the
// ordinary resolver. Only the holder of the exact runner may inspect the
// previously approved source while both barriers remain in place.
export async function readReservedBddSource({ store, project, repository, spec, topic = null, requestHash, reviewer, worktree, lease }) {
  const scope = { project, repository, spec, topic };
  if (topic !== null || !DIGEST.test(repository ?? "") || !DIGEST.test(requestHash ?? "") ||
      !DIGEST.test(reviewer ?? "") || !worktree?.git || repositoryBindingId(worktree.repoUrl ?? "") !== repository) {
    return { ok: false, code: "BDD_TRANSFER_INVALID" };
  }
  try {
    const phase = await assertAuthorityRunnerLease(lease, { store, scope, requestHash });
    if (phase === "pushing") return { ok: false, code: "AUTHORITY_RUNNER_RECONCILE_REQUIRED" };
    const saved = await store.getScopedAuthority("bdd-transfer", scope, requestHash);
    if (!saved || saved.status !== "present") return { ok: false, code: saved?.status === "missing" ? "BDD_TRANSFER_MISSING" : "BDD_AUTHORITY_UNAVAILABLE" };
    const entry = transferEntry(saved.value);
    if (!entry || !validTransfer(saved.value, entry) || canonicalJson(scope) !== canonicalJson(Object.fromEntries(names.map((key) => [key, entry[key]]))) ||
        entry.requestHash !== requestHash || entry.reviewer !== reviewer || saved.value.state === "cancelled") {
      return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
    }
    const current = await readBddCoverageAuthority({ store, project, spec, topic: null,
      worktree: { ...worktree, head: entry.targetCommit } });
    if (current.status === "trusted" && current.receipt.requestHash === requestHash && current.receipt.reviewer === reviewer &&
        current.receipt.commit === entry.targetCommit) return { ok: true, map: current.map, entry, transferred: true };
    if (saved.value.state !== "pending") return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
    const sourceScope = { ...scope, topic: entry.sourceTopic };
    const source = await store.getScopedAuthority("bdd", sourceScope, KEY);
    if (!source || source.status !== "present" || source.digest !== saved.value.sourcePendingDigest || !validRecord(source.value, sourceScope)) {
      return { ok: false, code: "BDD_TRANSFER_SOURCE_UNTRUSTED" };
    }
    const marker = source.value.decisions.at(-1);
    const before = { schema: SCHEMA, scope: sourceScope, decisions: source.value.decisions.slice(0, -1) };
    if (marker.state !== "pending" || marker.requestHash !== requestHash || marker.fingerprint !== sha256(canonicalJson(entry)) ||
        !validRecord(before, sourceScope) || sha256(canonicalJson(before)) !== entry.sourceAuthorityDigest ||
        before.decisions.at(-1).state !== "approved") return { ok: false, code: "BDD_TRANSFER_SOURCE_UNTRUSTED" };
    if (await remoteHead(worktree, spec, entry.sourceTopic) !== entry.sourceCommit ||
        await worktree.git.objectId(entry.sourceCommit, `.specs/${spec}`, { cwd: worktree.cwd }) !== entry.sourceTree) {
      return { ok: false, code: "BDD_TRANSFER_SOURCE_MISMATCH" };
    }
    const text = await worktree.git.show(entry.sourceCommit, `.specs/${spec}/ACCEPTANCE_CRITERIA.md`, { cwd: worktree.cwd });
    const sourceSection = section(text);
    if (sourceSection.status !== "valid" || sourceSection.sectionSha256 !== before.decisions.at(-1).sectionSha256) {
      return { ok: false, code: "BDD_TRANSFER_SOURCE_UNTRUSTED" };
    }
    try { await worktree.git.run(["merge-base", "--is-ancestor", before.decisions.at(-1).commit, entry.sourceCommit], { cwd: worktree.cwd }); }
    catch { return { ok: false, code: "BDD_TRANSFER_SOURCE_UNTRUSTED" }; }
    const target = await store.getScopedAuthority("bdd", scope, KEY);
    if (!target || target.status !== "present" || target.digest !== saved.value.pendingDigest || !validRecord(target.value, scope) ||
        target.value.decisions.at(-1).state !== "pending" || target.value.decisions.at(-1).requestHash !== requestHash ||
        target.value.decisions.at(-1).fingerprint !== sha256(canonicalJson(entry))) return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
    return { ok: true, map: sourceSection.map, entry, transferred: false };
  } catch { return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" }; }
}

// Confirm against the real remote, trusted topic and exact stored operation.
// The merge caller still validates the resulting map against the final graph.
export async function confirmBddTransfer({ store, project, repository, spec, topic = null, requestHash, reviewer, worktree, lease }) {
  const scope = { project, repository, spec, topic };
  if (topic !== null || !DIGEST.test(repository ?? "") || !DIGEST.test(requestHash ?? "") ||
      !DIGEST.test(reviewer ?? "") || !worktree?.git || repositoryBindingId(worktree.repoUrl ?? "") !== repository ||
      typeof store?.getScopedAuthority !== "function" || typeof store?.compareAndSetScopedAuthority !== "function") {
    return { ok: false, code: "BDD_TRANSFER_INVALID" };
  }
  try {
    const phase = await assertAuthorityRunnerLease(lease, { store, scope, requestHash });
    if (phase === "pushing") return { ok: false, code: "AUTHORITY_RUNNER_RECONCILE_REQUIRED" };
    const saved = await store.getScopedAuthority("bdd-transfer", scope, requestHash);
    if (!saved || saved.status !== "present") return { ok: false, code: saved?.status === "missing" ? "BDD_TRANSFER_MISSING" : "BDD_AUTHORITY_UNAVAILABLE" };
    const entry = transferEntry(saved.value);
    if (!entry || !validTransfer(saved.value, entry) || canonicalJson(scope) !== canonicalJson(Object.fromEntries(names.map((key) => [key, entry[key]]))) ||
        entry.requestHash !== requestHash || entry.reviewer !== reviewer) return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
    if (await remoteHead(worktree, spec, null) !== entry.targetCommit ||
        await worktree.git.objectId(entry.targetCommit, `.specs/${spec}`, { cwd: worktree.cwd }) !== entry.targetTree) {
      return { ok: false, code: "BDD_TRANSFER_TARGET_MISMATCH" };
    }
    if (saved.value.state === "confirmed") {
      const current = await readBddCoverageAuthority({ store, project, spec, topic: null, worktree: { ...worktree, head: entry.targetCommit } });
      return current.status === "trusted" && current.receipt.requestHash === requestHash
        ? { ok: true, receipt: current.receipt, reused: true }
        : { ok: false, code: "BDD_TRANSFER_CONFLICT" };
    }
    // The target decision is the atomic commit point. If the service crashed
    // after recording it but before releasing the source, the exact request
    // completes the remaining durable steps without another Git commit.
    const existing = await readBddCoverageAuthority({ store, project, spec, topic: null,
      worktree: { ...worktree, head: entry.targetCommit } });
    if (existing.status === "trusted" && existing.receipt.requestHash === requestHash &&
        existing.receipt.commit === entry.targetCommit && existing.receipt.reviewer === reviewer) {
      const finished = await finishConfirmedTransfer({ store, scope, entry, saved, worktree });
      return finished.ok ? { ...finished, reused: true } : finished;
    }
    if (await remoteHead(worktree, spec, entry.sourceTopic) !== entry.sourceCommit ||
        await worktree.git.objectId(entry.sourceCommit, `.specs/${spec}`, { cwd: worktree.cwd }) !== entry.sourceTree) {
      return { ok: false, code: "BDD_TRANSFER_SOURCE_MISMATCH" };
    }
    const sourceScope = { project, repository, spec, topic: entry.sourceTopic };
    const source = await store.getScopedAuthority("bdd", sourceScope, KEY);
    if (!source || source.status !== "present" || source.digest !== saved.value.sourcePendingDigest || !validRecord(source.value, sourceScope)) {
      return { ok: false, code: "BDD_TRANSFER_SOURCE_UNTRUSTED" };
    }
    const marker = source.value.decisions.at(-1);
    const original = { schema: SCHEMA, scope: sourceScope, decisions: source.value.decisions.slice(0, -1) };
    if (marker.state !== "pending" || marker.requestHash !== requestHash || marker.fingerprint !== sha256(canonicalJson(entry)) ||
        sha256(canonicalJson(original)) !== entry.sourceAuthorityDigest || !validRecord(original, sourceScope) ||
        original.decisions.at(-1).state !== "approved") return { ok: false, code: "BDD_TRANSFER_SOURCE_UNTRUSTED" };
    const text = await worktree.git.show(entry.targetCommit, `.specs/${spec}/ACCEPTANCE_CRITERIA.md`, { cwd: worktree.cwd });
    const targetSection = section(text);
    if (targetSection.status !== "valid" || targetSection.sectionSha256 !== original.decisions.at(-1).sectionSha256) {
      return { ok: false, code: "BDD_TRANSFER_COVERAGE_MISMATCH" };
    }
    if (await remoteHead(worktree, spec, entry.sourceTopic) !== entry.sourceCommit ||
        await remoteHead(worktree, spec, null) !== entry.targetCommit) return { ok: false, code: "BDD_TRANSFER_TARGET_MISMATCH" };
    const guards = [
      { kind: "bdd", scope: sourceScope, key: KEY, expectedDigest: saved.value.sourcePendingDigest },
      { kind: "bdd-transfer", scope, key: requestHash, expectedDigest: saved.digest },
    ];
    const targetJournal = await store.getScopedAuthority("bdd", scope, KEY);
    if (!targetJournal || targetJournal.status !== "present" || targetJournal.digest !== saved.value.pendingDigest ||
        !validRecord(targetJournal.value, scope)) return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
    const targetMarker = targetJournal.value.decisions.at(-1);
    if (targetMarker.state !== "pending" || targetMarker.requestHash !== requestHash ||
        targetMarker.fingerprint !== sha256(canonicalJson(entry))) return { ok: false, code: "BDD_TRANSFER_CONFLICT" };
    const decision = { state: "approved", sectionSha256: targetSection.sectionSha256,
      commit: entry.targetCommit, reviewer, requestHash };
    const written = await store.compareAndSetScopedAuthorityWithGuards({ guards, kind: "bdd", scope, key: KEY,
      expectedDigest: saved.value.pendingDigest,
      value: { schema: SCHEMA, scope, decisions: [...targetJournal.value.decisions.slice(0, -1), decision] },
    });
    if (!written?.ok) return { ok: false, code: written?.conflict ? "BDD_TRANSFER_CONFLICT" : "BDD_AUTHORITY_UNAVAILABLE" };
    return await finishConfirmedTransfer({ store, scope, entry, saved, worktree });
  } catch { return { ok: false, code: "BDD_AUTHORITY_UNAVAILABLE" }; }
}
