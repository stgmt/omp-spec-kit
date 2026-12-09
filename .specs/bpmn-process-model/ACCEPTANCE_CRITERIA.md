# Acceptance Criteria

## AC-1.1: Canonical process document

**Given** a specification directory and a file named `<slug>-process.bpmn`
**When** the corpus lists and reads the specification documents
**Then** the file appears under documents, `spec_documents(action="read")` returns its XML text, an attachment read is refused, a file with any other name is not a document, and a second process file cannot become canonical.

## AC-2.1: Graph projection and diagram completeness

**Given** a process document with flow nodes, sequence flows, and geometry
**When** the corpus graph is built
**Then** each flow node and each sequence flow is a `BPMN_ELEMENT` node keyed by its BPMN `id` with its type and name, both flow endpoints resolve inside the document, and a missing shape or edge is reported as `BPMN_DI_INCOMPLETE` while a broken XML or a missing id is reported as `BPMN_MALFORMED`.

## AC-3.1: Trace contract and diagnostics

**Given** a process element carrying `<omp:trace ref="..." kind="..."/>` inside `bpmn:extensionElements`
**When** the corpus resolves references
**Then** a qualified target resolves to one entity, a malformed target yields `MALFORMED_REFERENCE`, an unqualified cross-specification target yields `UNQUALIFIED_CROSS_SPEC_REFERENCE`, a missing target yields `BROKEN_REFERENCE`, a repeated link on one element yields `BPMN_TRACE_DUPLICATE`, and no BPMN link produces a `TESTED_BY` edge.

## AC-4.1: Reverse traceability

**Given** a requirement, criterion, story, use case, branch, or scenario referenced from a process element
**When** the reader inspects that target
**Then** each inbound `BPMN_TRACE` edge names the source element id, its type, and the link kind, the edge set is rebuilt from the XML on every build, and a target without links stays valid.

## AC-5.1: Addressable branches

**Given** a use case with `Branch: <id> | ...` declarations
**When** the Gherkin pair is parsed and a link names `<slug>:UC-<n>#<branch-id>`
**Then** each branch is a `BRANCH` node with that canonical id, a link to a declared branch resolves, a link to an undeclared branch yields `BROKEN_REFERENCE`, a duplicate branch id in one use case yields `DUPLICATE_DEFINITION`, and `Step` declarations keep their inline form.

## AC-6.1: Read surface

**Given** a specification owning a process document
**When** an agent reads through the specification tools
**Then** the document text is returned by `spec_documents`, its elements with type, name, endpoints, and trace count are returned by `spec_entities` for `BPMN_ELEMENT`, the `BPMN_TRACE` edges are returned by `spec_graph`, and the tool surface still has exactly nine tools.

## AC-7.1: Opt-in enforcement

**Given** a specification whose README declares, omits, or malforms the `Process-Model:` line
**When** `spec_inspect(check="bpmnCoverage")` runs for that specification
**Then** a missing or duplicated flag is a warning, a malformed flag is an error, `required` without a document is an error, `required` with incomplete geometry is an error, an empty exemption reason is an error, and no flag never changes the readiness level or the validation verdict.

## AC-8.1: Template and generated geometry

**Given** a specification created through `createSpec`
**When** the scaffold is written
**Then** the process document contains one process, a start event, a user task, an exclusive gateway with a default and a conditional flow, two end events, `incoming` and `outgoing` references on every flow node, one shape per flow node, one edge with waypoints per sequence flow, and regenerating geometry for the unchanged model produces byte-identical output.

## AC-9.1: Authoring skill

**Given** the installed package and a host skills catalog
**When** the catalog is built
**Then** `bpmn-process-model` is present, its text names only `mcp__omp-spec-kit__<rawName>` tools, it states the scope, naming, subset, trace, geometry, and exemption rules, and no copy is written into the user tree while an upgraded package replaces the instructions.

## AC-10.1: Viewer and watermark

