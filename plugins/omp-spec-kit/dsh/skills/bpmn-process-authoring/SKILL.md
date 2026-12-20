---
name: bpmn-process-authoring
description: Author and review BPMN process models and DMN decision tables in omp-spec-kit specifications: canonical <slug>-process.bpmn, omp:trace links to requirements and scenarios, and DMN tables attached to the gateway that asks the question, and data objects and stores typed by an imported schema. Use when creating or editing a process model, a gateway condition, a decision table, or trace links between diagram elements and specification entities.
---

# BPMN process and DMN authoring

Operating procedure for the process model of a specification. Read the owning
specification's DESIGN and RESEARCH documents first (via `spec_documents`);
this skill is the canonical pattern, the specification owns the details.

## Documents

1. **One canonical process document per specification:** `<slug>-process.bpmn`,
   descriptive BPMN 2.0.2, served as text. Never a Mermaid lookalike, never an
   engine dialect: the supported subset is descriptive
   (`NFR-COMPATIBILITY-1`); engine namespaces (`camunda`, `zeebe`, `flowable`)
   are diagnostics to report, not silently accepted extensions. The model
   describes order for humans and path enumeration; it does not execute.
   Its sibling `<slug>_SCHEMA.xsd` holds the data types the diagram
   imports and references by name (rule 14).
2. **One canonical decisions document per specification when decisions exist:**
   `<slug>-decisions.dmn` (DMN 1.3). Never write a `.dmn` scaffold stub: an
   XML document with a Markdown body is not a DMN document.

## Canonical skeleton (start from this)

Copy this shape before inventing XML — it parses cleanly, has complete DI, and
its condition language is what `bpmnCoverage` verifies. Replace the placeholder
ids/names/traces with your specification's ones (all `omp:trace` refs must be
qualified `<slug>:<ID>`; add input/task ids as needed).

