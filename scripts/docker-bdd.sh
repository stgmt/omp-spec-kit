#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export DOCKER_HOST="${DOCKER_HOST:-}"


if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  if [[ -z "${OMP_SPEC_KIT_WSL_SHIM:-}" ]] && command -v wsl.exe >/dev/null 2>&1; then
    if wsl.exe -e bash -lc "DOCKER_HOST='${DOCKER_HOST}' docker info >/dev/null"; then
      WIN_ROOT="$(pwd -W 2>/dev/null || true)"
      if [[ "$WIN_ROOT" =~ ^[A-Za-z]:/ ]]; then
        echo "[docker-bdd] Docker unavailable on host; re-executing inside WSL."
        exec wsl.exe --cd "$WIN_ROOT" -e env \
          OMP_SPEC_KIT_WSL_SHIM=1 \
          OMP_SPEC_KIT_BDD_MESSAGE_STDOUT="${OMP_SPEC_KIT_BDD_MESSAGE_STDOUT:-}" \
          DOCKER_HOST="$DOCKER_HOST" \
          bash scripts/docker-bdd.sh "$@"
      fi
    fi
  fi
  echo "[docker-bdd] Docker is unavailable on the host and in WSL." >&2
  exit 2
fi

if command -v node >/dev/null 2>&1; then
  NODE_BIN=node
elif command -v node.exe >/dev/null 2>&1; then
  NODE_BIN=node.exe
else
  echo "[docker-bdd] Node.js is required to verify the frozen corpus fixture." >&2
  exit 2
fi
"$NODE_BIN" scripts/refresh-real-corpus-manifest.mjs --check >&2

is_unfiltered_run() {
  [[ "$#" -eq 0 ]]
}

RESULTS_DIR="$ROOT/.omp-spec-kit/evidence/bdd-results"
CANONICAL_RESULT="$ROOT/.omp-spec-kit/evidence/release-test-run.ndjson"
CONTAINER_RESULTS_DIR="/omp-spec-kit-bdd-results"
mkdir -p "$RESULTS_DIR"
# The container runs as the node user while this directory and its mktemp
# files are owned by the invoking user; make the results exchange-point
# writable by both (CI runners are not uid 1000, so writes failed EACCES).
chmod 777 "$RESULTS_DIR" || true
HOST_RUN_FILE="$(mktemp "$RESULTS_DIR/run.XXXXXX.ndjson")"
chmod 666 "$HOST_RUN_FILE" || true
CONTAINER_RUN_FILE="$CONTAINER_RESULTS_DIR/$(basename "$HOST_RUN_FILE")"
DOCKER_MOUNT_SOURCE="$RESULTS_DIR"
if [[ "$OSTYPE" == msys* || "$OSTYPE" == cygwin* ]]; then
  DOCKER_MOUNT_SOURCE="$(cygpath -m "$RESULTS_DIR")"
