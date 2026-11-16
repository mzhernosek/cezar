# ROUTE-206

Статус: **Выполнена** (2026-11-16, ветка `feature/ai-routing`).

Приоритет P0.

## Объём по ТЗ

Account-level concurrency and availability/cooldown.

## Зависимости

ROUTE-201/204/207, TASK-104

## Приёмка

Слот резервируется в существующей очереди. Конкурентный старт и restart не превышают cap, cooldown истекает и очередь продвигается.

## Результат

Маршрутизация подключена к существующей очереди `RunManager` (`workflows/run.ts`):

- **Слот в существующей очереди**: новый проход `routeQueuedTasks()` в `pump()` маршрутизирует Auto-задачу при dequeue — классификация (ROUTE-202), реестр (ROUTE-201) через инжектируемый `routingProbes` (в проде — тёплый health-кэш сервера), квоты из сохранённых окон (ROUTE-207, общий `routing/live-facts.ts` с симулятором). Решение журналируется (ROUTE-204) и персистится на записи (`routingDecision`, новое optional-поле контракта `runRoutingOutcomeSchema`) — queued-запись с `runner`/`agentProfile` и есть резерв слота; restart перечитывает её, не принимая решение заново (журнал не дублируется).
- **Cap по аккаунту**: конфиг `routing.concurrency` (`{"claude": 2, "claude:work": 1}`) в `~/.cezar/config.json` / `.ai/cezar/config.json`, проект переопределяет global по ключу; отсутствие — без cap (zero-config, поведение прежнее). Чистый модуль `routing/account-admission.ts` (`accountCapFor`/`admitAccount`/`cooldownRetryAt`). Занятость считается workspace-wide через новый `WorkspaceSemaphore.accountOccupancy()` (активные + `starting`, waiting/monitoring исключены как в `busySlots`), поэтому конкурентный старт в одном sweep и restart recovery не превышают cap. При отказе задача остаётся queued с `queueWaitReason: account-cap` (новый kind + label в cockpit); при освобождении слота обычный `release()` продвигает очередь.
- **Cooldown**: когда все доступные кандидаты в quota-cooldown с известным `resetAt`, задача остаётся queued с `blockedUntil` и `queueWaitReason: usage-reset`; `armHoldExpiry` будит очередь на истечении, проход перепроверяет факты и запускает задачу. Постоянный блок (нет CLI/auth) — громкий fail `NO_ELIGIBLE_AGENT`, а не вечное ожидание (FR-203 markBlocked).

Проводка: `routingProbes` через `ProjectContexts` (оба места сборки в `server.ts`); Manual/disabled — прежний путь (тест на это есть). `docs/reference.md` описывает `routing.concurrency`.

## Проверки

- `npm run typecheck` — пройден.
- `npm test` по затронутым пакетам (по указанию в чате полный прогон не выполнялся): `src/routing/*`, `workflows/routing-queue.test.ts` (6 новых), `workflows/deferred-queue.test.ts`, `workflows/task-dependency-queue.test.ts`, `workspace/semaphore.test.ts`, `runs/store.test.ts`, `web queue-wait-label.test.ts` — 355/355 прошли; `server/contract-parity.routing`, `routing-simulate-api`, `typed-bodies` — 5/5.
- `npm run test:unit` — 51/51 прошли.
- `npm run build` / `npm run test:package` — не запускались (ограничение чата: только проверки затронутого).
