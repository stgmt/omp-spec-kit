import path from "node:path";
import { canonicalJson, sha256 } from "../authoring/transactions.js";

const HASH = /^[a-f0-9]{64}$/u;
const OID = /^[a-f0-9]{40,64}$/u;
const SCHEMA = "omp-spec-kit/scratch-write-intent@1";

function invalid(message, code = "WRITE_INTENT_CONFLICT") {
  return Object.assign(new Error(message), { code });
}

// Request IDs are scoped by project/repository/spec/topic in the store; a
// changed principal or payload may never reuse the same ID for another write.
export function scratchWriteKey(requestId, scope) {
  if (typeof requestId !== "string" || !requestId || requestId.length > 512) throw invalid("A bounded request ID is required");
  return sha256(canonicalJson({ domain: SCHEMA, scope, requestId }));
}

export async function openScratchWrite({ store, scope, requestId, requestHash, principal, baseCommit }) {
  const key = scratchWriteKey(requestId, scope);
  if (!store?.getScopedAuthority || !store?.compareAndSetScopedAuthority || !HASH.test(requestHash ?? "") ||
      !(principal === null || HASH.test(principal ?? "")) || !OID.test(baseCommit ?? "")) {
    throw invalid("The write intent cannot be bound to its owner and base", "WRITE_INTENT_UNAVAILABLE");
  }
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const current = await store.getScopedAuthority("write-intent", scope, key);
    if (!current || current.status === "unavailable") throw invalid("The write intent store is unavailable", "WRITE_INTENT_UNAVAILABLE");
    if (current.status === "present") {
      const value = current.value;
      if (value?.schema !== SCHEMA || canonicalJson(value.scope) !== canonicalJson(scope) || value.key !== key ||
          value.requestHash !== requestHash || value.principal !== principal || !OID.test(value.baseCommit ?? "") ||
          !["preparing", "tree", "commit", "confirmed"].includes(value.state)) throw invalid("This request ID already names a different write");
      if (value.baseCommit !== baseCommit && !(value.state === "confirmed" && value.commit === baseCommit)) {
        throw invalid("The request is bound to a different source revision");
      }
      return { key, ...current };
    }
    if (current.status !== "missing") throw invalid("The write intent store is unavailable", "WRITE_INTENT_UNAVAILABLE");
    const value = { schema: SCHEMA, scope, key, requestHash, principal, baseCommit, state: "preparing" };
    const saved = await store.compareAndSetScopedAuthority("write-intent", scope, key, null, value);
    if (saved?.ok) return { key, status: "present", value, digest: saved.digest };
    if (!saved?.conflict) throw invalid("The write intent could not be stored", "WRITE_INTENT_UNAVAILABLE");
  }
  throw invalid("The write intent changed concurrently");
}

async function protectObject(worktree, key, kind, object) {
  if (!worktree?.isolated || !HASH.test(key ?? "") || !["tree", "commit"].includes(kind) || !OID.test(object ?? "")) throw invalid("Invalid protected write object");
  const ref = `refs/omp-spec-kit/prepared-write/${key}/${kind}`;
  const { git, mirrorDir: cwd } = worktree;
  const run = (args) => git.run(["-c", `core.hooksPath=${path.join(worktree.scratchRoot, "empty-hooks")}`, ...args], { cwd });
  const existing = await git.revParse(ref, { cwd }).catch(() => null);
  if (existing && existing !== object) throw invalid(`A different ${kind} is already protected`);
  if (!existing) {
    try { await run(["update-ref", ref, object, "0".repeat(object.length)]); }
    catch (error) {
      if (await git.revParse(ref, { cwd }).catch(() => null) !== object) throw error;
    }
  }
  if (await git.revParse(ref, { cwd }) !== object) throw invalid(`The protected ${kind} changed`);
  return ref;
}

async function advance({ store, scope, intent, value }) {
  const saved = await store.compareAndSetScopedAuthority("write-intent", scope, intent.key, intent.digest, value);
  if (saved?.ok) return { key: intent.key, status: "present", digest: saved.digest, value };
  if (!saved?.conflict) throw invalid("The write intent could not be saved", "WRITE_INTENT_UNAVAILABLE");
  const current = await store.getScopedAuthority("write-intent", scope, intent.key);
  if (current?.status === "present" && canonicalJson(current.value) === canonicalJson(value)) return { key: intent.key, ...current };
  throw invalid("The write intent changed concurrently");
}

export async function recordScratchTree({ store, scope, intent, worktree, tree, response, faultInjector = null }) {
  if (!OID.test(tree ?? "")) throw invalid("The staged write tree is invalid");
  if (intent.value.state !== "preparing") {
    if (intent.value.tree !== tree || canonicalJson(intent.value.response) !== canonicalJson(response)) throw invalid("The staged tree differs from the saved request");
    await protectObject(worktree, intent.key, "tree", tree);
    return intent;
  }
  await protectObject(worktree, intent.key, "tree", tree);
  if (faultInjector) faultInjector("after-tree-protection");
  return advance({ store, scope, intent, value: { ...intent.value, state: "tree", tree, response } });
}