```xml
<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" xmlns:omp="https://omp.dev/bpmn" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" id="Definitions_<slug>" targetNamespace="https://github.com/stgmt/omp-spec-kit/<slug>">
  <bpmn:process id="Process_1" name="<process name>" isExecutable="false">
    <bpmn:startEvent id="Start_1" name="<start state>"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:exclusiveGateway id="Gateway_1" name="<question?>">
      <bpmn:extensionElements>
        <omp:trace ref="<slug>:FR-1" kind="REFS"/>
        <omp:trace ref="<slug>:DMN-1" kind="REFS"/>
      </bpmn:extensionElements>
      <bpmn:incoming>F1</bpmn:incoming>
      <bpmn:outgoing>F_yes</bpmn:outgoing>
      <bpmn:outgoing>F_no</bpmn:outgoing>
    </bpmn:exclusiveGateway>
    <bpmn:task id="Task_1" name="<verb + object>"><bpmn:incoming>F_yes</bpmn:incoming><bpmn:outgoing>F2</bpmn:outgoing></bpmn:task>
    <bpmn:endEvent id="End_yes" name="<success state>"><bpmn:incoming>F2</bpmn:incoming></bpmn:endEvent>
    <bpmn:endEvent id="End_no" name="<refusal state>"><bpmn:incoming>F_no</bpmn:incoming></bpmn:endEvent>
    <bpmn:sequenceFlow id="F1" sourceRef="Start_1" targetRef="Gateway_1"/>
    <bpmn:sequenceFlow id="F_yes" name="<yes>" sourceRef="Gateway_1" targetRef="Task_1">
      <bpmn:extensionElements><omp:trace ref="<slug>:DMN-1#R1" kind="REFS"/></bpmn:extensionElements>
      <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">input_a = true</bpmn:conditionExpression>
    </bpmn:sequenceFlow>
    <bpmn:sequenceFlow id="F_no" name="<no>" sourceRef="Gateway_1" targetRef="End_no">
      <bpmn:extensionElements><omp:trace ref="<slug>:DMN-1#R2" kind="REFS"/></bpmn:extensionElements>
      <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">input_a = false</bpmn:conditionExpression>
    </bpmn:sequenceFlow>
    <bpmn:sequenceFlow id="F2" sourceRef="Task_1" targetRef="End_yes"/>
  </bpmn:process>
  <bpmndi:BPMNDiagram id="Diagram_1"><bpmndi:BPMNPlane id="Plane_1" bpmnElement="Process_1">
    <bpmndi:BPMNShape id="Start_1_di" bpmnElement="Start_1"><dc:Bounds x="60" y="100" width="36" height="36"/></bpmndi:BPMNShape>
    <bpmndi:BPMNShape id="Gateway_1_di" bpmnElement="Gateway_1"><dc:Bounds x="160" y="95" width="50" height="50"/></bpmndi:BPMNShape>
    <bpmndi:BPMNShape id="Task_1_di" bpmnElement="Task_1"><dc:Bounds x="300" y="100" width="120" height="80"/></bpmndi:BPMNShape>
    <bpmndi:BPMNShape id="End_yes_di" bpmnElement="End_yes"><dc:Bounds x="480" y="120" width="36" height="36"/></bpmndi:BPMNShape>
    <bpmndi:BPMNShape id="End_no_di" bpmnElement="End_no"><dc:Bounds x="320" y="200" width="36" height="36"/></bpmndi:BPMNShape>
    <bpmndi:BPMNEdge id="F1_di" bpmnElement="F1"><di:waypoint x="96" y="118"/><di:waypoint x="160" y="120"/></bpmndi:BPMNEdge>
    <bpmndi:BPMNEdge id="F_yes_di" bpmnElement="F_yes"><di:waypoint x="210" y="130"/><di:waypoint x="300" y="140"/></bpmndi:BPMNEdge>
    <bpmndi:BPMNEdge id="F_no_di" bpmnElement="F_no"><di:waypoint x="185" y="145"/><di:waypoint x="338" y="218"/></bpmndi:BPMNEdge>
    <bpmndi:BPMNEdge id="F2_di" bpmnElement="F2"><di:waypoint x="420" y="140"/><di:waypoint x="480" y="138"/></bpmndi:BPMNEdge>
  </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
</bpmn:definitions>
```

The matching minimal DMN table (one boolean input, FIRST, two rows; the
`<inputExpression><text>` shape and the unprefixed `text` under `<inputEntry>`
/ `<outputEntry>` are required by the parser):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" xmlns:omp="https://omp.dev/bpmn" id="Definitions_<slug>" name="<decisions name>" targetNamespace="https://github.com/stgmt/omp-spec-kit/<slug>">
  <decision id="Decision_1" name="<question?>">
    <extensionElements><omp:trace ref="<slug>:FR-1" kind="COVERS"/></extensionElements>
    <decisionTable id="Table_1" hitPolicy="FIRST">
      <input id="I1" label="input_a"><inputExpression id="IE1" typeRef="boolean"><text>input_a</text></inputExpression></input>
      <output id="O1" name="outcome" typeRef="string"/>
      <rule id="Rule_1"><inputEntry id="R1a"><text>true</text></inputEntry><outputEntry id="R1o"><text>"accepted"</text></outputEntry></rule>
      <rule id="Rule_2"><inputEntry id="R2a"><text>false</text></inputEntry><outputEntry id="R2o"><text>"rejected"</text></outputEntry></rule>
    </decisionTable>
  </decision>
