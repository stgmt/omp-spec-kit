---
name: spec-grill
description: Interview the specification owner before creating or materially changing a specification, then map confirmed answers into the canonical artifacts through MCP. Covers the whole specification: BPMN/DMN process and decision models, FR/NFR, DESIGN decisions, acceptance criteria and Gherkin scenarios, and tasks. Use when a specification is new, a requirement or decision is vague, a process model or glossary is about to be written, or a review needs the owner to confirm what a change means in plain language.
---

# Spec grill: interview first, map answers into the specification

Use this skill before a specification is created or materially changed. It turns an
unclear request into a shared understanding with the human owner and records the
confirmed result only through `omp-spec-kit` tools.

The skill is deliberately wider than BPMN. A process diagram, a functional
requirement, a design decision, an acceptance example and a task are all answers
that must be asked for and understood before they become specification text.

## Boundaries

- **Read first, write only through tools.** Use `spec_catalog`, `spec_documents`,
  `spec_entities`, `spec_graph` and `spec_inspect` to read the current
  specification. Record answers with `spec_patch` proposals only. Never edit
  `.specs` files, never fall back to raw filesystem access, and stop if the
  tools are unavailable.
- **YAML is the only glossary and brief format.** The project and specification
  glossary are `GLOSSARY.yaml` (`schema: omp-spec-kit/glossary@1`). The brief is
  `PROCESS_BRIEF.yaml` (`schema: omp-spec-kit/process-brief@1`). Never create or
  ask for `GLOSSARY.md`, `docs/adr` files, or another legacy format.
- **One specification at a time.** Name the current specification slug. Do not
  edit another specification or invent references to one.
- **The specification owns its details.** For BPMN/DMN syntax, canonical
  patterns and trace rules, read the companion `bpmn-process-authoring` skill
  and the owning specification's DESIGN and RESEARCH documents. This skill owns
  the interview and the mapping of answers.
- **Never claim a check is stronger than it is.** `spec_inspect(check="pipeline")`
  is read-only visibility: it never grants or refuses a write. BDD coverage,
  semantic review and owner approval remain separate explicit actions.

## 1. Read the current specification before asking

1. Resolve the target specification slug and load its existing documents with
   `spec_documents` (the canonical pair, README, requirements, DESIGN, criteria,
   tasks, and `GLOSSARY.yaml`/`PROCESS_BRIEF.yaml` when present).
2. Summarise for yourself what already exists: terms, decisions, requirements,
   criteria, scenarios, tasks and open contradictions. Do not ask the owner to
   repeat what a document already answers.
3. Inspect available checks with `spec_inspect` where useful (`validation`,
   `bpmnCoverage` for a process model, `pipeline` for grill visibility). Report
   their findings as returned; do not turn warnings into approvals.

## 2. Interview discipline

- **One blocking question at a time.** Ask the single question that unblocks the
  next decision, wait for the answer, then continue. Do not send a wall of
  questions.
- **Give a recommended answer with each question**, plus the tradeoff in one or
  two sentences. The owner makes the choice; your recommendation is not consent.
- **Speak in the owner's language.** Name actors, events, business objects and
  consequences in plain words. Do not ask a non-technical owner to confirm a
  bare identifier such as `FR-12` or `DEC-3`.
- **Use the project glossary for terminology.** Search existing terms first and
  ask which word the domain uses. When you need a new term, propose its
  canonical form, definition, synonyms and forbidden forms and get them
  confirmed. Prefer `GLOSSARY.yaml` vocabulary over guessing synonyms in prose.
- **Do not invent answers.** Missing facts remain questions or explicit open
  items. Never fill a threshold, actor, outcome, exception, requirement or
  decision by default.
- **Expose contradictions.** If an answer conflicts with an existing requirement,
  term or decision, show both sides and ask which one is current.
- **Make confirmation readable.** Before asking the owner to confirm a batch,
  show one plain-language line per target: what it says and what changes if it
  is accepted. Summaries must explain meaning, not restate identifiers.
- **Stop at the boundary of the request.** Ask about what is needed for this
  specification and change; do not turn the interview into a general
  questionnaire unrelated to the work.

## 3. Coverage map: what to ask and where it goes

Ask about each area only when it is relevant or missing, but do not skip a
material gap. The right-hand column is the only destination for a confirmed
answer.

