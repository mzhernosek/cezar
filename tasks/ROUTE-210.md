# ROUTE-210

Статус: **Выполнена** (2026-11-25, ветка `feature/ai-routing`).

Приоритет P1.

## Объём по ТЗ

Metrics-based routing recommendations and cost-of-accepted-task reports.

## Зависимости

ROUTE-209, OPS-803

## Приёмка

Объяснены источник затрат и пропуски; повтор события не дублирует расчёт принятой задачи.

## Результат

Добавлены детерминированные метрики исходов и отчёт cost-of-accepted (ROUTE-210) поверх OPS-803 / роутера:

- **Outcome observations** (`routing/outcome-observations.ts`): из accepted/failed run rows строит 0..1 факторы `cost` / `reliability` / `latency` (нейтраль при недостатке данных; skips названы). `OUTCOME_METRICS_VERSION = 1`.
- **Live wiring**: `readOutcomeObservations` в `live-facts.ts` — очередь (`RunManager`) и `POST /routing/simulate` читают одни и те же observations; explanation помечает `accepted-run history`.
- **Accepted-cost report** (`ops/accepted-cost.ts` + `acceptedCosts` в `analyticsReportSchema`): источник `run-record` (`run.costUsd` / `steps[].costUsd`), skips (`not_accepted`, `missing_cost`, `duplicate_event`, …). `foldAcceptedCostEvents` — повтор `eventId` не увеличивает сумму.
- **Экспорт CSV** включает секции `acceptedCosts` / skips.

## Проверки

- `npm test -- packages/cezar/src/ops/accepted-cost.test.ts packages/cezar/src/routing/outcome-observations.test.ts packages/cezar/src/ops/analytics.test.ts packages/cezar/src/server/analytics-api.test.ts packages/cezar/src/routing/simulator.test.ts packages/cezar/src/routing/router.test.ts` — 53/53.
- `npm run typecheck` — пройден.
- Полный `npm test` / `test:unit` / `build` / `test:package` — не запускались (ограничение чата: только новые/затронутые тесты).