</definitions>
```

For a fragment edit use `spec_patch` operation `{ "kind": "replace_in_document",
"document": "<slug>-process.bpmn", "oldText": "<exact fragment>", "newText":
"<replacement>" }` (optionally `"replaceAll": true`) instead of resending the
whole XML; `oldText` must be unique unless `replaceAll` is set. Preview reports
`bpmnCoverage` findings whenever the specification declares `Process-Model:
required` and the patch touches its BPMN/DMN or README, so fix errors before
applying.

## BPMN authoring rules

3. **Stable IDs, never labels as identity.** Every flow node, sequence flow,
   and gateway ending up in the graph needs a stable BPMN `id`. Link by ID,
   never by matching label text.
4. **Naming:** a task is a verb plus a business object («Проверить заявку»);
   an event is a reached business state; an exclusive gateway is a question,
   and its outgoing flows are the answers with their conditions. Avoid vague
   verbs like «обработать».
5. **Geometry is part of the document.** Fill `incoming`/`outgoing` on every
   flow node; a model without complete diagram interchange is incomplete
   (`BPMN_DI_INCOMPLETE`), and layout generation must be byte-identical on
   regeneration. One start; keep genuinely different outcomes as different
   end events instead of collapsing them.
6. **Lanes carry the actor.** Put responsibility in pools/lanes, not in prose
   inside task names.

## Trace links (`omp:trace`)

7. **Links live only inside the BPMN XML**, in `bpmn:extensionElements` of
   the element they describe, namespace `https://omp.dev/bpmn` declared on
   `bpmn:definitions`: `<omp:trace ref="<slug>:<ID>" kind="REFS"/>`.
   Attributes are unprefixed (`ref`, `kind`) inside the prefixed element —
   namespaced attributes (`omp:ref`) lose their prefix in serializers
   silently. Repeat the element for several targets; never duplicate the
   link as a Gherkin tag (two sources of truth).
8. **Kinds:** `COVERS` (element implements the requirement), `REFS` (element
   references the entity), `TESTED_BY` (only when an owner-approved example
   actually checks the requirement — presence of a link or a node never
   proves tested). The graph derives the reverse direction, so a requirement
   or scenario lists the elements that name it.
9. **Targets are qualified:** `<slug>:<ID>` for FR, NFR, AC, US, UC, SCEN,
   TASK and `SCHEMA-<n>` (legacy Markdown schema entities); a data type
   declared in the sibling XSD as `<slug>:<TypeName>`;
   `<slug>:UC-<n>#<branch-id>` for a Gherkin branch. Malformed,
   unqualified, or dangling targets are diagnostics, not silent drops.
10. **Coverage expectation, not obligation:** every activity and gateway
    should carry at least one link (a missing link is a warning in review,
    not a validity error); start/end events usually carry none. A
    requirement without links stays valid.

## DMN in BPMN: the canonical pattern

11. **The DMN table attaches to the gateway that asks the question.**
    Canonical shape — do not revisit without changing this skill and the
    owning specification together:
    - the exclusive gateway stays the choice point and carries
      `<omp:trace ref="<slug>:DMN-<n>" kind="REFS"/>`;
    - DMN does not replace the gateway: the gateway asks the question, the
      attached table is the complete list of answers with their conditions;
    - each conditional outgoing flow traces to the row(s) that select it
      (`DMN-<n>#R<k>`), and its condition states the row's input facts as
      **boolean assignments over the DMN input names** — `principal_active =
      false`, `principal_active = true and token_valid = false` (conjunction
      with `and`; `true`/`false` literals; use `not input` or `input != true`
      for negation). `bpmnCoverage` derives the selected row from that
      condition (FIRST/UNIQUE) and reports `DMN_FLOW_ROW_MISMATCH` or
      `DMN_FLOW_CONDITION_UNVERIFIABLE` when the condition is prose or picks
      another row, so flow, row and table say the same thing in the same terms;
    - **no `businessRuleTask` in descriptive models.** A preceding
      calculation node blurs the choice point and adds a step nobody
      executes. Use a `businessRuleTask` only when the model becomes
      executable (engine profile, e.g. a called decision) or the calculation
      is a real service step fetching data — then the following gateway
      routes only on the computed outcome variable, and the exception is
      recorded with a trace to the FR or DESIGN section that justifies it;
    - attachment completeness is an error, not a style preference: a
      conditional gateway with a non-trivial condition and no attached
      table, or a conditional flow with no row trace, is a defect,
      partial attachment included.
