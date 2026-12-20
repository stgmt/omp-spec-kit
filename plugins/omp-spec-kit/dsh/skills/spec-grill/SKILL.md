---
name: spec-grill
description: A relentless specification interview adapted from the reference grill-with-docs family (grilling + domain-modeling + glossary/ADR formats). Sharpens a specification through numbered rounds of frontier questions and records confirmed answers through omp-spec-kit MCP tools as YAML glossary, process brief entries and DEC decisions, covering BPMN/DMN, FR/NFR, DESIGN, acceptance criteria/scenarios and tasks.
---

<!-- Adapted copy. Source: reference skills `grill-with-docs`, `grilling`, `domain-modeling`, `GLOSSARY-FORMAT` and `ADR-FORMAT`; copied 2026-12-20. Upstream prose is preserved; adaptations are limited to omp-spec-kit MCP tools, YAML glossary, PROCESS_BRIEF.yaml and DEC-<n> decisions in DESIGN.md. No runtime upstream files are required. -->

# Spec grill

This is the package-owned single-skill adaptation of the reference
`grill-with-docs`: the interview discipline of `grilling` plus the active
domain-modeling discipline and its glossary/decision formats. It works on a
whole specification, not only a process diagram: BPMN/DMN, FR/NFR, DESIGN
decisions, acceptance criteria and Gherkin scenarios, tasks and the domain
language are all subjects of the interview.

## Part 1 — Grilling (relentless interview)

Interview the specification owner relentlessly until you reach a shared
understanding. Map this as a **design tree**: every decision branches into the
decisions that hang off it.

Work the tree in **rounds**. The **frontier** is every decision whose
prerequisites are already settled: the questions you can ask _now_ without
guessing at answers you haven't heard yet. Ask the whole frontier in one round:
number each question and give your recommended answer. Then wait for the
owner's answers before the next round.

Format a round like so:

```
❓ **Q1** - **<question title>**: <question body, might be multiple paragraphs, including multiple choices>

➡️ <your recommended answer>

---

❓ **Q2** - **<question title>**: <question body, might be multiple paragraphs, including multiple choices>

➡️ <your recommended answer>
```

Word each question so "yes" accepts your recommended answer.

Each round the owner's answers reshape the tree: settled decisions push the
frontier outward and unblock questions that depended on them. Recompute the
frontier and ask the next round. A question whose answer depends on another
question still open in this round belongs to a _later_ round, not this one.

Finding _facts_ is your job, never the owner's. When a frontier question needs
a fact from the environment (existing specification documents, entities,
traces, validation results), look it up through `spec_catalog`,
`spec_documents`, `spec_entities`, `spec_graph` and `spec_inspect`; if your
harness offers delegated read-only exploration, use it without asking the owner
for something you could look up yourself. Don't block on it: a running
exploration is an unsettled prerequisite, so only the questions downstream of
it wait for it; ask the rest of the frontier now. The _decisions_ are the
owner's: put each to them and wait.

The interview is done when the frontier is empty: every branch of the design
tree has been visited and nothing is left silently assumed. Do not record or
act on the answers until the owner confirms you have reached a shared
understanding. When you do act, write only through the omp-spec-kit tools:
`spec_patch` proposals after the confirmation; never raw filesystem writes.
If those tools are unavailable, stop and report why instead of creating a
file, a directory or a Markdown fallback.

## Part 2 — Domain Modeling (active discipline)

Actively build and sharpen the specification's domain model as you design. This
is the *active* discipline: challenging terms, inventing edge-case scenarios,
and writing the glossary and decisions down the moment they crystallise.
(Merely reading `GLOSSARY.yaml` for vocabulary is not this skill: that's a
one-line habit any skill can do. This skill is for when you're changing the
model, not just consuming it.)

### Where things live in omp-spec-kit

Most specifications use one project context plus the owning specification:

