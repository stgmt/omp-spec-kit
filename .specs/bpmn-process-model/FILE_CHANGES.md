# File Changes

Status: DRAFT

## FC-1: Canonical document, parser, and graph projection
Action: add
Planned: yes
Paths:
- src/kernel/types.js
- src/kernel/parsers/bpmn.js
- src/kernel/graph/build.js
- src/adapters/document-service.js

## FC-2: Trace resolution and branch anchors
Action: modify
Planned: yes
Paths:
- src/kernel/parsers/gherkin.js
- src/kernel/graph/resolve-edges.js
- src/kernel/identity.js

## FC-3: Scaffold, template, and geometry generation
Action: add
Planned: yes
Paths:
- src/authoring/scaffold.js
- src/authoring/proposals.js
- package.json

## FC-4: Opt-in check and read surface
Action: modify
Planned: yes
Paths:
- src/adapters/query-service.js
- src/adapters/tool-contracts.js
- src/kernel/query/service.js

## FC-5: Package-owned skill and read-only viewer
Action: add
Planned: yes
Paths:
- dsh/skills/bpmn-process-model/SKILL.md
- plugins/omp-spec-kit/dsh/skills/bpmn-process-model/
- apps/web/src/viewer/BpmnViewer.tsx

## FC-6: Fixtures, contract tests, and licence report
Action: add
Planned: yes
Paths:
- tests/fixtures/bpmn/
- tests/kernel/bpmn-parse.test.js
- tests/kernel/bpmn-roundtrip.test.js
- tests/authoring/bpmn-scaffold.test.js
- scripts/licence-report.mjs
