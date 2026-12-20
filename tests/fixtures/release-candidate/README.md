# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `a29cde141e3a34ccf5faf15bd46118732cb18d7064ef4a317a3d36f3c9400552` |
| Repository base commit | `3d59ac0f9418beccd2d0fd29940fcb22ea88604e` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `74f06cb8fce36c26ac0fedaa51bce94879c55152f995f9753af86b5d40e14526` |
| Source inputs | 613 files; aggregate `2eee065c58727f58f8c0d5ae4015f2aa6d10d4b7f7a150b80f1b33d6a4188128` |
| Source manifest SHA-256 | `b642bee0f97319140f77c5bf883d72bc560777533b736ce66c0d7da9070521c5` |
| Docker image digest | `sha256:43ce3eeb179bedbcc98164bb84b02924012ec7211b4a88a2e12a103cf4af45f6` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-20` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
