# ROUTE-204

Статус: **Выполнена** (2026-11-15, ветка `feature/ai-routing`).

Приоритет P0.

## Объём по ТЗ

Deterministic router + explanation + journal.

## Зависимости

ROUTE-201/202/203/207

## Приёмка

Смена порядка кандидатов не меняет победителя, отсутствующий кандидат блокирует Auto, решение сохраняет version и reasons.

## Результат

Модули `packages/cezar/src/routing/router.ts` (`routeTask`, `routingDecisionSchema`, `ROUTER_POLICY_VERSION`, `STRATEGY_WEIGHTS`) и `routing/decision-journal.ts` (`appendRoutingDecision`, `readRoutingDecisions`): детерминированный выбор бэкенда для Auto-задач по форме FR-203, без новых механизмов и без выдуманных измерений:

- допуск — из существующих фактов: доступность CLI из реестра возможностей (ROUTE-201), квота из наблюдений (ROUTE-207) — `auth` исключает, throttled/exhausted допускаются только после сброса окна (`quotaWindowReset`), опциональные allow/deny-списки; каждое исключение поименовано в записи (`excluded[].reason`), тихих отбросов нет;
- ранжирование — четыре фактора (cost, reliability, latency — измерения вызывающего, absence = нейтральные 0.5; quotaHeadroom — из reported `usedPercent`), веса — версионируемая политика стратегии (economy/balanced/quality/custom, переопределяемая на вызове); сортировка идёт только по содержимому — score, затем собственный ключ кандидата (backend/account/model) — порядок входного массива никогда не читается;
- workflow override (ROUTE-203) сужает поле до бэкенда шага; если тот не может работать — blocked, а не тихая подмена другим бэкендом;
- ноль допустимых кандидатов — явный исход `blocked` с `NO_ELIGIBLE_AGENT` и диагнозом, не silent failure; manual/disabled/error-резолюции проходят насквозь (passthrough) прежним путём;
- запись решения несёт `version` (`ROUTER_POLICY_VERSION`), `reasons` (≥3 фактора: доступность с версией, квота с source/reliability, разбор оценки с весами политики, место в ранжировании, risk class, model lock / override) и `policyTrace`; без текста задачи и секретов;
- журнал — append-only NDJSON `.ai/cezar/routing-decisions.ndjson` (zod-валидация записи, битые строки пропускаются при чтении, отказ I/O деградирует в отсутствие записи, никогда не бросает); файл добавлен в `DATA_GITIGNORE_ENTRIES`.

Обратная совместимость: новых HTTP-роутов и `CEZ_*` нет; `manual`/выключенный routing работают как раньше; в `quota-observations.ts` типы `QuotaState`/`QuotaSource`/`QuotaReliability` пере-exported через zod-схемы (те же объединения, одно определение). Подключение к очереди — ROUTE-206, симулятор и endpoint — ROUTE-205.

## Проверки

- `npm test -- packages/cezar/src/routing/router.test.ts packages/cezar/src/routing/decision-journal.test.ts` — 28/28 (перестановки кандидатов дают байт-идентичное решение; тай-брейк по ключу; пустое/полностью исключённое поле → blocked с `NO_ELIGIBLE_AGENT`; version + ≥3 reasons; пропускная квоты по `resetAt`; override-сужение и blocked при недоступном шаге; веса стратегий; round-trip журнала, битые строки, лимит, отказ записи невалидной записи, деградация I/O).
- `npm test -- packages/cezar/src/routing packages/cezar/src/data-gitignore.test.ts` — 107/107 (соседние модули ROUTE-201..207 и gitignore-гвард не задеты).
- `npm run typecheck` — пройден.
