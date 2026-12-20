// Single source of truth for the consolidated 9-tool MCP surface.
// Every tool is task-oriented, strictly typed, and self-contained.
// 8 tools are read-only; exactly 1 tool (spec_patch) is mutating.

import {
  DIAGNOSTIC_CODES,
  DIAGNOSTIC_SEVERITIES,
  EDGE_TYPES,
  EDGE_TYPE_DESCRIPTORS,
  ENTITY_TYPE_DESCRIPTORS,
  LINK_OUTCOMES,
  NODE_KINDS,
  SPEC_STATUS_VALUES,
  TASK_REVIEW_VALUES,
} from "../kernel/types.js";
import {
  ELICITATION_HINT,
  ELICITATION_REQUIRED,
  ELICITATION_SKILL_URI,
} from "../authoring/elicitation-guard.js";
import {
  READINESS_REFUSALS,
  READINESS_RULE_TEXT,
} from "../kernel/readiness.js";

export { ELICITATION_HINT, ELICITATION_REQUIRED, ELICITATION_SKILL_URI };

// Hosted-only tools share their names with the host-side authority classifier.
export const HOSTED_TOOL_NAMES = Object.freeze({
  branch: "spec_branch",
  claim: "spec_claim",
  release: "spec_release",
  registry: "spec_registry",
  drift: "spec_drift",
  repo: "spec_repo",
});

export function field(name, kind, values) {
  return values === undefined ? { name, kind } : { name, kind, values };
}

export function optionalField(name, kind, values) {
  return { ...field(name, kind, values), optional: true };
}

// Transport-level context, not operation arguments: every tool may name the
// registry project that serves the call, and the local stdio/test transport may
// name a worktree root. The generator injects them into every advertised input
// schema so the declared contract and the accepted arguments cannot diverge.
export const TRANSPORT_CONTEXT_FIELDS = Object.freeze({
  project: Object.freeze({ type: "string" }),
  declaredWorktree: Object.freeze({ type: "string" }),
  gitRepository: Object.freeze({ type: "string" }),
});

function addTransportContextFields(properties) {
  for (const [name, specification] of Object.entries(TRANSPORT_CONTEXT_FIELDS)) {
    if (properties[name] === undefined) properties[name] = { ...specification };
  }
}

export const TASK_STATUS_VALUES = Object.freeze([
  "planned",
  "todo",
  "ready",
  "in-progress",
  "blocked",
  "done",
  "deferred",
  "unknown",
  "deleted",
]);

export const VERIFICATION_METHOD_VALUES = Object.freeze([
  "test",
  "analysis",
  "review",
  "inspection",
  "demonstration",
]);

export const SAFETY_CLASS_VALUES = Object.freeze(["critical", "major", "minor"]);
export const DELIVERY_VALUES = Object.freeze(["NOT_DECLARED", "DELIVERED", "INCOMPLETE"]);
export { SPEC_STATUS_VALUES, TASK_REVIEW_VALUES };
export const READINESS_VIEW_VALUES = Object.freeze(["status", "summary", "counts", "coverage"]);

export const PATCH_OPERATION_KINDS = Object.freeze([
  "insert_at_eof",
  "insert_after_heading",
  "replace_section",
  "replace_in_section",
  "replace_in_document",
  "replace_task_status",
  "create_task",
  "update_task",
  "replace_task_owner",
  "replace_task_links",
  "append_task_comment",
  "replace_document",
  "delete_document",
  "rename_document",
  "create_user_story",
  "create_use_case",
]);

