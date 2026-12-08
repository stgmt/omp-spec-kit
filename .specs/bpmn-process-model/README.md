# BPMN process model

Status: DRAFT

Process-Model: exempt — the canonical BPMN document kind this specification introduces does not exist until its first release, so this specification cannot yet own one; the process requirement below is the subject, not a missing artifact.

One specification owns one descriptive BPMN 2.0.2 process document. Trace links live inside the BPMN XML, the corpus graph reads them, and a check refuses dangling or unqualified links instead of trusting them.

## Boundary

In scope: the canonical `.bpmn` document kind, XML parsing into the corpus graph, the `omp:trace` extension contract, reverse traceability from requirements and scenarios, addressable Gherkin branches, the MCP read surface, an opt-in enforcement check, a template with DI generation, a package-owned authoring skill, and a read-only viewer.

Out of scope: executable or engine-specific models, generation of Gherkin from BPMN paths, rewriting the existing corpus, and process diagrams written in Mermaid.

## Decisions

- Stack: `bpmn-moddle` for XML, `bpmn-auto-layout` for missing DI, `bpmnlint` for rules; `bpmn-js` only for the read-only viewer. Evidence is recorded in `docs/reviews/2026-12-08-bpmn-stack-probe.md`.
- Trace source: only inside `bpmn:extensionElements`; the graph derives reverse edges. Gherkin gains addressable branch anchors instead of duplicate trace tags.
- Enforcement: opt-in through the `Process-Model:` line and a dedicated inspect check; the existing corpus is not rewritten.

## Documents

RESEARCH.md records the sources and probe evidence. REQUIREMENTS.md is the index. FR.md, NFR.md and ACCEPTANCE_CRITERIA.md carry the contract, DESIGN.md the implementation shape, FILE_CHANGES.md the touched paths, FIXTURES.md the test material.