**Given** a process document opened in the GUI
**When** the viewer renders it
**Then** the diagram is read-only, the bpmn.io watermark stays visible and unobstructed, the document bytes do not change, and a document that fails to parse or declares a doctype shows the diagnostic text instead of an empty canvas.

## AC-NFR-SECURITY-1.1: Hostile XML

**Given** a BPMN or DMN document with a doctype, an external entity, or an external schema, and a document beyond the size or element cap
**When** it is parsed
**Then** parsing stops before any entity resolution with `BPMN_UNSAFE_XML` or `DMN_UNSAFE_XML`, the size and element caps return `FILE_TOO_LARGE` or `CORPUS_LIMIT_EXCEEDED`, and no network access is attempted.

## AC-NFR-COMPATIBILITY-1.1: Supported subset

**Given** a model using an engine namespace or a type outside the descriptive subset
**When** it is parsed and written back
**Then** the engine namespace is reported as `BPMN_ENGINE_EXTENSION` at warning severity, an unsupported element is preserved as raw XML, and the write does not drop or rewrite it.

## AC-NFR-RELIABILITY-1.1: Deterministic round trip

**Given** the same process document parsed twice and a parse-write-parse cycle
**When** both outputs are compared in canonical form
**Then** the bytes are identical, every `omp:trace` element keeps its `ref` and `kind`, every BPMN `id` survives, the diagram interchange block is unchanged, and the generated ids are stable across runs.

## AC-NFR-LICENSE-1.1: Licences and watermark
**Given** the dependency set and a packaged build
**When** the licence report and the viewer are produced
**Then** every runtime dependency reports MIT, ISC, or Apache-2.0 with its resolved version, `bpmn-js` is pinned to a verified major, and the watermark is neither removed nor overlapped by the build or the viewer.

## AC-11.1: Decision document
**Given** a specification with `<slug>-decisions.dmn` and a gateway naming `DMN-1`
**When** the corpus is built and the decision document is read
**Then** the decision appears as a `DECISION_TABLE` node with its name, hit policy, and rule rows, the gateway link resolves to it, a missing decision yields `BROKEN_REFERENCE`, a table without a hit policy yields `DMN_HIT_POLICY_MISSING`, a duplicated `DMN-<n>` yields `DUPLICATE_DEFINITION`, and a condition repeated verbatim in a flow and in the table is reported as `DMN_CONDITION_DUPLICATED` at warning severity.

## AC-12.1: Pattern catalogue and glossary
**Given** the package-owned skill and a project glossary
**When** an author prepares a candidate story or scenario from a process element
**Then** the skill lists each pattern with its source construct, preconditions, and target template, it states that the catalogue is non-exhaustive and the result is a candidate, label normalisation reads the project glossary through the glossary operations, a forbidden term is reported, and an absent term yields `GLOSSARY_TERM_MISSING` as a warning.

## AC-13.1: Compilation
**Given** a process with a decision gateway whose table has three rows, a specification that already declares `UC-1` with two branches and `FR-2`, and a glossary
**When** the compiler runs over that model
**Then** each enumerated path yields at most one candidate with explicit `Given`, `When`, `Then`, the branch declarations are reused by their existing ids rather than re-declared, an uncovered row yields `COMPILE_UNCOVERED_DECISION`, a path without a branch yields `COMPILE_UNMAPPED_BRANCH`, no new requirement or criterion definition is written, and a second run over unchanged inputs produces an empty diff.

## AC-14.1: Pipeline stages

**Given** a specification at the `process` stage and a write that belongs to `decisions`
**When** `spec_inspect(check="pipeline")` runs and the write is attempted
**Then** the check names the current stage, its required artifacts, and its rule set; the write is refused with `PIPELINE_OUT_OF_ORDER` naming the missing prerequisite; and neither readiness nor the validation verdict changes.

## AC-15.1: Interview authoring

**Given** an empty brief and a user session
**When** the agent collects the brief
**Then** it asks one blocking question at a time, records each answer as evidence with its source, writes only through `spec_patch`, reports `BRIEF_UNANSWERED` for a value without an answer, substitutes no default, and never asks the user to edit a specification file directly.