export const TOOL_CONTRACTS = Object.freeze([
  {
    tool: "mcp_preflight",
    label: "MCP Preflight",
    operation: "mcpPreflight",
    description: "Read redacted root, lock, and dependency admission facts.",
    fields: [optionalField("declaredWorktree", "string")],
  },
  {
    tool: "spec_catalog",
    label: "Spec Catalog",
    operation: "catalog",
    description: "Query the spec catalog.",
    discriminator: "view",
    variants: Object.freeze({
      instructions: Object.freeze({
        description: "List addressable instruction guide selectors. Read each full guide with view=instruction before authoring. An \"unknown view variant\" answer means contract skew: preview without instructionReceipts and report it (see mcp_preflight contract).",
        fields: Object.freeze([]),
      }),
      instruction: Object.freeze({
        description: "Read one complete guide before composing the proposal. A topic read without a snapshot returns text without a receipt. After discovery preview, set snapshot to its instructionSnapshot and retrieve a scope-bound delivery receipt; repeat after the snapshot or guide changes.",
        fields: Object.freeze([
          field("documentKind", "string"), optionalField("entityKind", "nullableString"),
          field("action", "string"), field("spec", "string"), field("clientContext", "string"),
          optionalField("topic", "string"), optionalField("snapshot", "string"),
        ]),
      }),
      types: Object.freeze({
        description: "Return the authoritative domain type dictionary of entity kinds and edge types.",
        fields: Object.freeze([]),
      }),
      specs: Object.freeze({
        description: "List all specification slugs present in the current repository.",
        fields: Object.freeze([]),
      }),
      inventory: Object.freeze({
        description: "Read a bounded, paged inventory of specifications and documents.",
        fields: Object.freeze([
          optionalField("specSlugs", "stringArray"),
          optionalField("includeDocuments", "boolean"),
          optionalField("limit", "integer"),
          optionalField("cursor", "nullableString"),
        ]),
      }),
      overview: Object.freeze({
        description: "Read corpus counts and histograms.",
        fields: Object.freeze([optionalField("specSlugs", "stringArray")]),
      }),
      status: Object.freeze({
        description: "Read status, counts, or structural coverage for one specification or the corpus.",
        fields: Object.freeze([
          optionalField("spec", "string"),
          optionalField("statusView", "enum", READINESS_VIEW_VALUES),
        ]),
      }),
      branches: Object.freeze({
        description: "List spec branches. Archived specs are hidden unless includeArchived is true.",
        fields: Object.freeze([optionalField("includeArchived", "boolean")]),
      }),
    }),
  },
  {
    tool: "spec_entities",
    label: "Spec Entities",
    operation: "entities",
    description: "Get or find spec nodes by canonical ID, slug, kind, or text.",
    discriminator: "mode",
    variants: Object.freeze({
      get: Object.freeze({
        description: "Read one specification node by qualified canonical ID.",
        fields: Object.freeze([
          field("canonicalId", "string"),
          optionalField("projection", "enum", ["summary", "full"]),
          optionalField("includeIncidentCounts", "boolean"),
        ]),
      }),
      find: Object.freeze({
        description: "Search specification nodes by spec slug, node kind, canonical ID, or bounded text match.",
        fields: Object.freeze([
          optionalField("specSlugs", "stringArray"),
          optionalField("kinds", "enumArray", NODE_KINDS),
          optionalField("canonicalIds", "stringArray"),
          optionalField("text", "nullableString"),
          optionalField("projection", "enum", ["summary", "full"]),
          optionalField("limit", "integer"),
          optionalField("cursor", "nullableString"),
        ]),
      }),
    }),
  },
  {
    tool: "spec_graph",
    label: "Spec Graph",
    operation: "graph",
    description: "Read incident edges, bounded trace, or one complete board projection.",
    discriminator: "view",
    variants: Object.freeze({
      edges: Object.freeze({
        description: "List resolved edges incident to one canonical node, optionally aggregated.",
        fields: Object.freeze([
          field("canonicalId", "string"),
          optionalField("direction", "enum", ["in", "out", "both"]),
          optionalField("types", "enumArray", EDGE_TYPES),
          optionalField("aggregate", "boolean"),
          optionalField("limit", "integer"),
          optionalField("cursor", "nullableString"),
        ]),
      }),
      trace: Object.freeze({
        description: "Bounded breadth-first trace from one canonical node across resolved edges.",
        fields: Object.freeze([
          field("canonicalId", "string"),
          optionalField("direction", "enum", ["in", "out", "both"]),
          optionalField("types", "enumArray", EDGE_TYPES),
          optionalField("maxDepth", "integer"),
          optionalField("maxVisited", "integer"),
          optionalField("projection", "enum", ["summary", "full"]),
          optionalField("limit", "integer"),
          optionalField("cursor", "nullableString"),
        ]),
      }),
      board: Object.freeze({
        description: "Read one complete bounded board projection for the whole corpus or selected specifications.",
        fields: Object.freeze([
          optionalField("specSlugs", "stringArray"),
        ]),
      }),
    }),
  },
  {
    tool: "spec_documents",
    label: "Spec Documents",
    operation: "documents",
    description: "List, read, or fetch attachments for spec documents, and read or search the project glossary. Existing legacy documents remain readable before migration.",
    discriminator: "action",
    variants: Object.freeze({
      list: Object.freeze({
        description: "List documents and attachments. includeSnapshot captures migration hashes. Hosted topic selects a branch; local stdio uses declaredWorktree.",
        fields: Object.freeze([field("spec", "string"), optionalField("includeSnapshot", "boolean"), optionalField("topic", "string")]),
      }),
      read: Object.freeze({
        description: "Read by section or line window. For large files use byteOffset and byteLimit; continue with nextByteOffset. Archives require includeArchived: true.",
        fields: Object.freeze([
          field("spec", "string"),
          field("doc", "string"),
          optionalField("section", "nullableString"),
          optionalField("offset", "integer"),
          optionalField("limit", "integer"),
          optionalField("readForEdit", "boolean"),
          optionalField("byteOffset", "nonnegativeInteger"),
          optionalField("byteLimit", "integer"),
          optionalField("snapshot", "string"),
          optionalField("topic", "string"),
          optionalField("version", "nullableString"),
          optionalField("includeArchived", "boolean"),
        ]),
      }),
      attachment: Object.freeze({
        description: "Read one binary attachment as a base64 payload.",
        fields: Object.freeze([
          field("spec", "string"),
          field("path", "string"),
        ]),
      }),
      glossaryStatus: Object.freeze({
        description: "Report glossary existence, hash and term count for a registered project. Hosted only; local stdio refuses.",
        fields: Object.freeze([]),
      }),
      glossaryRead: Object.freeze({
        description: "Read the whole project glossary: text, contentSha256 and parsed terms. The 2 MiB document cap applies and the file is never paged.",
        fields: Object.freeze([]),
      }),
      glossarySearch: Object.freeze({
        description: "Search glossary terms, definitions or forbidden forms; hits identify the field and canonical term.",
        fields: Object.freeze([optionalField("query", "string"), optionalField("limit", "integer")]),
      }),
    }),
  },
  {
    tool: "spec_inspect",
    label: "Spec Inspect",
    operation: "inspect",
    description: "Run validation, orphans, anchors, readiness, and policy checks.",
    discriminator: "check",
    variants: Object.freeze({
      readiness: Object.freeze({
        description: `Report readiness and its blockers.\n${READINESS_RULE_TEXT}`,
        fields: Object.freeze([field("spec", "string")]),
      }),
      scenariosByTags: Object.freeze({
        description: "List scenarios whose tag set contains every requested tag.",
        fields: Object.freeze([field("tags", "stringArray")]),
      }),
      orphans: Object.freeze({
        description: "Return structural orphan findings for uncovered requirements, tasks, and scenarios.",
        fields: Object.freeze([]),
      }),
      anchor: Object.freeze({
        description: "Validate a canonical node ID or Markdown heading anchor without writing.",
        fields: Object.freeze([
          field("anchor", "string"),
          optionalField("spec", "string"),
        ]),
      }),
      requirementMetadata: Object.freeze({
        description: "Validate a typed requirement metadata object without writing.",
        fields: Object.freeze([field("metadata", "json")]),
      }),
      requirementsPolicy: Object.freeze({
        description: "Filter requirements by verification method, safety class, missing metadata, and delivery.",
        fields: Object.freeze([
          optionalField("spec", "string"),
          optionalField("verificationMethod", "enum", VERIFICATION_METHOD_VALUES),
          optionalField("safetyClass", "enum", SAFETY_CLASS_VALUES),
          optionalField("verificationMethodMissing", "boolean"),
          optionalField("delivery", "enum", DELIVERY_VALUES),
        ]),
      }),
      archivalProof: Object.freeze({
        description: "Check whether a specification has live inbound references from other specifications.",
        fields: Object.freeze([field("spec", "string")]),
      }),
      bpmnCoverage: Object.freeze({
        description: "Check the opt-in BPMN coverage declaration (Process-Model: required or exempt: reason in README.md), process document presence and diagram completeness, and DMN attachment of conditional gateways. Findings are reported without affecting readiness or validation verdicts.",
        fields: Object.freeze([field("spec", "string")]),
      }),
      validation: Object.freeze({
        description: "Run bounded graph validation and return verdict, scope counts, and filtered diagnostics.",
        fields: Object.freeze([
          optionalField("specSlugs", "stringArray"),
          optionalField("severities", "enumArray", DIAGNOSTIC_SEVERITIES),
          optionalField("codes", "enumArray", DIAGNOSTIC_CODES),
          optionalField("paths", "stringArray"),
          optionalField("limit", "integer"),
          optionalField("cursor", "nullableString"),
        ]),
      }),
    }),
  },
  {
    tool: "spec_tasks",
    label: "Spec Tasks",
    operation: "tasks",
    description: "List tasks for one spec with status, phase, and requirement filters.",
    fields: [
      field("spec", "string"),
      optionalField("statuses", "enumArray", TASK_STATUS_VALUES),
      optionalField("phase", "nullableString"),
      optionalField("requirement", "nullableString"),
      optionalField("includeComments", "boolean"),
      optionalField("limit", "integer"),
      optionalField("cursor", "nullableString"),
    ],
  },
  {
    tool: "spec_markdown",
    label: "Spec Markdown",
    operation: "markdown",
    description: "Inventory Markdown headings and links to plan safe edits.",
    fields: [
      optionalField("specSlugs", "stringArray"),
      optionalField("mode", "enum", ["all", "focus"]),
      optionalField("focusPath", "nullableString"),
      optionalField("focusAnchor", "nullableString"),
      optionalField("direction", "enum", ["in", "out", "both"]),
      optionalField("outcomes", "enumArray", LINK_OUTCOMES),
      optionalField("includeHeadings", "boolean"),
      optionalField("includeLinks", "boolean"),
      optionalField("limit", "integer"),
      optionalField("cursor", "nullableString"),
    ],
  },
  {
    tool: "spec_patch",
    label: "Spec Patch",
    operation: "specPatch",
    mutating: true,
    description: `Preview or apply spec patches in memory or atomically to disk.\n${READINESS_RULE_TEXT}`,
    discriminator: "intent",
    commonFields: Object.freeze([
      field("requestId", "string"),
      field("reason", "string"),
      field("spec", "string"),
      optionalField("dryRun", "boolean"),
      optionalField("actorRef", "nullableString"),
      optionalField("topic", "string"),
      optionalField("clientContext", "string"),
      optionalField("instructionReceipts", "stringArray"),
      optionalField("instructionReceipt", "string"),
      optionalField("instructionPreview", "string"),
    ]),
    variants: Object.freeze({
      patch: Object.freeze({
        description: [
          "Patch operations on one spec. Create new US and UC only with create_user_story and create_use_case; text operations may edit existing US/UC and create or change other entities where their specific rules allow. Tasks and protected review or coverage records use their dedicated operations and owner workflows.",
          "Before composing, list applicable guides and read them via spec_catalog view=instruction. If view=instruction is unknown (contract skew), preview without instructionReceipts and report it. Then preview to discover all required selectors and instructionSnapshot; read each again with that snapshot, then preview again with the receipts. Pass `instructionReceipts` as an ARRAY of receipt strings — `\"instructionReceipts\": [\"<receipt>\"]` — not a JSON-encoded string; a single selector may instead use the string field `instructionReceipt`. Apply uses instructionPreview from the verified preview. To edit existing US/UC and add new ones atomically in one document, put one text edit first, then the typed creation operations.",
          "In <slug>-user-stories.feature, declare @story:US-N on each Rule and supply Actor, Goal, Benefit and at least one Scenario.",
          "@featureN and @AC-N.M trace a scenario to a requirement in the same specification; use @ref:<spec-slug>:<FR-N|NFR-CATEGORY-N|AC-N.M> for a qualified cross-specification trace.",
          "In <slug>-use-cases.feature, declare @case:UC-N and @story:US-N on the same Rule. Supply Actor, Boundary, Trigger, Precondition, Success and at least one Step. Add Branch declarations for the outcomes to cover.",
          "Use ScenarioRef: <branch-id> | SCEN-<id> or SCEN-<id>#<example_id> for an Examples row. Use complete Given/When/Then in drafts.",
          "Use Refs: <slug>:<ID> before Context for direct links of the story or case; text after Context is prose and creates no graph links.",
          "Add @spec-ready only after the owner approves the covered examples.",
        ].join("\n"),
        fields: Object.freeze([
          optionalField("repositoryRootFingerprint", "string"),
          field("operations", "operations"),
          // Declared here as well: clients read force from the operations
          // variant, and task maintenance needs it for idempotent cleanup.
          optionalField("force", "boolean"),
        ]),
      }),
      migrateSpec: Object.freeze({
        description: [
          "Migrate one legacy or incomplete specification to its canonical Gherkin pair before changing it.",
          "Read the existing documents with spec_documents, list with includeSnapshot, and map each preserved source span to a target span.",
          "Supply replace_document operations for both canonical feature files and any other changed documents. Preview first, then apply the same proposal with expectedProposalHash.",
          "The server checks the source snapshot and preservation. For an ambiguous UC-to-US link, include the owner's decision with a reason; do not invent missing requirements or approve coverage.",
          "For owner-approved fixes to legacy scenario step lines, supply repairs with exact source/before/after SHA-256 hashes, scenario ID, line range, replacement and reason. Preview shows both fragments; other source lines and tags must remain intact.",
          "If a canonical field cannot be proven by the corresponding source field, ask the owner and supply fieldDecisions: [{entityId:'US-1', field:'Goal', value:'...', sourceDocument:'legacy.feature', sourceSha256:'<sha256>', sourceStartLine:1, sourceEndLine:1, reason:'...'}]. Its source range must be mapped to that same Rule. Unapproved values are refused.",
          "On hosted transport topic selects a work branch; local stdio uses declaredWorktree instead.",
        ].join("\n"),
        fields: Object.freeze([
          field("snapshot", "string"),
          optionalField("expectedProposalHash", "sha256"),
          field("operations", "migrationOperations"),
          field("mapping", "migrationMapping"),
          optionalField("decisions", "migrationDecisions"),
          optionalField("fieldDecisions", "migrationFieldDecisions"),
          optionalField("repairs", "migrationRepairs"),
          optionalField("semanticDecisions", "semanticDecisions"),
          optionalField("semanticReviewReceipt", "string"),
        ]),
      }),
      amendRequirement: Object.freeze({
        description: "Amend a requirement.",
        fields: Object.freeze([
          field("requirement", "string"),
          field("body", "string"),
          optionalField("expectedSha", "string"),
        ]),
      }),
      addAcceptanceCriterion: Object.freeze({
        description: "Add an acceptance criterion.",
        fields: Object.freeze([
          field("requirement", "string"),
          field("criterion", "string"),
        ]),
      }),
      addPhase: Object.freeze({
        description: "Add a task phase.",
        fields: Object.freeze([field("title", "string")]),
      }),
      approveBddCoverage: Object.freeze({
        description: "Project owner approves the BDD outcome map and exact current examples on the selected canonical specification or draft topic. Preview first, then pass baseGenerationSha256 as repositoryRootFingerprint to apply. Topic approval is draft-scoped until an owner explicitly transfers it during merge.",
        fields: Object.freeze([field("map", "json"), optionalField("repositoryRootFingerprint", "string")]),
      }),
      reviewSemantic: Object.freeze({
        description: "List current semantic review targets with dryRun and no decisions. An authenticated project owner may then preview and record accept/reject decisions for exact target hashes; this is distinct from structural readiness. Every decision set must carry reviewBrief: an array of {id, line} where line states in plain language what the target says and what changes, written for a reader who does not know the identifiers. A decision without that brief, or a brief that only restates identifiers, is refused with REVIEW_BRIEF_REQUIRED. For an ACTIVE legacy migration, proposedMigration supplies the exact target proposal for review before any source is changed. The response lists target document hashes and bounded target/findings pages; use reviewTargetOffset/reviewFindingOffset for remaining entries. Read every proposed document with reviewDocument and reviewOffset using the returned nextOffset (UTF-16 code units); each bounded page is tied to candidateHash and document sha256. Supply explicit decisions only after inspecting the actual content.",
        fields: Object.freeze([optionalField("decisions", "semanticDecisions"), optionalField("reviewBrief", "json"), optionalField("proposedMigration", "migrationReviewProposal"),
          optionalField("reviewDocument", "string"), optionalField("reviewOffset", "nonnegativeInteger"), optionalField("reviewLimit", "integer"),
          optionalField("reviewTargetOffset", "nonnegativeInteger"), optionalField("reviewFindingOffset", "nonnegativeInteger")]),
      }),
      confirmTaskCreation: Object.freeze({
        description: "Create a task when its approved requirements and BDD examples are current. coverageScope selects an owner-approved subset.",
        fields: Object.freeze([
          field("entity", "string"),
          field("subject", "string"),
          field("requirements", "stringArray"),
          optionalField("coverageScope", "string"),
          optionalField("owner", "nullableString"),
          optionalField("description", "string"),
          optionalField("status", "enum", TASK_STATUS_VALUES),
          optionalField("creationToken", "string"),
        ]),
      }),
      updateTask: Object.freeze({
        description: "Update one canonical task: status, owner, description, review state or links.",
        fields: Object.freeze([
          field("entity", "string"),
          optionalField("status", "enum", TASK_STATUS_VALUES),
          optionalField("owner", "nullableString"),
          optionalField("expectedStatus", "enum", TASK_STATUS_VALUES),
          optionalField("description", "string"),
          optionalField("clearOwner", "boolean"),
          optionalField("force", "boolean"),
          optionalField("review", "enum", TASK_REVIEW_VALUES),
          optionalField("refs", "stringArray"),
          optionalField("dependsOn", "stringArray"),
        ]),
      }),
      addTaskComment: Object.freeze({
        description: "Append one comment to a canonical task.",
        fields: Object.freeze([
          field("entity", "string"),
          field("text", "string"),
          optionalField("actor", "string"),
        ]),
      }),
      setEntityStatus: Object.freeze({
        description: "Apply a task status transition.",
        fields: Object.freeze([
          field("entity", "string"),
          field("status", "enum", TASK_STATUS_VALUES),
        ]),
      }),
      setSpecStatus: Object.freeze({
        description: "Apply a spec status change.",
        fields: Object.freeze([field("status", "enum", SPEC_STATUS_VALUES)]),
      }),
      setRequirementMetadata: Object.freeze({
        description: "Apply a requirement metadata block.",
        fields: Object.freeze([
          field("requirement", "string"),
          field("metadata", "json"),
        ]),
      }),
      deleteSpecDoc: Object.freeze({
        description: "Delete a spec document.",
        fields: Object.freeze([
          field("doc", "string"),
          optionalField("expectedSha", "string"),
        ]),
      }),
      deleteEntity: Object.freeze({
        description: "Delete one authored entity from its owning document.",
        fields: Object.freeze([
          field("entity", "string"),
          optionalField("forceDelete", "boolean"),
        ]),
      }),
      renameSpecDoc: Object.freeze({
        description: "Rename a spec document.",
        fields: Object.freeze([
          field("doc", "string"),
          field("newDoc", "string"),
        ]),
      }),
      createSpec: Object.freeze({
        description: "Create a canonical spec scaffold. Optional title sets the scaffold title (top-level `title` field; defaults to the spec slug).",
        fields: Object.freeze([
          optionalField("title", "string"),
        ]),
      }),
      archiveSpec: Object.freeze({
        description: "Archive a spec after inbound-reference proof. force: true permits archiving when the graph is incomplete, with an explicit warning.",
        fields: Object.freeze([
          optionalField("force", "boolean"),
        ]),
      }),
      addBacklogTask: Object.freeze({
        description: `Refused: ${READINESS_REFUSALS.BACKLOG_FORBIDDEN}.`,
        fields: Object.freeze([
          field("title", "string"),
          optionalField("requirements", "json"),
        ]),
      }),
      registerIncidentBacklog: Object.freeze({
        description: `Refused: ${READINESS_REFUSALS.BACKLOG_FORBIDDEN}.`,
        fields: Object.freeze([
          field("summary", "string"),
          optionalField("requirements", "json"),
        ]),
      }),
      createRoadmap: Object.freeze({
        description: "Preview or apply a ROADMAP.md skeleton for a roadmap-* spec.",
        fields: Object.freeze([optionalField("title", "string")]),
      }),
      assembleRoadmap: Object.freeze({
        description: "Preview or apply graph-derived ROADMAP.md auto-assembly.",
        fields: Object.freeze([]),
      }),
    }),
  },
]);

