# File Changes

Status: PLANNED

## FC-1: Discover and transport credential-free Git repository identity
Action: edit
Planned: yes
Paths:
- src/kernel/repository-identity.js
- src/enforcement/project-binding.js
- src/enforcement/adapter.js
- src/hosts/codex/normalize.mjs
- src/hosts/codex/hook.mjs
- src/hosts/opencode/plugin.mjs
- plugins/omp-spec-kit/hooks/normalize.mjs
- scripts/install-host.mjs
- scripts/install-codex-guard.mjs
- scripts/install-opencode-guard.mjs
- scripts/host-delivery.mjs

## FC-2: Resolve the authorized active project at the MCP boundary
Action: edit
Planned: yes
Paths:
- src/adapters/tool-contracts.js
- src/service/dispatch.js
- src/service/mounts.js
- src/service/scope.js
- src/service/http.js

## FC-3: Prove routing, authorization, and checkout isolation
Action: edit
Planned: yes
Paths:
- tests/unit/repository-identity.test.mjs
- tests/service/project-scope.test.mjs
- tests/service/rest-scope.test.mjs
- tests/hosts/
- tests/unit/service/install-host.test.mjs
- tests/host-delivery.test.mjs
- plugins/omp-spec-kit/README.md
- CHANGELOG.md
- package.json
- package-lock.json