elif [[ "$RESULTS_DIR" == /mnt/* ]] && command -v wslpath >/dev/null 2>&1; then
  # WSL bash has no cygpath; Docker Desktop's Windows engine needs a Windows
  # path for the bind mount, not the /mnt/<drive> form used inside WSL.
  DOCKER_MOUNT_SOURCE="$(wslpath -m "$RESULTS_DIR")"
fi

IMAGE="omp-spec-kit-bdd-run:$("$NODE_BIN" -e 'process.stdout.write(require("node:crypto").randomUUID())')"
image_lookup=""
if image_lookup="$(docker image inspect "$IMAGE" 2>&1)"; then
  echo "[docker-bdd] Refusing to replace an existing image tag: $IMAGE" >&2
  exit 2
elif [[ "$image_lookup" != *"No such image"* ]]; then
  echo "[docker-bdd] Cannot verify that the run image tag is unused: $image_lookup" >&2
  exit 2
fi
existing_image_ids="$(docker image ls --all --no-trunc --quiet)"
image_id=""
fixture_root=""
selection_file=""
cleanup_run_image() {
  [[ -n "$image_id" ]] || return 0
  if [[ $'\n'"$existing_image_ids"$'\n' == *$'\n'"$image_id"$'\n'* ]]; then
    echo "[docker-bdd] Retaining image: its ID existed before this run." >&2
    return 0
  fi
  local tags
  tags="$(docker image inspect "$image_id" --format '{{join .RepoTags "\n"}}' 2>/dev/null)" || return 0
  if [[ "$tags" != "$IMAGE" ]]; then
    echo "[docker-bdd] Retaining image: its tag ownership changed." >&2
    return 0
  fi
  docker image rm --no-prune "$image_id" >&2 || echo "[docker-bdd] Could not remove the run-owned image." >&2
}
cleanup_run() {
  if [[ -n "$fixture_root" ]]; then
    "$NODE_BIN" scripts/prepare-omp-v032-fixture.mjs cleanup "$fixture_root" >&2 || echo "[docker-bdd] Could not safely remove the prior fixture." >&2
  fi
  if [[ -n "$selection_file" ]]; then rm -f -- "$selection_file"; fi
  cleanup_run_image
}
trap cleanup_run EXIT
if [[ "${OMP_SPEC_KIT_BDD_MESSAGE_STDOUT:-}" == "1" ]]; then
  docker build --file tests/distribution/Dockerfile --tag "$IMAGE" . >&2
else
  docker build --file tests/distribution/Dockerfile --tag "$IMAGE" . >&2
fi
image_id="$(docker image inspect "$IMAGE" --format '{{.Id}}')"
if [[ ! "$image_id" =~ ^sha256:[a-f0-9]{64}$ ]]; then
  echo "[docker-bdd] Build did not produce a verifiable image ID." >&2
  exit 2
fi

selection_file="$(mktemp "$RESULTS_DIR/selection.XXXXXX.ndjson")"
chmod 666 "$selection_file" || true
container_selection="$CONTAINER_RESULTS_DIR/$(basename "$selection_file")"
if ! MSYS_NO_PATHCONV=1 docker run --rm --user node \
  --mount "type=bind,src=$DOCKER_MOUNT_SOURCE,dst=$CONTAINER_RESULTS_DIR" \
  --env OMP_SPEC_KIT_BDD_CONTAINER=1 --env OMP_SPEC_KIT_BDD_MESSAGE_PATH="$container_selection" \
  "$image_id" node scripts/run-bdd-container.mjs --dry-run "$@" >&2; then
  echo "[docker-bdd] Cannot determine the selected scenarios; preserving canonical evidence." >&2
  exit 1
fi
node_platform="$("$NODE_BIN" -p 'process.platform')"
selection_arg="$selection_file"
if [[ "$node_platform" == win32 ]]; then
  if command -v cygpath >/dev/null 2>&1; then selection_arg="$(cygpath -w "$selection_file")"
  elif command -v wslpath >/dev/null 2>&1; then selection_arg="$(wslpath -w "$selection_file")"
  fi
fi
prepared="$("$NODE_BIN" scripts/prepare-omp-v032-fixture.mjs prepare "$selection_arg")"
fixture_root="$("$NODE_BIN" -e 'const p=JSON.parse(process.argv[1]); process.stdout.write(p.root ?? "")' "$prepared")"
fixture_manifest_sha="$("$NODE_BIN" -e 'const p=JSON.parse(process.argv[1]); process.stdout.write(p.manifestSha256 ?? "")' "$prepared")"
fixture_mount_args=()
if [[ -n "$fixture_root" ]]; then
  fixture_mount_source="$fixture_root"
  if [[ "$node_platform" == win32 ]] && command -v cygpath >/dev/null 2>&1; then
    fixture_mount_source="$(cygpath -m "$fixture_root")"
  elif [[ "$node_platform" == win32 ]] && command -v wslpath >/dev/null 2>&1; then
    fixture_mount_source="$(wslpath -m "$(wslpath -u "$fixture_root")")"
  fi
  fixture_mount_args=(--mount "type=bind,src=$fixture_mount_source,dst=/omp-prior-fixture,readonly" --env "OMP_BDD_PRIOR_SHA=$fixture_manifest_sha")
fi

if ! MSYS_NO_PATHCONV=1 docker run --rm \
  --user node \
  --mount "type=bind,src=$DOCKER_MOUNT_SOURCE,dst=$CONTAINER_RESULTS_DIR" \
  "${fixture_mount_args[@]}" \
  --env OMP_SPEC_KIT_BDD_CONTAINER=1 \
  --env OMP_SPEC_KIT_BDD_MESSAGE_STDOUT="${OMP_SPEC_KIT_BDD_MESSAGE_STDOUT:-}" \
  --env OMP_SPEC_KIT_BDD_MESSAGE_PATH="$CONTAINER_RUN_FILE" \
  "$image_id" \
  sh -c 'mkdir -p /home/node/task-workspace && cp -R /workspace/. /home/node/task-workspace/ && cd /home/node/task-workspace && if [ -n "${OMP_BDD_PRIOR_SHA:-}" ]; then node scripts/prepare-omp-v032-fixture.mjs verify /omp-prior-fixture "$OMP_BDD_PRIOR_SHA" && mkdir -p tests/fixtures/kernel/v0.3.2 && cp -R /omp-prior-fixture/prior/. tests/fixtures/kernel/v0.3.2/ && node scripts/prepare-omp-v032-fixture.mjs verify /omp-prior-fixture "$OMP_BDD_PRIOR_SHA" tests/fixtures/kernel/v0.3.2 || exit 2; fi && exec node scripts/run-bdd-container.mjs "$@"' node "$@"; then
  echo "[docker-bdd] BDD failed; preserving canonical evidence." >&2
  exit 1
fi

if ! is_unfiltered_run "$@"; then
  echo "[docker-bdd] Filtered run completed; canonical evidence was not updated." >&2
  exit 0
fi

if ! MSYS_NO_PATHCONV=1 docker run --rm \
  --mount "type=bind,src=$DOCKER_MOUNT_SOURCE,dst=$CONTAINER_RESULTS_DIR,readonly" \
  "$image_id" \
  node --input-type=module -e '
  import { readFileSync } from "node:fs";

  const path = process.argv[1];
  const bytes = readFileSync(path);
  if (bytes.length === 0) throw new Error("result file is empty");

  const required = new Set([
    "meta",
    "source",
    "gherkinDocument",
    "pickle",
    "testRunStarted",
    "testCaseStarted",
    "testStepFinished",
    "testCaseFinished",
    "testRunFinished",
  ]);
  const envelopeKinds = new Set([
    ...required,
    "attachment",
    "hook",
    "parameterType",
    "parseError",
    "stepDefinition",
    "testCase",
    "testStepStarted",
    "undefinedParameterType",
  ]);
  const seen = new Set();
  for (const [index, line] of bytes.toString("utf8").split(/\r?\n/).entries()) {
    if (!line) continue;
    let frame;
    try {
      frame = JSON.parse(line);
    } catch {
      throw new Error(`line ${index + 1} is not JSON`);
    }
    if (!frame || Array.isArray(frame) || typeof frame !== "object") {
      throw new Error(`line ${index + 1} is not a message envelope`);
    }
    const kinds = Object.keys(frame).filter((key) => envelopeKinds.has(key));
    if (kinds.length !== 1) {
      throw new Error(`line ${index + 1} is not a recognized Cucumber Message envelope`);
    }
    seen.add(kinds[0]);
  }
  const missing = [...required].filter((kind) => !seen.has(kind));
  if (missing.length > 0) {
    throw new Error(`result file is missing required message types: ${missing.join(", ")}`);
  }
' "$CONTAINER_RUN_FILE"; then
  echo "[docker-bdd] Result artifact is malformed; preserving canonical evidence." >&2
  exit 2
fi

mv -f "$HOST_RUN_FILE" "$CANONICAL_RESULT"
# The exchange file was widened to 0666 for the container node user; the
# published canonical evidence keeps a restrictive mode (mv preserves it).
chmod 644 "$CANONICAL_RESULT" || true
echo "[docker-bdd] Published canonical Cucumber Messages: $CANONICAL_RESULT" >&2
