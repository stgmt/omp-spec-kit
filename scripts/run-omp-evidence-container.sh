#!/usr/bin/env bash
set -euo pipefail

if [[ "${OMP_SPEC_KIT_BDD_CONTAINER:-}" != 1 || ! -f /.dockerenv || "$(id -u)" == 0 ]]; then
  echo "OMP evidence requires the disposable BDD container and a non-root user" >&2
  exit 2
fi

mode="${1:-}"
expected_version="${2:-}"
if [[ ! "$expected_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "A bare candidate version is required" >&2
  exit 2
fi
for digest in "${OMP_EVIDENCE_DIST_SHA:-}" "${OMP_EVIDENCE_MCP_SHA:-}" "${OMP_EVIDENCE_PACKAGE_SHA:-}"; do
  if [[ ! "$digest" =~ ^[a-f0-9]{64}$ ]]; then echo "Candidate SHA-256 is missing or invalid" >&2; exit 2; fi
done

task_workspace=/home/node/task-workspace
project=/tmp/omp-evidence-project
mkdir -p "$task_workspace" "$project"
cp -R /workspace/. "$task_workspace/"
cp -R "$task_workspace/tests/fixtures/kernel/authoring-real-corpus/.specs" "$project/.specs"
package="$task_workspace/plugins/omp-spec-kit"
verify_digest() {
  local actual
  actual="$(sha256sum "$1" | cut -d ' ' -f1)"
  if [[ "$actual" != "$2" ]]; then echo "Container candidate differs from verified checkout: $1" >&2; exit 2; fi
}
verify_digest "$package/dist/manifest.json" "$OMP_EVIDENCE_DIST_SHA"
verify_digest "$package/.mcp.json" "$OMP_EVIDENCE_MCP_SHA"
verify_digest "$package/package.json" "$OMP_EVIDENCE_PACKAGE_SHA"
actual_version="$(node -p 'require(process.argv[1]).version' "$package/package.json")"
if [[ "$actual_version" != "$expected_version" ]]; then echo "Container package version differs from release tag" >&2; exit 2; fi
runtime="$task_workspace/tests/fixtures/omp-discovery-runtime/node_modules/@oh-my-pi/pi-coding-agent"
prior=/tmp/omp-evidence-prior
if [[ "$mode" == upgrade || "$mode" == uninstall ]]; then
  mkdir -p "$prior"
  cp -R /prior/. "$prior/"
  if ! diff -qr /prior "$prior" >/dev/null; then echo "Copied prior package differs from its readonly source" >&2; exit 2; fi
fi
cd "$project"

case "$mode" in
  discovery)
    exec bun "$task_workspace/scripts/probe-omp-discovery-v18.0.11.mjs" \
      --runtime-root "$runtime" --cwd "$project" --package-root "$package" \
      --phase-mode bounded --phase-timeout-ms 30000 \
      --expected-dist-manifest-sha256 "$OMP_EVIDENCE_DIST_SHA" --expected-mcp-config-sha256 "$OMP_EVIDENCE_MCP_SHA"
    ;;
  install)
    exec bun "$task_workspace/scripts/lifecycle/run-lifecycle-install-reload-fresh-session.mjs" \
      --runtime-root "$runtime" --candidate-package-root "$package" --project-dir "$project" \
      --receipts-out /receipts --expected-version "$expected_version" --phase-timeout-ms 30000
    ;;
  upgrade)
    exec bun "$task_workspace/scripts/lifecycle/run-lifecycle-upgrade.mjs" \
      --runtime-root "$runtime" --candidate-package-root "$package" --prior-package-root "$prior" \
      --project-dir "$project" --receipts-out /receipts --expected-version "$expected_version" \
      --prior-version 0.3.2 --phase-timeout-ms 120000
    ;;
  uninstall)
    exec bun "$task_workspace/scripts/lifecycle/run-lifecycle-uninstall-reinstall.mjs" \
      --runtime-root "$runtime" --candidate-package-root "$package" --project-dir "$project" \
      --receipts-out /receipts --expected-version "$expected_version" --rollback-to-prior-package-root "$prior" \
      --prior-version 0.3.2 --phase-timeout-ms 120000
    ;;
  *) echo "Unknown OMP evidence mode" >&2; exit 2 ;;
esac
