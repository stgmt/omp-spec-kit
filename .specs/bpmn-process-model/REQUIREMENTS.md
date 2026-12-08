# Requirements

Status: DRAFT

This specification turns the BPMN traceability research into a checkable contract. The requirement index below is the single place that lists what the feature owes; each requirement has its own acceptance criterion in ACCEPTANCE_CRITERIA.md.

## Functional requirements

| ID | Requirement | Acceptance |
|---|---|---|
| FR-1 | A specification owns one canonical BPMN process document, served as a text document and writable through MCP | AC-1.1 |
| FR-2 | BPMN XML is parsed into the corpus graph: elements, sequence flows, and diagram interchange completeness | AC-2.1 |
| FR-3 | Trace links are stored inside the BPMN XML and validated against the corpus | AC-3.1 |
| FR-4 | Requirements, stories, use cases and scenarios show their inbound BPMN references | AC-4.1 |
| FR-5 | Gherkin branches become addressable so a sequence flow can name one | AC-5.1 |
| FR-6 | The model and its links are readable through the specification tools | AC-6.1 |
| FR-7 | Enforcing a process model per specification is opt-in and checked | AC-7.1 |
| FR-8 | New specifications receive a valid template and missing geometry is generated | AC-8.1 |
| FR-9 | A package-owned skill teaches the authoring rules and is registered at load time | AC-9.1 |
| FR-10 | A read-only viewer renders the model without breaking the project watermark | AC-10.1 |

## Non-functional requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR-SECURITY-1 | Parsing untrusted BPMN XML never expands external entities or fetches external resources | AC-NFR-SECURITY-1.1 |
| NFR-COMPATIBILITY-1 | The supported model subset is descriptive BPMN 2.0.2; engine-specific extensions are reported, not silently accepted | AC-NFR-COMPATIBILITY-1.1 |
| NFR-RELIABILITY-1 | Parse and write are deterministic, and a round trip preserves trace elements and geometry | AC-NFR-RELIABILITY-1.1 |
| NFR-LICENSE-1 | Every runtime dependency is permissively licensed and the viewer keeps the bpmn.io watermark | AC-NFR-LICENSE-1.1 |

## Out of scope

- Executable models, engine deployment, and engine-specific extensions.
- Generating Gherkin from BPMN paths.
- Rewriting the existing corpus.
- Process diagrams in Mermaid.

## Open questions

None. The four owner decisions are recorded in RESEARCH.md, and every requirement below traces to one of them.
