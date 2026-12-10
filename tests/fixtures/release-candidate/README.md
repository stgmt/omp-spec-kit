# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `6a08b06946892dbc2fac22a4f0118056dfa08773b6ab9cfa7a2a4fe85076ab2a` |
| Repository base commit | `214e1af76b50fa70f9421ce725e9eba8f638dc6d` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `c976adc2ef4a7ba5ec6225873c3825947a8c46a1845e9043239d8afe65ed1d71` |
| Source inputs | 583 files; aggregate `2badb0c4f2c2080e5d8a2f1206ecb1ec51a25797fb27df44d2d5da279d7280e1` |
| Source manifest SHA-256 | `31e0d9c8667e3b5f0eca95256a393636ea7c02d932b32148274ccdb8f83af87f` |
| Docker image digest | `sha256:5813de57ba53f4db291e5e649582c0e631b53b188171418498ae3b45e1723697` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-10` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
