# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `51e4417ccdb046783589387bebbe8b6b343ace9c3f47ad2a39eb2af75a980c6a` |
| Repository base commit | `292508a7c1bf5f231d3d8c467ee1e0cb2e2cec56` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `06a30ce1529be82c4d4a67a72aa2cc23d47e8cf6b2c0cc51e59c6278b8143e4d` |
| Source inputs | 598 files; aggregate `ca04bc3c3691658a3af05596be25ee996ebef0e5cdadc932ec57bc6ae218dd7e` |
| Source manifest SHA-256 | `f52dc357476188aa882d8b0c3f0f79b5a0d70b8a987ae5ad0744887a68914b8f` |
| Docker image digest | `sha256:ce5d7fc76b7b288f8ea5b7768a7d48fd6abb940705684fab27efb85ca88da7e4` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-11` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
