# Acceptance Criteria

## AC-1.1: Vendored skill

**Given** the package and the upstream skill files
**When** the vendored copy is installed
**Then** it contains no instruction to create `GLOSSARY.md` or `docs/adr`, it names the current specification as its write target, and every persistence step is a specification tool call.

## AC-2.1: Receipt binding

**Given** two specifications, one with a receipt and one without
**When** a write is attempted on each
**Then** the specification without a receipt is refused with `GRILL_REQUIRED`, a receipt naming another slug opens nothing, and a receipt whose artifact hash differs is reported as stale.

## AC-3.1: Gate states

**Given** the same specification in four situations
**When** the gate classifies the stage
**Then** no receipt is `not_started`, a receipt without artifacts is `in_progress`, a receipt with at least one term and one decision is `complete`, and changed artifacts after the receipt are `stale`; only `complete` admits a write.

## AC-4.1: Refusal package

**Given** a specification at `not_started`
**When** any write is attempted
**Then** the refusal names the state, the existing artifacts, the missing ones, the human question and the exact next call, and a receipt without `humanConfirmation` is not written.

## AC-NFR-COMPATIBILITY-1.1: No fallback

**Given** the specification tools are unavailable
**When** the interview reaches a term or a decision
**Then** the skill stops and reports the reason, writes no file, and a legacy `GLOSSARY.md` or `docs/adr` never satisfies the gate.
