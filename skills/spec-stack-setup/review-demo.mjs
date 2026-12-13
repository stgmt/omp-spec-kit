import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { applyGuidedPatch, prepareGuidedPatch, requireApplied, requireMcpData } from "../../src/mcp/guided-client.js";

function terminalText(value) {
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,
    (character) => `\\u${character.codePointAt(0).toString(16).padStart(4, "0")}`);
}

/** Run only for an authenticated owner who is explicitly reviewing a demo.
 * `ask` must return a human-entered line in the interactive setup command. */
export async function reviewDemo({ mcp, project, templateDir, ask, write = (text) => process.stdout.write(text) }) {
  if (typeof ask !== "function") throw new TypeError("an interactive owner decision is required");
  const call = async (name, args) => {
    const response = await mcp.callTool({ name, arguments: { project, ...args } });
    return response.structuredContent ?? JSON.parse(response.content[0].text);
  };
  const { specs } = requireMcpData(await call("spec_catalog", { view: "specs" }));
  const templates = [];
  for (const entry of (await readdir(templateDir, { withFileTypes: true })).filter((item) => item.isDirectory())) {
    const dir = path.join(templateDir, entry.name);
    const meta = JSON.parse(await readFile(path.join(dir, "spec.json"), "utf8"));
    if (specs.includes(meta.slug)) templates.push({ ...meta, dir });
  }
  const outcomes = [];
  for (const { slug: spec, bddCoverage } of templates) {
    const claim = await call("spec_claim", { spec });
    requireMcpData(claim);
    try {
      const showDocuments = async (expectedDigest) => {
        const listed = requireMcpData(await call("spec_documents", { action: "list", spec, includeSnapshot: true }));
        if (!/^[0-9a-f]{64}$/u.test(expectedDigest ?? "") || listed.snapshotDigest !== expectedDigest ||
            typeof listed.snapshot !== "string") throw new Error(`The preview and document snapshot differ for ${spec}; retry the review`);
        for (const file of listed.files.filter(({ path: name }) => /\.(?:md|feature)$/u.test(name))) {
          let offset = 0;
          const parts = [];
          const hash = createHash("sha256");
          for (;;) {
            const data = requireMcpData(await call("spec_documents", { action: "read", spec, doc: file.path,
              snapshot: listed.snapshot, byteOffset: offset, byteLimit: 65536 }));
            if (typeof data.content !== "string" || data.snapshot !== listed.snapshot || data.sha256 !== file.sha256 ||
                data.totalBytes !== file.bytes || data.startByte !== offset ||
                data.endByte - offset !== Buffer.byteLength(data.content, "utf8") ||
                data.endByte > file.bytes || (data.truncated && data.endByte <= offset)) {
              throw new Error(`Cannot show the complete verified content of ${spec}/${file.path}`);
            }
            parts.push(data.content);
            hash.update(data.content, "utf8");
            offset = data.endByte;
            if (!data.truncated) break;
          }
          if (offset !== file.bytes || hash.digest("hex") !== file.sha256) throw new Error(`Document changed during review: ${spec}/${file.path}`);
          write(`\n--- ${terminalText(spec)}/${terminalText(file.path)} (sha256 ${file.sha256}) ---\n${terminalText(parts.join(""))}\n`);
        }
        return listed.snapshot;
      };
      const verifySnapshot = async (snapshot, expectedDigest) => {
        const current = requireMcpData(await call("spec_documents", { action: "list", spec, includeSnapshot: true }));
        if (current.snapshot !== snapshot || current.snapshotDigest !== expectedDigest) {
          throw new Error(`The specification changed during owner review: ${spec}; review it again`);
        }
      };
      if (bddCoverage) {
        const request = { intent: "approveBddCoverage", spec, project,
          requestId: randomUUID(), reason: "Owner reviews the demo BDD map", map: bddCoverage };
        let prepared = await prepareGuidedPatch(call, request);
        const changed = prepared.preview.operations.some(({ beforeSha256, afterSha256 }) => beforeSha256 !== afterSha256);
        if (changed || prepared.preview.bddAuthority?.status !== "trusted") {
          prepared = await prepareGuidedPatch(call, { ...request, repositoryRootFingerprint: prepared.preview.baseGenerationSha256 });
          const snapshot = await showDocuments(prepared.preview.baseSpecSnapshotSha256);
          write(`\n--- Proposed BDD map for ${terminalText(spec)} ---\n${terminalText(JSON.stringify(bddCoverage, null, 2))}\n`);
          const phrase = `APPROVE BDD ${spec}`;
          if ((await ask(`Type ${phrase} after reviewing the documents and map, or press Enter to defer: `)) !== phrase) {
            outcomes.push({ spec, status: "bdd-deferred" });
            continue;
          }
          await verifySnapshot(snapshot, prepared.preview.baseSpecSnapshotSha256);
          requireApplied(await applyGuidedPatch(call, prepared));
        }
      }
      const request = { intent: "reviewSemantic", spec, project, requestId: randomUUID(), reason: "Owner reviews demo content" };
      const inspected = requireMcpData(await call("spec_patch", { ...request, dryRun: true }));
      if (inspected.outcome !== "REVIEW_TARGETS") throw new Error(`Cannot inspect semantic targets for ${spec}`);
      const missing = new Set((inspected.findings ?? []).map(({ id }) => id));
      const targets = inspected.targets.filter(({ id }) => missing.has(id));
      if (!targets.length) { outcomes.push({ spec, status: "current" }); continue; }
      const snapshot = await showDocuments(inspected.baseSpecSnapshotSha256);
      const decisions = [];
      for (const target of targets) {
        write(`\nReview ${target.id} (${target.entityKind}, ${target.documentKind}, sha256 ${target.sha256})\n`);
        const phrase = `ACCEPT ${target.id}`;
        if ((await ask(`Type ${phrase} to accept this exact target, or press Enter to defer: `)) !== phrase) continue;
        decisions.push({ id: target.id, sha256: target.sha256, decision: "accept", reason: "Owner explicitly reviewed demo content" });
      }
      if (decisions.length) {
        await verifySnapshot(snapshot, inspected.baseSpecSnapshotSha256);
        const current = requireMcpData(await call("spec_patch", { ...request, dryRun: true }));
        if (current.baseSpecSnapshotSha256 !== inspected.baseSpecSnapshotSha256 || decisions.some((decision) =>
          !current.targets.some((target) => target.id === decision.id && target.sha256 === decision.sha256))) {
          throw new Error(`Semantic targets changed during owner review: ${spec}; review them again`);
        }
        const prepared = await prepareGuidedPatch(call, { ...request, decisions });
        requireApplied(await applyGuidedPatch(call, prepared));
      }
      outcomes.push({ spec, status: decisions.length === targets.length ? "reviewed" : "semantic-deferred" });
    } finally {
      requireMcpData(await call("spec_release", { spec }));
    }
  }
  return outcomes;
}
