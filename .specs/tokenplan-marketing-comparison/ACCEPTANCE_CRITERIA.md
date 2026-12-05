# Tokenplan marketing: Acceptance Criteria

## AC1 — Landing variants
- Three HTML files/sections delivered, each rendering in browser without errors.
- Each variant uses only verified numbers with source citations.
- No SWE-bench / LiveCodeBench claims for DeepSeek.

## AC2 — Terminal-Bench source discipline
- Every Terminal-Bench 4.0 quote in marketing states its source (Vals AI / AA / vendor).
- Vals AI parity (49.5% both) and AA Max (55.6% vs 33.8%) are never mixed without labels.

## AC3 — Russian market map
- Map covers at least 12 legal RUB aggregators with price per 1M tokens.
- Reseller segment described at high level only (no abuse instructions).
- 5 conclusions for Tokenplan present.

## AC4 — Transparency
- Every variant states: public token meter, price per 1M per model, rps limit, expiry.

## AC5 — Harness compatibility
- Every variant or accompanying copy states compatibility with Claude Code, Codex CLI, OpenCode, Cursor, Cline.

## AC6 — Spec storage
- All marketing content lives in .specs/tokenplan-marketing-comparison/. No docs/, .specs/, audit-reports/ in repo root.

## AC7 — Marketing pipeline
- Pipeline documented in DESIGN.md, reusing original GitHub repos (red-team, marketingskills cro/copywriting) as references; no reinvented framework without justification.
- Pipeline validated (owner review + dry-run on one variant) before full application (R13).

## AC8 — Orphan-promise closure
- Every promise in the three variants has a proof on the page or is removed.
- Orphan-promise register in DESIGN.md contains at least: "без VPN" (resolved: site works without VPN), "500 vs 168 млн" (resolved or removed), "публичный счётчик" (resolved or rephrased), "совместимость с харнесами" (resolved with config/tutorial).

## AC9 — No re-litigation
- Resolved items are recorded with proof; later sessions cite the register instead of re-raising.
