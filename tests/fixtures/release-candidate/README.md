# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `4c427f94e9e0f6e0a45d02645762703b7116c57aeefb6d030018b8fa4e59989b` |
| Repository base commit | `5ef9f709e1706b29587d8c9e9443b9fbf18edf47` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `0a35da7cefb01ca4e98fd94a221e80e4bfdce47405f7738efabdf7c757d11d7c` |
| Source inputs | 587 files; aggregate `73b69f12d1d8a441b4cc9c56045366e230c46b6e6c47bd2039b0baa23d2fe952` |
| Source manifest SHA-256 | `7946b7bb407cfd1265b9a2d70ca70550921640ba8fe2b0daec218c6d51abc12d` |
| Docker image digest | `sha256:d2e006789b8700aa4d53e3092ce46446d3b1e3c27d7ebe67a5147ec3c00f8ded` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-10` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
