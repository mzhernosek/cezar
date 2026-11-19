# TASK-106

Приоритет P1.

Статус: **Выполнена**.

## Объём по ТЗ

AI planner для декомпозиции и подтверждения плана.

## Зависимости

TASK-104

## Приёмка

План из planChain требует утверждения. Повтор подтверждения не дублирует dispatch; child cap соблюдается.

## Результат

Декомпозиция поверх существующего `planChain` (spec 008) и child dispatch (spec 2026-09-10-dispatch), без автозапуска детей:

- `POST /api/v1/plan/decompose` — вызывает `planChain`, мапит agent-шаги в proposed children (scope, sequential `dependsOn`, check → success criteria) и возвращает `planId`; **не** создаёт runs.
- `POST /api/v1/runs/:id/plan/approve` — единственный путь dispatch детей; тот же `CEZ_DISPATCH=0` gate; идёт через `RunManager.dispatch()` (worktree, budget, in-flight cap).
- Повтор approve того же `planId` переиспользует run ids (нет дублей); при полном in-flight cap — `capped: true`, без обхода потолка.
- Sibling deps пишутся в `taskMetadata.dependencies` (TASK-104); циклы и чужой `planId` — 409.
- На родителе аддитивно `dispatch.approvedPlan`.

## Проверки

19 ноября 2026, ветка `feature/ai-routing`:

- `npm test -- packages/cezar/src/planner-decompose.test.ts packages/cezar/src/workflows/plan-approve.test.ts packages/cezar/src/server/plan-decompose-api.test.ts` — 13/13.
- `npm run typecheck -w @open-mercato/cezar-contract -w @open-mercato/cezar` — успешно.
- Полные `npm test`, `npm run test:unit`, `npm run build`, `npm run test:package` не запускались по прямому ограничению задачи запускать только добавленные новые тесты.
