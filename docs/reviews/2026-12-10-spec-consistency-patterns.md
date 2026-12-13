# Spec consistency analysis: prior art and transferable patterns

Date: 2026-12-10. Research note, not a requirement. Every claim is tied to a source I fetched; pinned revisions are listed at the end.

## Problem shape

The kernel validates the *shape* of the graph, not its content: identifiers parse, references resolve, an acceptance criterion's parent exists (`src/kernel/graph/build.js:603-620`) — and `FR-1` can say "30 s" while `AC-1.1` says "60 s" with `valid: true`.

The review record does not close that gap either, because it is scoped per node. A target digest covers the node's own material plus its outgoing reference strings (`src/authoring/semantic-review.js:201-212`, `:267-269`), and `stale` means only "this node's own digest moved" (`:330-334`). Editing `FR-1` leaves `AC-1.1`'s approval intact, and the parent relation that would have caught it is validated and then discarded — no edge is created (`build.js:603-620`).

The missing capability is therefore not more validation but a bounded write-time question: *which nodes does this edit reach, and does any of them still assert what the edited node no longer says?* Prior art splits into finding the impacted set (cheap, deterministic, half-built here) and deciding contradiction (expensive, reliable only when the claim is structured).

## Pattern catalogue

### Impact closure / content-addressed change detection

