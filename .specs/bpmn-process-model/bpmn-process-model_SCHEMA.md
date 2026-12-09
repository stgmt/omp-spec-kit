# BPMN process model schema

## SCHEMA-1: Trace extension

The namespace is `https://omp.dev/bpmn` with the prefix `omp`, declared on `bpmn:definitions`. Every trace element is `<omp:trace ref="..." kind="..."/>` inside the `bpmn:extensionElements` of a flow node or a sequence flow. Both attributes are unprefixed: the probe showed that a namespaced attribute such as `omp:ref` is written back as `ref` by `bpmn-moddle` without a warning, while unprefixed attributes round-trip unchanged. `ref` is `<spec-slug>:<LOCAL-ID>` or `#<bpmn-element-id>`; `kind` is `REFS` or `COVERS`. An element may carry several links; the same `ref` and `kind` pair twice on one element is `BPMN_TRACE_DUPLICATE`. No other attribute is defined in this release, and an unknown attribute is preserved and ignored.

## SCHEMA-2: Process document and the Process-Model line

The document is `.specs/<slug>/<slug>-process.bpmn`, one per specification, plain UTF-8 XML, at most 2 MiB and 5000 model elements. A specification README carries at most one line matching `Process-Model: required` or `Process-Model: exempt — <reason>`, where the reason is nonempty and the separator is an em dash. An absent line is equivalent to no declaration: the check reports `BPMN_FLAG_MISSING` as a warning and evaluates nothing else. A second `Process-Model:` line, an unknown value, or a required line with an empty reason is malformed.

## SCHEMA-3: Corpus nodes and edges

- Document kind `BPMN_PROCESS` with the fixed name `<slug>-process.bpmn`, parsed by the BPMN parser, served as text.
- Node kind `BPMN_ELEMENT` with the local id equal to the BPMN `id` and attributes `elementType`, `name`, `flowSource`, `flowTarget`, and `traceCount`. Flows carry both endpoints; flow nodes carry an empty pair.
- Node kind `BRANCH` with the canonical id `<slug>:UC-<n>#<branch-id>`, taken from the `Branch: <id> | ...` declaration of the use case. Step declarations stay inline in this release.
- Edge type `BPMN_TRACE` from `BPMN_ELEMENT` to `FUNCTIONAL_REQUIREMENT`, `NON_FUNCTIONAL_REQUIREMENT`, `ACCEPTANCE_CRITERION`, `USER_STORY`, `USE_CASE`, `BRANCH`, or `SCENARIO`. A BPMN edge never produces `TESTED_BY`.

## SCHEMA-4: Diagnostics

Error: `BPMN_MALFORMED`, `BPMN_UNSAFE_XML`, `BPMN_FLAG_INVALID`, `BPMN_DOCUMENT_MISSING`, `BPMN_EXEMPTION_UNJUSTIFIED`, `BPMN_TRACE_DUPLICATE`, `BPMN_LAYOUT_FAILED`. Warning: `BPMN_DI_INCOMPLETE`, `BPMN_FLAG_MISSING`, `BPMN_ENGINE_EXTENSION`. Existing codes are reused for reference failures: `MALFORMED_REFERENCE`, `UNQUALIFIED_CROSS_SPEC_REFERENCE`, `BROKEN_REFERENCE`, `DUPLICATE_DEFINITION`, `FILE_TOO_LARGE`, `CORPUS_LIMIT_EXCEEDED`.

## SCHEMA-5: Glossary document

`GLOSSARY.yaml`, `schema: omp-spec-kit/glossary@1`. Top level: `schema` and `terms`. `terms` is a mapping whose key is the canonical term and whose value carries `definition` (required, nonempty), `synonyms` (list), `forbidden` (list), and the optional relations `broader`, `narrower`, `related` (lists). Every relation target SHALL be a key of `terms`. A term used in a BPMN label or a scenario step and absent from this mapping is `GLOSSARY_TERM_MISSING`; a forbidden form inside a scenario step is `GLOSSARY_FORBIDDEN_TERM` at error severity. The graph semantics are SKOS-like but the serialisation is YAML: no RDF dependency, and the file diffs cleanly in review.

## SCHEMA-6: Process brief document