| Area | Questions to resolve | Where the confirmed answer is mapped |
|---|---|---|
| Domain vocabulary | What does this term mean here? Which words are synonyms, forbidden or related? | `GLOSSARY.yaml` — `terms` mapping keyed by the canonical term; `definition`, optional `synonyms`, `forbidden`, and `broader`/`narrower`/`related` targets that exist in the same file. |
| Process brief | Who acts, what starts the process, what outcomes matter, which decisions are taken, what data and exceptions exist, who owns thresholds? | `PROCESS_BRIEF.yaml` — sections `actors`, `triggers`, `outcomes`, `decisions`, `entities`, `exceptions`, `thresholdOwners`. Each entry has kebab `id`, nonempty `answer`, and `source` naming the interview record that produced it. `decisions` names its table as `decision: DMN-<n>`; `thresholdOwners` names the decision and the owning `owner` role. |
| Process and decisions | When a process model is warranted: what order, split, condition or outcome does the owner mean? Which business rule chooses each branch? | The canonical `<slug>-process.bpmn` and `<slug>-decisions.dmn` documents through `spec_patch`, following `bpmn-process-authoring`. Confirm the business question before any XML. |
| Requirements | What outcome must hold, for whom, under which boundary? Is it functional or non-functional, and how would we know it is met? | `FR.md` / `NFR.md` through a `spec_patch` proposal for the owning specification. Never invent `FR-<n>` or `NFR-<n>` identifiers: reuse existing ones or ask the owner how to name a new requirement. |
| Design decisions | Which alternatives were considered, which is chosen, why, and what gets worse? | `## DEC-<n>: <title>` in `DESIGN.md`. Never reuse `DEC-<n>` for a DMN table; decision tables use `DMN-<n>`. |
| Acceptance criteria and examples | What concrete situation proves the outcome? What are the alternate outcomes and edge cases? | `ACCEPTANCE_CRITERIA.md` and the canonical Gherkin pair through `spec_patch` proposals: user-story Rules with `Actor`, `Goal`, `Benefit`, `Covers`, declared `Outcome`/`ScenarioRef`; use-case Rules with `Actor`, `Boundary`, `Trigger`, `Precondition`, `Success`, `Step` and `Branch`; scenarios with explicit `Given`/`When`/`Then`. Approved examples only through the owner's coverage action. |
| Tasks | Which piece of work follows from an agreed requirement? What does it depend on and when is it done? | `TASKS.md` through `spec_patch`, referencing only requirements that already exist. Do not mark implementation or review complete before it is verified. |

`spec_inspect(check="pipeline")` reports grill visibility for the specification:
`not_started`, `in_progress`, `complete` or `stale`, what already exists, what is
missing, and the human question to ask next. A missing grill is a warning for an
ordinary specification and an error finding in the report for a specification
declaring `Process-Model: required`; it never blocks recording an answer. Treat
the state as a dashboard, not as permission or approval. Never fabricate a
receipt or claim that a stage was verified unless a tool actually recorded it.

## 4. Map only after explicit confirmation

When the owner has answered a coherent group:

1. **Play it back in plain language.** For every target show what it currently
   says and what will change. Keep the mapping visible, not hidden in IDs.
2. **Ask for confirmation of that batch.** Record only answers the owner
   confirmed. If an answer changes or is withdrawn, update the affected targets
   rather than leaving contradictions.
3. **Apply canonical mapping in this order where several artifacts are touched:**
   1. terms in `GLOSSARY.yaml` — canonical keys, definitions, synonyms,
      forbidden forms and existing relation targets;
   2. decisions as `DEC-<n>` in `DESIGN.md` and the brief fields in
      `PROCESS_BRIEF.yaml` with `answer` and `source` for every entry;
   3. requirements and non-functional requirements;
   4. acceptance criteria and Gherkin outcomes/scenarios;
   5. tasks that reference already-defined requirements.
4. **Use `spec_patch` proposals.** Read the current document first so the
   proposal preserves unrelated content. Prefer preview/dry-run and explicit
   change reasons; apply only when the tool and workflow allow it. Do not write
   definitions of another kind as a shortcut, and do not claim an unapproved
   candidate is approved coverage.
5. **Validate and report what was actually written.** Call `spec_inspect` again
   or read the documents back. Report the exact tool result, including any
   validation or coverage findings. If a mapping cannot be represented with the
   available canonical schema, leave it as an open question instead of
   inventing an ad-hoc field or Markdown fallback.

## 5. Suggested plain-language question shapes

- Vocabulary: «Когда вы говорите „заявка“, вы имеете в виду одно и то же
  в заявке клиента и в отчёте? Какое слово считаем основным, а какие —
  запрещёнными?»
- Trigger and outcome: «Что должно произойти, чтобы процесс начался, и по
  какому наблюдаемому признаку вы поймёте, что он успешно закончился?»
- Decision: «В какой момент нужно выбирать между вариантами и кто отвечает
  за правило выбора? Что происходит в каждом исходе?»
- Threshold owner: «Кто подтверждает порог, при котором меняется решение, и
  откуда этот порог берётся?»
- Exception: «Что может пойти не так, и какой результат тогда считается
  правильным?»
- Requirement: «Какую работу должна выполнять система, для кого и что
  изменится для него, если требование выполнено?»
- Design: «Какие варианты вы рассматривали, что выбрали и чем готовы
  заплатить за это решение?»
- Example: «Приведите одну конкретную ситуацию до действия и то, что человек
  видит после него; что должно быть иначе в неуспешном случае?»
- Task: «Какое проверяемое действие следует из этого требования и что должно
  уже существовать, чтобы его можно было начать?»

## 6. Stop and hand off cleanly

Finish a round only when the confirmed answers are mapped and validated or the
remaining open questions are explicitly listed. End with a short summary for a
reader who knows no identifiers: what was decided, what was written where, what
is still unanswered, and what the next blocking question is. If the owner asks
for a BPMN/DMN model or a review, switch to `bpmn-process-authoring` for its
canonical patterns and trace checks, while keeping the answers already confirmed
here as the source of truth.
