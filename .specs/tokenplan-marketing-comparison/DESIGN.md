# Tokenplan marketing strategy: DeepSeek 1017 vs GPT-6.1 Terra (Russian market)

Status: DRAFT for owner review
Spec: tokenplan-marketing-comparison
Date: December 2026

## 1. Цель

Сделать лендинг и сопровождающие материалы, которые:
- честно сравнивают DeepSeek V4.1 Flash 1017 (модель Tokenplan) с GPT-6.1 Terra;
- продают пакет 990 RUB / 500M токенов / 30 дней российской аудитории;
- выделяют Tokenplan на фоне легальных RUB-агрегаторов и сегмента перепродажи;
- не используют запрещённые приёмы (cost-per-task, смешение бенчмарков без источника, выдуманные SWE-bench/LiveCodeBench).

## 2. Аудитории

1. Инди-разработчики и соло-фаундеры (B2C). Платят своими деньгами, используют Claude Code / Codex CLI / OpenCode / Cursor / Cline. Устали от VPN и иностранных карт, хотят предсказуемую цену.
2. Команды и агентства (B2B SMB). Нужны инвойсы/УПД/ЭДО, rps, несколько ключей, контроль расходов.
3. Telegram-аудитория. Быстрый старт, оплата СБП, без личного кабинета.
4. Пользователи флагманов через ресейл (Claude/GPT). Ищут легальный доступ к "умным" моделям за рубли. Tokenplan не продаёт Claude/GPT напрямую, но предлагает DeepSeek как рабочую альтернативу для кода.

## 3. Позиционирование

"Прозрачный пакет токенов DeepSeek 1017 для кодинг-агентов: цена за 1M по каждой модели, публичный счётчик, rps и срок — без Caps, без 'скидок 95%', без VPN."

Опоры: легальность, рубли, документы, прозрачность, совместимость с харнесами, открытые веса (доверие, нет vendor lock-in).

## 4. Ключевые сообщения

- Паритет по задачам в терминале: 49,5% у обеих моделей (Vals AI, Terminal-Bench 4.0).
- Открытые веса FP8/FP4 на Hugging Face — нет vendor lock-in, можно запустить у себя.
- Контекст 1 млн vs 272 тыс.
- 990 RUB / 500 млн на 30 дней, оплата картой/СБП, без иностранной карты и VPN.
- Прозрачность: счётчик, цена/1M, rps, срок.
- Совместимость: Claude Code, Codex CLI, OpenCode, Cursor, Cline через base_url + ключ.

## 5. Дифференциаторы (проверяемые)

1. Публичный токен-счётчик + цена/1M по модели + rps + срок.
2. Легальные рубли, документы (УПД/ЭДО) для B2B.
3. Совместимость с харнесами из коробки (готовые конфиги).
4. Открытые веса — возможность уйти/запустить самим (доверие).
5. Предсказуемая цена пакета, без почасовых скачков.

## 6. Чего НЕ утверждать

- Лучше Terra по Terminal-Bench Max (AA: 55,6% vs 33,8% — Terra впереди).
- SWE-bench / LiveCodeBench для DeepSeek (их нет).
- Смешение AA Max (33,8%) и Vals (49,5%) без пометки источника.
- Cost-per-task ("в 8 раз больше попыток") — пакетная подписка, не полная цена API.
- Открытые веса как "бесплатно" — лицензия DeepSeek.
- "Без ограничений" — rps и лимиты есть, показываем честно.

## 7. Боли аудитории и ответы

- Caps и внутренние валюты (BotHub) — непонятно сколько реально потрачено → публичный счётчик.
- "Скидка 95%" = цена кэша, а не реальная (AITunnel) → цена/1M по модели.
- Двойная оплата: подписка + генерации (VseGPT) → один пакет, всё включено.
- Гейтинг моделей по тарифу, 1 rps, почасовые цены → фиксированный пакет, честный rps.
- VPN, иностранные карты, нет документов для юрлиц → рубли, СБП, УПД/ЭДО.
- Бан-риск ресейла/shared аккаунтов → легальный доступ по ключу.

## 8. Конкурентная рамка (РФ-рынок)

Легальные агрегаторы: ProxyAPI, Polza, AITunnel, GPTunnel, VseGPT, NeuralDeep, Koda, Timeweb, RouterAPI, RuAPI, LiteAI, provod.ai, BotHub, RouterAI.

Tokenplan не конкурирует по количеству моделей (у агрегаторов 100-500). Конкурирует по прозрачности и предсказуемости для одного флагманского кодинг-модели.

Ресейл: GPTSubs, podpiska.org, claudich.dev, посредники 10-20%, маркетплейсы. Tokenplan — легальная альтернатива с документами, но не продаёт Claude/GPT. Позиция: "если нужен Claude/GPT — мы не ваши; если нужен рабочий кодинг за рубли с прозрачным счётчиком — мы ваши."

## 9. Каналы и тактика

- Лендинг (секция сравнения) — основной.
- Telegram-бот — онбординг и покупка.
- Технические сообщества: Хабр, Telegram-каналы про AI-кодинг, YouTube.
- B2B: холодный outreach агентствам/студиям, партнёрства с курсами/школами.
- Контент: бенчмарк-цитаты с источниками, кейсы "как запустить Claude Code с Tokenplan", видео "настройка за 2 минуты".