## AC-16.1: YAML glossary

**Given** a glossary with two terms that relate through `broader` and `narrower`
**When** a model label or a scenario step uses a term outside the file, a forbidden form, or a broken relation
**Then** the missing term yields a warning, the forbidden form in a step yields an error, the broken relation is rejected, and no Markdown glossary is introduced.

## AC-17.1: Process brief
**Given** a specification that declares the model required and has no brief
**When** the model is drafted
**Then** the draft is refused with `BRIEF_FIELD_MISSING` for an unnamed actor, decision, or data object, and a brief field without an interview source is reported as `BRIEF_UNANSWERED`.

## AC-18.1: Shipped interview skills

**Given** the installed package and a specification at the `grill` stage
**When** the interview runs and the mapping step writes the artifacts
**Then** `bpmn-grill` and `bpmn-map` exist at user scope for every supported harness, the vendored interview names its source and copy date, every brief field cites an interview artifact, a mapping without a `grill` receipt is recorded as `unverified`, and the graph sees the produced artifacts.

## AC-19.1: Stage receipts

**Given** a stage that has completed its artifacts
**When** its receipt is written and the corpus is rebuilt
**Then** `<stage>-receipt.yaml` is a `PIPELINE_RECEIPT`, a `STAGE-<NAME>` node documents each artifact, a hash mismatch or a missing receipt yields `PIPELINE_STAGE_UNRECORDED`, and an `unverified` stage blocks `compile` and `done`.

## AC-20.1: Single rule source

**Given** the stage table in the schema document and the shipped skills
**When** the skill text is compared with the table
**Then** each skill references the table by anchor and carries no copy, and the drift test fails as soon as a differing copy is introduced into a skill, a tool description, or a refusal message.

## AC-21.1: Project glossary

**Given** a project glossary on the glossary branch and a specification overlay
**When** a term is overridden or a forbidden form is used in a step
**Then** the project term applies by default, an override that contradicts it without a stated reason yields `GLOSSARY_CONFLICT`, and a forbidden form from either layer is reported in scenario steps.

## AC-NFR-COMPATIBILITY-2.1: DMN subset

**Given** a decision document using an engine namespace or an element outside the descriptive subset
**When** it is parsed and written back
**Then** the namespace is reported as `DMN_ENGINE_EXTENSION` at warning severity, the element is preserved as raw XML, and no decision is executed.

## BDD coverage

