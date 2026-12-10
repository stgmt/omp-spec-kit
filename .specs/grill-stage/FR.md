# Functional Requirements

## FR-1: Vendor the interview skill and patch it to write through MCP

The package SHALL vendor three skill files from the upstream grilling family — the interview, the domain modeling discipline, and the two format notes — and SHALL patch them before installation: every instruction to create `GLOSSARY.md` or `docs/adr` SHALL be replaced by the corresponding specification tool call, the file-structure section SHALL name the current specification instead of a repository root, and the copy SHALL NOT contain a path that writes outside the specification directory.

**Acceptance:** [AC-1.1](ACCEPTANCE_CRITERIA.md#ac-11-vendored-skill)

## FR-2: Require a receipt bound to this specification

A write to a specification SHALL be refused until `grill-receipt.yaml` exists in that specification, names the same slug, lists the artifacts with their hashes, and carries a human confirmation. A receipt from another specification SHALL NOT open the gate, and a receipt whose artifact hash no longer matches SHALL be treated as stale.

**Acceptance:** [AC-2.1](ACCEPTANCE_CRITERIA.md#ac-21-receipt-binding)

## FR-3: Report four states and admit only the complete one

The gate SHALL classify the stage as `not_started`, `in_progress`, `complete` or `stale`, and SHALL admit writes only in `complete`. `in_progress` SHALL mean the receipt is absent, `stale` SHALL mean the artifacts changed after the receipt, and `complete` SHALL require both a receipt and at least one glossary term and one recorded decision.

**Acceptance:** [AC-3.1](ACCEPTANCE_CRITERIA.md#ac-31-gate-states)

## FR-4: Hand the agent a complete refusal and record the human confirmation

A refusal SHALL carry the code `GRILL_REQUIRED`, the current state, what already exists, what is missing, the human question to ask, and the exact next call. Recording the stage SHALL require a `humanConfirmation` object with the question, the answer and the time; a receipt without it SHALL NOT be written.

**Acceptance:** [AC-4.1](ACCEPTANCE_CRITERIA.md#ac-41-refusal-package)

## FR-5: Present every review target in human-readable form

Before asking the owner to confirm a semantic review, the calling agent SHALL present one plain-language line per target: what the target says and what changes if it is accepted. The tools SHALL require that presentation — a review decision SHALL carry `reviewBrief` holding the same target ids with their one-line summaries — and a decision without it SHALL be refused with `REVIEW_BRIEF_REQUIRED`. The brief SHALL use the project glossary, SHALL be written for a reader who does not know the identifiers, and SHALL NOT consist of identifiers alone.

**Acceptance:** [AC-5.1](ACCEPTANCE_CRITERIA.md#ac-51-human-readable-brief)
