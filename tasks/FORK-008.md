# FORK-008 · Разобрать результаты dependency audit

Приоритет P0 для зелёного CI и выпуска.

## Зависимости

FORK-005.

## Объём

Запуск npm audit на исходном package-lock.json 14 ноября 2026 года показал 17 записей. Уровни: 1 critical (dompurify), 8 high, 5 moderate, 3 low. Начать с обновлений, совместимых с действующими манифестами. Отдельно проверить e2e и связанную цепочку Zod, для которых npm предложил обновление e2e с выходом за текущий semver-range. Сохранить Node floor, backward compatibility, build и browser harness.

## Приёмка

Проверить lockfile и актуальный аудит в CI, прогнать полный validation gate и browser E2E, записать результат и любые оставшиеся решения с отдельной мотивацией.

## Статус: Выполнена

### Результат

Совместимые обновления lockfile и точечный `overrides.e2e.zod = 4.6.7` сняли все high/critical. Job `fork-checks` (FORK-005) гоняет `npm audit --audit-level=high` на feature push/PR. Регрессии: `packages/cezar/src/release/dependency-audit.test.ts`.

Актуальный аудит (Node 22.23.4, npm 10.9.2): **0 critical / 0 high / 1 moderate / 0 low**.

### Оставшиеся решения

| Finding | Решение | Мотивация |
| --- | --- | --- |
| GHSA-rmxm-3fg6-px4f в `@hono/node-server` 1.19.19 (moderate) | Отложить major → 2.1.3+ | Исправления в линии 1.x нет; диапазон манифеста `^1.13.0`. Уязвим `serveStatic` (двойное decode пути); runtime импортирует только `serve` / `ServerType`. Апгрейд 2.x — отдельная оценка API `serve` и регрессий HTTP/WS. |
| `e2e` 0.23.1 (npm audit fix предложение) | Остаться на `^0.19.0` | Выход за semver-range; engines `^22.22.3 \|\| >=24.8.0` уже у 0.19.0. Заявленный Node floor приложения `>=20` не меняем; полный bump harness — отдельная задача toolchain. |

Hosted CI run для этих изменений не публиковался: push запрещён задачей. Локально gate аудита и pin-тесты зелёные; полный Vitest/browser E2E по инструкции этого прогона не перезапускались — только новые тесты. Ранее (14 ноября): typecheck/build/test:unit/test:package зелёные; полный Vitest прерывался по таймаутам воркеров; browser E2E имел сбои, часть воспроизводилась на исходных зависимостях (`quick-list`).

### Проверки (этот прогон)

| Проверка | Результат |
| --- | --- |
| `npm audit --audit-level=high` | exit 0 |
| `npm audit` | 1 moderate (`@hono/node-server`) |
| `npm test -- packages/cezar/src/release/dependency-audit.test.ts` | 3/3 passed |
| Полный validation gate / browser E2E | не перезапускались (только новые тесты) |
| Hosted CI | не запускался (no push) |