// Contract fingerprint published by mcp_preflight. A client package and a
// hosted deployment are versioned independently, so their tool contracts can
// skew: the client advertises a variant (e.g. spec_catalog "instructions")
// that the serving build's validator does not know, and the mandatory
// instruction flow then dead-ends mid-work with a bare "unknown variant"
// refusal. The fingerprint plus the catalog variant list let a client or a
// doctor detect that skew from preflight instead of discovering it mid-write.
export function contractFingerprint(contracts = TOOL_CONTRACTS) {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const mix = (text) => {
    for (let i = 0; i < text.length; i += 1) {
      hash ^= BigInt(text.charCodeAt(i) & 0xff);
      hash = (hash * prime) & mask;
    }
    hash ^= BigInt(text.length & 0xff);
    hash = (hash * prime) & mask;
  };
  const mixFields = (fields) => {
    for (const entry of fields ?? []) {
      mix(entry.name + "=" + entry.kind + "=" + (entry.optional ? "1" : "0") + "=" + (entry.values ? entry.values.join(",") : "") + ";");
    }
  };
  for (const contract of contracts) {
    mix(contract.tool + "|" + (contract.discriminator ?? "") + "\n");
    mixFields(contract.commonFields);
    if (contract.variants) {
      for (const [name, variant] of Object.entries(contract.variants)) {
        mix(name + ":");
        mixFields(variant.fields);
        mix("\n");
      }
    } else {
      mixFields(contract.fields);
      mix("\n");
    }
  }
  return "fnv1a64-" + hash.toString(16).padStart(16, "0");
}

export function catalogVariants(contracts = TOOL_CONTRACTS) {
  const catalog = (contracts ?? []).find((contract) => contract.tool === "spec_catalog");
  return catalog?.variants ? Object.keys(catalog.variants) : [];
}

export function contractSummary(contracts = TOOL_CONTRACTS) {
  const variants = catalogVariants(contracts);
  return Object.freeze({
    fingerprint: contractFingerprint(contracts),
    catalogVariants: Object.freeze([...variants]),
    instructionGuides: variants.includes("instruction"),
  });
}

