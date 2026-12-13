import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const repository = path.resolve(import.meta.dirname, "../../..");
const roots = [];
const imageId = `sha256:${"a".repeat(64)}`;

function fakeRun(mode) {
  const root = mkdtempSync(path.join(tmpdir(), "omp-bdd-safety-"));
  roots.push(root);
  const bin = path.join(root, "bin"), scripts = path.join(root, "scripts"), evidence = path.join(root, ".omp-spec-kit", "evidence");
  mkdirSync(bin, { recursive: true });
  mkdirSync(scripts, { recursive: true });
  mkdirSync(evidence, { recursive: true });
  copyFileSync(path.join(repository, "scripts", "docker-bdd.sh"), path.join(scripts, "docker-bdd.sh"));
  copyFileSync(path.join(repository, "scripts", "prepare-omp-v032-fixture.mjs"), path.join(scripts, "prepare-omp-v032-fixture.mjs"));
  writeFileSync(path.join(scripts, "refresh-real-corpus-manifest.mjs"), "process.exit(0);\n");
  const canonical = path.join(evidence, "release-test-run.ndjson");
  writeFileSync(canonical, "CANONICAL_EVIDENCE_MUST_SURVIVE\n");
  writeFileSync(path.join(root, "valid.ndjson"), ["meta", "source", "gherkinDocument", "pickle", "testRunStarted", "testCaseStarted", "testStepFinished", "testCaseFinished", "testRunFinished"]
    .map((kind) => JSON.stringify({ [kind]: {} })).join("\n") + "\n");
  const docker = path.join(bin, "docker");
  writeFileSync(docker, `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$OMP_BDD_FAKE_DIR/log"
case "$1:\${2:-}" in
  info:) exit 0 ;;
  image:ls) [[ "$OMP_BDD_FAKE_MODE" == prior ]] && printf '%s\\n' "${imageId}"; exit 0 ;;
  image:inspect)
    if [[ "$3" == sha256:* ]]; then cat "$OMP_BDD_FAKE_DIR/tag"; exit 0; fi
    if [[ -f "$OMP_BDD_FAKE_DIR/tag" || "$OMP_BDD_FAKE_MODE" == collision ]]; then printf '%s\\n' "${imageId}"; exit 0; fi
    echo 'Error: No such image' >&2; exit 1 ;;
  build:*)
    while [[ "$#" -gt 0 ]]; do if [[ "$1" == --tag ]]; then printf '%s' "$2" > "$OMP_BDD_FAKE_DIR/tag"; break; fi; shift; done
    exit 0 ;;
  run:*)
    for arg in "$@"; do
      if [[ "$arg" == OMP_SPEC_KIT_BDD_MESSAGE_PATH=*selection.* ]]; then
        name="\${arg##*/}"
        printf 'selection-mode:%s\\n' "$(stat -c %a "$OMP_BDD_FAKE_DIR/.omp-spec-kit/evidence/bdd-results/$name")" >> "$OMP_BDD_FAKE_DIR/log"
        printf '%s\\n' '{"pickle":{"id":"ordinary","steps":[{"text":"ordinary step"}]}}' '{"testCase":{"pickleId":"ordinary"}}' > "$OMP_BDD_FAKE_DIR/.omp-spec-kit/evidence/bdd-results/$name"
      fi
    done
    for arg in "$@"; do
      if [[ "$arg" == OMP_SPEC_KIT_BDD_MESSAGE_PATH=*run.* ]]; then
        name="\${arg##*/}"
        cp "$OMP_BDD_FAKE_DIR/valid.ndjson" "$OMP_BDD_FAKE_DIR/.omp-spec-kit/evidence/bdd-results/$name"
      fi
    done
    exit 0 ;;
  image:rm) exit 0 ;;
esac
exit 3
`);
  chmodSync(docker, 0o755);
  const scriptArgs = mode === "publish" ? [] : ["tests/features/safe-authoring.feature", "--tags", "@safe-authoring"];
  const result = spawnSync("bash", [path.join(scripts, "docker-bdd.sh"), ...scriptArgs], {
    cwd: root,
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`, OMP_BDD_FAKE_DIR: root, OMP_BDD_FAKE_MODE: mode },
    encoding: "utf8", timeout: 30000,
  });
  return { result, canonical: readFileSync(canonical, "utf8"), log: existsSync(path.join(root, "log")) ? readFileSync(path.join(root, "log"), "utf8") : "", root };
}

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

test("filtered BDD preserves canonical evidence and only removes a new run-owned image", { skip: process.platform !== "linux" }, () => {
  const fresh = fakeRun("new");
  assert.equal(fresh.result.status, 0, fresh.result.stderr);
  assert.equal(fresh.canonical, "CANONICAL_EVIDENCE_MUST_SURVIVE\n");
  assert.match(fresh.result.stderr, /canonical evidence was not updated/u);
  assert.match(fresh.log, /build --file tests\/distribution\/Dockerfile --tag omp-spec-kit-bdd-run:/u);
  assert.doesNotMatch(fresh.log, /omp-spec-kit-bdd:local/u);
  assert.match(fresh.log, new RegExp(`image rm --no-prune ${imageId}`, "u"));
  // The container runs as the node user while the host invoker owns the
  // results exchange point; the modes the script grants are load-bearing.
  const resultsDir = path.join(fresh.root, ".omp-spec-kit", "evidence", "bdd-results");
  assert.equal(statSync(resultsDir).mode & 0o777, 0o777, "results dir must be writable by the container node user");
  const runFiles = readdirSync(resultsDir).filter((name) => /^run\..*\.ndjson$/u.test(name));
  assert.equal(runFiles.length, 1, "filtered run leaves exactly one run result file");
  assert.equal(statSync(path.join(resultsDir, runFiles[0])).mode & 0o777, 0o666, "run result file must be writable by the container node user");
  assert.match(fresh.log, /selection-mode:666/u, "selection file must be writable by the container node user");

  const prior = fakeRun("prior");
  assert.equal(prior.result.status, 0, prior.result.stderr);
  assert.equal(prior.canonical, "CANONICAL_EVIDENCE_MUST_SURVIVE\n");
  assert.doesNotMatch(prior.log, /image rm/u, "an existing image ID is not removed");

  const published = fakeRun("publish");
  assert.equal(published.result.status, 0, published.result.stderr);
  assert.match(published.result.stderr, /Published canonical Cucumber Messages/u);
  assert.equal(statSync(path.join(published.root, ".omp-spec-kit", "evidence", "release-test-run.ndjson")).mode & 0o777, 0o644,
    "published canonical evidence must not inherit the 0666 exchange mode");

  const collision = fakeRun("collision");
  assert.equal(collision.result.status, 2);
  assert.equal(collision.canonical, "CANONICAL_EVIDENCE_MUST_SURVIVE\n");
  assert.doesNotMatch(collision.log, /(?:^|\n)build /u, "an occupied tag is never built over");
});