```json
{
  "schema": "omp-spec-kit/bdd-coverage@1",
  "outcomes": {
    "branch": {
      "criteria": [
        "AC-5.1"
      ],
      "outcome": "branch",
      "requirements": [
        "FR-5"
      ],
      "rule": "US-2",
      "approvedSourceSha256": "6efa6d3ccd2e0711ef64b34ad837d969a8e4adf164908ac9fd8429a59eacf870",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-branch-anchor",
          "sha256": "2626e2db396cffda986e6f382864f9689a3a96148720c85e5980a8e12f6fff78"
        }
      ]
    },
    "brief": {
      "criteria": [
        "AC-17.1"
      ],
      "outcome": "brief",
      "requirements": [
        "FR-17"
      ],
      "rule": "US-7",
      "approvedSourceSha256": "5dfe4df402dbecf376f1391f3a7429504e17382390472707e9611d12cff2d718",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-process-brief",
          "sha256": "0ce943147390fea6eb9f4e08ecae603129ce2008c8230a62e693de5d0f3fe50a"
        }
      ]
    },
    "canonical": {
      "criteria": [
        "AC-1.1"
      ],
      "outcome": "canonical",
      "requirements": [
        "FR-1"
      ],
      "rule": "US-1",
      "approvedSourceSha256": "48d3bcf854d0a1cb425dc1654fce7cc4fdc9c3d713b204028e28de48421c4832",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-canonical-document",
          "sha256": "2e45c88bc95830566b110e5b8ca2e078ff46b0b5e714b44d589f83e2ba0d8675"
        }
      ]
    },
    "compilation": {
      "criteria": [
        "AC-13.1"
      ],
      "outcome": "compile",
      "requirements": [
        "FR-13"
      ],
      "rule": "US-5",
      "approvedSourceSha256": "5b8d01455bf109c92c9530caea497bcb0226ebfaef2b10cc0119e2cb2f0c64f3",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-compile-candidates",
          "sha256": "2529a3a10d3b9a80f129932728cbc6ed1fb5d505ebbba16837fb7703377ef060"
        }
      ]
    },
    "contract": {
      "criteria": [
        "AC-3.1"
      ],
      "outcome": "contract",
      "requirements": [
        "FR-3"
      ],
      "rule": "US-2",
      "approvedSourceSha256": "6767bccfe7aa2b5df1d9cc958e4fd5f920a0f5fa558ee150d86d917e4208fb8d",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-trace-contract",
          "sha256": "ef1e72bbb210ebd37af70ece119813b3297b40538341a1fd2f57d651fdce97df"
        }
      ]
    },
    "decisions": {
      "criteria": [
        "AC-11.1"
      ],
      "outcome": "decisions",
      "requirements": [
        "FR-11"
      ],
      "rule": "US-4",
      "approvedSourceSha256": "5ff97e0d7f6acab7f7590b00b9ea1ebec870572f37dd688a3f5e109aea3a0bbd",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-dmn-decisions",
          "sha256": "6f383481d4cd0ed32a6b8eb347fee86c342b1de6455e191aa42a5e33cf635adc"
        }
      ]
    },
    "enforcement": {
      "criteria": [
        "AC-7.1"
      ],
      "outcome": "enforcement",
      "requirements": [
        "FR-7"
      ],
      "rule": "US-3",
      "approvedSourceSha256": "c37b7c5730f05708a6cfca9daf08fd0cfa3d9dae4c16d6d07aadbdffbc22c892",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-opt-in-enforcement",
          "sha256": "2b6839047316cd95068d6b11aba01ca4cc6e342574000ba73c52449aaa898828"
        }
      ]
    },
    "glossary": {
      "criteria": [
        "AC-16.1"
      ],
      "outcome": "glossary",
      "requirements": [
        "FR-16"
      ],
      "rule": "US-7",
      "approvedSourceSha256": "3329d472b182142ded347c7951b4b0ebd76e3e803ba44ca27c48cc2fc501b82d",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-yaml-glossary",
          "sha256": "0ab2a1af89a5ee024ecff7df9625e297a19b67192461c4315f9fd64a20848a6e"
        }
      ]
    },
    "grill": {
      "criteria": [
        "AC-18.1"
      ],
      "outcome": "grill",
      "requirements": [
        "FR-18"
      ],
      "rule": "US-8",
      "approvedSourceSha256": "f952f8d6a5a46584fc30c2b9565f08e898e7d0c47e85e675ecc6e12e87148a36",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-grill-skills",
          "sha256": "38e1d9a2b748712859a2937423f2b7b8e4674630dcccd9ce1c4d00fa065d444a"
        }
      ]
    },
    "interview": {
      "criteria": [
        "AC-15.1"
      ],
      "outcome": "interview",
      "requirements": [
        "FR-15"
      ],
      "rule": "US-6",
      "approvedSourceSha256": "8a308859cd4619627346427131ceff3e010211407b487601e1533c698371815a",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-interview-authoring",
          "sha256": "7787c9e12ec3d23e0d577cc871d158bbcf96073b6e58e8d424e32a3b6ccebd76"
        }
      ]
    },
    "phrasing": {
      "criteria": [
        "AC-12.1"
      ],
      "outcome": "phrasing",
      "requirements": [
        "FR-12"
      ],
      "rule": "US-4",
      "approvedSourceSha256": "691435d16f340a421e550e48679e04a0a4d04e33114a2dcf4856e65725f8f8fc",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-pattern-catalogue",
          "sha256": "fc8fbdb7c42d46c851bb839cfdd2cce99267d2417c618ae6541d4135ec7e9ea1"
        }
      ]
    },
    "project-glossary": {
      "criteria": [
        "AC-21.1"
      ],
      "outcome": "project-glossary",
      "requirements": [
        "FR-21"
      ],
      "rule": "US-8",
      "approvedSourceSha256": "940e430c6ab5aa401f8ff710ac228311db0eef9ca6e6a4fe4571ed18510e24ba",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-project-glossary",
          "sha256": "dd07bc7b4ca05a9dfee696712e470694f8d92c6b7f615f805bc1d48c001b3f0c"
        }
      ]
    },
    "projection": {
      "criteria": [
        "AC-2.1"
      ],
      "outcome": "projection",
      "requirements": [
        "FR-2"
      ],
      "rule": "US-1",
      "approvedSourceSha256": "e4c988fcd95d07214d5acbe168b5682cafeb7e59902299009e254c85716a0a78",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-graph-projection",
          "sha256": "af875593b3235ca779a73b16790d11fb0db0633abb0892b52e87e9b02a7b95cf"
        }
      ]
    },
    "read": {
      "criteria": [
        "AC-6.1"
      ],
      "outcome": "read",
      "requirements": [
        "FR-6"
      ],
      "rule": "US-3",
      "approvedSourceSha256": "bc6578a747ad86e2bb2f8182ae58fbc8f52a12b7661775958bd0d365aa335cbc",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-read-surface",
          "sha256": "6a3bdbcb26757827afe5e7a0b5308b54b4b8131eb8615883cccb11d664845a9a"
        }
      ]
    },
    "receipts": {
      "criteria": [
        "AC-19.1"
      ],
      "outcome": "receipts",
      "requirements": [
        "FR-19"
      ],
      "rule": "US-8",
      "approvedSourceSha256": "eacc7528cbd190b7e2a072ae918e6a7f324d921fbdec6f4d0dc45b7bfe723f03",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-stage-receipt",
          "sha256": "6fac8fe582cd07ef276451c7158c316b42d2b7df68e12202f838a811b6b22899"
        }
      ]
    },
    "reverse": {
      "criteria": [
        "AC-4.1"
      ],
      "outcome": "reverse",
      "requirements": [
        "FR-4"
      ],
      "rule": "US-2",
      "approvedSourceSha256": "886858f80f2defdce5f6a3d816fb6a82900e2663154c8c233a2815ff0e64f1fd",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-reverse-traceability",
          "sha256": "3a9d8c1b9015b6407edeae4b1825ffb068578e8daa5e75f7a8f00f02bd39bf04"
        }
      ]
    },
    "rules": {
      "criteria": [
        "AC-20.1"
      ],
      "outcome": "rules",
      "requirements": [
        "FR-20"
      ],
      "rule": "US-8",
      "approvedSourceSha256": "e456b6f767215d5ec86f3a5fc27b3f5bc89e02cf9d7164976900959974f576b8",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-single-rule-source",
          "sha256": "8de776b71f2c245d5e8bd70546a78aec9190adcaae5afe79b7e32165f516be8a"
        }
      ]
    },
    "skill": {
      "criteria": [
        "AC-9.1"
      ],
      "outcome": "skill",
      "requirements": [
        "FR-9"
      ],
      "rule": "US-3",
      "approvedSourceSha256": "1e080f8da4e70cbb5362183c24e3404a2e185f64efa4f6d21041beb76d10e407",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-authoring-skill",
          "sha256": "8c4e7f4a40dc132d176cd8d53b96093c494eaaa7c794ddff8ee9ce46eb5b8a55"
        }
      ]
    },
    "staged": {
      "criteria": [
        "AC-14.1"
      ],
      "outcome": "staged",
      "requirements": [
        "FR-14"
      ],
      "rule": "US-6",
      "approvedSourceSha256": "f11ba90b34768d6fb2bf6a661c552d404320dd9ce64e18640ddf9e47df6b1d0c",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-pipeline-stage",
          "sha256": "d2f94d1717d33ea41cfa6b2dfdfcd59e5381e2dcd553275de352898a05308d17"
        }
      ]
    },
    "template": {
      "criteria": [
        "AC-8.1"
      ],
      "outcome": "template",
      "requirements": [
        "FR-8"
      ],
      "rule": "US-1",
      "approvedSourceSha256": "c960fbb96eb3658fc090b18822091f9d525a78b1d5968cf68e5c8655d777a7bc",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-template-geometry",
          "sha256": "db7a033a8fd8818e0105e9c61462428e6912694859f1012cfabd218a51dd98e9"
        }
      ]
    },
    "viewer": {
      "criteria": [
        "AC-10.1"
      ],
      "outcome": "viewer",
      "requirements": [
        "FR-10"
      ],
      "rule": "US-3",
      "approvedSourceSha256": "f7e1e435424dae924f4263e9b9af0a9b3fc1f090f613675f0d396338d0fb2590",
      "approvedExamples": [
        {
          "ref": "SCEN-bpmn-viewer-watermark",
          "sha256": "b80a88565553e33afa5f38db6e50ef583b070f9f5f8a93c8257def6c095e5511"
        }
      ]
    }
  },
  "scopes": {
    "fr-1": {
      "outcomes": [
        "canonical"
      ],
      "requirements": [
        "FR-1"
      ]
    },
    "fr-10": {
      "outcomes": [
        "viewer"
      ],
      "requirements": [
        "FR-10"
      ]
    },
    "fr-11": {
      "outcomes": [
        "decisions"
      ],
      "requirements": [
        "FR-11"
      ]
    },
    "fr-12": {
      "outcomes": [
        "phrasing"
      ],
      "requirements": [
        "FR-12"
      ]
    },
    "fr-13": {
      "outcomes": [
        "compilation"
      ],
      "requirements": [
        "FR-13"
      ]
    },
    "fr-14": {
      "outcomes": [
        "staged"
      ],
      "requirements": [
        "FR-14"
      ]
    },
    "fr-15": {
      "outcomes": [
        "interview"
      ],
      "requirements": [
        "FR-15"
      ]
    },
    "fr-16": {
      "outcomes": [
        "glossary"
      ],
      "requirements": [
        "FR-16"
      ]
    },
    "fr-17": {
      "outcomes": [
        "brief"
      ],
      "requirements": [
        "FR-17"
      ]
    },
    "fr-18": {
      "outcomes": [
        "grill"
      ],
      "requirements": [
        "FR-18"
      ]
    },
    "fr-19": {
      "outcomes": [
        "receipts"
      ],
      "requirements": [
        "FR-19"
      ]
    },
    "fr-2": {
      "outcomes": [
        "projection"
      ],
      "requirements": [
        "FR-2"
      ]
    },
    "fr-20": {
      "outcomes": [
        "rules"
      ],
      "requirements": [
        "FR-20"
      ]
    },
    "fr-21": {
      "outcomes": [
        "project-glossary"
      ],
      "requirements": [
        "FR-21"
      ]
    },
    "fr-3": {
      "outcomes": [
        "contract"
      ],
      "requirements": [
        "FR-3"
      ]
    },
    "fr-4": {
      "outcomes": [
        "reverse"
      ],
      "requirements": [
        "FR-4"
      ]
    },
    "fr-5": {
      "outcomes": [
        "branch"
      ],
      "requirements": [
        "FR-5"
      ]
    },
    "fr-6": {
      "outcomes": [
        "read"
      ],
      "requirements": [
        "FR-6"
      ]
    },
    "fr-7": {
      "outcomes": [
        "enforcement"
      ],
      "requirements": [
        "FR-7"
      ]
    },
    "fr-8": {
      "outcomes": [
        "template"
      ],
      "requirements": [
        "FR-8"
      ]
    },
    "fr-9": {
      "outcomes": [
        "skill"
      ],
      "requirements": [
        "FR-9"
      ]
    }
  }
}
```
