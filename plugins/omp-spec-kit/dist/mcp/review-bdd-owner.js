#!/usr/bin/env node
// An owner reviews the real local source and approves one complete BDD map.
// This process deliberately requires a terminal; it cannot authenticate two
// people or agents that share the same operating-system account.
import { randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { promisify } from "node:util";
import { approvedCoverageMap, coverageRegion, replaceCoverageRegion, validateStoredCoverageMap } from "../authoring/bdd-coverage.js";
import { localGitEnvironment } from "../authoring/git-environment.js";
import { canonicalJson, commitDocuments, readDocumentBytes, sha256, specificationDirectoryDigest, withWriteLock } from "../authoring/transactions.js";
import { readRepositorySpecs } from "../kernel/adapters/fs.js";
import { isValidSpecSlug } from "../kernel/identity.js";
import { buildKernelGraph } from "../kernel/index.js";
import { DEFAULT_LIMITS } from "../kernel/limits.js";

const MAX_MAP_BYTES = DEFAULT_LIMITS.maxBytesPerDocument;
const git = promisify(execFile);

function safeTerminal(text) {
  return String(text).replace(/\r\n/gu, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu,
    (character) => `\\u${character.codePointAt(0).toString(16).padStart(4, "0")}`);
}

async function show(text) {
  if (!stdout.write(safeTerminal(text))) await once(stdout, "drain");
}

async function mapBytes(filename) {
  const stats = await lstat(filename);
  if (!stats.isFile() || stats.isSymbolicLink() || stats.size > MAX_MAP_BYTES) {
    throw new Error(`The proposed map must be a regular JSON file of at most ${MAX_MAP_BYTES} bytes.`);
  }
  const bytes = await readFile(filename);
  if (bytes.length > MAX_MAP_BYTES) throw new Error(`The proposed map exceeds ${MAX_MAP_BYTES} bytes.`);
  return bytes;
}

function proposalFromJson(bytes) {
  let parsed;
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new Error("The proposed map must be valid UTF-8 JSON."); }
  // Reapproval may start with the previously stored map. Its old hashes are
  // never trusted: validate the stored shape, remove them, and recompute.
  if (validateStoredCoverageMap(parsed) === null) {
    return { ...parsed, outcomes: Object.fromEntries(Object.entries(parsed.outcomes).map(([id, outcome]) => {
      const { approvedSourceSha256, approvedExamples, ...proposal } = outcome;
      return [id, proposal];
    })) };
  }
  return parsed;
}

function checkedMap(proposal, graph, spec) {
  const result = approvedCoverageMap(proposal, graph, spec);
  if (result.problem) throw new Error(`Cannot approve this BDD map: ${result.problem}`);
  return result.map;
}

function checkSelectedGraph(built, spec) {
  const prefix = `.specs/${spec}/`;
  // The diagnostic cap can hide a target error, so it is never safe to treat
  // the visible subset as a complete review of the selected specification.
  if (built.diagnostics.some((item) => ["DIAGNOSTIC_LIMIT_REACHED", "CORPUS_LIMIT_EXCEEDED"].includes(item.code))) {
    throw new Error("The specification diagnostics are incomplete or the corpus limit is exceeded; resolve the limit before approval.");
  }
  const problem = built.diagnostics.find((item) => item.severity === "ERROR" &&
    (item.specSlug === spec || item.span?.path?.startsWith(prefix) || (!item.specSlug && !item.span?.path)));
  if (problem) throw new Error(`The selected specification is invalid: ${problem.code} ${problem.message ?? ""}`);
}

function updatedCriteria(bytes, map) {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const existing = coverageRegion(text);
  if (existing.start !== null && (!existing.map || validateStoredCoverageMap(existing.map))) {
    throw new Error("The existing BDD coverage section is malformed; preserve it and resolve the problem first.");
  }
  // Keep every byte before an existing protected section. For first approval,
  // append the section without trimming existing authored content.
  const prefix = existing.start === null ? text : text.slice(0, existing.start);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const separator = existing.start !== null || prefix.endsWith(`${newline}${newline}`) ? ""
    : prefix.endsWith(newline) ? newline : `${newline}${newline}`;
  const rendered = replaceCoverageRegion("", map);
  if (!rendered.startsWith("\n\n## BDD coverage")) throw new Error("Cannot render the protected BDD coverage section.");
  return Buffer.from(prefix + separator + rendered.slice(2).replace(/\n/gu, newline), "utf8");
}

function checkResultingGraph(source, spec, nextBytes) {
  if (nextBytes.length > DEFAULT_LIMITS.maxBytesPerDocument) {
    throw new Error("The resulting acceptance criteria document exceeds the supported document limit.");
  }
  const target = `.specs/${spec}/ACCEPTANCE_CRITERIA.md`;
  const files = source.files.map((file) => file.path === target ? { path: file.path, bytes: nextBytes } : file);
  const result = buildKernelGraph({ files });
  checkSelectedGraph(result, spec);
}

