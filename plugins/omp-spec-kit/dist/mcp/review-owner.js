#!/usr/bin/env node
// Local owner-operated review. This intentionally requires an interactive TTY:
// a stdio MCP agent is not a trusted reviewer merely because it supplies a name.
import { createHash, randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { userInfo } from "node:os";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { createResponseProvenance } from "../adapters/query-service.js";
import { readRepositorySpecs } from "../kernel/adapters/fs.js";
import { buildKernelGraph } from "../kernel/index.js";
import { isValidSpecSlug } from "../kernel/identity.js";
import {
  approveSemanticReviews, localApprovedSemanticReviews, replaceSemanticReviewRegion, semanticReviewTargets,
} from "../authoring/semantic-review.js";
import { commitDocuments, readDocumentBytes, sha256, specificationDirectoryDigest, withWriteLock } from "../authoring/transactions.js";
import { normalizeLegacySpecStatus, normalizeLegacySpecVersion } from "../authoring/proposals.js";
import { parseSpecMetadata, specMetadataIssue } from "../kernel/parsers/spec-metadata.js";

async function main() {
  if (!stdin.isTTY || !stdout.isTTY) throw new Error("Run this owner command in an interactive terminal, not through MCP or redirected stdin.");
  const args = process.argv.slice(2);
  const normalizeMode = args.length === 3 && ["--normalize-status", "--normalize-metadata"].includes(args[2]) ? args[2] : null;
  if ((args.length !== 2 && !normalizeMode) || args[0] !== "--spec" || !isValidSpecSlug(args[1])) {
    throw new Error("Usage: node review-owner.js --spec <spec-slug> [--normalize-status|--normalize-metadata] (run from the project root)");
  }
  const spec = args[1];
  const root = await realpath(process.cwd());
  const project = createResponseProvenance({ resolvedRoot: root }).resolvedRootId;
  const scope = { project, spec, topic: null };
  const initialSnapshot = await specificationDirectoryDigest(root, spec);
  if (!initialSnapshot.ok) throw new Error("Cannot safely snapshot the specification.");
  const source = await readRepositorySpecs({ root });
  if (source.error) throw new Error("Cannot read the specification repository.");
  const sourceGraph = buildKernelGraph(source).graph;
  const current = await readDocumentBytes(root, spec, "README.md");
  if (!current.ok) throw new Error("Cannot safely read the specification README.");
  const sourceSnapshot = await specificationDirectoryDigest(root, spec);
  if (!sourceSnapshot.ok || sourceSnapshot.digest !== initialSnapshot.digest) throw new Error("The snapshot changed; review it again.");
  let reviewBytes = current.bytes;
  let normalization = null;
  if (normalizeMode) {
    let text = current.bytes.toString("utf8");
    const before = parseSpecMetadata(text), changes = [];
    for (const name of ["status", "version"]) {
      if (["invalid", "duplicate"].includes(before[name].state)) throw new Error(specMetadataIssue(before, [name]).message);
      if (before[name].state !== "unconfirmed") continue;
      if (name === "version" && normalizeMode === "--normalize-status") throw new Error("README Version also needs confirmation; rerun with --normalize-metadata.");
      const transformed = name === "status" ? normalizeLegacySpecStatus(text) : normalizeLegacySpecVersion(text);
      if (!transformed.ok) throw new Error(transformed.message);
      text = transformed.text;
      const after = parseSpecMetadata(text)[name];
      if (after.state !== "valid" || after.value !== before[name].normalizedValue) throw new Error(`The normalized root ${name} could not be verified.`);
      changes.push({ before: before[name].raw.replace(/\r$/u, ""), after: after.raw.replace(/\r$/u, "") });
    }
    if (!changes.length) throw new Error("README has no recognized legacy metadata requiring normalization.");
    reviewBytes = Buffer.from(text, "utf8");
    normalization = { changes, status: parseSpecMetadata(text).status.value };
  }
  const readmePath = `.specs/${spec}/README.md`;
  const files = source.files.map((file) => file.path === readmePath ? { ...file, bytes: reviewBytes } : file);
  const graph = normalizeMode ? buildKernelGraph({ files }).graph : sourceGraph;
  const targets = semanticReviewTargets({ graph, files, spec });
  if (!targets.length) throw new Error("No authored content is available for review.");
  const previous = await localApprovedSemanticReviews(root, spec);
  const reviewer = createHash("sha256").update("omp-local-owner-v1\0").update(userInfo().username).digest("hex");
  const prompt = createInterface({ input: stdin, output: stdout });
  const decisions = [];
  try {
    stdout.write("Review the actual documents and evidence before deciding. This command records your decision; it does not certify quality automatically.\n");
    if (normalization) {
      stdout.write(`\nExplicit legacy metadata normalization in ${readmePath}:\n`);
      for (const change of normalization.changes) stdout.write(`- ${change.before}\n+ ${change.after}\n`);
      stdout.write(`Original README SHA-256: ${sha256(current.bytes)}\nProposed README SHA-256: ${sha256(reviewBytes)}\n`);
      stdout.write(`Source specification snapshot SHA-256: ${sourceSnapshot.digest}\n`);
      stdout.write("Inspect this README and every target before deciding; only the displayed metadata fields are normalized, and list fields may move to the root.\n");
    }
    for (const target of targets) {
      const answer = (await prompt.question(`\n${target.id} (${target.documentKind}/${target.entityKind})\nSHA-256 ${target.sha256}\nAccept [a], reject [r], skip [s]: `)).trim().toLowerCase();
      if (answer === "s") continue;
      if (answer !== "a" && answer !== "r") throw new Error("Use a, r, or s; no changes were made.");
      const reason = (await prompt.question("Reason for this decision: ")).trim();
      if (!reason) throw new Error("A reason is required; no changes were made.");
      decisions.push({ id: target.id, sha256: target.sha256, decision: answer === "a" ? "accept" : "reject", reason });
    }
    if (!decisions.length) throw new Error("No decisions selected; no changes were made.");
    if (normalization?.status === "ACTIVE" && (decisions.length !== targets.length || decisions.some((decision) => decision.decision !== "accept"))) {
      throw new Error("Accept every target in the proposed ACTIVE specification; no changes were made.");
    }
    const confirmed = (await prompt.question("\nWrite these decisions to README? Type REVIEW to confirm: ")).trim();
    if (confirmed !== "REVIEW") throw new Error("Not confirmed; no changes were made.");
  } finally { prompt.close(); }
  const reviewed = approveSemanticReviews({ graph, files, spec, previous, decisions, scope, reviewer });
  if (!reviewed.ok) throw new Error(reviewed.message);
  const afterBytes = Buffer.from(replaceSemanticReviewRegion(reviewBytes.toString("utf8"), reviewed.map), "utf8");
  const requestId = `local-owner-review-${randomUUID()}`;
  await withWriteLock(root, requestId, async () => {
    const latest = await readRepositorySpecs({ root });
    const file = await readDocumentBytes(root, spec, "README.md");
    const latestSnapshot = await specificationDirectoryDigest(root, spec);
    if (latest.error || buildKernelGraph(latest).graph.fingerprint !== sourceGraph.fingerprint ||
        !latestSnapshot.ok || latestSnapshot.digest !== sourceSnapshot.digest ||
        !file.ok || sha256(file.bytes) !== sha256(current.bytes)) throw new Error("The snapshot changed; review it again.");
    await commitDocuments(root, requestId, [{ spec, document: "README.md", beforeBytes: current.bytes, afterBytes,
      beforeMissing: false, deleteAfter: false, operation: { kind: "replace_document" },
      preview: { beforeSha256: sha256(current.bytes), afterSha256: sha256(afterBytes) } }]);
  });
  stdout.write(`\nDecision recorded locally. Commit the reviewed content and .specs/${spec}/README.md together with Git, then configure that immutable commit SHA in OMP_SPEC_KIT_APPROVED_COVERAGE_REFS under key "${spec}" and restart stdio MCP. Preserve any existing entries in that JSON map.\n`);
  stdout.write("This uses the local OS account and an operator-configured Git ref; agents sharing that account or ref are not technically distinguishable.\n");
}

main().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