`PROCESS_BRIEF.yaml`, `schema: omp-spec-kit/process-brief@1`. Sections: `actors`, `triggers`, `outcomes`, `decisions`, `entities`, `exceptions`, `thresholdOwners`. Each entry carries `id` (kebab), `answer` (nonempty), and `source` naming the interview record that produced it. A `decisions` entry also names its table as `decision: DMN-<n>`, and a `thresholdOwners` entry names the decision and the owning role. A section that the model needs but the brief lacks is `BRIEF_FIELD_MISSING`.

## SCHEMA-7: Pipeline stages

| Stage | Required artifacts | Rule set handed to the agent |
|---|---|---|
| `brief` | `PROCESS_BRIEF.yaml` with answers and sources | ask one blocking question at a time; record the answer; no defaults |
| `schema` | `<slug>_SCHEMA.md` and the brief `entities` | every entity named in the brief appears in the schema |
| `process` | `<slug>-process.bpmn` with DI and traces | descriptive subset, one start and one end per process, verb-object task names, no crossing edges |
| `decisions` | `<slug>-decisions.dmn` with hit policies | one table per decision point, explicit hit policy, rows ordered by precedence |
| `trace` | `omp:trace` links from elements to FR/AC/US/UC/BRANCH | ids only, no labels; every link resolves in the same specification |
| `compile` | candidates from FR-13 | reuse declared branches, invent no identifier, emit a diff |
| `done` | approved examples and tasks | nothing further to author |

## SCHEMA-8: Where each model input comes from

| Data | Source today | If absent |
|---|---|---|
| Actors | `Actor:` in `USER_STORIES` and `USE_CASES` | ask in the interview and record in `actors` |
| Triggers | `Trigger:` in `USE_CASES` | ask and record in `triggers` |
| Steps | `Step:` in `USE_CASES` | ask and record |
| Branches | `Branch:` in `USE_CASES` | ask and record |
| Conditions and thresholds | `Precondition` plus refusal wording in `FR.md` | a decision row; the owner is named in `thresholdOwners` |
| Outcomes | `Success:` and scenario `Then` | ask and record in `outcomes` |
| Data entities | `<slug>_SCHEMA.md` | ask and record in `entities` |
| Exceptions | refusal codes and `AC` of rejected paths | ask and record in `exceptions` |
| Metrics and as-is baseline | none in the corpus | out of compiler scope; stays a human analysis |
| Terms | `GLOSSARY.yaml` | interview fills it before any label is normalised |

## SCHEMA-9: Stage receipt

`<stage>-receipt.yaml` with `schema: omp-spec-kit/pipeline-receipt@1`, one file per stage, names limited to `grill`, `brief`, `schema`, `process`, `decisions`, `trace`, `compile`. Fields: `stage` (the same name), `at` (ISO-8601), `actor` (agent or user identifier), `artifacts` (list of `{path, sha256}`, each path inside the specification directory), `verified` (boolean, false only for a mapping without a `grill` receipt), and optional `notes`. The file is the canonical document kind `PIPELINE_RECEIPT`.

## SCHEMA-10: Stage nodes

Each receipt yields one `STAGE-<NAME>` node: local id uppercase stage name prefixed with `STAGE-`, title equal to the stage name, attributes `stage`, `verified`, `at`, and a `DOCUMENTS` edge to every artifact path it lists. The nodes are derived from receipts on every build and SHALL NOT be authored directly.

## SCHEMA-11: Mapping interview output to canonical artifacts

| Interview output | Canonical target | Rule |
|---|---|---|
| `GLOSSARY.md` term row | `GLOSSARY.yaml` `terms` entry | one row becomes one term; a missing definition is `GLOSSARY_TERM_MISSING` |
| ADR file | `## DEC-<n>` section in `DESIGN.md` | title becomes the heading, context becomes the body, decision and rationale kept in order; one ADR maps to one decision |
| open question from the interview | `PROCESS_BRIEF.yaml` field with `source: grill#<q>` | the field stays unanswered until the owner answers |
| rejected option | the decision's rationale | never a separate document |

A mapper SHALL NOT invent a term, merge two decisions, or split one; any of those is `PIPELINE_STAGE_UNRECORDED` against the `grill` receipt.