export const OPERATION_SCHEMAS = Object.freeze([
  Object.freeze({
    type: "object",
    additionalProperties: false,
    required: ["kind", "document", "text"],
    properties: {
      kind: { type: "string", enum: ["insert_at_eof"] },
      document: { type: "string" },
      text: { type: "string" },
      expectedSha: { type: "string" },
    },
  }),
  Object.freeze({
    type: "object",
    additionalProperties: false,
    required: ["kind", "document", "heading", "text"],
    properties: {
      kind: { type: "string", enum: ["insert_after_heading"] },
      document: { type: "string" },
      heading: { type: "string" },
      text: { type: "string" },
      expectedSha: { type: "string" },
    },
  }),
  Object.freeze({
    type: "object",
    additionalProperties: false,
    required: ["kind", "document", "heading", "content"],
    properties: {
      kind: { type: "string", enum: ["replace_section"] },
      document: { type: "string" },
      heading: { type: "string" },
      content: { type: "string" },
      expectedSha: { type: "string" },
    },
  }),
  Object.freeze({
    type: "object",
    additionalProperties: false,
    required: ["kind", "document", "heading", "oldText", "newText"],
    properties: {
      kind: { type: "string", enum: ["replace_in_section"] },
      document: { type: "string" },
      heading: { type: "string" },
      oldText: { type: "string" },
      newText: { type: "string" },
      replaceAll: { type: "boolean" },
      expectedSha: { type: "string" },
    },
  }),
  Object.freeze({
    type: "object",
    additionalProperties: false,
    required: ["kind", "document", "entity", "status"],
    properties: {
      kind: { type: "string", enum: ["replace_task_status"] },
      document: { type: "string" },
      entity: { type: "string" },
      status: { type: "string" },
      expectedSha: { type: "string" },
    },
  }),
  Object.freeze({
    type: "object",
    additionalProperties: false,
    required: ["kind", "document", "content"],
    properties: {
      kind: { type: "string", enum: ["replace_document"] },
      document: { type: "string" },
      content: { type: "string" },
      expectedSha: { type: "string" },
    },
  }),
  Object.freeze({
    type: "object",
    additionalProperties: false,
    required: ["kind", "document"],
    properties: {
      kind: { type: "string", enum: ["delete_document"] },
      document: { type: "string" },
      expectedSha: { type: "string" },
    },
  }),
  Object.freeze({
    type: "object",
    additionalProperties: false,
    required: ["kind", "document", "newDocument"],
    properties: {
      kind: { type: "string", enum: ["rename_document"] },
      document: { type: "string" },
      newDocument: { type: "string" },
      expectedSha: { type: "string" },
    },
  }),
]);

const typedStrings = { type: "array", items: { type: "string" } };
const typedStep = {
  type: "object", additionalProperties: false, required: ["keyword", "text"],
  properties: {
    keyword: { type: "string", enum: ["Given", "When", "Then", "And", "But"] }, text: { type: "string" },
    docString: { type: "object", additionalProperties: false, required: ["content"], properties: { content: { type: "string" }, mediaType: { type: "string" } } },
    dataTable: { type: "object", additionalProperties: false, required: ["rows"], properties: { rows: { type: "array", items: typedStrings } } },
  },
};
const typedBackground = { type: "object", additionalProperties: false, required: ["steps"], properties: { steps: { type: "array", items: typedStep } } };
const typedScenario = {
  type: "object", additionalProperties: false, required: ["id", "title", "kind", "steps"],
  properties: {
    id: { type: "string" }, title: { type: "string" }, kind: { type: "string", enum: ["scenario", "outline"] },
    tags: typedStrings, description: { type: "string" }, steps: { type: "array", items: typedStep },
    examples: { type: "array", items: { type: "object", additionalProperties: false, required: ["headers", "rows"], properties: {
      title: { type: "string" }, tags: typedStrings, headers: typedStrings, rows: { type: "array", items: typedStrings },
    } } },
  },
};
const typedEntityCommon = {
  id: { type: "string" }, title: { type: "string" }, actor: { type: "string" },
  refs: typedStrings, covers: typedStrings, context: { type: "string" }, tags: typedStrings,
  background: typedBackground, scenarios: { type: "array", items: typedScenario },
};
const typedStory = {
  type: "object", additionalProperties: false, required: ["id", "title", "actor", "goal", "benefit", "scenarios"],
  properties: { ...typedEntityCommon, scenarios: { type: "array", minItems: 1, items: typedScenario }, goal: { type: "string" }, benefit: { type: "string" }, independentTest: { type: "string" },
    outcomes: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "text"], properties: { id: { type: "string" }, text: { type: "string" }, scenarioRef: { type: "string" } } } },
  },
};
const typedCase = {
  type: "object", additionalProperties: false, required: ["id", "title", "actor", "storyId", "boundary", "trigger", "precondition", "success", "steps"],
  properties: { ...typedEntityCommon, storyId: { type: "string" }, boundary: { type: "string" }, trigger: { type: "string" },
    precondition: { type: "string" }, success: { type: "string" },
    steps: { type: "array", minItems: 1, items: { type: "object", additionalProperties: false, required: ["id", "text"], properties: { id: { type: "string" }, text: { type: "string" } } } },
    branches: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "decision", "condition", "outcome", "exit"], properties: {
      id: { type: "string" }, decision: { type: "string" }, condition: { type: "string" }, outcome: { type: "string" }, exit: { type: "string" }, scenarioRef: { type: "string" },
    } } },
  },
};

export const OPERATIONS_SCHEMA = Object.freeze({
  type: "array",
  minItems: 1,
  items: {
    type: "object",
    required: ["kind", "document"],
    allOf: [typedStory, typedCase].map((entity, index) => ({
      if: { properties: { kind: { const: index === 0 ? "create_user_story" : "create_use_case" } }, required: ["kind"] },
      then: {
        type: "object", additionalProperties: false, required: ["kind", "document", "entity"],
        properties: { kind: { type: "string" }, document: { type: "string" }, entity, featureBackground: typedBackground, expectedSha: { type: "string" } },
      },
    })),
    properties: {
      kind: { type: "string", enum: PATCH_OPERATION_KINDS },
      document: { type: "string" },
      heading: { type: "string" },
      text: { type: "string" },
      content: { type: "string" },
      oldText: { type: "string" },
      newText: { type: "string" },
      replaceAll: { type: "boolean" },
      entity: { oneOf: [{ type: "string" }, typedStory, typedCase] },
      featureBackground: typedBackground,
      status: { type: "string", enum: TASK_STATUS_VALUES },
      expectedStatus: { type: "string", enum: TASK_STATUS_VALUES },
      owner: { type: ["string", "null"] },
      clearOwner: { type: "boolean" },
      force: { type: "boolean" },
      description: { type: "string" },
      subject: { type: "string" },
      requirements: { type: "array", items: { type: "string" } },
      creationToken: { type: "string" },
      actor: { type: "string" },
      review: { type: "string", enum: TASK_REVIEW_VALUES },
      refs: { type: "array", items: { type: "string" } },
      dependsOn: { type: "array", items: { type: "string" } },
      newDocument: { type: "string" },
      expectedSha: { type: "string" },
    },
  },
});

const MIGRATION_OPERATIONS_SCHEMA = Object.freeze({
  type: "array",
  minItems: 2,
  items: {
    type: "object",
    additionalProperties: false,
    required: ["kind", "document", "content"],
    properties: {
      kind: { type: "string", enum: ["replace_document"] },
      document: { type: "string", minLength: 1 },
      content: { type: "string" },
      expectedSha: { type: "string" },
      expectedDocumentSha256: { type: "string" },
    },
  },
});

const MIGRATION_MAPPING_SCHEMA = Object.freeze({
  type: "array",
  minItems: 1,
  maxItems: 10000,
  items: {
    type: "object",
    additionalProperties: false,
    required: ["sourceDocument", "sourceSha256", "sourceStartLine", "sourceEndLine", "targetDocument", "targetStartLine", "targetEndLine"],
    properties: {
      sourceDocument: { type: "string", minLength: 1 },
      sourceSha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
      sourceStartLine: { type: "integer", minimum: 1 },
      sourceEndLine: { type: "integer", minimum: 1 },
      targetDocument: { type: "string", minLength: 1 },
      targetStartLine: { type: "integer", minimum: 1 },
      targetEndLine: { type: "integer", minimum: 1 },
    },
  },
});

const MIGRATION_DECISIONS_SCHEMA = Object.freeze({
  type: "array",
  maxItems: 1000,
  description: "Owner-approved UC-to-US decisions; caseId must be unique and each reason is limited to 512 UTF-8 bytes.",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["caseId", "storyId", "reason"],
    properties: {
      caseId: { type: "string", pattern: "^UC-[1-9][0-9]*$" },
      storyId: { type: "string", pattern: "^US-[1-9][0-9]*$" },
      reason: { type: "string", minLength: 1, maxLength: 512, pattern: "\\S" },
    },
  },
});

const MIGRATION_REPAIRS_SCHEMA = Object.freeze({
  type: "array", maxItems: 32,
  description: "Owner-approved legacy step changes. SHA-256 hashes cover source and exact before/after fragments including newline bytes.",
  items: {
    type: "object", additionalProperties: false,
    required: ["sourceDocument", "sourceSha256", "scenarioId", "sourceStartLine", "sourceEndLine", "beforeSha256", "afterSha256", "replacement", "reason"],
    properties: {
      sourceDocument: { type: "string", minLength: 1 },
      sourceSha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
      scenarioId: { type: "string", pattern: "^SCEN-[a-z0-9]+(?:-[a-z0-9]+)*$" },
      sourceStartLine: { type: "integer", minimum: 1 }, sourceEndLine: { type: "integer", minimum: 1 },
      beforeSha256: { type: "string", pattern: "^[0-9a-f]{64}$" }, afterSha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
      replacement: { type: "string", minLength: 1, maxLength: 65536 },
      reason: { type: "string", minLength: 1, maxLength: 512, pattern: "\\S" },
    },
  },
});

