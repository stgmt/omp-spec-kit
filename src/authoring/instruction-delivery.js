import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { canonicalDocumentFilename, canonicalDocumentKind, isLegacySpecificationDocument } from "../kernel/types.js";
import { parseMarkdownDocument } from "../kernel/parsers/markdown.js";
import { getInstructionGuide } from "./instruction-guides.js";
import { canonicalJson, sha256 } from "./transactions.js";

// Local stdio uses a process-only key. Hosted services inject a deployment key
// stored outside the repository, so a recovered transaction can be verified.
const processKey = randomBytes(32);
const tokenVersion = "instruction-delivery@1";
export function instructionSnapshot(generation, migration = null, create = null) {
  return sha256(canonicalJson({ generation, migration, create }));
}
const sign = (body, secret) => createHmac("sha256", secret ?? processKey).update("omp-instruction-delivery-v1\0").update(body).digest("base64url");
function seal(payload, secret) {
  const body = Buffer.from(canonicalJson({ v: tokenVersion, ...payload })).toString("base64url");
  return `${body}.${sign(body, secret)}`;
}
function open(token, secret) {
  // Sealed tokens carry the scope, proposal hash and every required guide
  // version. With the full document/entity guide matrix that payload can
  // exceed 8 KiB, so the envelope bound is 32 KiB.
  if (typeof token !== "string" || token.length > 32768) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const expected = Buffer.from(sign(parts[0], secret), "utf8");
  const actual = Buffer.from(parts[1], "utf8");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  try {
    const value = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    return value?.v === tokenVersion ? value : null;
  } catch { return null; }
}

export function instructionScope({ project, spec, topic = null, snapshot, clientContext, principal = null }) {
  if (typeof project !== "string" || !project || typeof spec !== "string" || !spec ||
      (topic !== null && (typeof topic !== "string" || !topic || topic.length > 256)) ||
      typeof snapshot !== "string" || !snapshot || snapshot.length > 256 ||
      typeof clientContext !== "string" || !clientContext.trim() || clientContext.length > 128 ||
      /[\x00-\x1f\x7f]/u.test(clientContext) ||
      (principal !== null && (typeof principal !== "string" || !principal || principal.length > 256))) return null;
  return { project, spec, topic, snapshot, clientContext, principal };
}
export function issueInstructionReceipt(scope, guide, secret = null) {
  return seal({ kind: "guide", scope, selector: guide.selector, version: guide.version, sha256: guide.sha256 }, secret);
}
function selectorKey(selector) { return canonicalJson(selector); }
function addSelector(selectors, selector) { selectors.set(selectorKey(selector), selector); }
function meaningful(node) {
  if (!node) return null;
  return canonicalJson({ kind: node.kind, title: node.title, body: node.body, attributes: node.attributes });
}
export function isPreservedLinkRewrite(change, spec, documentKind) {
  if (!change.document.endsWith(".md") || change.beforeMissing || change.deleteAfter) return false;
  const before = change.beforeBytes;
  const after = change.afterBytes;
  let parsed;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(before);
    parsed = parseMarkdownDocument({ path: `.specs/${spec}/${change.document}`, documentKind, text });
  } catch { return false; }
  const replacements = new Map();
  for (const link of parsed.links) {
    const match = /^(\.\/)?(USER_STORIES\.md|USE_CASES\.md)(#[^\s]*)?$/u.exec(link.rawDestination);
    if (!match || !link.destinationSpan) continue;
    const { startOffset, endOffset } = link.destinationSpan;
    if (!Number.isSafeInteger(startOffset) || !Number.isSafeInteger(endOffset) ||
        before.subarray(startOffset, endOffset).toString("utf8") !== link.rawDestination) return false;
    const document = canonicalDocumentFilename(match[2] === "USER_STORIES.md" ? "USER_STORIES" : "USE_CASES", spec);
    replacements.set(`${startOffset}:${endOffset}`, {
      startOffset, endOffset, bytes: Buffer.from(`${match[1] ?? ""}${document}${match[3] ?? ""}`),
    });
  }
  if (!replacements.size) return false;
  const chunks = [];
  let cursor = 0;
  for (const replacement of [...replacements.values()].sort((a, b) => a.startOffset - b.startOffset)) {
    if (replacement.startOffset < cursor) return false;
    chunks.push(before.subarray(cursor, replacement.startOffset), replacement.bytes);
    cursor = replacement.endOffset;
  }
  chunks.push(before.subarray(cursor));
  return Buffer.concat(chunks).equals(after);
}