```
glossary/<owner>/<project>/GLOSSARY.yaml   project domain glossary (branch `glossary`)
.specs/<slug>/
├── GLOSSARY.yaml                          specification-specific terms (optional overlay)
├── PROCESS_BRIEF.yaml                     actors, triggers, outcomes, decisions, entities, exceptions, threshold owners
├── DESIGN.md                              `## DEC-<n>: ...` decisions (replaces upstream docs/adr)
├── FR.md, NFR.md, ACCEPTANCE_CRITERIA.md
├── <slug>-user-stories.feature, <slug>-use-cases.feature
├── <slug>-process.bpmn, <slug>-decisions.dmn (when the specification owns a process model)
└── TASKS.md
```

There is no repository-root `GLOSSARY.md` or `docs/adr/` target in this
adaptation. `GLOSSARY.md` may exist only as a legacy project input converted by
the explicit one-shot migration command; the runtime and this skill read and
write canonical YAML only. The project glossary is read/searched through the
specification document operations (`glossaryStatus`, `glossaryRead`,
`glossarySearch`); a specification may define its own `GLOSSARY.yaml` in the
same YAML schema.

Create specification artefacts lazily as the upstream discipline says: only
when there is something confirmed to write. If no specification glossary exists,
offer the first resolved term through `spec_patch` when the owner confirms it.
If no decision exists yet, offer a decision only when one is needed. Never
invent a file name, an ID or an answer; use the owning specification and its
existing canonical documents.

### During the session

#### Challenge against the glossary

When the owner uses a term that conflicts with the existing language in
`GLOSSARY.yaml` (project or specification), call it out immediately. "Your
glossary defines 'cancellation' as X, but you seem to mean Y. Which is it?"

#### Sharpen fuzzy language

When the owner uses vague or overloaded terms, propose a precise canonical
term. "You're saying 'account': do you mean the Customer or the User? Those
are different things." Ask for its definition, synonyms and words to forbid,
and propose the YAML mapping key.

#### Discuss concrete scenarios

When domain relationships are being discussed, stress-test them with specific
scenarios. Invent scenarios that probe edge cases and force the owner to be
precise about the boundaries between concepts. This is also how acceptance
examples are born.

#### Cross-reference with the code and existing specification

When the owner states how something works, check whether the existing
specification and code agree. If you find a contradiction, surface it: "Your
code cancels entire Orders, but you just said partial cancellation is possible.
Which is right?"

#### Update the YAML glossary inline after confirmation

When a term is resolved and the owner confirms its wording, record it in
`GLOSSARY.yaml` right there through `spec_patch`; don't batch agreed terms up.
Use the adapted format in Part 3.

`GLOSSARY.yaml` (like the upstream glossary) should be totally devoid of
implementation details. Do not treat it as a spec, a scratch pad, or a
repository for implementation decisions. It is a glossary and nothing else.

#### Offer decisions sparingly

Only offer to record a `DEC-<n>` decision in `DESIGN.md` when all three are
true:

1. **Hard to reverse**: the cost of changing your mind later is meaningful
2. **Surprising without context**: a future reader will wonder "why did they do
   it this way?"
3. **The result of a real trade-off**: there were genuine alternatives and you
   picked one for specific reasons

If any of the three is missing, skip the decision record. Use the adapted
format in Part 3. `DEC-<n>` identifiers belong to DESIGN decisions; never reuse
them for DMN tables, which use `DMN-<n>`.

#### Keep BPMN/DMN in the same interview

When a process model or decision table is relevant, ask about the process
brief before drawing anything: actors and responsibility, triggers, outcomes,
decision points and the question each table answers, data entities and
schemas, exceptions, and who owns thresholds. Every process brief answer names
its `source` from the interview record. For BPMN/DMN XML syntax, canonical
patterns and trace rules, use the companion `bpmn-process-authoring` skill;
this skill still owns the questions and the confirmed answers. Do not draft a
process model until the owner confirms those answers.

## Part 3 — Adapted formats (from GLOSSARY-FORMAT.md and ADR-FORMAT.md)

### GLOSSARY.yaml format

```yaml
schema: omp-spec-kit/glossary@1
terms:
  Order:
    definition: A customer's request to buy one or more products.
    synonyms: [Purchase]
    forbidden: [Transaction, sale]
    narrower: [Invoice]
