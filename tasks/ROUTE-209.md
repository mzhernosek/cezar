# ROUTE-209

Статус: **Выполнена** (2026-11-25, ветка `feature/ai-routing`).

Приоритет P1.

## Объём по ТЗ

Per-account/project/task soft/hard budget + no paid overage default.

## Зависимости

ROUTE-206/207

## Приёмка

Конкурентные дети соблюдают cap. Paid overage требует явной политики.

## Результат

Добавлена политика расходов `routing.budgets` (ROUTE-209 / FR-205) поверх существующих механизмов dispatch и очереди:

- **Контракт**: `routingBudgetsSchema` / `routingBudgetCapSchema` в `packages/contract/src/routing.ts` — soft/hard USD на task/account/project и `paidOverage` (по умолчанию OFF). `queueWaitReason.kind: 'budget-cap'` для блокировки очереди.
- **Чистый модуль** `routing/budget-policy.ts`: `admitBudget`, `committedSpendUsd` / `sumCommittedSpendUsd` (резерв in-flight как у `remainingBudgetUsd`), `mergeRoutingBudgets`, `resolveTaskHardBudgetUsd`, `paidOverageEnabled`.
- **Task hard**: при создании run сидируется `dispatch.budgetUsd` из `taskUsd.hard` (явный бюджет клампится, пока overage off). Soft не паркует.
- **Account/project hard**: gate в `pump`/`startable` и `applyQueueReasons` рядом с account-cap; конкурентные резервации уже в committed spend.
- **Concurrent children**: существующий carve + pin-тест, что два in-flight ребёнка резервируют потолки и не оставляют места на overspend.
- **Paid overage**: только `paidOverage: true` пропускает past hard; иначе hard refuse.
- **Settings → Routing**: soft/hard поля и переключатель paid overage (default off); en/ru строки; `docs/reference.md`.

## Проверки

- `npm test -- packages/cezar/src/routing/budget-policy.test.ts packages/cezar/src/routing/policy.test.ts packages/cezar/src/server/routing-ux-api.test.ts packages/web/src/lib/queue-wait-label.test.ts packages/web/src/routes/settings/routing-section.test.tsx` — 58/58.
- `npm run typecheck` — пройден.
- Полный `npm test` / `test:unit` / `build` / `test:package` — не запускались (ограничение чата: только новые/затронутые тесты).
