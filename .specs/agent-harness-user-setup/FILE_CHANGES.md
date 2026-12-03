# File Changes

Status: PLANNED

## FC-1: Shared scope policy and harness adapters
Action: edit
Planned: yes
Paths:
- src/enforcement/classifier.js
- src/enforcement/resolve-targets.js
- src/enforcement/adapter.js
- src/enforcement/agent-scope.js
- src/enforcement/user-config.js
- src/enforcement/project-binding.js
- src/enforcement/setup-warning.js
- src/adapters/tool-contracts.js
- src/kernel/repository-identity.js
- src/service/dispatch.js
- src/service/mounts.js
- src/service/scope.js
- src/service/http.js
- src/service/onboarding.js
- plugins/omp-spec-kit/hooks/normalize.mjs
- plugins/omp-spec-kit/hooks/pretooluse.mjs
- plugins/omp-spec-kit/hooks/sessionstart.mjs
- plugins/omp-spec-kit/hooks/hooks.json
- src/hosts/codex/
- src/hosts/opencode/plugin.mjs
- src/hosts/antigravity/
- src/v0.1/extension.js

## FC-2: User-level lifecycle, routing integration, and capability doctor
Action: edit
Planned: yes
Paths:
- scripts/install-host.mjs
- scripts/install-codex-guard.mjs
- scripts/install-opencode-guard.mjs
- scripts/install-antigravity-guard.mjs
- scripts/host-delivery.mjs
- scripts/lib/
- scripts/tool-e2e.mjs
- README.md
- plugins/omp-spec-kit/README.md
- plugins/omp-spec-kit/skills/agent-harness-user-setup/SKILL.md

## FC-3: Focused policy, installer, adapter, and release verification
Action: edit
Planned: yes
Paths:
- tests/enforcement/
- tests/unit/repository-identity.test.mjs
- tests/unit/service/repository-selection.test.mjs
- tests/hosts/
- tests/hosts/omp-project-injection.test.mjs
- tests/idps.test.mjs
- tests/service/onboarding.test.mjs
- tests/step-definitions/app-install-live.steps.mjs
- tests/step-definitions/youtrack-spec-delivery.steps.mjs
- tests/e2e/dogfood-video.mjs
- tests/claude/hook.test.mjs
- tests/codex/hook.test.mjs
- tests/opencode/hook.test.mjs
- tests/unit/service/setup-warning.test.mjs
- tests/unit/service/onboarding.test.mjs
- tests/service/http.test.mjs
- tests/unit/service/install-host.test.mjs
- tests/unit/service/host-installer-safety.test.mjs
- tests/unit/service/host-audit-safety.test.mjs
- tests/unit/service/codex-loader.test.mjs
- tests/unit/service/codex-installer-flags.test.mjs
- tests/unit/service/opencode-loader.test.mjs
- tests/host-delivery.test.mjs
- package.json
- package-lock.json
- CHANGELOG.md
- src/adapters/plugin-version.js
- plugins/omp-spec-kit/package.json
- plugins/omp-spec-kit/.claude-plugin/plugin.json
- .claude-plugin/marketplace.json
- plugins/omp-spec-kit/dist/
- docs/validation/
- .github/workflows/release.yml
