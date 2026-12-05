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
