# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `0003d30dfb4023fb208fc8ecf2b2906267f86c815f8c72321e405ea33476d3f7` |
| Repository base commit | `ebd922261d1bb9c8d30f1eb5ece78922910f91b8` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `a29cde141e3a34ccf5faf15bd46118732cb18d7064ef4a317a3d36f3c9400552` |
| Source inputs | 613 files; aggregate `3443fd4a15cd51db55da6ec12b365ced262abdc05c8a9f04218b699673c3a144` |
| Source manifest SHA-256 | `8abc17fd9d81b6daa1ebcfdf99c401de7dad345c7095303644b95549ca6deedd` |
| Docker image digest | `sha256:711c9a45f34747e9dc9f2b04b33879f8734ed6f00a26b45616e91a123749f132` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-20` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
