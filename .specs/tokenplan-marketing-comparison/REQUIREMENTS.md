# Tokenplan marketing: DeepSeek 1017 vs GPT-6.1 Terra and Russian market

## Scope

Marketing materials for Tokenplan landing and competitive positioning. Two sub-scopes:
1. Landing section comparing DeepSeek V4.1 Flash 1017 (Tokenplan's model) vs GPT-6.1 Terra.
2. Russian market research of token plans, API proxies and subscriptions.

## Requirements

### R1 — Honest comparison
The landing comparison section MUST use only verifiable public numbers with cited sources (Artificial Analysis, Vals AI, official vendor pricing pages). No invented benchmarks.

### R2 — No fabricated SWE-bench / LiveCodeBench
DeepSeek reports no SWE-bench Verified, SWE-bench Pro or LiveCodeBench score. These MUST NOT appear in marketing materials. Use Terminal-Bench 4.0, DeepSWE v1.1, GDPval-AA, ProgramBench, NL2Repo-Bench instead.

### R3 — Source discipline for Terminal-Bench
When quoting Terminal-Bench 4.0, the source (Vals AI vs Artificial Analysis vs official vendor) MUST be stated. Vals AI shows parity (49.5% both). Artificial Analysis Max shows Terra 55.6% vs DeepSeek 33.8%. These numbers MUST NOT be mixed in one table without source labels.

### R4 — Three landing variants (reframed per owner decision, Dec 2026)
Deliver exactly three HTML landing-section variants. Cost-per-task framing is forbidden (Tokenplan is a subscription, not full-price API):
- Variant 1: parity on Terminal-Bench (Vals AI 49.5% both) + open weights + 1M context.
- Variant 2: open weights as primary differentiator + transparency (meter, price/1M, rps, expiry).
- Variant 3: package and price (990 RUB / 500M) + transparency + harness compatibility.

### R5 — Russian market map
Produce a market map covering: legal RUB aggregators, reseller/discount segment (subscriptions, shared accounts, intermediaries), pricing per 1M tokens, payment methods, and 5 conclusions for Tokenplan.

### R6 — No abuse instructions
The reseller segment MUST be described at a high level only (what is sold, how positioned, price ranges). No instructions for abusing services or bypassing payment/geo restrictions.

### R7 — Transparency differentiator
Marketing MUST emphasize: public token meter, price per 1M per model, rps limit, expiry. This is the main differentiator vs Caps and "95% discounts".

### R8 — Harness compatibility
Marketing MUST state compatibility with Claude Code, Codex CLI, OpenCode, Cursor, Cline via base_url + key with ready configs.

### R9 — B2B + Telegram bot
Marketing MUST cover both audiences: card, SBP, "Dolyami", invoice, UPD/EDI for B2B; Telegram bot for onboarding.

### R10 — Spec storage
All marketing requirements and research live in this spec (tokenplan-marketing-comparison). No docs/, .specs/ duplication in repo root (per CLAUDE.md folder ban).

### R11 — Marketing pipeline uses original GitHub repos as references (no reinventing)
Marketing production/review pipeline MUST reuse the original GitHub repositories found as references, not reinvent equivalent frameworks: unicorn-marketers/red-team (persona-variant matrix, 3-tier adversary roster, 5-phase workflow, Promise-Proof Auditor, Objection-Stack Mapper, Decision-Moment Walkthrough, kill_score); coreyhaines31/marketingskills → skills/cro/SKILL.md (value-prop clarity in 5s, headline, CTA value-not-action, trust signals, objection handling, friction, single CTA, message match); coreyhaines31/marketingskills → skills/copywriting/SKILL.md (clarity over cleverness, specificity, swap-test, claims must be supportable, diagnosis A/B/C). Any custom framework must be justified against these originals; default is reuse.

### R12 — Orphan-promise closure
Every marketing promise MUST have a proof on the page or be removed. Recorded resolutions (final unless owner overrides): "без иностранной карты и VPN": proof = helper/aggregator site is accessible and works without VPN (verified) — no further proof required, do NOT re-litigate. "500 млн vs ≈170 млн напрямую": proof = verified against official DeepSeek peak pricing ($0.058692/1M coding-agent profile → ≈170 млн на $10); copy corrected from 168 млн to ≈170 млн. Resolved. "публичный счётчик токенов": proof = screenshot/demo of the meter; if unavailable, rephrase as "учёт токенов" without "публичный". "совместимость с Claude Code/Codex CLI/OpenCode/Cursor/Cline": proof = ready config + 2-minute setup tutorial.

### R13 — Pipeline design validation before implementation
Pipeline design (phases, adversary roster, kill_score thresholds, CRO checks) MUST be validated (owner review + dry-run on one variant) before applying to all variants or integrating into landing-spec.html. No implementation before validation.

### R14 — No re-litigation of recorded items
Items recorded in the orphan-promise register and decisions in DESIGN.md are final unless the owner explicitly overrides. Re-raising a resolved item (e.g. "VPN proof") in a later session is forbidden; cite the register instead.
