# Grill stage schema

## SCHEMA-1: Receipt

`grill-receipt.yaml` in the specification directory with `schema: omp-spec-kit/grill-receipt@1`. Fields: `spec` (the owning slug), `at`, `artifacts` (list of `{path, sha256}`), and `humanConfirmation` with `question`, `answer` and `at`. A receipt whose `spec` differs from the directory or whose hash no longer matches is not evidence.

## SCHEMA-2: Gate states

| State | Meaning | Writes |
|---|---|---|
| `not_started` | no receipt | refused |
| `in_progress` | receipt without at least one term and one decision | refused |
| `complete` | receipt, one term, one decision, hashes match | allowed |
| `stale` | artifacts changed after the receipt | refused until rewritten |

## SCHEMA-3: Refusal payload

`GRILL_REQUIRED` returns `state`, `have: {terms, decisions}`, `missing: [glossary|decisions|receipt|confirmation]`, `humanQuestion` (the exact sentence to put to the owner), and `next` (the tool call with arguments). The payload is complete: no additional read is required to act.

## SCHEMA-4: What the interview may produce

| Interview output | Canonical target |
|---|---|
| resolved term | `GLOSSARY.yaml` term with definition and forbidden forms |
| decision worth recording | `## DEC-<n>` in `DESIGN.md` |
| unanswered question | `PROCESS_BRIEF.yaml` field without an answer |
| stage completion | `grill-receipt.yaml` with human confirmation |
