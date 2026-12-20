# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `2b8806c27ddadc317e6dd4183f43fdc6c946f9f793fd610e72dbc50c6e9996ba` |
| Repository base commit | `4da5d7c6294cc889e4716584b92aa6ce392352da` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `959cdce17d644d2fdc920188022242eb2e3fdc3a54072e1d8bfce300ebb95308` |
| Source inputs | 734 files; aggregate `61c48596a8ef70ee682302bbf6a5dcd7f94eb3d132a3cb3d187fed02efcd06fa` |
| Source manifest SHA-256 | `156b984e4cbc1274fcdc08a5d210ae80ee259ddf3432816067b71915eb8daef9` |
| Docker image digest | `sha256:144e12ced2e4bf8c7659fff382ae45abf714b93c07cffadfc79e07ccdba92d02` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-20` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