// Classify from both final graph snapshots, never from the caller's claimed
// type. DOCUMENT is required for every changed role; nested entities get their
// own guide when added, removed or changed.
export function instructionTargets(input, proposal) {
  const selectors = new Map();
  const special = input.intent === "createSpec" ? { documentKind: "SCAFFOLD", entityKind: null, action: "create" }
    : input.intent === "migrateSpec" ? { documentKind: "MIGRATION", entityKind: null, action: "migrate" } : null;
  if (special) addSelector(selectors, special);
  if (input.intent === "createSpec" || proposal.kind === "archive") return { ok: true, selectors: [...selectors.values()] };

  const before = proposal.instructionGraph?.before;
  const after = proposal.instructionGraph?.after;
  if (!Array.isArray(before) || !Array.isArray(after)) return { ok: false, message: "cannot classify the complete before/after specification graph" };
  if (input.intent === "reviewSemantic") {
    for (const decision of input.decisions ?? []) {
      const node = before.find((candidate) => candidate.canonicalId === decision.id);
      if (!node || !node.documentKind || node.kind === "FILE") return { ok: false, message: "cannot classify a semantic review decision" };
      addSelector(selectors, { documentKind: node.documentKind, entityKind: node.kind, action: "update" });
    }
    return { ok: true, selectors: [...selectors.values()].sort((a, b) => selectorKey(a).localeCompare(selectorKey(b))) };
  }
  if (input.intent === "migrateSpec") {
    // Preservation and link-only rewrites are covered by MIGRATION. The
    // explicit owner decisions and scenario repairs can change meaning.
    for (const decision of [...(input.fieldDecisions ?? []), ...(input.decisions ?? []), ...(input.repairs ?? [])]) {
      const id = decision.entityId ?? decision.caseId ?? decision.scenarioId;
      const matches = after.filter((node) => node.specSlug === proposal.spec && node.localId === id);
      if (matches.length !== 1 || !matches[0].documentKind) return { ok: false, message: "cannot classify a migration decision or repair" };
      const node = matches[0];
      addSelector(selectors, { documentKind: node.documentKind, entityKind: "DOCUMENT", action: "update" });
      addSelector(selectors, { documentKind: node.documentKind, entityKind: node.kind, action: "update" });
    }
  }

  for (const savedChange of proposal.changes) {
    // Protected review metadata is produced by the server, not authored as a
    // README change. Classify the caller's actual before/after text instead.
    const change = savedChange.authoredAfterBytes
      ? { ...savedChange, afterBytes: savedChange.authoredAfterBytes } : savedChange;
    if (input.intent === "migrateSpec" &&
        (isLegacySpecificationDocument(change.document, proposal.spec) ||
         change.document === canonicalDocumentFilename("USER_STORIES", proposal.spec) ||
         change.document === canonicalDocumentFilename("USE_CASES", proposal.spec))) continue;
    const documentKind = canonicalDocumentKind(change.document, proposal.spec);
    if (!documentKind) return { ok: false, message: `cannot classify document ${change.document}` };
    if (change.beforeBytes.equals(change.afterBytes) && !change.deleteAfter) continue;
    if (input.intent === "migrateSpec" && isPreservedLinkRewrite(change, proposal.spec, documentKind)) continue;
    const file = `.specs/${proposal.spec}/${change.document}`;
    const action = change.beforeMissing ? "create" : "update";
    addSelector(selectors, { documentKind, entityKind: "DOCUMENT", action });
    const oldNodes = before.filter((node) => node.specSlug === proposal.spec && node.span?.path === file &&
      node.kind !== "DOCUMENT" && node.kind !== "FILE");
    const newNodes = after.filter((node) => node.specSlug === proposal.spec && node.span?.path === file &&
      node.kind !== "DOCUMENT" && node.kind !== "FILE");
    const oldById = new Map(oldNodes.map((node) => [node.canonicalId, node]));
    const newById = new Map(newNodes.map((node) => [node.canonicalId, node]));
    for (const id of new Set([...oldById.keys(), ...newById.keys()])) {
      const oldNode = oldById.get(id);
      const newNode = newById.get(id);
      if (meaningful(oldNode) === meaningful(newNode)) continue;
      const node = newNode ?? oldNode;
      addSelector(selectors, { documentKind, entityKind: node.kind, action: oldNode ? "update" : "create" });
    }
  }
  return { ok: true, selectors: [...selectors.values()].sort((a, b) => selectorKey(a).localeCompare(selectorKey(b))) };
}

export function checkInstructionReceipts(scope, selectors, tokens, secret = null) {
  const guides = [];
  for (const selector of selectors) {
    const result = getInstructionGuide(selector);
    if (!result.ok) return { ok: false, code: result.error.code, message: result.error.message };
    guides.push(result.guide);
  }
  const received = Array.isArray(tokens) && tokens.length <= 200 ? tokens.map((token) => open(token, secret)).filter(Boolean) : [];
  const missing = guides.filter((guide) => !received.some((receipt) => receipt.kind === "guide" &&
    canonicalJson(receipt.scope) === canonicalJson(scope) && selectorKey(receipt.selector) === selectorKey(guide.selector) &&
    receipt.version === guide.version && receipt.sha256 === guide.sha256));
  return missing.length ? { ok: false, code: "INSTRUCTION_REQUIRED", message: "Read every required current guide for this scope before previewing", missing: missing.map((g) => g.selector) }
    : { ok: true, versions: guides.map(({ selector, version, sha256 }) => ({ selector, version, sha256 })) };
}
export function issueInstructionPreview(scope, proposalHash, versions, secret = null) {
  return seal({ kind: "preview", scope, proposalHash, versions }, secret);
}
export function checkInstructionPreview(token, scope, proposalHash, versions, secret = null) {
  const payload = open(token, secret);
  return payload?.kind === "preview" && payload.proposalHash === proposalHash &&
    canonicalJson(payload.scope) === canonicalJson(scope) && canonicalJson(payload.versions) === canonicalJson(versions);
}
// Recovery does not perform a new write: it verifies that the identical,
// already committed preview belongs to the authenticated caller.
export function checkInstructionPreviewOwner(token, { project, spec, topic = null, clientContext, principal, proposalHash }, secret = null) {
  const payload = open(token, secret);
  return payload?.kind === "preview" && payload.proposalHash === proposalHash &&
    payload.scope?.project === project && payload.scope?.spec === spec && payload.scope?.topic === topic &&
    payload.scope?.clientContext === clientContext && payload.scope?.principal === principal;
}