const MIGRATION_FIELD_DECISIONS_SCHEMA = Object.freeze({
  type: "array", maxItems: 1000,
  description: "Owner-approved exact values for fields not proven by the corresponding source field; source range must map to the same Rule.",
  items: {
    type: "object", additionalProperties: false,
    required: ["entityId", "field", "value", "reason", "sourceDocument", "sourceSha256", "sourceStartLine", "sourceEndLine"],
    properties: {
      entityId: { type: "string", pattern: "^(?:US|UC)-[1-9][0-9]*$" },
      field: { type: "string", pattern: "^(?:Actor|Goal|Benefit|Independent Test|Boundary|Trigger|Precondition|Success|Covers|(?:Step|Branch|Outcome|ScenarioRef):[a-z0-9]+(?:-[a-z0-9]+)*)$" },
      value: { type: "string", minLength: 1, maxLength: 8192 }, reason: { type: "string", minLength: 1, maxLength: 512, pattern: "\\S" },
      sourceDocument: { type: "string", minLength: 1 }, sourceSha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
      sourceStartLine: { type: "integer", minimum: 1 }, sourceEndLine: { type: "integer", minimum: 1 },
    },
  },
});

const MIGRATION_REVIEW_PROPOSAL_SCHEMA = Object.freeze({
  type: "object", additionalProperties: false,
  required: ["requestId", "reason", "snapshot", "operations", "mapping"],
  properties: {
    requestId: { type: "string", minLength: 1 }, reason: { type: "string", minLength: 1 },
    actorRef: { type: ["string", "null"] }, snapshot: { type: "string", minLength: 1 },
    operations: MIGRATION_OPERATIONS_SCHEMA, mapping: MIGRATION_MAPPING_SCHEMA,
    decisions: MIGRATION_DECISIONS_SCHEMA, fieldDecisions: MIGRATION_FIELD_DECISIONS_SCHEMA, repairs: MIGRATION_REPAIRS_SCHEMA,
  },
});

// Reuse the same schemas in the published spec_patch contract. The source
// objects remain the single definitions of the rules; local JSON Schema refs
// only avoid repeating them in tools/list. Every definition is reachable from
// this tool's input schema, with no cross-tool or external reference.
const SHARED_PATCH_SCHEMAS = Object.freeze([
  ["story", typedStory],
  ["useCase", typedCase],
  ["background", typedBackground],
  ["scenario", typedScenario],
  ["step", typedStep],
  ["strings", typedStrings],
  ["migrationOperations", MIGRATION_OPERATIONS_SCHEMA],
  ["migrationMapping", MIGRATION_MAPPING_SCHEMA],
  ["migrationDecisions", MIGRATION_DECISIONS_SCHEMA],
  ["migrationRepairs", MIGRATION_REPAIRS_SCHEMA],
  ["migrationFieldDecisions", MIGRATION_FIELD_DECISIONS_SCHEMA],
]);

function sharePatchSchemas(schema) {
  const namesBySchema = new Map(SHARED_PATCH_SCHEMAS.map(([name, value]) => [value, name]));
  const schemasByName = new Map(SHARED_PATCH_SCHEMAS);
  const needed = new Set();

  function copy(value, defining) {
    if (value === null || typeof value !== "object") return value;
    const name = namesBySchema.get(value);
    if (name && name !== defining) {
      needed.add(name);
      return { $ref: `#/$defs/${name}` };
    }
    if (Array.isArray(value)) return value.map((item) => copy(item));
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]));
  }

  const result = copy(schema);
  const definitions = {};
  // Copying one definition can reveal another dependency. Set iteration visits
  // newly added entries, so nested schemas such as scenario -> step are included.
  for (const name of needed) definitions[name] = copy(schemasByName.get(name), name);
  if (needed.size) result.$defs = definitions;
  return result;
}

function topSchemaType(f) {
  if (f.kind === "operations") return { type: "array" };
  switch (f.kind) {
    case "string": return { type: "string" };
    case "sha256": return { type: "string", pattern: "^[0-9a-f]{64}$" };
    case "boolean": return { type: "boolean" };
    case "integer": return { type: "integer", minimum: 1 };
    case "nonnegativeInteger": return { type: "integer", minimum: 0 };
    case "nullableString": return { type: ["string", "null"] };
    case "enum": return { type: "string" };
    case "enumArray": return { type: "array", items: { type: "string" } };
    case "stringArray": return { type: "array", items: { type: "string" } };
    case "json": return { type: "object" };
    default: return {};
  }
}

function branchSchemaType(f) {
  switch (f.kind) {
    case "string": return { type: "string" };
    case "sha256": return { type: "string", pattern: "^[0-9a-f]{64}$" };
    case "boolean": return { type: "boolean" };
    case "integer": return { type: "integer", minimum: 1 };
    case "nonnegativeInteger": return { type: "integer", minimum: 0 };
    case "nullableString": return { type: ["string", "null"] };
    case "enum": return { type: "string" };
    case "enumArray": return { type: "array", items: { type: "string" } };
    case "stringArray": return { type: "array", items: { type: "string" } };
    case "operations": return OPERATIONS_SCHEMA;
    case "migrationOperations": return MIGRATION_OPERATIONS_SCHEMA;
    case "migrationMapping": return MIGRATION_MAPPING_SCHEMA;
    case "migrationDecisions": return MIGRATION_DECISIONS_SCHEMA;
    case "migrationRepairs": return MIGRATION_REPAIRS_SCHEMA;
    case "semanticDecisions": return {
      type: "array", minItems: 1, maxItems: 10000,
      items: { type: "object", additionalProperties: false, required: ["id", "sha256", "decision", "reason"],
        properties: { id: { type: "string" }, sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
          decision: { type: "string", enum: ["accept", "reject"] }, reason: { type: "string", minLength: 1 } } },
    };
    case "reviewWithdrawals": return {
      type: "array", maxItems: 10000,
      items: { type: "object", additionalProperties: false, required: ["id", "sha256", "reason"],
        properties: { id: { type: "string" }, sha256: { type: "string", pattern: "^[0-9a-f]{64}$" }, reason: { type: "string", minLength: 1 } } },
    };
    case "migrationFieldDecisions": return MIGRATION_FIELD_DECISIONS_SCHEMA;
    case "migrationReviewProposal": return MIGRATION_REVIEW_PROPOSAL_SCHEMA;
    case "json": return { type: "object" };
    default: return {};
  }
}

export function jsonSchemaFor(contract) {
  if (!contract.discriminator) {
    const properties = {
      schemaVersion: { type: "string" },
      requestId: { type: ["string", "null"] },
    };
    const required = [];
    for (const entry of contract.fields) {
      properties[entry.name] = branchSchemaType(entry);
      if (!entry.optional) required.push(entry.name);
    }
    addTransportContextFields(properties);
    return {
      type: "object",
      properties,
      required,
      additionalProperties: false,
    };
  }

  const disc = contract.discriminator;
  const topProperties = {
    [disc]: {
      type: "string",
      description: `Select one declared ${disc} branch in oneOf.`,
      enum: Object.keys(contract.variants),
    },
    schemaVersion: { type: "string" },
    requestId: { type: ["string", "null"] },
  };

  if (Array.isArray(contract.commonFields)) {
    for (const f of contract.commonFields) {
      topProperties[f.name] = topSchemaType(f);
    }
  }

  const conflictingFieldNames = new Set();
  for (const variant of Object.values(contract.variants)) {
    for (const f of variant.fields) {
      const declared = topProperties[f.name];
      if (!declared) {
        topProperties[f.name] = branchSchemaType(f);
        continue;
      }
      if (JSON.stringify(declared) !== JSON.stringify(branchSchemaType(f))) {
        conflictingFieldNames.add(f.name);
      }
    }
  }

  const oneOf = [];
  for (const [vName, variant] of Object.entries(contract.variants)) {
    const vProps = {
      [disc]: {
        enum: [vName],
      },
    };
    // The parent already requires and types the discriminator. Branches only
    // need the variant-specific required fields and the distinguishing value.
    const required = [];

    for (const f of [...(contract.commonFields ?? []), ...variant.fields]) {
      if (!f.optional) required.push(f.name);
      // A name that means something different per branch keeps its own schema
      // in the branch: the shared root entry cannot describe both meanings.
      if (conflictingFieldNames.has(f.name)) {
        const variantSchema = branchSchemaType(f);
        const sharedSchema = f.name === "operations" && contract.tool === "spec_patch" ? OPERATIONS_SCHEMA : {};
        // The root's shared schema applies to every branch. Repeating the
        // identical schema inside oneOf changes no validation and needlessly
        // expands the tool catalogue.
        if (JSON.stringify(variantSchema) !== JSON.stringify(sharedSchema)) vProps[f.name] = variantSchema;
      }
    }

    // The root declares every other field's type and closes unknown keys, so a
    // branch only has to pin its discriminator and its own required names.
    // Repeating the field schemas per branch added nothing the request path
    // checks and cost kilobytes of catalog on every call.
    const branch = {
      title: `${disc}: ${vName}`,
      description: variant.description,
      properties: vProps,
      ...(required.length ? { required } : {}),
    };
    if (contract.tool === "spec_patch" && vName === "migrateSpec") {
      branch.allOf = [{
        if: { properties: { dryRun: { const: false } }, required: ["dryRun"] },
        then: { required: ["expectedProposalHash"] },
      }];
    }
    oneOf.push(branch);
  }

  for (const name of conflictingFieldNames) {
    if (topProperties[name]) topProperties[name] = name === "operations" && contract.tool === "spec_patch" ? OPERATIONS_SCHEMA : {};
  }

  addTransportContextFields(topProperties);
  const schema = {
    type: "object",
    additionalProperties: false,
    properties: topProperties,
    required: [disc],
    oneOf,
  };
  return contract.tool === "spec_patch" ? sharePatchSchemas(schema) : schema;
}

