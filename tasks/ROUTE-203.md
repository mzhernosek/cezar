# ROUTE-203

Статус: **Выполнена** (2026-11-15, ветка `feature/ai-routing`).

Приоритет P0.

## Объём по ТЗ

Strategies economy/balanced/quality/manual и policy precedence.

## Зависимости

TASK-101 — выполнена (метаданные задач, коммит `468fc261`): словарь стратегий переиспользован из контракта (`taskMetadataSchema.strategy`), тип выведен, не переобъявлен.
ROUTE-201 — выполнена (реестр возможностей, коммит `984b23cd`): резолвер чи́тает её в ROUTE-204, здесь не дублирует.

## Приёмка

Табличные тесты проверяют global/project/task precedence, workflow override, model lock и отключённый путь.

## Результат

Модуль `packages/cezar/src/routing/policy.ts`:

- `resolveRoutingPolicy` — чистая функция (без часов, случайности и I/O) над слоями `env / global / project / task / workflow / modelsLocked`; возвращает дискриминированный результат `disabled | manual | auto | error` с трассировкой (`PolicyTraceEntry[]`) для объяснения UX-601 и симулятора ROUTE-205. Приоритет — по порядку ТЗ FR-202: safety (`CEZ_ROUTING=0` — жёсткий выключатель) > admin (явный `enabled: false` в глобальном или проектном конфиге, ослабить нижним слоем нельзя — как у `agentModelsLocked`) > ручной выбор задачи > проектная политика > глобальные дефолты > встроенный `balanced`. Включение — по первому явному «on»: env `CEZ_ROUTING=1`, проект, глобально или собственный Auto-выбор задачи; слой со стратегией без `enabled` сам routing не включает. Workflow override: явный `runner`/`model` шага старше выбора роутера и переносится в `workflowOverride`. Model lock: переиспользует `agentModelsLocked` — под локом ручная модель (задачи или шага) даёт внятную ошибку с существующей `AGENT_MODELS_LOCKED_ERROR` (не тихая подмена), а auto-режим несёт `modelLocked: true`, чтобы ROUTE-204 не выбирал модель.
- `loadRoutingPolicyInput` / `resolveRoutingPolicyFor` — чтение двух уже существующих конфигов (`~/.cezar/config.json` глобально, `.ai/cezar/config.json` на проект) под опциональным ключом `routing` (passthrough, каждое поле с дефолтом; отсутствующий/битый файл — отсутствующий слой) и лок через единственный существующий ридер `agentModelsLocked`. Отсутствие конфигурации деградирует в отключённый путь — прежнее поведение сохраняется (ноль конфигурации).

Env-контракт: добавлена `CEZ_ROUTING` (только точные `1`/`0`) — `.env.example` и таблица `docs/reference.md` обновлены тем же коммитом.

Новые HTTP-роуты не добавлялись — parity/typed-bodies не задействованы. Реальная постановка в очередь — ROUTE-204/206.

Тесты — `packages/cezar/src/routing/policy.test.ts` (34, табличные `it.each` по всем четырём направлениям приёмки: precedence task>project>global>builtin + admin-off, источники включения и жёсткий off, workflow override, model lock; плюс детерминизм, чтение конфигов с временным `CEZ_HOME`, деградация битых файлов).

## Проверки

- `npm run typecheck` — пройден (все три tsconfig-проекта).
- `node_modules/vitest/vitest.mjs run packages/cezar/src/routing/` — 58/58 (34 новых + 24 соседних ROUTE-201/202 без регресса). Системный `npm`/`node` в этом окружении сломаны — старый `/bin/node`; vitest запускался локальной бинарью под Node 22.15.0 из nvm, те же версии devDependency.
- Полные suites/build не запускались (ограничение чата: только новые тесты); модуль изолирован, существующие пути не меняет.
