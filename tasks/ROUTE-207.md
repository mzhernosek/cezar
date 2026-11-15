# ROUTE-207

Статус: **Выполнена** (2026-11-15, ветка `feature/ai-routing`).

Приоритет P0.

## Объём по ТЗ

Quota observations и ненадёжные/неизвестные источники с маркировкой.

## Зависимости

ROUTE-201

## Приёмка

Fixtures отличают throttled, exhausted и auth error, покрывают сброс окна и unknown без чисел.

## Результат

Модуль `packages/cezar/src/routing/quota-observations.ts` (`observeQuota`, `observeQuotaFromError`, `observeQuotaFromWindows`, `quotaWindowReset`): наблюдения квот над существующими механизмами, без новых классификаций и без выдуманных чисел:

- throttled / exhausted / auth — из `core/usage-limit.ts` (`isUsageExhaustion`, `isUsageLimitMessage`, `parseUsageLimit`) и `core/agent-failure-class.ts` (`classifyAgentFailure`) — тех же классификаторов, на которых работают fallback (спека 2026-10-20) и auto-resume;
- сброс окна — `resetAt` из парсера (маркер Claude → `confirmed`, проза → `reported`); исчерпание без разбираемого reset остаётся валидным наблюдением без выдуманного окна;
- reported-окна — контрактный `UsageWindowsSnapshot` через `isUsageWindowBlocking` (`workspace/usage-windows.ts`); `usedPercent` переносится только когда провайдер его сам сообщил (source `usage-windows`);
- неизвестный источник — явное `unknown` (source `none`/`usage-windows`, reliability `unknown`) без каких-либо чисел.

Каждое наблюдение несёт `source` и `reliability` для журнала решения (ROUTE-204) и допуска аккаунта (ROUTE-206). Модуль чистый: время инъецируется, I/O нет.

## Проверки

- `npm test -- packages/cezar/src/routing/quota-observations.test.ts` — 12/12 (fixtures: claude-marker reset, exhaustion без reset, throttle с reset, auth, нерелевантная ошибка, unknown-окно и отсутствие наблюдений — без чисел; сброс окна через `quotaWindowReset`).
- `npm test -- packages/cezar/src/routing` — 70/70 (соседние модули не задеты).
- `npm run typecheck` — пройден.
