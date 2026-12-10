# Measured review records

- On the v4.0.4 base, the new hosted HTTP `spec_patch` concurrency test reproduced `PATH_FORBIDDEN: specification repository could not be read` in repeated runs while a second request wrote to the same project. A separate run returned `ADAPTER_READ_ERROR`; temporary diagnostics showed `ENOENT` while reading the corpus. This reproduces the reported symptom, not proof of the cause of the earlier production incident.
- With the snapshot synchronization change, the hosted HTTP concurrency test and the existing concurrent-write test passed. The existing lock-order test confirmed release before Git push.
- On Node 22, `npm run test:service` completed with 137 passed, 0 failed. Related mount, scaffold, lock-order and branch snapshot tests passed.
- `npm run test:safe-authoring` completed with 27 scenarios and 162 steps passed. The unfiltered Docker BDD run completed with 8 scenarios and 69 steps passed. The release fixture was refreshed from that real run and the five release-evidence identity tests then passed.
- The source mutation gate ran four independent workers and reported 25/25 source mutants killed, with zero missing or stale selectors. The former synthetic receipt is retained as a legacy inventory rather than evidence of source mutations.
- The full unit run before refreshing the release fixture reported 787 passes, 4 skipped, and 5 cancelled because the old fixture manifest did not match the new version. Those five cases were rerun successfully after the Docker BDD capture; a full clean release preflight remains required.

- A real Git staging failure and a separate commit-plus-recovery failure were exercised through hosted HTTP. The latter blocks both `spec_patch` and `spec_entities` until recovery succeeds; the recovery error preserves the served project.
- Mutation gate safety tests cover cleanup boundaries, symlinks, atomic receipt replacement and selector proof freshness; the current gate reports 25 of 25 killed, with four workers and its safety self-test passing.
- A real hosted publication scan and a simultaneous snapshot rebuild reproduced a missed specification; coordinating the inventory scan prevents the miss. A missing inventory now produces an error instead of an empty successful result. Both targeted regressions passed.