## 10. Упаковка и цены

- Базовый: 990 RUB / 500 млн / 30 дней.
- Расширенный: 2 990 RUB / 1,5 млрд / 30 дней.
- Оплата: карта РФ, СБП; B2B — инвойс, УПД/ЭДО; опционально "Долями".
- На лендинге: показывать rps и лимиты честно.

## 11. Контент-правила (цитирование)

- Каждая цифра бенчмарка с источником (Vals AI / AA / vendor) и датой.
- Terminal-Bench: всегда указывать источник в скобках.
- Не публиковать SWE-bench/LiveCodeBench для DeepSeek.
- Цены — официальные прайсы с датой.
- Cost-per-task фрейминг запрещён.

## 12. YouTube-углы (из ресерча)

- Паритет: "Vals AI: 49,5% у обеих на Terminal-Bench 4.0" — короткое видео.
- "Как подключить Claude Code / Codex CLI / OpenCode к Tokenplan за 2 минуты" — туториал.
- Разбор РФ-рынка: "почему 95% скидка — это цена кэша" — образовательный.
- Открытые веса vs vendor lock-in.
- Не использовать cost-per-task ("8x больше задач") — запрещено.

## 13. Следующие шаги

1. Владелец выбирает один из 3 вариантов лендинга (или утверждает стратегию и просит новые варианты).
2. Интегрировать выбранный вариант в landing-spec.html.
3. Добавить туториал-видео и B2B-страницу.
4. Коммит и PR.

## 14. Метрики успеха

- Конверсия лендинга в оплату.
- Доля пользователей, подключивших харнес (по логам base_url).
- Retention 30 дней.
- B2B-запросы (инвойсы).
- Отзывы про прозрачность.

## Marketing pipeline (validated design)

Reuse originals, do not reinvent:
- Adversarial review: unicorn-marketers/red-team (persona-variant matrix, 3-tier roster, 5-phase workflow, kill_score).
- CRO: coreyhaines31/marketingskills → skills/cro/SKILL.md.
- Copywriting: coreyhaines31/marketingskills → skills/copywriting/SKILL.md.

Phases (from red-team, adapted):
1. PHASE 0 DETECT — domain + brand + context brief (non-negotiable).
2. PHASE 1 ROSTER — load adversaries + brand files; select 3-6 persona×variant combos.
3. PHASE 2 ATTACK — parallel subagents in isolation: Tier A persona-variant, Tier B (Promise-Proof Auditor, Objection-Stack Mapper, Decision-Moment Walkthrough), Tier C hard-rule safety net.
4. PHASE 3 SYNTHESIZE — MAX severity per issue, P0/P1/P2, kill_score = % promises lacking proof.
5. PHASE 4 SELF-CHECK — anti-sycophancy scrub.
6. PHASE 5 (optional loop) — apply fixes → re-attack with fresh adversaries → compare kill scores.

CRO checks (from marketingskills/cro): value-prop clarity in 5s, headline specificity, CTA value-not-action, trust signals, objection handling, friction, single CTA, message match.
Copywriting checks (from marketingskills/copywriting): clarity over cleverness, specificity, swap-test, claims supportable (decline + name unlock), diagnosis A/B/C.

Validation gate (R13): design reviewed by owner + dry-run on one variant before applying to all.

## Orphan-promise register (final unless owner overrides)

| Promise | Proof / resolution | Status |
|---|---|---|
| без иностранной карты и VPN | сайт-помощник (Tokenplan) работает без VPN — проверено; оплата картой РФ/СБП | Resolved |
| 500 млн vs ≈170 млн напрямую | расчёт по официальным ценам DeepSeek для coding-agent профиля (peak: $0.058692/1M → ≈170 млн на $10) | Resolved (verified) |
| публичный счётчик токенов | скриншот/демо счётчика; если недоступен — переформулировать как «учёт токенов» | Resolved-or-rephrase |
| совместимость с Claude Code/Codex CLI/OpenCode/Cursor/Cline | готовый конфиг + туториал «2 минуты» | Resolved-with-config |


## Verification: "500 млн vs ≈170 млн напрямую" (R12)

Official DeepSeek pricing (api-docs.deepseek.com, verified Dec 2026):
- Peak: cache hit $0.006, cache miss $0.30, output $1.20 per 1M.
- Off-peak: cache hit $0.003, cache miss $0.15, output $0.60 per 1M.

Coding-agent profile (98% input, 2% output, 90% cache hit):
- Cost per 1M (peak) = 0.882×0.006 + 0.098×0.30 + 0.02×1.20 = $0.058692.
- $10 → 10 / 0.058692 = ≈170.4M tokens (peak).
- $10 → 10 / 0.029346 = ≈340.8M tokens (off-peak).

Conclusion: "$10 buys ≈170M tokens at peak" (was "168 млн" — rounded down, now corrected to ≈170 млн). Variant copy updated. Off-peak gives ≈341M (not used in copy, noted for transparency).

Register update: "500 млн vs 168 млн напрямую" → resolved: ≈170 млн at peak, copy corrected. Status: Resolved.