```

Rules preserved from the reference glossary format:

- **Be opinionated.** When multiple words exist for the same concept, pick the
  best one as the canonical `terms` key and list the others under `forbidden`
  (the YAML equivalent of upstream `_Avoid_`). `synonyms` are accepted aliases;
  forbidden forms are the ones the author must not use.
- **Keep definitions tight.** One or two sentences max. Define what it IS, not
  what it does.
- **Reference other terms by their canonical glossary key inside the
  definition.** When a definition mentions another term, name it precisely and
  let the sentence say how they relate; optional `broader`, `narrower` and
  `related` lists capture explicit hierarchy/association.
- **Only include terms specific to this project's context.** General
  programming concepts (timeouts, error types, utility patterns) don't belong
  even if the project uses them extensively. Before adding a term, ask: is this
  a concept unique to this context, or a general programming concept? Only the
  former belongs.
- Every relation target must be another `terms` key in the same file. Do not
  invent a synonym/forbidden/relation just to fill a field; ask the owner.

The schema is owned by the project specification; the example above shows the
canonical shape, not a reason to add implementation prose to the glossary.

### Decision format in DESIGN.md (replaces ADR files)

Decisions live in `DESIGN.md` under sequential headings `## DEC-<n>: <title>`
(`DEC-1`, `DEC-2`, ...), indexed from the existing DESIGN document. Create a
new decision lazily, only when the first confirmed decision needs it.

Template adapted from the reference one-paragraph ADR:

```md
## DEC-1: Short title of the decision

One to three sentences: what was the context, what did we decide, and why.
```

That's it. A decision can be a single paragraph. The value is in recording
*that* a decision was made and *why*, not in filling out sections. Optional
`Considered Options` and `Consequences` belong only when they add genuine
value; a `Status` note is optional.

All three conditions from "Offer decisions sparingly" must hold before you
suggest a `DEC-<n>`. What qualifies is unchanged from the reference: choices
that are hard to reverse, surprising without context and the result of a real
trade-off — for example a process-boundary decision, an integration pattern,
a technology choice with lock-in, a deliberate deviation from the obvious
path, or a constraint not visible in the code. If a decision is easy to
reverse, skip it; you'll just reverse it. If it's not surprising, nobody will
wonder why; if there was no real alternative, there is nothing to record
beyond "we did the obvious thing."

## Part 4 — Mapping the confirmed interview into the specification

Only after the owner confirms the shared understanding, map the settled
frontier into the owning specification using `spec_patch` proposals and exact
read-back. Display one plain-language line per target before confirming a
batch: what the target says and what changes if it is accepted. The summary
must use domain terms, be understandable without identifiers, and never consist
of identifiers alone. The backend `REVIEW_BRIEF_REQUIRED` guard is deferred;
in this release this is the skill's responsibility.

| Confirmed topic | Canonical destination |
|---|---|
| Terms, definitions, aliases, forbidden forms, relations | `GLOSSARY.yaml` (`schema: omp-spec-kit/glossary@1`), as in Part 3. |
| Process brief: actors, triggers, outcomes, decisions, entities, exceptions, threshold owners | `PROCESS_BRIEF.yaml` (`schema: omp-spec-kit/process-brief@1`). Each entry has kebab `id`, nonempty `answer`, and `source` naming the interview record. `decisions` names its table as `decision: DMN-<n>`; `thresholdOwners` names the decision and owning `owner` role. |
| Hard-to-reverse, surprising, real-trade-off decisions | `## DEC-<n>: <title>` in `DESIGN.md` (replaces `docs/adr`). Never reuse `DEC-<n>` for a DMN table. |
| Process order and decisions | Canonical `<slug>-process.bpmn` and `<slug>-decisions.dmn` following `bpmn-process-authoring`; the business question is confirmed before any XML. |
| Functional and non-functional requirements | `FR.md` / `NFR.md` proposals; reuse existing identifiers, never invent `FR-<n>` or `NFR-<n>`. |
| Acceptance criteria and examples | `ACCEPTANCE_CRITERIA.md` and the canonical Gherkin pair through `spec_patch`: user-story Rules with `Actor`, `Goal`, `Benefit`, `Covers`, `Outcome`/`ScenarioRef`; use-case Rules with `Actor`, `Boundary`, `Trigger`, `Precondition`, `Success`, `Step`, `Branch`; scenarios with explicit `Given`/`When`/`Then`. Owner approval remains explicit; a candidate is not approved coverage. |
| Tasks | `TASKS.md` proposals referencing existing requirements; do not mark implementation or review complete before verification. |

After writing, read the documents back and run the relevant read-only checks
(`spec_inspect` validation; `bpmnCoverage` for a process model;
`pipeline` for grill visibility). `pipeline` reports `not_started`,
`in_progress`, `complete` or `stale` and the next human question; it is a
dashboard, never permission or a write block. Report the check results as
returned, including warnings. Never fabricate a receipt or claim a stage was
verified unless a tool actually recorded it. If an answer cannot be represented
in a canonical schema, leave it as an open question instead of inventing an
ad-hoc field or legacy Markdown file.
