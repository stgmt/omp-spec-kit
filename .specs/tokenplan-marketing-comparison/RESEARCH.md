# Tokenplan marketing: DeepSeek 1017 vs GPT-6.1 Terra and Russian market

## Scope

Two marketing scopes for Tokenplan (DeepSeek V4.1 Flash 1017, 990 RUB / 500M tokens / 30 days):

1. Comparison section on the landing: DeepSeek V4.1 Flash 1017 vs GPT-6.1 Terra (OpenAI). Three landing-section variants in HTML.
2. Russian market map of token plans, API proxies and subscriptions, including reseller/discount segment.

## Verified benchmark data (December 2026)

### Terminal-Bench 4.0 (terminal coding tasks)

| Model | Score | Source |
|---|---|---|
| GPT-6.1 Terra (Max) | 55.6% | Artificial Analysis / OpenRouter |
| GPT-6.1 Terra (High) | 41.9% | Artificial Analysis |
| GPT-6.1 Terra (Medium) | 32.3% | Artificial Analysis |
| GPT-6.1 Terra (non-reasoning) | 26.8% | Artificial Analysis |
| DeepSeek V4.1 Flash 1017 (Max) | 33.8% | Artificial Analysis |
| DeepSeek V4.1 Flash 1017 (Vals AI) | 49.5% | Vals AI |
| GPT-6.1 Terra (Vals AI) | 49.5% | Vals AI |
| DeepSeek V4.1 Flash 1017 (official, Claude Code harness) | 42.3% | DeepSeek release table |

Note: Vals AI shows parity (49.5% both). DeepSeek official shows 42.3% (Claude Code harness). Artificial Analysis shows 33.8% (independent, Max). OpenAI vendor claim: 50.3% (Max). Harness changes the score: 84.1% (Codex harness) to 90.6% (DeepSeek minimal harness).

### Artificial Analysis Intelligence Index v5 (aggregate)

- DeepSeek V4.1 Flash 1017 (Max): 32 (tied top open-weights with GLM-5.3; Claude Haiku 5.5 = 36)
- GPT-6.1 Terra (Max): 51
- GPT-6.1 Terra (High): 43
- GPT-6.1 Terra (Xhigh): 45

### Other benchmarks

- GDPval-AA (real-world work tasks, Elo, 220 tasks): DeepSeek V4.1 Flash 1017 = 1746 (vs DeepSeek V4.1 Flash base 1600); GPT-6.1 Terra (Max) = 48.8% (GDPval-AA percentage); Claude Sonnet 5.5 = 70.85% (Vals Index).
- DeepSWE v1.1 (mini-SWE-v2 harness): DeepSeek V4.1 Flash 1017 = 77.0 (official); no published Terra score.
- ProgramBench: DeepSeek = 29.1 (official, +8.8 over September build).
- NL2Repo-Bench: DeepSeek = 68.2 (official).
- Humanity's Last Exam (no tools): DeepSeek = 42.6 (official).
- Agents' Last Exam: GPT-6.1 Terra = 60.0% (OpenAI).
- OSWorld 2.1 (offline): GPT-6.1 Terra = 74.2% (OpenAI).
- MMMU-Pro: GPT-6.1 Terra = 85.5% (OpenAI).
- Terminal-Bench-Science 0.1: GPT-6.1 Terra (Max) = 57.6%; DeepSeek = 12.9% (AA).
- SciCode: GPT-6.1 Terra (Max) = 55.1%; DeepSeek unknown on AA.
- SWE-bench Verified / SWE-bench Pro / LiveCodeBench: DeepSeek reports none. Terra: unknown on these.

### API pricing (USD per 1M tokens)

DeepSeek V4.1 Flash 1017 (official, api-docs.deepseek.com, Nov 18 2026):
- Off-peak (Mon-Fri outside 01:00-04:00 and 06:00-10:00 UTC): input cache miss $0.15, cache hit $0.003, output $0.60.
- Peak: input cache miss $0.30, cache hit $0.006, output $1.20.
- Context 1M, max output 384K. Thinking billed as output. Concurrency 2500.

GPT-6.1 Terra (official OpenAI list, Oct 27 2026):
- Input $1.00, cached input $0.05, output $5.00 per 1M.
- Context up to 272K input (per OpenAI pricing page), max output unknown in sources.

Cost-per-task comparison (TokenCost, Oct 2026): agent month on Terra 6.1 = $480 (150M written at $1.25 + 850M read at $0.05 + $250 output). Metir AI: Terra no-caching $1.50 / 80% cached $0.74 per typical agent request.

### Cost efficiency angle

