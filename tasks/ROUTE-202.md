# ROUTE-202

Статус: **Выполнена** (2026-11-15, ветка `feature/ai-routing`).

Приоритет P0.

## Объём по ТЗ

Task classifier schema, rule-based fallback, рисковые классы.

## Зависимости

TASK-101 — выполнена (метаданные задачи, коммит `468fc261`); классы риска переиспользуют закрытое множество `taskMetadata.riskOverride`.

## Приёмка

Одинаковые входы дают одинаковую rule-based оценку. Timeout и malformed response опционального классификатора возвращают deterministic fallback.

## Результат

Модуль `packages/cezar/src/routing/task-classifier.ts`:

- `classifyTaskByRules` — чистая rule-based оценка: фиксированный порядок правил, высший сработавший класс риска (`low|medium|high`, то же множество, что `taskMetadataSchema.riskOverride` из TASK-101), нераспознанная задача → консервативный `medium`; явный `riskOverride` перекрывает правила и попадает в трассировку сигналов. Без часов, случайности и I/O — одинаковый вход даёт байт-в-байт одинаковый результат (тест закрепляет).
- `classifyTask` — опциональный классификатор (модельный turn) гонится с таймаутом; timeout, throw, некорректная или «rule-shaped» malformed parse ответа дают детерминированный fallback — ровно `classifyTaskByRules(input)` — с причиной в `fallbackReason`. Классификатор может заменить ответ, но не гарантию: маршрутизация никогда не блокируется на нём. `timeoutMs <= 0` выключает классификатор вовсе.

Тесты — `packages/cezar/src/routing/task-classifier.test.ts` (14: детерминизм, классы риска, override, fallback по timeout/malformed/throw, пропуск классификатора при 0).

## Проверки

- `npm run typecheck` — пройден.
- `node_modules/vitest run packages/cezar/src/routing/task-classifier.test.ts` — 14/14 (системный `npm`/`node` в этом окружении сломаны — старый `/bin/node`; vitest запускался локальной бинарью под Node 22 из nvm, те же версии devDependency).
- Полные suites/build не запускались (ограничение чата: только новые тесты); модуль изолирован и ничего не меняет в существующих путях.