export async function recordScratchCommit({ store, scope, intent, worktree, commit, faultInjector = null }) {
  if (!OID.test(commit ?? "") || !OID.test(intent.value.tree ?? "")) throw invalid("The prepared write commit is invalid");
  const options = { cwd: worktree.cwd };
  if (await worktree.git.revParse(`${commit}^{tree}`, options) !== intent.value.tree) throw invalid("The commit differs from the recorded tree");
  if (commit !== intent.value.baseCommit) {
    const parents = (await worktree.git.run(["show", "-s", "--format=%P", commit], options)).stdout.trim().split(/\s+/u);
    if (parents.length !== 1 || parents[0] !== intent.value.baseCommit) throw invalid("The commit does not have the recorded base as its sole parent");
  }
  if (intent.value.state === "commit" || intent.value.state === "confirmed") {
    if (intent.value.commit !== commit) throw invalid("The prepared commit differs from the saved request");
    await protectObject(worktree, intent.key, "commit", commit);
    return intent;
  }
  if (intent.value.state !== "tree") throw invalid("The staged write tree has not been recorded");
  await protectObject(worktree, intent.key, "commit", commit);
  if (faultInjector) faultInjector("after-commit-protection");
  return advance({ store, scope, intent, value: { ...intent.value, state: "commit", commit } });
}

// A protected ref alone is never authority: it is usable only when the
// service-owned journal has already recorded its exact tree and parent.
export async function readScratchCommit({ intent, worktree }) {
  if (!["tree", "commit", "confirmed"].includes(intent?.value?.state) || !OID.test(intent.value.tree ?? "")) return null;
  const { git, mirrorDir: cwd } = worktree;
  const ref = `refs/omp-spec-kit/prepared-write/${intent.key}/commit`;
  const commit = await git.revParse(ref, { cwd }).catch(() => null);
  if (!commit) {
    if (intent.value.state !== "tree") throw invalid("The recorded write commit is no longer protected");
    return null;
  }
  if (!OID.test(commit) || (intent.value.commit && intent.value.commit !== commit) ||
      await git.revParse(`${commit}^{tree}`, { cwd }).catch(() => null) !== intent.value.tree) throw invalid("The protected write commit does not match its recorded tree");
  if (commit !== intent.value.baseCommit) {
    const parents = (await git.run(["show", "-s", "--format=%P", commit], { cwd })).stdout.trim().split(/\s+/u);
    if (parents.length !== 1 || parents[0] !== intent.value.baseCommit) throw invalid("The protected write commit has a different parent");
  }
  return commit;
}

export async function confirmScratchWrite({ store, scope, intent, worktree }) {
  if (intent.value.state === "confirmed") return intent;
  if (intent.value.state !== "commit") throw invalid("The write commit has not been recorded");
  const ref = `refs/heads/${worktree.branch}`;
  const remote = async () => (await worktree.git.lsRemote(ref, { cwd: worktree.cwd })).get(ref);
  if (await remote() !== intent.value.commit ||
      await worktree.git.revParse(`${intent.value.commit}^{tree}`, { cwd: worktree.cwd }) !== intent.value.tree ||
      await remote() !== intent.value.commit) throw invalid("The remote write no longer matches its recorded commit");
  return advance({ store, scope, intent, value: { ...intent.value, state: "confirmed" } });
}

// Once both the durable journal and the exact remote target are confirmed,
// remove only these two operation-owned refs with compare-and-swap. A changed
// or symbolic ref is retained for reconciliation.
export async function releaseScratchProtection({ store, scope, intent, worktree }) {
  if (intent?.value?.state !== "confirmed" || !worktree?.isolated) throw invalid("The write is not durably confirmed");
  const saved = await store.getScopedAuthority("write-intent", scope, intent.key);
  if (saved?.status !== "present" || canonicalJson(saved.value) !== canonicalJson(intent.value)) throw invalid("The write confirmation changed");
  const branch = `refs/heads/${worktree.branch}`;
  const remote = async () => (await worktree.git.lsRemote(branch, { cwd: worktree.cwd })).get(branch);
  if (await remote() !== intent.value.commit || await remote() !== intent.value.commit) throw invalid("The remote branch changed before protection cleanup");
  const refs = [["commit", intent.value.commit], ["tree", intent.value.tree]];
  const { git, mirrorDir: cwd } = worktree;
  const commands = [];
  for (const [kind, object] of refs) {
    const ref = `refs/omp-spec-kit/prepared-write/${intent.key}/${kind}`;
    const symbolic = await git.run(["symbolic-ref", "-q", ref], { cwd }).then(() => true).catch((error) => {
      if (error?.exitCode === 1) return false;
      throw error;
    });
    if (symbolic) throw invalid("A protected write ref became symbolic");
    const existing = await git.revParse(ref, { cwd }).catch(() => null);
    if (existing === null) continue;
    if (existing !== object) throw invalid("A protected write ref changed");
    commands.push(`delete ${ref} ${object}`);
  }
  if (commands.length) await git.runBounded(["-c", `core.hooksPath=${path.join(worktree.scratchRoot, "empty-hooks")}`,
    "update-ref", "--no-deref", "--stdin"], { cwd, timeoutMs: 5_000, input: `start\n${commands.join("\n")}\nprepare\ncommit\n` });
}