- DeepSeek off-peak output is 8.3x cheaper than Terra ($0.60 vs $5.00); cache-miss input is 6.7x cheaper ($0.15 vs $1.00); cache hit is 16.7x cheaper ($0.003 vs $0.05).
- For a coding-agent profile (98% input, 2% output, 90% cache hit) the landing already uses $0.058692 per 1M tokens for DeepSeek (peak pricing). At Terra pricing the same profile = ~$0.145 per 1M (estimate: 0.98*0.9*0.05 + 0.98*0.1*1.00 + 0.02*5.00 = 0.0441 + 0.098 + 0.10 = 0.2421; using cache hit $0.05). Recompute carefully in copy: do not publish unverified arithmetic; mark as internal estimate.
- OpenAI states Terra per-token cost is 1/10 of GPT-6 Astra.

### Where DeepSeek wins (for marketing)

1. Price per token: 6-17x cheaper depending on cache.
2. Open weights: DeepSeek V4.1 Flash 1017 weights available on Hugging Face (FP8/FP4 quantized); Terra is API-only.
3. GDPval-AA Elo for coding work tasks: 1746 vs Terra 48.8% (different scales; present as "DeepSeek leads on real-world work tasks in Elo" only if sourced).
4. Concurrency: 2500 vs OpenAI default limits (unknown in sources).
5. No peak-hour surcharge ambiguity for cached tokens; predictable.
6. Context 1M vs Terra 272K.

### Where Terra wins or parity (handle carefully)

1. Terminal-Bench 4.0 Max: 55.6% (AA) vs 33.8% (AA) — Terra leads on independent Max-effort terminal coding.
2. Vals AI shows parity at 49.5% both.
3. AA Intelligence Index: 51 vs 32 — Terra leads on aggregate intelligence.
4. Agents' Last Exam: Terra 60.0%; no DeepSeek score published.
5. OSWorld, MMMU-Pro, Terminal-Bench-Science: Terra leads; no DeepSeek scores published.
6. Terra is faster per task and cheaper per task than GPT-6 Astra/Sol (per OpenAI).

### Marketing stance (owner decision, Dec 2026)

