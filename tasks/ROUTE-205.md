# ROUTE-205

Статус: **Выполнена** (2026-11-15, ветка `feature/ai-routing`).

Приоритет P0.

## Объём по ТЗ

Dry-run simulator API/UI.

## Зависимости

ROUTE-204

## Приёмка

Проектный endpoint валидирует тело, объясняет то же решение и не стартует run, агента или Git operations.

## Результат

Симулятор выбора — API и UI поверх готового роутера, без нового механизма принятия решений:

- **Контракт** (`packages/contract/src/routing.ts`) — общие схемы routing-слоя переехали в `packages/contract`: классы риска и классификация (ROUTE-202), словари квоты (ROUTE-207), policy-trace и резолюция политики (ROUTE-203), запись решения и её кандидаты (ROUTE-204), плюс новые `routingSimulateRequestSchema` / `routingSimulationSchema`. Сервисные модули (`routing/task-classifier.ts`, `routing/quota-observations.ts`, `routing/policy.ts`, `routing/router.ts`) ре-экспортируют прежние имена, поэтому существующие импорты и вызовы не меняются; определение теперь одно, и HTTP-поверхность не может описать запись решения, которую роутер не производит;
- **Симулятор** (`packages/cezar/src/routing/simulator.ts`) — чистая функция над теми же фактами, что и живая очередь: реестр возможностей (ROUTE-201), rule-based классификация текста (ROUTE-202), резолюция политики (ROUTE-203), наблюдения квоты (ROUTE-207) и `routeTask` (ROUTE-204). Ответ — **тот же** decision, что дал бы роутер: симулятор не имеет собственного правила выбора, поэтому предпросмотр и очередь не могут разойтись. Ничего не пишет: журнал решений — история состоявшихся решений, и симуляция не дописывает в него запись;
- **Endpoint** (`packages/cezar/src/server/routing-routes.ts`) — `POST /api/v1/routing/simulate` и его проектное зеркало `/api/v1/p/:projectId/routing/simulate` (таблица проекта, поэтому три написания отвечают одинаково — `route-parity.test.ts`). Тело валидируется middleware-схемой (никакой разбор в обработчике), ответ — контрактная схема. Доступность бэкендов берётся из тёплого кэша health, квота — из уже сохранённых на этой машине окон usage (новое чтение `latestUsageWindowsFor` в `workspace/usage-windows.ts` ищет по локации аккаунта, а не по точному identity: для удержания нужен точный, для показа достаточно локации). Роут не создаёт run, не запускает агента и не делает git-операций — в тесте менеджер падает, если его позвали, и после запроса в сторе нет ни одной задачи;
- **UI** (`packages/web/src/routes/routing-simulator.tsx`) — карточка «Routing preview» под композером новой задачи (спека §11.2 — предварительная классификация показывает рекомендованного агента и «почему»): кнопка Simulate, выбранный бэкенд и стратегия, риск-класс, причины роутера, список рассмотренных бэкендов с причиной отсева. Ответ «routing выключен» показывается как ответ, а не как ошибка; копирайт — английский (en/ru примитивы — OPS-802).

Стратегия в теле запроса трактуется как стратегия самой задачи (TASK-101): явная Auto-стратегия включает auto для этой задачи (слой 5 политики), поэтому предпросмотр показывает ровно то, что решил бы Auto-такой-задачи.

Обратная совместимость: новых `CEZ_*` нет, существующие маршруты и ответы не изменены; изменён только внутренний источник определений routing-схем (публичные имена и их значения прежние), добавлена одна запись в инвентарь `BACKWARD_COMPATIBILITY.md` §2 и один новый маршрут.

## Проверки

- `npm test -- packages/cezar/src/routing/simulator.test.ts packages/cezar/src/server/routing-simulate-api.test.ts` — 10/10 (ответ симулятора байт-в-байт равен прямому `routeTask`; blocked при пустом поле; passthrough с причиной при выключенном routing; детерминизм; риск-override; шаговый override; валидация тела 400; объяснение с version и ≥3 reasons; ни одного run и ни одного вызова менеджера).
- `npm test -- packages/cezar/src/routing packages/cezar/src/server/routing-simulate-api.test.ts packages/cezar/src/server/contract-parity.routing.test.ts packages/cezar/src/server/typed-bodies.test.ts packages/cezar/src/server/contract-parity.test.ts` — 111/111 (соседние модули ROUTE-201..207, parity контракта и типизированные тела не задеты).
- `npm test -- packages/cezar/src/server/route-parity.test.ts packages/cezar/src/server/bc-route-inventory.test.ts` — 20/20 (три написания `/routing/simulate` отвечают одинаково; маршрут в инвентаре §2).
- `npm test -- packages/cezar/src/server/versioned-surface.test.ts packages/cezar/src/server/api-types.test.ts packages/cezar/src/server/request-validation.test.ts packages/cezar/src/server/query-repeat-parity.test.ts packages/cezar/src/server/typed-client.test.ts packages/cezar/src/data-gitignore.test.ts` — 47/47.
- `npm test -- packages/web/src/routes/routing-simulator.test.tsx` — 5/5; `npm test -- packages/web/src/routes/new-task.test.tsx` — 143/143 (карточка предпросмотра не утяжеляет композер: время набора тестов 78 с против 81 с на базовой версии).
- `npm run typecheck` — пройден; `npm run test:unit` — 51/51; `npm run build` — пройден (`check:pack ok`).

Не выполнялось: полный `npm test` и `npm run test:package` — по условию задачи запускались только новые и затронутые наборы.
