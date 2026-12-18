# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `74f06cb8fce36c26ac0fedaa51bce94879c55152f995f9753af86b5d40e14526` |
| Repository base commit | `488edabf9a285132e9cd02b8bd593f6f8267d51c` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `511ab9546d0543760165dd5a64fadc4c74dd9cf7214e2901deb349186f02f9e0` |
| Source inputs | 598 files; aggregate `c4a5a3f013d297abbafc48460ed3bee0f39bc856b1b1d083bf794617161106aa` |
| Source manifest SHA-256 | `de7dc57635eec81ab0e16131d5001d4df7fee3d386568fba7002eb411d31a5c2` |
| Docker image digest | `sha256:70e5e4a10144745b57e33b69c8bb5613414b7fa447cc953aa1686c0062a0f317` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-18` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