- Tokenplan is a subscription package (990 RUB / 500M tokens / 30 days), not full-price API access. Cost-per-task framing ("8x more attempts for the same money") is misleading because no one pays full API price in practice. Do NOT use it.
- Valid angles: parity on Terminal-Bench (Vals AI 49.5% both), open weights (FP8/FP4 on Hugging Face), larger context (1M vs 272K), lower price per token in the package (1.98 RUB/1M), Russian payment (card/SBP), no VPN, transparency (meter, price/1M, rps, expiry).
- Where Terra leads (Terminal-Bench Max AA 55.6% vs 33.8%, AA index 51 vs 32, Agents' Last Exam 60%), do NOT feature; do not argue price-per-task. Respond with parity and open-weights claims only.
- Never invent SWE-bench / LiveCodeBench scores for DeepSeek (none published).
- Always cite Artificial Analysis or Vals AI or official vendor pages.

## Russian market research (December 2026)

Full table in subagent report. Summary:

### Players (legal RUB aggregators)

- NeuralDeep (neuraldeep.tech): own GPUs + upstream; Free, paid from ~1590-4900 RUB/mo; Qwen 3.6 8.93 RUB/1M input; card/SBP.
- ProxyAPI (proxyapi.ru): 500+ models, pay-as-you-go; Sonnet 5.5 from 500 RUB/1M, Opus 5.5 from 840, GPT-6.2 Sol from 420, DeepSeek V4.1 Flash from 26.1; invoices/UPD for LLC/IE.
- VseGPT (vsegpt.ru): 120+ models; Basic 199 RUB/30d, Pro 399 RUB/30d or 99 RUB/3d + tokens; 1 rps; some models Pro-only.
- BotHub (bothub.chat): Caps currency; 30k Caps free; packs from 250 RUB per 1M Caps.
- GPTunnel (gptunnel.ru): 200+ models; pay-as-you-go from 50 RUB; Claude Opus 5.5 1.2/6 RUB per 1000; discounts 5-25% by spend; min top-up 50 RUB; card/SBP/SberPay/crypto/invoices.
- RouterAPI (routerapi.ru): pay-as-you-go; Kimi K3 13.64/1136.41 RUB; min top-up 100 RUB.
- Polza AI (polza.ai): 400+ models; from 100 RUB; GPT-6 Astra from 900 RUB/1M; prices change hourly.
- AITunnel (aitunnel.ru): 288-400+ models; Claude Sonnet 5.5 400/2000 RUB; GPT-6.1 Terra 1000 RUB; DeepSeek V4.1 Flash from 3.6 RUB; "95% discount" = cache reads; min top-up 500 RUB.
- provod.ai: provider prices in RUB at CBR rate + 5% on top-up; zero token markup.
- RuAPI (ruapi.ai), LiteAI (liteai.tech), RouterAI (routerai.ru), Timeweb Cloud AI Gateway (135 RUB/1M for Terra).
- Koda (kodacode.ru): coding agent by subscription; Free, Pro 1590, Pro+ 4790, Ultra 15900 RUB/mo; RC credits.

### Reseller / discount segment

- GPTSubs (gptsubs.com): resold subscriptions activated on client account; ChatGPT from 1990 RUB/mo; SBP/card/SberPay/USDT; Telegram bot activation 1-2 min.
- podpiska.org: ChatGPT Go 569, Plus 1751, Claude Pro 2099 RUB/mo.
- claudich.dev: Telegram bot chat/API/Claude subscription; Claude Pro 2049 RUB/mo.
- Oplata Guru, PayBoy, Oplatym.ru: payment intermediaries, 10-20% commission, account stays with client.
- Marketplaces (FunPay, Plati.Market, GGSEL): ready/shared accounts, below official price, ban risk.

### Price comparison (RUB per 1M input tokens, non-cached)

- GPT-6.1 Terra: BotHub 43.38 -> Polza 57.81 -> Timeweb 135 -> AITunnel 200.
- Claude Sonnet 5.5: RouterAI 213 -> AITunnel 400 -> ProxyAPI from 500.
- Claude Opus 5.5: AITunnel 800 -> ProxyAPI from 840 -> GPTunnel 1200.
- DeepSeek V4.1 Flash: ProxyAPI from 26.1 -> Polza 46 -> AITunnel 145.

Subscriptions (RUB/mo): Tokenplan 990 for 500M = 1.98 RUB/1M; VseGPT 199-399 + tokens; ChatGPT Go 549-569 (resale); OpenCode $5-10 (~400-800); Koda Pro 1590; ChatGPT Plus official ~1600-1900, resale 1751-1990; Claude Pro official ~1700-2000 (USD 17-20), resale 2049-2099; NeuralDeep 1590-4900; Cursor Pro ~1300-1900; Koda Ultra 15900.

### Patterns

1. Two markets: legal RUB aggregators (card, SBP, invoice, UPD) vs grey resale via Telegram bots and account marketplaces.
2. Markup model: tens of percent on cheap open models, 2.5-6x on flagships; some claim 0% + 5% top-up fee; others sell below official via discounts/cache.
3. Hidden price: internal currencies (Caps), cache prices in headline ("95% discount"), double pay (subscription + generations), model gating by tier, 1 rps, hourly price changes.
4. Resale formats: activation on own account (safer, pricier) vs ready/shared account (cheaper, ban risk). Intermediaries 10-20%; ready subs ~half official price, often no guarantee.
5. Vendor dumping: Anthropic/OpenAI give $40-70 of compute for $1 in subs (SemiAnalysis estimate), so local aggregators cannot compete on flagships; their niche is RUB payment, documents, no VPN. Cursor disabled in RF Sep 2026 boosted local demand.
6. Payment: card RF and SBP everywhere; RouterAPI "Dolyami", crypto (GPTunnel, GPTSubs), invoices for B2B.

### Conclusions for Tokenplan (990 RUB / 500M)

1. 1.98 RUB/1M is far below retail; package is economical only if 500M is mostly cheap/cached tokens or pooled with limits. State which models and rps are included on the landing, or the number loses to AITunnel/ProxyAPI.
2. 990 RUB is below local coding-agent entry (Koda 1590, NeuralDeep 1590-2500) — good entry point. But "shared accounts for hundreds of RUB" and official subs at 1750-2100 stand nearby, so sell legality, meter and predictability, not just price.
3. Transparency is the main differentiator: public token meter, price per 1M per model, rps limit, expiry. Market is tired of Caps and "95% discounts".
4. Compatibility with harnesses (Claude Code, Codex CLI, OpenCode, Cursor, Cline) via base_url + key with ready configs — all aggregators already advertise this.
5. B2B package and Telegram bot cover both audiences: card, SBP, "Dolyami", invoice, UPD/EDI; crypto optional. Resale segment shows demand for Claude/GPT access that Tokenplan can serve legally via API.

## Sources

- landing-spec.html (repo): existing pricing math, mockups, copy deck.
- Artificial Analysis: artificialanalysis.ai/models/deepseek-v4-1-flash-1017, artificialanalysis.ai/evaluations/terminalbench-4-1
- OpenAI: openai.com/index/introducing-gpt-6-1-terra, developers.openai.com/api/docs/models/gpt-6.1-terra
- Vals AI: vals.ai/models/openai_gpt-6.1-terra, vals.ai/models/deepseek_deepseek-v4-1-flash-1017
- DeepSeek pricing: api-docs.deepseek.com/quick_start/pricing, imisofts.com/blog/deepseek-api-pricing
- OpenRouter: openrouter.ai/openai/gpt-6.1-terra
- Metir AI, TokenCost, NeuralTrust, Emergent, ActivePieces: GPT-6.1 Terra pricing and benchmarks
- Morph, DeepSWE, ImpossibleBench (arxiv 2610.35671): DeepSeek benchmark tables
- Russian market: neuraldeep.tech, proxyapi.ru, vsegpt.ru, bothub.chat, gptunnel.ru, routerapi.ru, polza.ai, aitunnel.ru, provod.ai, ruapi.ai, liteai.tech, routerai.ru, timeweb.cloud, kodacode.ru, gptsubs.com, podpiska.org, claudich.dev, funpay.com, plati.market
- SemiAnalysis (vendor dumping estimate), Cursor RF disable Sep 2026


## YouTube comparison videos (December 2026)

Reference list for marketing angles. Claims from video descriptions are not independently verified; cite the video, not its numbers, unless cross-checked against Artificial Analysis / Vals AI / official pricing.

| Title | Channel | URL | Angle for Tokenplan |
|---|---|---|---|
| GPT 6.1 Terra vs DeepSeek V4.1 Flash: 10-Round SHOWDOWN | Lifey Guy | https://www.youtube.com/watch?v=h8t8BwB9Hn0 | Price, coding, real-world code, speed; "real, sourced benchmarks" framing we can mirror with source labels. |
| How to Use GPT-6.1 Terra and DeepSeek V4.1 Flash 1017 in Pi | (Pi coding agent) | https://www.youtube.com/watch?v=BnP_ss8rEag | Running both models in one coding agent (DeepSeek from Ollama Cloud) — supports harness-compatibility angle. |
| GPT-6.1 Terra vs DeepSeek V4.1 Flash 1017: 78 Hidden-Grader Tests | BizFlowAI | https://www.youtube.com/watch?v=xQPTMA-xDz0 | Hidden-grader / hidden-test angle; video claims Terra used fewer agent steps (4-6 vs 7-25) and was faster (32-38s vs 89s-3m19s). Treat as video claim, not verified fact. |
| DeepSeek V4.1 Flash 1017 vs GPT-6.1 Terra compared | LLMBenchmark.ai | https://llmbenchmark.ai/compare/deepseek-v4-1-flash-1017-vs-gpt-6-1-terra | Vibe Coding Index 76.6 vs 66.8; DeepSeek 7.3x cheaper per output token ($0.683 vs $5.00); 48 shared benchmarks. Usable as sourced comparison, with source label. |
| I Tested NEW GPT-6.1 Terra on Coding. Better than Luna? | AI Coding Daily | https://www.youtube.com/watch?v=HHJRWx6eejE | Terra on Codex CLI; leaderboard methodology (model+harness). |
| I Tested NEW DeepSeek-V4.1-Flash-1017 on Coding. WOW. | AI Coding Daily | (channel AI Coding Daily) | DeepSeek on OpenCode; supports OpenCode compatibility. |
| DeepSeek V4.1 Flash 1017 First Test | Venelin Valkov | https://www.youtube.com/watch?v=9zIhlTnY4rw | DeepSeek coding/frontend/backend tests. |
| DeepSeek V4.1 Flash vs GPT-6.1 Sol: Same Tasks, 1/4 the Cost? | 加菲_barista | https://www.youtube.com/watch?v=TTQGgKp99Vo | Small practical comparison; cost-per-task framing we must NOT reuse (owner decision). |

Takeaway: public conversation frames Terra as "faster/steadier per task" and DeepSeek as "cheaper per token / open weights". Our stance stays on parity (Vals AI 49.5%) + open weights + context + transparency; we do not argue per-task cost.

## GitHub references (marketing pipeline)

- unicorn-marketers/red-team — adversarial landing-page review skill (persona-variant matrix, 3-tier roster, 5-phase workflow, kill_score). https://github.com/unicorn-marketers/red-team
- coreyhaines31/marketingskills — marketing skills for Claude Code/agents (CRO, copywriting, etc.). https://github.com/coreyhaines31/marketingskills
  - skills/cro/SKILL.md — CRO framework.
  - skills/copywriting/SKILL.md — copywriting principles.
Reuse these originals; do not reinvent.
