# Design

## Context and boundary

The interview is the only stage that produces language and decisions before any model exists. Today it is isolated: it writes Markdown into a repository root that the corpus never reads, so the pipeline cannot tell a finished interview from an absent one. The fix is not a better prompt but a contract: the skill writes the two canonical artifacts through the specification tools, and the gate refuses work until the receipt proves it.

## Composition

1. `skills/grill-with-docs/`, `skills/grilling/`, `skills/domain-modeling/` and the two format notes are vendored from the upstream family with a header naming the source and copy date.
2. The vendored copy is patched: the file-structure section is replaced by the specification targets, the "update GLOSSARY.md inline" step becomes `recordGrillArtifact`, and the ADR offer becomes a `DEC-<n>` decision.
3. `recordGrillArtifact` accepts four operations — upsert term, record decision, set brief field, write receipt — and refuses the receipt without `humanConfirmation`.
4. `pipeline-gate.js` classifies the stage from the receipt and the artifacts, and is called once in the write dispatch, before any proposal is built.
5. The refusal is a first-class payload: state, have, missing, human question, next call. The calling agent needs no inference.

## Rejected alternatives

- Keeping the upstream file targets and syncing them later: two sources of truth and a second writer.
- A prompt that asks the agent to be disciplined: the previous attempt already proved that nothing survives an unrecorded interview.
- Treating legacy `GLOSSARY.md` as evidence: it predates the rule and describes another repository.

## Failure semantics

- Tools unavailable: the skill stops; no file is written; the state stays `not_started`.
- Artifacts edited after the receipt: `stale`, writes blocked until the receipt is rewritten.
- Receipt from another specification: ignored, never merged.
- Human confirmation missing: the receipt is refused, the stage stays `in_progress`.

## Verification

- A unit test for each state transition, including the stale transition.
- A test that a receipt from specification A does not open specification B.
- A test that the vendored files contain no file-writing instruction.
- A run over the real corpus: a specification without a receipt is refused, then accepted after the interview records term, decision and confirmation.