function receivedType(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function hasDuplicates(arr) {
  return new Set(arr).size !== arr.length;
}

/**
 * Fields that only a task operation may carry. The published schema is a union
 * of every kind (the client reads one flat property map), so the runtime must
 * refuse a task field on a document operation instead of ignoring it.
 */
const TASK_ONLY_FIELDS = Object.freeze([
  "entity",
  "status",
  "expectedStatus",
  "owner",
  "clearOwner",
  "force",
  "description",
  "subject",
  "requirements",
  "coverageScope",
  "creationToken",
  "review",
  "refs",
  "dependsOn",
]);
const TASK_OPERATION_KINDS = Object.freeze([
  "create_task",
  "update_task",
  "replace_task_status",
  "replace_task_owner",
  "replace_task_links",
]);

function validateOperationObject(op) {
  if (op === null || typeof op !== "object" || Array.isArray(op)) return false;
  if (!PATCH_OPERATION_KINDS.includes(op.kind)) return false;
  const typed = op.kind === "create_user_story" || op.kind === "create_use_case";
  if (typed) {
    return typeof op.document === "string" && op.document.trim() !== "" &&
      Object.keys(op).every((key) => ["kind", "document", "entity", "featureBackground", "expectedSha"].includes(key)) &&
      op.entity !== null && typeof op.entity === "object" && !Array.isArray(op.entity) &&
      (op.expectedSha === undefined || typeof op.expectedSha === "string");
  }
  if (!TASK_OPERATION_KINDS.includes(op.kind)) {
    if (TASK_ONLY_FIELDS.some((field) => op[field] !== undefined)) return false;
  }
  if (typeof op.document !== "string" || op.document.trim() === "") return false;
  if (op.expectedSha !== undefined && typeof op.expectedSha !== "string") return false;

  switch (op.kind) {
    case "insert_at_eof":
      return typeof op.text === "string";
    case "insert_after_heading":
      return typeof op.heading === "string" && typeof op.text === "string";
    case "replace_section":
      return typeof op.heading === "string" && typeof op.content === "string";
    case "replace_in_section":
      return (
        typeof op.heading === "string" &&
        typeof op.oldText === "string" &&
        typeof op.newText === "string" &&
        (op.replaceAll === undefined || typeof op.replaceAll === "boolean")
      );
    case "replace_in_document":
      return (
        typeof op.oldText === "string" &&
        op.oldText.length > 0 &&
        typeof op.newText === "string" &&
        (op.replaceAll === undefined || typeof op.replaceAll === "boolean")
      );
    case "replace_task_status":
      return typeof op.entity === "string" && TASK_STATUS_VALUES.includes(op.status);
    case "create_task":
      return (
        typeof op.entity === "string" &&
        typeof op.subject === "string" &&
        op.subject.trim() !== "" &&
        // Creation writes requirements, owner, status and description only; a
        // link or verdict handed to it would be accepted and then dropped.
        op.review === undefined &&
        op.refs === undefined &&
        op.dependsOn === undefined &&
        (op.coverageScope === undefined || (typeof op.coverageScope === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(op.coverageScope))) &&
        (op.owner === undefined || op.owner === null || typeof op.owner === "string") &&
        (op.description === undefined || typeof op.description === "string") &&
        (op.status === undefined || TASK_STATUS_VALUES.includes(op.status)) &&
        (op.requirements === undefined ||
          (Array.isArray(op.requirements) &&
            !hasDuplicates(op.requirements) &&
            op.requirements.every((item) => typeof item === "string")))
      );
    case "append_task_comment":
      return (
        typeof op.entity === "string" &&
        typeof op.text === "string" &&
        op.text.trim() !== "" &&
        (op.actor === undefined || typeof op.actor === "string")
      );
    case "update_task":
      return (
        typeof op.entity === "string" &&
        (op.review === undefined || TASK_REVIEW_VALUES.includes(op.review)) &&
        (op.refs === undefined || (Array.isArray(op.refs) && op.refs.every((item) => typeof item === "string"))) &&
        (op.dependsOn === undefined ||
          (Array.isArray(op.dependsOn) && op.dependsOn.every((item) => typeof item === "string"))) &&
        (op.status === undefined || TASK_STATUS_VALUES.includes(op.status)) &&
        (op.owner === undefined || op.owner === null || typeof op.owner === "string") &&
        (op.description === undefined || typeof op.description === "string") &&
        (op.expectedStatus === undefined || TASK_STATUS_VALUES.includes(op.expectedStatus))
      );
    case "replace_task_owner":
      return (
        typeof op.entity === "string" &&
        (op.owner === undefined || op.owner === null || typeof op.owner === "string")
      );
    case "replace_task_links":
      return (
        typeof op.entity === "string" &&
        (op.coverageScope === undefined || op.coverageScope === null ||
          (typeof op.coverageScope === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(op.coverageScope))) &&
        (op.requirements === undefined ||
          (Array.isArray(op.requirements) && op.requirements.every((item) => typeof item === "string"))) &&
        (op.dependsOn === undefined ||
          (Array.isArray(op.dependsOn) && op.dependsOn.every((item) => typeof item === "string"))) &&
        (op.refs === undefined ||
          (Array.isArray(op.refs) && op.refs.every((item) => typeof item === "string"))) &&
        (op.expectedSha === undefined || typeof op.expectedSha === "string")
      );
    case "replace_document":
      return typeof op.content === "string";
    case "delete_document":
      return true;
    case "rename_document":
      return typeof op.newDocument === "string" && op.newDocument.trim() !== "";
    default:
      return false;
  }
}

function validFieldValue(entry, value) {
  switch (entry.kind) {
    case "string":
      return typeof value === "string";
    case "semanticDecisions":
      return Array.isArray(value) && value.length > 0 && value.length <= 10000 && value.every((item) =>
        item !== null && typeof item === "object" && !Array.isArray(item) &&
        Object.keys(item).length === 4 && ["id", "sha256", "decision", "reason"].every((key) => Object.hasOwn(item, key)) &&
        typeof item.id === "string" && /^[0-9a-f]{64}$/u.test(item.sha256) &&
        ["accept", "reject"].includes(item.decision) && typeof item.reason === "string" && !!item.reason.trim());
    case "reviewWithdrawals":
      return Array.isArray(value) && value.length <= 10000 && value.every((item) =>
        item !== null && typeof item === "object" && !Array.isArray(item) && Object.keys(item).length === 3 &&
        ["id", "sha256", "reason"].every((key) => Object.hasOwn(item, key)) && typeof item.id === "string" &&
        /^[0-9a-f]{64}$/u.test(item.sha256) && typeof item.reason === "string" && !!item.reason.trim());
    case "sha256":
      return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return Number.isSafeInteger(value) && value >= 1;
    case "nonnegativeInteger":
      return Number.isSafeInteger(value) && value >= 0;
    case "nullableString":
      return value === null || typeof value === "string";
    case "enum":
      return typeof value === "string" && entry.values.includes(value);
    case "enumArray":
      return (
        Array.isArray(value) &&
        !hasDuplicates(value) &&
        value.every((item) => typeof item === "string" && entry.values.includes(item))
      );
    case "stringArray":
      return (
        Array.isArray(value) &&
        !hasDuplicates(value) &&
        value.every((item) => typeof item === "string")
      );
    case "operations":
      return Array.isArray(value) && value.length >= 1 && value.every(validateOperationObject);
    case "migrationOperations":
      return Array.isArray(value) && value.length >= 2 && value.every((op) =>
        op !== null && typeof op === "object" && !Array.isArray(op) &&
        Object.keys(op).every((key) => ["kind", "document", "content", "expectedSha", "expectedDocumentSha256"].includes(key)) &&
        op.kind === "replace_document" && typeof op.document === "string" && op.document.trim() !== "" &&
        typeof op.content === "string" && (op.expectedSha === undefined || typeof op.expectedSha === "string") &&
        (op.expectedDocumentSha256 === undefined || typeof op.expectedDocumentSha256 === "string"));
    case "migrationMapping": {
      const keys = ["sourceDocument", "sourceSha256", "sourceStartLine", "sourceEndLine", "targetDocument", "targetStartLine", "targetEndLine"];
      return Array.isArray(value) && value.length >= 1 && value.length <= 10000 && value.every((item) =>
        item !== null && typeof item === "object" && !Array.isArray(item) &&
        Object.keys(item).length === keys.length && keys.every((key) => Object.hasOwn(item, key)) &&
        typeof item.sourceDocument === "string" && item.sourceDocument.length > 0 &&
        typeof item.targetDocument === "string" && item.targetDocument.length > 0 &&
        typeof item.sourceSha256 === "string" && /^[0-9a-f]{64}$/u.test(item.sourceSha256) &&
        [item.sourceStartLine, item.sourceEndLine, item.targetStartLine, item.targetEndLine].every((line) => Number.isSafeInteger(line) && line >= 1));
    }
    case "migrationDecisions": {
      if (!Array.isArray(value) || value.length > 1000) return false;
      const ids = new Set();
      return value.every((item) => {
        if (item === null || typeof item !== "object" || Array.isArray(item) ||
          Object.keys(item).length !== 3 || !["caseId", "storyId", "reason"].every((key) => Object.hasOwn(item, key)) ||
          typeof item.caseId !== "string" || !/^UC-[1-9][0-9]*$/u.test(item.caseId) ||
          typeof item.storyId !== "string" || !/^US-[1-9][0-9]*$/u.test(item.storyId) ||
          typeof item.reason !== "string" || item.reason.trim() === "" || Buffer.byteLength(item.reason, "utf8") > 512 || ids.has(item.caseId)) return false;
        ids.add(item.caseId);
        return true;
      });
    }
    case "migrationRepairs": {
      if (!Array.isArray(value) || value.length > 32) return false;
      const keys = ["sourceDocument", "sourceSha256", "scenarioId", "sourceStartLine", "sourceEndLine", "beforeSha256", "afterSha256", "replacement", "reason"];
      let bytes = 0;
      return value.every((item) => {
        if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).length !== keys.length ||
            !keys.every((key) => Object.hasOwn(item, key)) || typeof item.sourceDocument !== "string" || !item.sourceDocument ||
            !/^[0-9a-f]{64}$/u.test(item.sourceSha256 ?? "") || !/^[0-9a-f]{64}$/u.test(item.beforeSha256 ?? "") ||
            !/^[0-9a-f]{64}$/u.test(item.afterSha256 ?? "") || !/^SCEN-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(item.scenarioId ?? "") ||
            !Number.isSafeInteger(item.sourceStartLine) || !Number.isSafeInteger(item.sourceEndLine) || item.sourceStartLine < 1 || item.sourceEndLine < item.sourceStartLine ||
            typeof item.replacement !== "string" || !item.replacement || typeof item.reason !== "string" || !item.reason.trim() ||
            Buffer.byteLength(item.reason, "utf8") > 512) return false;
        bytes += Buffer.byteLength(item.replacement, "utf8");
        return bytes <= 65536;
      });
    }
    case "migrationFieldDecisions": {
      if (!Array.isArray(value) || value.length > 1000) return false;
      const keys = ["entityId", "field", "value", "reason", "sourceDocument", "sourceSha256", "sourceStartLine", "sourceEndLine"];
      const ids = new Set();
      let bytes = 0;
      return value.every((item) => {
        if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).length !== keys.length ||
            !keys.every((key) => Object.hasOwn(item, key)) || !/^(?:US|UC)-[1-9]\d*$/u.test(item.entityId ?? "") ||
            !/^(?:Actor|Goal|Benefit|Independent Test|Boundary|Trigger|Precondition|Success|Covers|(?:Step|Branch|Outcome|ScenarioRef):[a-z0-9]+(?:-[a-z0-9]+)*)$/u.test(item.field ?? "") ||
            typeof item.value !== "string" || !item.value || Buffer.byteLength(item.value, "utf8") > 8192 ||
            typeof item.reason !== "string" || !item.reason.trim() || Buffer.byteLength(item.reason, "utf8") > 512 ||
            typeof item.sourceDocument !== "string" || !item.sourceDocument || !/^[0-9a-f]{64}$/u.test(item.sourceSha256 ?? "") ||
            !Number.isSafeInteger(item.sourceStartLine) || !Number.isSafeInteger(item.sourceEndLine) || item.sourceStartLine < 1 || item.sourceEndLine < item.sourceStartLine) return false;
        const key = `${item.entityId}\u0000${item.field}`;
        if (ids.has(key)) return false;
        ids.add(key);
        bytes += Buffer.byteLength(item.value, "utf8");
        return bytes <= 65536;
      });
    }
    case "migrationReviewProposal": {
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const fields = { requestId: "string", reason: "string", actorRef: "nullableString", snapshot: "string",
        operations: "migrationOperations", mapping: "migrationMapping", decisions: "migrationDecisions",
        fieldDecisions: "migrationFieldDecisions", repairs: "migrationRepairs" };
      if (Object.keys(value).some((key) => !Object.hasOwn(fields, key)) ||
          !["requestId", "reason", "snapshot", "operations", "mapping"].every((key) => Object.hasOwn(value, key))) return false;
      return Object.entries(value).every(([key, item]) => validFieldValue({ kind: fields[key] }, item)) &&
        value.requestId.trim() !== "" && value.reason.trim() !== "" && value.snapshot.trim() !== "";
    }
    case "json":
      return value !== null && typeof value === "object";
    default:
      return false;
  }
}

