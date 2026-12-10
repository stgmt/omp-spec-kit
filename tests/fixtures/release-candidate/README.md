# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `185175958c8e5451c9f2011bfd2a4d380450adfef78a6f1f2f62658ec07b6aaf` |
| Repository base commit | `ecf8d02284c9cb4ee465bad4b9421f035fc51857` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `fe08b1115f1d690f1f433e25f7e5cf33f05654a6401ce174c4c71b356b1d9213` |
| Source inputs | 587 files; aggregate `ffe8933644b78f4db1f9f81cc40d89ebe8a0be40a97e63709385065c11a009b1` |
| Source manifest SHA-256 | `034c9a915655619307dffbe4494e51ef0f9345e0211a782c00a047aa38242e89` |
| Docker image digest | `sha256:4f5f1d8a3342be8b47caea94c38751f653e36fc563b474ea4069186f1dd46a5f` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-10` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
