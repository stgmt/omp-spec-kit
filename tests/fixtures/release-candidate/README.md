# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `acb214e7b9363f43169e774e9f8b0d3df0585761e14beedd765e8d2e5be06ba4` |
| Repository base commit | `682f6366e246825e5851eb6f7fb67fe5e0c03936` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `12d991515e3a3570ff32a1e486a01e5eef2fa92c27c6f6a32d8a453728cf138d` |
| Source inputs | 598 files; aggregate `2099574dc563a9942e471e24cd2a2ba5cbb136538d8c8aa799292f182358d63e` |
| Source manifest SHA-256 | `338f01f412a3f991fc171c2d8d4507f19492c23b83dd7735d0682d77b73cc8be` |
| Docker image digest | `sha256:ca678f8f0d954d355e63db7f935b41a6c94803b2ff1c3c6a4b5f740c55fbab5e` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-10` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