export function validateContractArguments(contract, args) {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: "tool arguments must be an object",
      parameter: "arguments",
      expected: "object",
    };
  }

  // Transport context is advertised on every tool (see
  // TRANSPORT_CONTEXT_FIELDS) and is not an operation argument: it selects
  // which corpus serves the call, so it is accepted without contract churn but
  // still type-checked here.
  const COMMON_METADATA_KEYS = new Set(["schemaVersion", "requestId", ...Object.keys(TRANSPORT_CONTEXT_FIELDS)]);
  for (const name of Object.keys(TRANSPORT_CONTEXT_FIELDS)) {
    const value = args[name];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.trim().length === 0) {
      return {
        ok: false,
        code: "INVALID_REQUEST",
        message: name + " must be a non-empty string",
        parameter: name,
        expected: "string",
        receivedType: receivedType(value),
      };
    }
  }

  if (contract.discriminator) {
    const discKey = contract.discriminator;
    const discVal = args[discKey];

    if (discVal === undefined) {
      return {
        ok: false,
        code: "INVALID_REQUEST",
        message: "missing required discriminator " + discKey,
        parameter: discKey,
        expected: Object.keys(contract.variants),
      };
    }

    if (typeof discVal !== "string" || !Object.hasOwn(contract.variants, discVal)) {
      return {
        ok: false,
        code: "INVALID_REQUEST",
        message: "unknown " + discKey + " variant: " + discVal,
        parameter: discKey,
        expected: Object.keys(contract.variants),
      };
    }

    const variant = contract.variants[discVal];
    const commonFields = contract.commonFields ?? [];
    const variantFields = variant.fields ?? [];

    const allowedFieldsMap = new Map();
    for (const f of commonFields) allowedFieldsMap.set(f.name, f);
    for (const f of variantFields) allowedFieldsMap.set(f.name, f);

    const otherVariantFields = new Set();
    for (const [otherName, otherVariant] of Object.entries(contract.variants)) {
      if (otherName === discVal) continue;
      for (const f of otherVariant.fields) {
        if (!allowedFieldsMap.has(f.name)) otherVariantFields.add(f.name);
      }
    }

    for (const key of Object.keys(args)) {
      if (key === discKey || COMMON_METADATA_KEYS.has(key)) continue;
      if (!allowedFieldsMap.has(key)) {
        if (otherVariantFields.has(key)) {
          return {
            ok: false,
            code: "INVALID_REQUEST",
            message: "field " + key + " belongs to another variant, not " + discVal,
            parameter: key,
          };
        }
        return {
          ok: false,
          code: "UNKNOWN_FIELD",
          message: "unknown tool argument field: " + key,
          parameter: key,
          expected: "declared contract field",
        };
      }
    }

    for (const f of commonFields) {
      if (args[f.name] === undefined) {
        if (!f.optional) {
          return {
            ok: false,
            code: "INVALID_REQUEST",
            message: "required tool argument is missing: " + f.name,
            parameter: f.name,
            expected: f.kind,
          };
        }
        continue;
      }
      if (!validFieldValue(f, args[f.name])) {
        return {
          ok: false,
          code: "INVALID_REQUEST",
          message: "tool argument has the wrong type or value: " + f.name,
          parameter: f.name,
          expected: f.kind,
          receivedType: receivedType(args[f.name]),
        };
      }
    }

    for (const f of variantFields) {
      if (args[f.name] === undefined) {
        if (!f.optional) {
          return {
            ok: false,
            code: "INVALID_REQUEST",
            message: "required tool argument is missing: " + f.name,
            parameter: f.name,
            expected: f.kind,
          };
        }
        continue;
      }
      if (!validFieldValue(f, args[f.name])) {
        return {
          ok: false,
          code: "INVALID_REQUEST",
          message: "tool argument has the wrong type or value: " + f.name,
          parameter: f.name,
          expected: f.kind,
          receivedType: receivedType(args[f.name]),
        };
      }
    }

    if (contract.tool === "spec_patch" && discVal === "migrateSpec" && args.dryRun === false && args.expectedProposalHash === undefined) {
      return { ok: false, code: "INVALID_REQUEST", message: "expectedProposalHash is required to apply a migration preview", parameter: "expectedProposalHash", expected: "sha256" };
    }
    return { ok: true };
  }

  const fields = new Map(contract.fields.map((entry) => [entry.name, entry]));
  const unknown = Object.keys(args)
    .filter((key) => !fields.has(key) && !COMMON_METADATA_KEYS.has(key))
    .sort();

  if (unknown.length > 0) {
    return {
      ok: false,
      code: "UNKNOWN_FIELD",
      message: "unknown tool argument field: " + unknown[0],
      parameter: unknown[0],
      expected: "declared contract field",
    };
  }

  for (const entry of contract.fields) {
    if (args[entry.name] === undefined) {
      if (!entry.optional) {
        return {
          ok: false,
          code: "INVALID_REQUEST",
          message: "required tool argument is missing: " + entry.name,
          parameter: entry.name,
          expected: entry.kind,
        };
      }
      continue;
    }
    if (!validFieldValue(entry, args[entry.name])) {
      return {
        ok: false,
        code: "INVALID_REQUEST",
        message: "tool argument has the wrong type or value: " + entry.name,
        parameter: entry.name,
        expected: entry.kind,
        receivedType: receivedType(args[entry.name]),
      };
    }
  }

  return { ok: true };
}

