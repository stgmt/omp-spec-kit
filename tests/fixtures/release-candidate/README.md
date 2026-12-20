# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `2b8806c27ddadc317e6dd4183f43fdc6c946f9f793fd610e72dbc50c6e9996ba` |
| Repository base commit | `4da5d7c6294cc889e4716584b92aa6ce392352da` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `959cdce17d644d2fdc920188022242eb2e3fdc3a54072e1d8bfce300ebb95308` |
| Source inputs | 734 files; aggregate `5f4565d3ef01482add6e790eea35b9dbab81d72fc06b754feacd7b6eefcb2cd7` |
| Source manifest SHA-256 | `30646a4b7d524c7ba5869032794db5d422d0524701e41eff69dfa289c55807b7` |
| Docker image digest | `sha256:144e12ced2e4bf8c7659fff382ae45abf714b93c07cffadfc79e07ccdba92d02` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-20` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
