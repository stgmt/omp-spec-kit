# File Changes

Status: PLANNED

## FC-1: Shared scope policy and harness adapters
Action: edit
Planned: yes
Paths:
- src/enforcement/classifier.js
- src/enforcement/resolve-targets.js
- src/enforcement/adapter.js
- plugins/omp-spec-kit/hooks/normalize.mjs
- plugins/omp-spec-kit/hooks/pretooluse.mjs
- plugins/omp-spec-kit/hooks/sessionstart.mjs
- plugins/omp-spec-kit/hooks/hooks.json
- src/hosts/codex/normalize.mjs
- src/hosts/codex/hook.mjs
- src/hosts/codex/sessionstart.mjs
- src/hosts/opencode/plugin.mjs
- src/hosts/antigravity/
- plugins/omp-spec-kit/skills/agent-harness-user-setup/SKILL.md

## FC-2: User-level lifecycle, routing integration, and capability doctor
Action: edit
Planned: yes
Paths:
- src/enforcement/project-binding.js
- src/enforcement/user-config.js
- scripts/install-host.mjs
- scripts/install-codex-guard.mjs
- scripts/install-opencode-guard.mjs
- scripts/host-delivery.mjs
- scripts/lib/

## FC-3: Focused policy, installer, adapter, and release verification
Action: edit
Planned: yes
Paths:
- tests/enforcement/
- tests/hosts/
- tests/unit/service/install-host.test.mjs
- tests/host-delivery.test.mjs
- tests/release-candidate.test.mjs
- package.json
- package-lock.json
- CHANGELOG.md
- plugins/omp-spec-kit/package.json
- plugins/omp-spec-kit/dist/
- docs/validation/
- .github/workflows/release.yml