export const READ_TOOL_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

export const MUTATING_TOOL_ANNOTATIONS = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
});

/** A read that never leaves this service (local listings, identity). */
export const LOCAL_READ_TOOL_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

/**
 * The one statement about whether a contract can change anything: a contract
 * that declares `mutating`, or whose variants carry a non-read-only
 * annotation. Tool visibility, role gating and the advertised annotations all
 * read this function; no second list of "write tools" exists.
 */
export function contractIsMutating(contract) {
  if (contract?.mutating === true) return true;
  const variants = contract?.variants ?? null;
  if (!variants || typeof variants !== "object") return false;
  return Object.values(variants).some((variant) => variant?.annotations?.readOnlyHint === false);
}

/**
 * A discriminated tool with at least one explicitly read-only action stays
 * available to readers. A mutating tool whose variants declare no annotations
 * (every action writes) does not become reader-visible by omission.
 */
export function contractExposesReadAction(contract) {
  const variants = contract?.variants ?? null;
  if (!variants || typeof variants !== "object") return contract?.mutating !== true;
  const declared = Object.values(variants).filter((variant) => typeof variant?.annotations?.readOnlyHint === "boolean");
  if (declared.length === 0) return contract?.mutating !== true;
  return declared.some((variant) => variant.annotations.readOnlyHint === true);
}

/**
 * Annotations for the call being made: a discriminated tool answers per action
 * (its variant owns the truth), everything else answers for the contract.
 */
export function annotationsFor(contract, action = null) {
  const variant = contract?.discriminator && action !== null ? contract.variants?.[action] : null;
  if (variant?.annotations) return variant.annotations;
  return contractIsMutating(contract) ? MUTATING_TOOL_ANNOTATIONS : READ_TOOL_ANNOTATIONS;
}

export const MCP_SERVER_INSTRUCTIONS = `Start with spec_catalog, then read the affected documents. Use spec_patch to preview or apply changes: omit dryRun or pass dryRun: true to review diffs and hashes in memory without writing, or pass dryRun: false to commit changes atomically under exclusive lock. Before composing a proposal, list guide selectors with spec_catalog view: "instructions" and read the applicable full guides using view: "instruction", spec, topic if applicable, and a clientContext; no snapshot is needed for this first read. Then preview the proposal to discover every requiredSelector and instructionSnapshot. Read all required full guides again using that snapshot and the same scope and clientContext, then retry preview with their instructionReceipts. Apply the same proposal with instructionPreview from that preview; repeat guide retrieval and preview after a change. If spec_catalog view: "instructions" answers "unknown view variant", the serving deployment predates instruction guides (contract skew): do not stop work — preview without instructionReceipts, report the skew, and confirm the serving build with the contract block in mcp_preflight (fingerprint, catalogVariants, instructionGuides); local stdio also requires this after a process restart, and hosted servers after key rotation. A receipt confirms delivery to the supplied client context, not comprehension or separate identity under shared credentials. Create new user stories and use cases using typed create_user_story and create_use_case operations; ordinary text editing may update existing ones. Legacy documents remain readable. Before changing one legacy specification, list it with spec_documents includeSnapshot: true, read its source documents, and prepare spec_patch intent: "migrateSpec" with both canonical feature files and source-to-target mapping. Preserve source content; ask the owner to resolve ambiguous UC-to-US links and include their decisions with reasons. Preview, apply the same proposal with expectedProposalHash, then retry the requested change. Hosted migrations containing decisions require an owner to apply them. For a migration requiring review of targets that do not exist yet, hosted owners use reviewSemantic with proposedMigration, inspect its paginated target documents and explicitly decide each required target; apply the same migration with the returned semanticReviewReceipt and exact semanticDecisions. On local stdio the owner instead runs node <installed-plugin>/dist/mcp/review-migration-owner.js --spec <slug> --proposal <migration.json> in an interactive terminal from the project root, inspects the isolated target, explicitly decides, configures the resulting immutable Git SHA in OMP_SPEC_KIT_APPROVED_COVERAGE_REFS and restarts MCP. The local trust boundary cannot distinguish agents sharing the owner's OS account and configured ref. Every tool accepts an optional project (owner/project) that selects the project serving that call only; when it is omitted the host's session project or your default scope applies Hosted calls may also supply gitRepository (the credential-free host/path of the workspace Git origin); it selects a matching authorized project and must agree with project when both are supplied. An unresolved, ambiguous selection is refused instead of falling back., and an unresolved or unauthorized project is refused instead of falling back. Hosted specs live in each project's own repository on orphan spec-<slug> branches; the selected project is a request scope, not a central storage location. Local stdio reads the .specs directory of its selected project, including a non-Git directory; declaredWorktree (absolute path) selects that local corpus. Hosted HTTP refuses declaredWorktree, so select a project there instead. declaredWorktree (absolute path) selects a corpus only on the local stdio/test transport; the hosted HTTP transport refuses it, so select a project there instead. Archived specifications are read-only and hidden from normal lists; request them explicitly with spec_catalog view: "branches" with includeArchived: true and spec_documents action: "read", both with includeArchived: true. ${READINESS_RULE_TEXT} ${ELICITATION_HINT}`;

export const KERNEL_ENVELOPE_OUTPUT_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: [
    "schemaVersion",
    "requestId",
    "operation",
    "ok",
    "graph",
    "page",
    "data",
    "error",
    "diagnostics",
    "provenance",
  ],
  properties: {
    schemaVersion: { type: "string" },
    requestId: {},
    operation: { type: "string" },
    ok: { type: "boolean" },
    graph: {},
    page: {},
    data: {},
    error: {},
    diagnostics: { type: "array" },
    provenance: {},
  },
});

// SCHEMA-11 common transport fields and snake_case aliases, shared by every
// transport (the stdio server keeps its local copy; the HTTP service imports
// this one so both normalize tool arguments identically).
export const TOOL_ARGUMENT_ALIASES = Object.freeze({
  spec_slugs: "specSlugs",
  include_documents: "includeDocuments",
  canonical_id: "canonicalId",
  include_incident_counts: "includeIncidentCounts",
  max_depth: "maxDepth",
  max_visited: "maxVisited",
  focus_path: "focusPath",
  focus_anchor: "focusAnchor",
  include_headings: "includeHeadings",
  include_links: "includeLinks",
  read_for_edit: "readForEdit",
  declared_worktree: "declaredWorktree",
  verification_method: "verificationMethod",
  safety_class: "safetyClass",
  status_view: "statusView",
  verification_method_missing: "verificationMethodMissing",
  scenario_id: "scenarioId",
  actor_ref: "actorRef",
  repository_root_fingerprint: "repositoryRootFingerprint",
  expected_sha: "expectedSha",
  old_string: "oldText",
  new_string: "newText",
  replace_all: "replaceAll",
  new_doc: "newDoc",
  node_id: "canonicalId",
});

export function normalizeToolArguments(rawArguments) {
  const normalized = {};
  for (const [name, value] of Object.entries(rawArguments)) {
    const canonical = TOOL_ARGUMENT_ALIASES[name] ?? name;
    if (Object.hasOwn(normalized, canonical)) {
      return { ok: false, error: { code: "DUPLICATE_FIELD", message: `tool argument has duplicate aliases: ${canonical}`, parameter: canonical } };
    }
    normalized[canonical] = value;
  }
  return { ok: true, args: normalized };
}

export function assertContractInvariants(contracts = TOOL_CONTRACTS) {
  if (!Array.isArray(contracts) || contracts.length !== 9) {
    throw new Error("Invariants failed: expected exactly 9 contracts, got " + contracts?.length);
  }
  const toolNames = contracts.map((c) => c.tool);
  if (new Set(toolNames).size !== contracts.length) {
    throw new Error("Invariants failed: duplicate tool names in contracts");
  }
  const operations = contracts.map((c) => c.operation);
  if (new Set(operations).size !== contracts.length) {
    throw new Error("Invariants failed: duplicate operation names in contracts");
  }
  const mutatingTools = contracts.filter(contractIsMutating);
  if (mutatingTools.length !== 1 || mutatingTools[0].tool !== "spec_patch") {
    throw new Error("Invariants failed: expected exactly one mutating tool 'spec_patch', got " + mutatingTools.map((c) => c.tool).join(","));
  }
  const readOnlyTools = contracts.filter((c) => !contractIsMutating(c));
  if (readOnlyTools.length !== 8) {
    throw new Error("Invariants failed: expected exactly 8 read-only tools");
  }
  for (const c of contracts) {
    if (typeof c.description !== "string" || c.description.trim().length === 0) {
      throw new Error("Invariants failed: empty description for tool " + c.tool);
    }
    const firstLine = c.description.split(/\r?\n/u)[0].trim();
    if (firstLine.length > 200) {
      throw new Error("Invariants failed: first description line exceeds 200 chars for " + c.tool);
    }
    if (c.discriminator) {
      if (!c.variants || typeof c.variants !== "object") {
        throw new Error("Invariants failed: discriminated tool " + c.tool + " missing variants");
      }
      const variantKeys = Object.keys(c.variants);
      if (new Set(variantKeys).size !== variantKeys.length) {
        throw new Error("Invariants failed: duplicate variants in tool " + c.tool);
      }
    }
  }
  return true;
}

assertContractInvariants(TOOL_CONTRACTS);