async function main() {
  if (!stdin.isTTY || !stdout.isTTY) {
    throw new Error("Run this owner command in an interactive terminal, not through MCP or redirected stdin.");
  }
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== "--spec" || !isValidSpecSlug(args[1]) || args[2] !== "--map" || !args[3]) {
    throw new Error("Usage: node review-bdd-owner.js --spec <spec-slug> --map <coverage.json> (run from the project root)");
  }
  const spec = args[1];
  const root = await realpath(process.cwd());
  let gitRoot;
  try {
    const result = await git("git", ["rev-parse", "--show-toplevel"], { cwd: root, env: localGitEnvironment(), timeout: 5000, windowsHide: true });
    gitRoot = await realpath(result.stdout.trim());
  } catch { throw new Error("The project root must be inside a Git working tree before owner approval."); }
  const relativeRoot = path.relative(gitRoot, root);
  if (relativeRoot === ".." || relativeRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relativeRoot)) {
    throw new Error("The project root must be inside the selected Git working tree.");
  }
  const mapPath = path.resolve(args[3]);
  const inputBytes = await mapBytes(mapPath);
  const proposal = proposalFromJson(inputBytes);
  const initial = await specificationDirectoryDigest(root, spec);
  if (!initial.ok) throw new Error("Cannot safely snapshot the specification.");
  const source = await readRepositorySpecs({ root });
  if (source.error) throw new Error("Cannot safely read the specification repository.");
  const built = buildKernelGraph(source);
  checkSelectedGraph(built, spec);
  const criteria = await readDocumentBytes(root, spec, "ACCEPTANCE_CRITERIA.md");
  if (!criteria.ok) throw new Error("Cannot safely read ACCEPTANCE_CRITERIA.md.");
  const afterRead = await specificationDirectoryDigest(root, spec);
  if (!afterRead.ok || afterRead.digest !== initial.digest) throw new Error("The snapshot changed; review it again.");
  const map = checkedMap(proposal, built.graph, spec);
  const nextBytes = updatedCriteria(criteria.bytes, map);
  checkResultingGraph(source, spec, nextBytes);

  await show(`BDD owner review for ${spec}\nProject root: ${root}\nSource snapshot SHA-256: ${initial.digest}\n` +
    `Graph fingerprint: ${built.graph.fingerprint}\nProposed map: ${mapPath}\nProposed map SHA-256: ${sha256(inputBytes)}\n` +
    "Review the actual source and the entire map before deciding. Missing examples remain incomplete for task admission.\n" +
    "Terminal control characters are shown as escaped values. The owner, not this command, decides whether the content is correct.\n" +
    "Local trust is the OS account and configured Git SHA; an agent sharing them cannot be distinguished from the owner.\n");
  for (const name of ["FR.md", "NFR.md", "ACCEPTANCE_CRITERIA.md", `${spec}-user-stories.feature`, `${spec}-use-cases.feature`]) {
    const file = source.files.find((entry) => entry.path === `.specs/${spec}/${name}`);
    if (!file) { await show(`\n--- ${name}: absent ---\n`); continue; }
    const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(file.bytes);
    await show(`\n--- ${name} (SHA-256 ${sha256(file.bytes)}) ---\n${content}\n`);
  }
  await show(`\n--- Proposed BDD map and exact source/example hashes ---\n${JSON.stringify(map, null, 2)}\n`);
  // A fresh challenge prevents untrusted source text from impersonating the
  // confirmation prompt and causing an early buffered approval to be accepted.
  const confirmation = `APPROVE ${randomBytes(6).toString("hex")}`;
  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    const answer = (await prompt.question(`\nType ${confirmation} to confirm this BDD coverage map, or anything else to cancel: `)).trim();
    if (answer !== confirmation) throw new Error("Owner did not approve; no changes were made.");
  } finally { prompt.close(); }

  const requestId = `local-bdd-owner-${randomUUID()}`;
  await withWriteLock(root, requestId, async () => {
    const latestMapBytes = await mapBytes(mapPath);
    const latestSource = await readRepositorySpecs({ root });
    const latestSnapshot = await specificationDirectoryDigest(root, spec);
    const latestCriteria = await readDocumentBytes(root, spec, "ACCEPTANCE_CRITERIA.md");
    if (sha256(latestMapBytes) !== sha256(inputBytes) || latestSource.error || !latestSnapshot.ok ||
        latestSnapshot.digest !== initial.digest || !latestCriteria.ok || latestCriteria.sha256 !== criteria.sha256) {
      throw new Error("The map or source snapshot changed; no approval was written. Review it again.");
    }
    const latestBuilt = buildKernelGraph(latestSource);
    checkSelectedGraph(latestBuilt, spec);
    if (latestBuilt.graph.fingerprint !== built.graph.fingerprint ||
        canonicalJson(checkedMap(proposalFromJson(latestMapBytes), latestBuilt.graph, spec)) !== canonicalJson(map)) {
      throw new Error("The source or approved examples changed; no approval was written. Review it again.");
    }
    checkResultingGraph(latestSource, spec, nextBytes);
    await commitDocuments(root, requestId, [{ spec, document: "ACCEPTANCE_CRITERIA.md", beforeBytes: criteria.bytes,
      afterBytes: nextBytes, beforeMissing: false, deleteAfter: false, operation: { kind: "replace_document" },
      preview: { beforeSha256: criteria.sha256, afterSha256: sha256(nextBytes) } }]);
  });
  await show(`\nBDD coverage saved locally. Commit the reviewed content and .specs/${spec}/ACCEPTANCE_CRITERIA.md ` +
    `together, add that immutable Git SHA under "${spec}" in OMP_SPEC_KIT_APPROVED_COVERAGE_REFS ` +
    "without replacing other entries, and restart stdio MCP. The same OS account cannot technically distinguish the owner from an agent.\n");
}

main().catch((error) => { process.stderr.write(`${safeTerminal(error.message)}\n`); process.exitCode = 1; });
