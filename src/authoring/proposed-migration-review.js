import { createHmac, timingSafeEqual } from "node:crypto";
import { canonicalJson, sha256 } from "./transactions.js";
import { getInstructionGuide, listInstructionGuideSelectors } from "./instruction-guides.js";

const DOMAIN = "omp-spec-kit/proposed-migration-review/v1\0";
const DIGEST = /^[a-f0-9]{64}$/u;

// Only operation semantics are hashed here. Transport previews and the
// approval itself are deliberately excluded so the same reviewed candidate
// can subsequently be previewed and committed with its approval attached.
export function proposedMigrationHash(input, graphFingerprint, context) {
  const scope = context?.migrationScope;
  if (input?.intent !== "migrateSpec" || context.hostedCoverage !== true || !scope ||
      !DIGEST.test(context.guidePrincipal ?? "") || !DIGEST.test(graphFingerprint ?? "") ||
      scope.project !== context.project || scope.spec !== input.spec ||
      scope.topic !== (context.guideTopic ?? null) ||
      typeof scope.head !== "string" || typeof scope.repository !== "string") return null;
  return sha256(canonicalJson({ scope, graphFingerprint, principal: context.guidePrincipal,
    proposal: { spec: input.spec, requestId: input.requestId, reason: input.reason,
      actorRef: input.actorRef ?? null, snapshot: input.snapshot, operations: input.operations,
      mapping: input.mapping, decisions: input.decisions ?? [],
      fieldDecisions: input.fieldDecisions ?? [], repairs: input.repairs ?? [] } }));
}

export function migrationReviewDecisionHash(decisions) {
  return sha256(canonicalJson(decisions));
}

// Local ownership is established separately by an owner-configured immutable
// Git commit. Bind that commit's decision to the exact local source, proposal
// and installed guide catalog rather than to a caller-supplied claim.
export function localProposedMigrationHash(input, graphFingerprint, project) {
  if (input?.intent !== "migrateSpec" || !DIGEST.test(graphFingerprint ?? "") || typeof project !== "string" || !project) return null;
  const guides = listInstructionGuideSelectors().map((selector) => {
    const result = getInstructionGuide(selector);
    if (!result.ok) throw new Error("The current instruction catalog cannot be verified");
    return { selector: result.guide.selector, version: result.guide.version, sha256: result.guide.sha256 };
  });
  return sha256(canonicalJson({ version: "local-proposed-migration@1", project, graphFingerprint, guides,
    proposal: { spec: input.spec, requestId: input.requestId, reason: input.reason, actorRef: input.actorRef ?? null,
      snapshot: input.snapshot, operations: input.operations, mapping: input.mapping, decisions: input.decisions ?? [],
      fieldDecisions: input.fieldDecisions ?? [], repairs: input.repairs ?? [] } }));
}

function signature(body, secret) {
  return createHmac("sha256", secret).update(DOMAIN).update(body).digest();
}

// The signature is a capability to reference a server-recorded owner decision;
// the durable record and the actual proposed content must still be checked.
export function issueProposedMigrationReview({ candidateHash, decisionsHash, guideSetHash, principal }, secret) {
  if (!Buffer.isBuffer(secret) || secret.length !== 32 ||
      ![candidateHash, decisionsHash, guideSetHash, principal].every((value) => DIGEST.test(value ?? ""))) {
    throw new Error("a trusted owner and hosted migration review key are required");
  }
  const body = Buffer.from(canonicalJson({ v: 1, candidateHash, decisionsHash, guideSetHash, principal })).toString("base64url");
  return `${body}.${signature(body, secret).toString("base64url")}`;
}

export function readProposedMigrationReview(token, secret) {
  if (!Buffer.isBuffer(secret) || secret.length !== 32 || typeof token !== "string" || token.length > 8192) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  let received;
  try { received = Buffer.from(parts[1], "base64url"); } catch { return null; }
  const expected = signature(parts[0], secret);
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;
  try {
    const value = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    if (Object.keys(value).sort().join(",") !== "candidateHash,decisionsHash,guideSetHash,principal,v" || value.v !== 1 ||
        ![value.candidateHash, value.decisionsHash, value.guideSetHash, value.principal].every((item) => DIGEST.test(item ?? ""))) return null;
    return value;
  } catch { return null; }
}

export function checkProposedMigrationReview(token, { candidateHash, decisionsHash, principal }, secret) {
  const value = readProposedMigrationReview(token, secret);
  return value?.candidateHash === candidateHash && value.decisionsHash === decisionsHash && value.principal === principal ? value : null;
}
