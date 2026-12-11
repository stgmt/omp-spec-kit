# Tool surface mutation gate

`npm run check:mutations` changes product files in independent, disposable
copies and runs the corresponding `node:test` leaves. A mutant counts as killed
only when the intended leaf actually executes, its baseline passed, and that
leaf reports the expected `ERR_ASSERTION`. Import errors, syntax errors,
timeouts, crashes, missing/skipped leaves, unexpected assertions and copy
failures are infrastructure failures, never kills. A retry-exhausted cleanup
error is recorded separately and does not turn a green test verdict red.
Assertions which wrap another error (including module-loading failures inside
`assert.throws` or `assert.rejects`) are treated as infrastructure rather
than accepted as mutation evidence.

The former `omp-spec-kit-mutation-gate@1` receipt claimed 173 kills based on
synthetic in-memory objects and, for some cases, inverted expectations. Those
claims are **not** mutation results. Their 173 IDs are retained without a
status in `mutation-legacy-case-inventory.json`; the contract tests exercise
their corresponding cases against real product functions. The new gate has 25
explicit source mutants, not 173. Its `@2` receipt includes the mapping from
each historical ID to its contract test and source-mutant family. Group-level
mutants are representatives, not a claim that every historical input was
individually introduced into a source file.

| Historical groups | Contract and real mutation coverage |
| --- | --- |
| 1–3 | Contract count and duplicate tool and operation rejection |
| 4–6 | Retired names, patch annotations, mutating predicate and rejection of a second mutating tool |
| 7–10 | Declared and unique discriminator branches; foreign and unknown fields |
| 11–12 | Operation and dry-run input validation and advertised schemas |
| 13–14 | Entity and edge descriptor membership |
| 15–16 | Branch/discriminator metadata and retired inspect branches |
| 17–18 | Verdict before display filters and diagnostic scope by spec slug |
| 19 | Internal URIs, missing specification root and future specification paths |

Each mutant gets its own fresh copy of `src`, the test and inventory, the
required script dependencies, and `package.json`. Copies never share a writable
`node_modules`, `.git`, or source directory. The runner verifies the complete
copied set before the baseline, again before the mutation, and after the test.
Before starting workers, the snapshot also runs the runner's own tests,
including real assertion, import-error and syntax-error subprocesses.
It refuses a source tree that changes while the snapshot is copied or during
the run. Four asynchronous workers process ordinary mutants. All recursive
cleanup is limited to a checked task-owned temporary directory and uses Node's
20 retries with a 250 ms delay. Worker allocation failures are reported after
the other workers have drained. If a timed-out test tree cannot be confirmed
dead after tree termination and an exact-PID fallback, its worker and shared
scratch are preserved and the gate fails with an infrastructure diagnostic.

Every selector records the hash of the deciding test file, the target file and
the mutation definition. Initial calibration requires both a passing baseline
and a matching full-suite reference on the same mutated input. The selector is
merged into `mutation-selector-catalog.json` atomically immediately after the
proof; prior records are kept as history. For a stale recorded selector the
runner first re-proves the focused baseline and assertion; a changed or
missing selector also requires the full reference. Missing, stale or
unexecuted selectors make the full gate fail closed.

```sh
node scripts/check-tool-surface-mutations.mjs --check-anchors
node scripts/check-tool-surface-mutations.mjs --calibrate --ids=internal-targets,missing-spec-root,future-spec-path
node scripts/check-tool-surface-mutations.mjs --calibrate
node scripts/check-tool-surface-mutations.mjs --calibrate-stale
npm run check:mutations
```

With an empty catalog the first calibration is limited to one to three
mutants. A partial calibration exits nonzero and marks its receipt incomplete
even when every selected mutant was killed. After product or test changes,
recheck anchors and stale hashes before using a previous selector. A
`mutation-gate.lock` prevents concurrent writers; if a process is forcibly
terminated and leaves the lock behind, establish that the recorded owner is no
longer running before removing it. Catalog and receipt are local evidence of
the exact recorded snapshot, not proof about later source changes.