12. **DMN only where a condition is non-trivial.** One DMN per gateway is wrong.
    Add a table when the condition has several inputs whose combination
    matters, an explicit priority of rows, disputed semantics, or when a
    compiler will enumerate paths through the gateway. A one-fact condition
    («заявка одобрена?») stays a flow label. One table may serve several
    gateways; a decision may exist without any BPMN node.
13. **Decision tables:** local ids `DMN-<n>` in document order (`DEC-<n>` is
    reserved for DESIGN decisions — reusing it makes references ambiguous).
    Every table carries an explicit `hitPolicy`; a missing one is a
    diagnostic (`DMN_HIT_POLICY_MISSING`), never an assumed UNIQUE. Inputs
    are facts produced by preceding tasks; output values must match the
    outgoing flow names (`accepted`/`rejected`). Engine namespaces in DMN
    are reported as warnings and preserved raw, not executed.

## Data in BPMN: the canonical pattern

14. **The schema is a sibling XSD file, imported by the BPMN.** Fields,
    types, and constraints live in `<slug>_SCHEMA.xsd` in the same
    specification directory as `<slug>-process.bpmn` — inside the BPMN
    infrastructure (same directory, same change set, bound by
    `<bpmn:import importType="http://www.w3.org/2001/XMLSchema" location="<slug>_SCHEMA.xsd" namespace="..."/>`),
    never detached in a separate narrative document and never inside
    diagram elements. Every `itemDefinition` names its type there via
    `structureRef`; the kernel projects each named XSD type as a
    `DATA_TYPE` entity addressable as `<slug>:<TypeName>`, and data and
    store references trace to that type (rule 9). Imports resolve only
    to corpus-local files; never fetch network resources while parsing
    (NFR-SECURITY-1).
15. **Data moves on associations, order moves on sequence flows — never mix
    them.** Transient data and node parameters are `dataObjectReference`
    elements (one named reference per datum, reused by every task that
    touches it); persistent external stores are one `dataStoreReference`
    per store. A dashed data association into a task means the task reads;
    out of a task means it writes. Logs are data too: a log-event object
    written to a logs store reference. A task's parameters are its named
    data inputs and outputs (`itemSubjectRef` → the `itemDefinition`
    naming an XSD type); the
    parameter name is the SCHEMA field name — one naming source, no prose
    copies in task names («значения, статус, updated_at» belongs in the
    schema, not in a task label).
16. **Cross-references, not duplication.** The data and store references
    trace to the `DATA_TYPE` they use (the `structureRef` name); DMN input
    names are the same XSD field names. Fields inside BPMN in any form — in
    element names, in invented extension schema languages, or copied from
    the schema — are a defect: the diagram shows where data goes, the
    imported XSD says what it is, and the viewer must resolve
    `structureRef` to the XSD type and show its fields at the node.

## One pipeline, three owners

17. **BPMN owns order, DMN owns decisions, Gherkin owns approved examples.**
    A generated candidate (BPMN path + DMN row → draft scenario) is a
    proposal, never coverage: it becomes an example only through owner
    approval (`spec_patch` intent `approveBddCoverage`). Never invent a
    condition no table row states, never generate the main success path by
    guesswork, and never claim a test ran because a link exists.

## Review checks before calling a model done

18. Parse and round-trip the XML (links and geometry preserved); every
    `omp:trace` resolves; every gateway with a non-trivial conditional
    choice carries its DMN table trace and every conditional flow traces
    its table row; no `businessRuleTask` appears in a descriptive model
    without a recorded exception; every table has an explicit hit policy;
    every persistent read or write step has a store reference association
    in the right direction, every data reference resolves its item type
    through its `structureRef` to a `DATA_TYPE` in the imported sibling
    XSD, and no task name carries
    parameter prose that belongs in the schema;
    the model reads in the viewer with badges on linked elements.
    Use `spec_inspect` checks (`validation`, opt-in `bpmnCoverage` when the
    specification declares the model required; the same coverage findings are
    surfaced by a `spec_patch` preview that touches BPMN/DMN or README) and
    report diagnostics as returned instead of upgrading them into health claims.
