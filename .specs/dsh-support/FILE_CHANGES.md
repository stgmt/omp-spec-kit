# File Changes

Status: IMPLEMENTED

## FC-1: Ship the DSH package and generated upstream copy
Action: add
Planned: no
Paths:
- hosts/dsh/omp-spec-kit-dsh/package.json
- hosts/dsh/omp-spec-kit-dsh/cordis.patch.yml
- hosts/dsh/omp-spec-kit-dsh/lib/
- hosts/dsh/omp-spec-kit-dsh/upstream/
- hosts/dsh/omp-spec-kit-dsh/skills/
- hosts/dsh/omp-spec-kit-dsh/README.md

## FC-2: Build, verify, and prove the package
Action: add
Planned: no
Paths:
- scripts/build-dsh-bundle.mjs
- scripts/verify-dsh-bundle.mjs
- scripts/dsh-e2e.mjs
- tests/dsh/
- package.json
- README.md
- CHANGELOG.md
- CONTRIBUTING.md

## FC-3: Record the port decision and evidence
Action: add
Planned: no
Paths:
- docs/plans/dsh-integration.md
