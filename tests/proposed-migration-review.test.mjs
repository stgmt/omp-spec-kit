import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { checkProposedMigrationReview, issueProposedMigrationReview, readProposedMigrationReview, migrationReviewDecisionHash,
  proposedMigrationHash, localProposedMigrationHash } from "../src/authoring/proposed-migration-review.js";
import { addLocalMigrationApproval, hasLocalMigrationApproval } from "../src/authoring/semantic-review.js";
import { canonicalJson, sha256 } from "../src/authoring/transactions.js";

test("prospective migration review capability binds the owner, source, proposal and decisions", () => {
  const secret = randomBytes(32);
  const input = { intent: "migrateSpec", spec: "demo", requestId: "migrate-1", reason: "Review the migration",
    snapshot: "source", mapping: [{ sourceDocument: "USER_STORIES.md" }], operations: [{ content: "old content" }],
    decisions: [], fieldDecisions: [], repairs: [] };
  const context = { hostedCoverage: true, project: "team/project", guideTopic: null, guidePrincipal: "a".repeat(64),
    migrationScope: { project: "team/project", spec: "demo", topic: null, head: "old-head", repository: "repository" } };
  const graph = "b".repeat(64);
  const candidateHash = proposedMigrationHash(input, graph, context);
  const decisionsHash = migrationReviewDecisionHash([{ id: "demo:US-1", sha256: "c".repeat(64), decision: "accept", reason: "Reviewed" }]);
  const guideSetHash = "d".repeat(64);
  const token = issueProposedMigrationReview({ candidateHash, decisionsHash, guideSetHash, principal: context.guidePrincipal }, secret);
  assert.equal(checkProposedMigrationReview(token, { candidateHash, decisionsHash, principal: context.guidePrincipal }, secret)?.guideSetHash, guideSetHash);
  const [body, encodedSignature] = token.split(".");
  const tamperedSignature = Buffer.from(encodedSignature, "base64url");
  tamperedSignature[0] ^= 1;
  const tamperedToken = `${body}.${tamperedSignature.toString("base64url")}`;
  assert.equal(readProposedMigrationReview(tamperedToken, secret), null);
  assert.equal(checkProposedMigrationReview(tamperedToken, { candidateHash, decisionsHash, principal: context.guidePrincipal }, secret), null);
  const changed = proposedMigrationHash({ ...input, operations: [{ content: "new content" }] }, graph, context);
  assert.notEqual(changed, candidateHash);
  assert.equal(checkProposedMigrationReview(token, { candidateHash: changed, decisionsHash, principal: context.guidePrincipal }, secret), null);
  assert.equal(checkProposedMigrationReview(token, { candidateHash, decisionsHash, principal: "e".repeat(64) }, secret), null);
  assert.equal(checkProposedMigrationReview(token, { candidateHash, decisionsHash: "f".repeat(64), principal: context.guidePrincipal }, secret), null);
  assert.equal(checkProposedMigrationReview(token, { candidateHash, decisionsHash, principal: context.guidePrincipal }, randomBytes(32)), null);
  assert.equal(proposedMigrationHash(input, graph, { ...context, migrationScope: { ...context.migrationScope, topic: "other" } }), null);
});

test("local migration approval is bound to the exact source, mapping, owner choices and guide catalog", () => {
  const input = { intent: "migrateSpec", spec: "demo", requestId: "one", reason: "Review", snapshot: "old-snapshot",
    operations: [{ kind: "replace_document", document: "demo-user-stories.feature", content: "Feature: Stories\n" }],
    mapping: [{ sourceDocument: "USER_STORIES.md", sourceStartLine: 1 }], decisions: [], fieldDecisions: [], repairs: [] };
  const graph = "a".repeat(64), project = "b".repeat(64), reviewer = "c".repeat(64);
  const scope = { project, spec: "demo", topic: null };
  const map = { schema: "omp-spec-kit/semantic-reviews@1", scopes: { [sha256(canonicalJson(scope))]: { scope, reviews: {} } } };
  const candidateHash = localProposedMigrationHash(input, graph, project);
  const approved = addLocalMigrationApproval({ map, scope, candidateHash, reviewer });
  assert.equal(approved.ok, true, approved.message);
  assert.equal(hasLocalMigrationApproval(approved.map, scope, candidateHash), true);
  for (const changed of [{ ...input, snapshot: "new-snapshot" }, { ...input, mapping: [{ ...input.mapping[0], sourceStartLine: 2 }] },
    { ...input, fieldDecisions: [{ field: "Goal", value: "Different" }] },
    { ...input, operations: [{ ...input.operations[0], content: "Feature: Altered\n" }] }]) {
    assert.equal(hasLocalMigrationApproval(approved.map, scope, localProposedMigrationHash(changed, graph, project)), false);
  }
  assert.equal(hasLocalMigrationApproval(approved.map, { ...scope, project: "other" }, candidateHash), false);
});