**Mechanism.** Store a fingerprint of each target as it looked when the dependency was authored; recompute and compare. `drift` binds a doc to a path or AST symbol and stamps a `sig` — "an XxHash3 hash of the file or symbol's normalized AST, so staleness detection doesn't depend on VCS history" ([drift README:95](https://github.com/fiberplane/drift/blob/fc90540acb1a3f15ab3c90b4c8c9bac16c7a6522/README.md#L95)) — with `drift refs` for the reverse lookup ([README:120](https://github.com/fiberplane/drift/blob/fc90540acb1a3f15ab3c90b4c8c9bac16c7a6522/README.md#L120)).

**Cost / false positives.** O(anchors) hashing, no model. Noise comes only from an unstable fingerprint; normalizing the AST and narrowing to a symbol's subtree suppresses it ([README:94-95](https://github.com/fiberplane/drift/blob/fc90540acb1a3f15ab3c90b4c8c9bac16c7a6522/README.md#L94-L95)).

**Transfers.** The ingredients exist — `contentHash` per node (`build.js:835-858`), a corpus fingerprint (`:657-663`) — but nothing records what a *target* looked like when a dependent was written, so closure can name the impacted set and not whether agreement was ever checked.

### Dependency version pins (lockfile)

**Mechanism.** A root file pins the exact revision each dependent was validated against, so the result is reproducible and diffable: `version = 1` plus `[[bindings]]` of `doc`, `target`, `sig` ([drift README:68-81](https://github.com/fiberplane/drift/blob/fc90540acb1a3f15ab3c90b4c8c9bac16c7a6522/README.md#L68-L81)), with `origin` for foreign anchors so they are skipped "instead of reporting false 'file not found' errors" ([README:97-111](https://github.com/fiberplane/drift/blob/fc90540acb1a3f15ab3c90b4c8c9bac16c7a6522/README.md#L97-L111)). In CI the check becomes a merge gate ([README:41](https://github.com/fiberplane/drift/blob/fc90540acb1a3f15ab3c90b4c8c9bac16c7a6522/README.md#L41)).

**Cost / false positives.** Near zero per check; the real cost is maintenance — a refreshed pin can launder a regression.

**Transfers.** `missingSemanticReviews` is already a lockfile (`semantic-review.js:329-334`), and its scope-keyed record (`:68-97`) can hold a *basis list* — target ids and digests at approval time — without a new file.

### Declared value ledger + guards

**Mechanism.** State the value once, declare the pattern that finds other mentions, compare captured text for equality. This corpus already specifies it: `Key`, `Value`, optional `Guard`, `Supersedes` (`.specs/spec-decision-drift/FR.md` § FR-2), with "every captured value ... equal the decision's `Value`", `DECISION_DRIFT` naming decision, value and disagreeing mention, and `no-guard` reported "rather than passing silently" (§ FR-3). The rationale is recorded: comparison of captured text, "not a semantic reading of prose. Rejected alternatives: natural-language inference, which cannot fail deterministically" (`DESIGN.md` § DEC-1). `spec-kit` runs a weaker LLM version, reporting "Task-stated field constraints that contradict data-model.md, even when a valid citation is present" ([analyze.md:163](https://github.com/github/spec-kit/blob/27e16416ee39fe55ab38310044b47a137490c47b/templates/commands/analyze.md#L163)).

**Cost / false positives.** One regex pass per guarded value, no model. Error comes from the guard, not the ledger — and both are author-visible, which is why this is the highest-precision option available.

**Transfers.** `DECISION` is already a kind (`src/kernel/types.js:248`) authored in `DESIGN.md` (`:271`), but the mechanism is *unimplemented*: `DECISION_DRIFT`, `SUPERSEDES`, `STALE_DECISION_REFERENCE` appear nowhere in `src/`.

### Typed claims (EARS / structured acceptance criteria)

**Mechanism.** Fix clause order and vocabulary: five patterns — ubiquitous `SHALL`, `WHEN`, `WHILE`, `WHERE`, `IF ... THEN` — with zero-or-many preconditions, zero-or-one trigger, exactly one system name, one-or-many responses ([EARS § Syntax](https://en.wikipedia.org/w/index.php?title=Easy_Approach_to_Requirements_Syntax&oldid=1342972975)). The claimed gain is that fixed order and vocabulary "force authors to make triggering conditions, preconditions and expected responses explicit" (§ Benefits).

**Cost / false positives.** A grammar check: free and exact. Coverage is the limit — more than three preconditions gets unwieldy, and the notation is "less appropriate for non-functional requirements that cannot be captured as conditional behaviour" (§ Limitations).

**Transfers.** EARS is why the ledger is feasible at all: a `SHALL` response is an addressable span, so "the value in this AC" can be a field rather than a paragraph. It is not itself a consistency check, and this repository does not enforce it.

### Graph contracts per edge type

**Mechanism.** Declare which kinds may sit at each end of each type, so an edge means something. The kernel has a closed matrix over `REFS`, `COVERS`, `TESTED_BY`, `IMPLEMENTS`, `DEPENDS_ON`, `DOCUMENTS`, `DECLARES`, `CONTAINS` (`src/kernel/types.js:213-234`), admitting `COVERS` only from AC/UC/US to FR/NFR (`:215-218`). Traceability tools stop here: Doorstop validates "item traceability" over a document tree through an explicit `link` command ([README:19](https://github.com/doorstop-dev/doorstop/blob/4d435cb1e4521b1e533bb71c8fb241c3cef05575/README.md#L19), [README:101](https://github.com/doorstop-dev/doorstop/blob/4d435cb1e4521b1e533bb71c8fb241c3cef05575/README.md#L101)); Duvet links implementation to spec by source annotation and queries whether requirements are annotated and tested ([README:3](https://github.com/awslabs/duvet/blob/2206d0c4d66bd9989318d176f26b19e6c5fd4bd9/README.md#L3), [README:43-54](https://github.com/awslabs/duvet/blob/2206d0c4d66bd9989318d176f26b19e6c5fd4bd9/README.md#L43-L54)).

**Cost / false positives.** Constant per edge, exact — and it catches *missing or mis-typed* links only. Both tools call `FR-1`→`AC-1.1` healthy while the two disagree.

**Transfers.** Two lessons. Phase 7 validates the AC parent and creates no edge (`build.js:603-620`), so an AC reaches its parent only through an authored `COVERS`. And do not add an edge type for it: the matrix is closed, while `attributes.parentLocalId` can be inverted into an index at zero schema cost.

### Incremental memoized checks

**Mechanism.** Queries `K -> V`, split into inputs and pure functions, memoized; on input change "we'll figure out (fairly intelligently) when we can re-use these memoized values and when we have to recompute them" ([salsa README](https://github.com/salsa-rs/salsa/blob/d0648b40a4d9572b59cabfb823d7e57ba2c3041f/README.md)).

**Cost / false positives.** Changes the bill, not the detection. The risk is under-invalidation: a key that omits a real input keeps a stale verdict.

**Transfers.** Local invalidation is maximally coarse: one fingerprint over schema, limits and every document's `path:sha256` (`build.js:657-663`), with each proposal rebuilding baseline and resulting graphs (`src/authoring/proposals.js:1755-1756`, `:1992`). A consistency pass must therefore be O(nodes + edges) on a graph that already exists, not a second analysis with its own invalidation story.

### Bounded NLI / LLM judge

**Mechanism.** Shortlist deterministically, then ask a classifier or model per pair. Pituitary is the careful form: a deterministic core with provider runtimes as "optional wrappers around that same deterministic core" ([README:33](https://github.com/nantobv/pituitary/blob/18616de051ad8c25968cb0fe6f840deee265f487/README.md#L33)), where "Retrieval remains deterministic. The analysis model only sees narrowly shortlisted context" ([README:261](https://github.com/nantobv/pituitary/blob/18616de051ad8c25968cb0fe6f840deee265f487/README.md#L261)). `spec-kit` uses a model for the whole analysis, running lettered passes from duplication through inconsistency ([analyze.md:127](https://github.com/github/spec-kit/blob/27e16416ee39fe55ab38310044b47a137490c47b/templates/commands/analyze.md#L127), [:157](https://github.com/github/spec-kit/blob/27e16416ee39fe55ab38310044b47a137490c47b/templates/commands/analyze.md#L157)), and buys safety by being read-only ([analyze.md:58](https://github.com/github/spec-kit/blob/27e16416ee39fe55ab38310044b47a137490c47b/templates/commands/analyze.md#L58)).

**Cost / false positives.** Cost is per shortlisted pair, so the shortlist is the design. Precision is the problem: a strong NLI cross-encoder reports `mnli-mm 0.903` but `anli-all 0.579` and `anli-r3 0.495` ([model card](https://huggingface.co/MoritzLaurer/DeBERTa-v3-base-mnli-fever-anli)) — the adversarial split is where contradiction detection lives.

**Transfers.** As a ranker over a set a deterministic check already narrowed. Never as the gate.

### Truth maintenance / topics / supersession

**Mechanism.** Separate base facts from derived ones, record each justification, retract dependents when a justification dies. Reason maintenance "distinguishes between base facts, which can later be rejected, and derived facts", keeps a "dependency network" whose arcs are inference steps, and restores consistency by dependency-directed backtracking ([§ Truth maintenance system, § Algorithm](https://en.wikipedia.org/w/index.php?title=Reason_maintenance&oldid=1370316083)). Multi-context systems keep consistency relevant to a subset "by tagging each fact or deduction with its logical history" (§ Examples); de Kleer's ATMS is the instance.

**Cost / false positives.** Bookkeeping and record migration, not statistics. The risk is over-retraction of still-valid dependents.

**Transfers.** Half-built. A review decision is a derived fact justified by (digest, reviewer, scope), and `transferSemanticReviews` already refuses to carry a topic's reviews into canonical when one "does not match the merged snapshot" (`semantic-review.js:341-389`, especially `:370-372`) — a multi-context store with explicit supersession. Pituitary applies the same idea temporally: superseded governance links are "preserved but excluded from current queries" via `--at DATE` ([README:57](https://github.com/nantobv/pituitary/blob/18616de051ad8c25968cb0fe6f840deee265f487/README.md#L57)).

### Triage taxonomy + only-introduced findings

**Mechanism.** Classify each finding and report only what the change introduced. `converge` uses `missing`, `partial`, `contradicts`, `unrequested` ([converge.md:156-161](https://github.com/github/spec-kit/blob/27e16416ee39fe55ab38310044b47a137490c47b/templates/commands/converge.md#L156-L161)) and writes only by appending ([converge.md:73](https://github.com/github/spec-kit/blob/27e16416ee39fe55ab38310044b47a137490c47b/templates/commands/converge.md#L73)), leaving the file untouched when nothing remains ([converge.md:172](https://github.com/github/spec-kit/blob/27e16416ee39fe55ab38310044b47a137490c47b/templates/commands/converge.md#L172)); `analyze` grades CRITICAL/HIGH/MEDIUM/LOW ([analyze.md:166-170](https://github.com/github/spec-kit/blob/27e16416ee39fe55ab38310044b47a137490c47b/templates/commands/analyze.md#L166-L170)).

**Cost / false positives.** Free, and it is what makes a noisy detector usable.

**Transfers.** Already the local doctrine: `introducedDefinitionFindings` counts `(code, path, content)` before and after and keeps only increased counts (`src/authoring/definition-integrity.js:123-145`), and `blockingGraphErrors` scopes errors to the edited spec plus reachable dependencies (`:36-73`). A consistency pass inherits both.

## Comparison table

| Pattern | Catches | Cost | False positives | Primary source |
|---|---|---|---|---|
| Impact closure / content-addressed change detection | Which nodes a change reaches; that a pinned target moved | O(edges) hash compare | Low with normalized digests; raw fallback noisy | [drift README:95](https://github.com/fiberplane/drift/blob/fc90540acb1a3f15ab3c90b4c8c9bac16c7a6522/README.md#L95) |
| Dependency version pins (lockfile) | Drift since the last deliberate re-pin | Near zero per check; maintenance | Re-pin can launder a regression | [drift README:68-81](https://github.com/fiberplane/drift/blob/fc90540acb1a3f15ab3c90b4c8c9bac16c7a6522/README.md#L68-L81) |
| Declared value ledger + guards | Two nodes disagreeing about one declared value | One regex pass per value | Guard matches unrelated prose; unguarded values silent | [FR.md § FR-3](../../.specs/spec-decision-drift/FR.md) |
| Typed claims (EARS / structured AC) | Ambiguity, missing trigger or response | Grammar check, free | Low; poor coverage for NFRs | [EARS § Syntax](https://en.wikipedia.org/w/index.php?title=Easy_Approach_to_Requirements_Syntax&oldid=1342972975) |
| Graph contracts per edge type | Missing, mis-typed, dangling links | Constant per edge | Exact; no content disagreement caught | [types.js:213-234](../../src/kernel/types.js#L213-L234) |
| Incremental memoized checks | Nothing new — makes the others affordable | Memoization plus bookkeeping | Under-invalidation hides stale verdicts | [salsa README](https://github.com/salsa-rs/salsa/blob/d0648b40a4d9572b59cabfb823d7e57ba2c3041f/README.md) |
| Bounded NLI / LLM judge | Paraphrased contradiction a regex misses | Per pair; tokens, latency | High — ANLI-R3 0.495; non-reproducible | [model card](https://huggingface.co/MoritzLaurer/DeBERTa-v3-base-mnli-fever-anli) |
| Truth maintenance / topics / supersession | Dependents of a retracted premise | Bookkeeping plus migration | Over-retraction | [Reason maintenance](https://en.wikipedia.org/w/index.php?title=Reason_maintenance&oldid=1370316083) |
| Triage taxonomy + only-introduced findings | Which findings may block this change | Free once findings exist | None; it only filters | [converge.md:156-161](https://github.com/github/spec-kit/blob/27e16416ee39fe55ab38310044b47a137490c47b/templates/commands/converge.md#L156-L161) |

## What omp-spec-kit already has

The half-built parts are node digests and impact traversal; the missing parts are the edge-side basis and any content comparison.

- **Stable node digests.** `makeNode` hashes the node without its hash field (`src/kernel/graph/build.js:835-858`); generated `DOCUMENT`/`FILE`/`ROADMAP` nodes do the same (`:378-394`, `:423`, `:458`).
- **A validated but unmodelled parent relation.** Phase 7 checks the AC parent exists and emits `INVALID_AC_PARENT` otherwise, creating no edge (`build.js:603-620`); `COVERS` is the only authored route (`src/kernel/types.js:215-218`).
- **Coverage as incoming edges only.** `findOrphans` asks whether an FR has an incoming `COVERS`, a task an `IMPLEMENTS`/`REFS`, a scenario a `TESTED_BY` (`src/kernel/query/extended.js:326-344`). Nothing asks whether the covering node still agrees.
- **A per-node review digest.** `nodeMaterial` covers title, body, attributes and the node's own outgoing reference strings (`semantic-review.js:201-212`, `:267-269`); `stale` means "this node's own digest moved" (`:330-334`).
- **A hard-coded dependent heuristic.** `changedTargets` diffs targets by digest (`src/authoring/proposals.js:1822`); `dependentChanges` keeps requirements, ACs, stories, use cases and scenarios named in `@featureN` tags, outgoing references, `storyId`/`caseId` or use-case refs — plus every `DESIGN` change (`:1894-1922`).
- **An impact field empty where it matters.** Patches return `affectedNodeIds: []` (`proposals.js:2038`); only archival fills it, with every node of the spec (`:1168-1171`).
- **A real transitive closure used for another question.** `blockingGraphErrors` BFSes reference occurrences and Markdown links into a reachable-spec set (`definition-integrity.js:36-56`), then filters errors to that scope or to newly introduced ones (`:65-73`).
- **A closed inspection contract.** `spec_inspect` has exactly eight variants — `readiness`, `scenariosByTags`, `orphans`, `anchor`, `requirementMetadata`, `requirementsPolicy`, `archivalProof`, `validation` (`src/adapters/tool-contracts.js:289-338`). No consistency check; adding one is a contract change.
- **A corpus that specifies the right mechanism, unimplemented.** `DECISION` with `Key`/`Value`/`Guard`, `DECISION_DRIFT`, `SUPERSEDES`, `STALE_DECISION_REFERENCE` (`.specs/spec-decision-drift/FR.md` § FR-2, FR-3, FR-5) and the deterministic-vs-inference rationale (`DESIGN.md` § DEC-1). None of those codes or edge types occurs in `src/`.

## Recommended three-step adoption

**Step 1 — make the impact response real (≈2 engineer-days).** Replace `affectedNodeIds: []` with a bounded closure on the resulting graph: `graph.edges` both ways, the inverted `attributes.parentLocalId` index, `DECLARES` from the owning document; depth 2, capped the way diagnostics already are (`build.js:673-682`). Return each id with the edge type or attribute that reached it. No new verdict, no schema change, no blocking — and the `dependentChanges` heuristic becomes measurable.

**Step 2 — pin the basis of a review, not just the node (≈3-4 engineer-days).** Extend the review target material with `basis: [{ id, contentHash }]` for the references that constitute the claim (parent, cited decisions, `DESIGN` section), stored beside the per-node `sha256`; `missingSemanticReviews` then gains a `basis-drift` reason naming the changed dependency (`semantic-review.js:329-334`). Two guard rails: pin a *claim* digest, following the precedent for excluding volatile fields (`TASK.status`, `lastResult`, `@spec-ready` at `:204-208`), or every status flip invalidates reviews; and carry `basis` through `transferSemanticReviews` and the withdraw path (`:341-389`), or a topic merge drops it.

**Step 3 — implement the declared ledger and one consistency check (≈5-8 engineer-days).** Build `Key`/`Value`/`Guard` parsing and the `DECISION_DRIFT` comparison as `FR-3` describes. Prefer a new code inside the existing `validation` variant's `codes` filter over a ninth `spec_inspect` variant (`tool-contracts.js:289-338`): a code is additive, a variant is a contract negotiation. Report `WARNING` first, route through `introducedDefinitionFindings` so pre-existing disagreements cannot block, and promote to `ERROR` only after measuring the guard corpus on this repository's own specs.

## Open questions / what not to do

- **No embeddings for verdicts.** Cosine similarity measures topical overlap; two contradictory statements are maximally similar. Pituitary keeps retrieval deterministic and confines the model to shortlisted adjudication ([README:261](https://github.com/nantobv/pituitary/blob/18616de051ad8c25968cb0fe6f840deee265f487/README.md#L261)).
- **No global LLM reread as a gate.** `analyze` is read-only and still caps output at 50 findings ([analyze.md:58](https://github.com/github/spec-kit/blob/27e16416ee39fe55ab38310044b47a137490c47b/templates/commands/analyze.md#L58), [:125](https://github.com/github/spec-kit/blob/27e16416ee39fe55ab38310044b47a137490c47b/templates/commands/analyze.md#L125)); `spec-kit-sync` reports `Aligned / Drifted / Unverifiable` percentages from a model run ([README:42](https://github.com/bgervin/spec-kit-sync/blob/f8c4f72e5542fe44373ca1c4510d1c67f57c00b8/README.md#L42)) — a workflow, not a reproducible gate.
- **No NLI verdicts.** ANLI-R3 0.495 and anli-all 0.579 ([model card](https://huggingface.co/MoritzLaurer/DeBERTa-v3-base-mnli-fever-anli)) means a cross-encoder can rank a shortlist, not decide one.
- **Do not block on unmeasured findings.** `converge` treats "nothing remains" as converged and writes nothing ([converge.md:172](https://github.com/github/spec-kit/blob/27e16416ee39fe55ab38310044b47a137490c47b/templates/commands/converge.md#L172)); the local equivalent is the only-introduced filter. A blocking class whose false-positive rate is unknown gets switched off.
- **Do not reuse whole-node `contentHash` as an approval pin.** It covers span and body, so a reflow invalidates a review; `semantic-review.js:204-208` is the precedent for something narrower.
- **Open:** what is the claim unit for an `FR` — one scalar with a unit, a threshold, an enum, or several? `FR-3`'s single `Value` plus one capture group may be too narrow for an FR that states three numbers.
- **Open:** does the ledger live in `DECISION` nodes (specified, unimplemented) or as an attribute on the requirement that owns the value, avoiding a decision edit per requirement change?

## Sources

1. `github/spec-kit` — `templates/commands/analyze.md` @ `27e1641`: https://github.com/github/spec-kit/blob/27e16416ee39fe55ab38310044b47a137490c47b/templates/commands/analyze.md
2. `github/spec-kit` — `templates/commands/converge.md` @ `27e1641`: https://github.com/github/spec-kit/blob/27e16416ee39fe55ab38310044b47a137490c47b/templates/commands/converge.md
3. `fiberplane/drift` — `README.md` @ `fc90540`: https://github.com/fiberplane/drift/blob/fc90540acb1a3f15ab3c90b4c8c9bac16c7a6522/README.md
4. `nantobv/pituitary` — `README.md` @ `18616de`: https://github.com/nantobv/pituitary/blob/18616de051ad8c25968cb0fe6f840deee265f487/README.md (its own badges point at `dusk-network/pituitary`; the text cited here is what that URL served)
5. `salsa-rs/salsa` — `README.md` @ `d0648b4`: https://github.com/salsa-rs/salsa/blob/d0648b40a4d9572b59cabfb823d7e57ba2c3041f/README.md (the `main` raw URL returns 404; the README lives on `master`)
6. Wikipedia — *Reason maintenance*, revision `1370316083`: https://en.wikipedia.org/w/index.php?title=Reason_maintenance&oldid=1370316083
7. Wikipedia — *Easy Approach to Requirements Syntax*, revision `1342972975`: https://en.wikipedia.org/w/index.php?title=Easy_Approach_to_Requirements_Syntax&oldid=1342972975
8. `doorstop-dev/doorstop` — `README.md` @ `4d435cb`: https://github.com/doorstop-dev/doorstop/blob/4d435cb1e4521b1e533bb71c8fb241c3cef05575/README.md
9. `awslabs/duvet` — `README.md` @ `2206d0c`: https://github.com/awslabs/duvet/blob/2206d0c4d66bd9989318d176f26b19e6c5fd4bd9/README.md
10. `bgervin/spec-kit-sync` — `README.md` @ `f8c4f72`: https://github.com/bgervin/spec-kit-sync/blob/f8c4f72e5542fe44373ca1c4510d1c67f57c00b8/README.md
11. `MoritzLaurer/DeBERTa-v3-base-mnli-fever-anli` — model card: https://huggingface.co/MoritzLaurer/DeBERTa-v3-base-mnli-fever-anli
12. Local corpus, read through the spec MCP: `.specs/spec-decision-drift/FR.md` (§ FR-2, FR-3, FR-5) and `.specs/spec-decision-drift/DESIGN.md` (§ DEC-1)
