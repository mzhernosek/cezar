# ROUTE-201

Статус: **Выполнена** (2026-11-15, ветка `feature/ai-routing`).

Приоритет P0.

## Объём по ТЗ

Capability registry над existing adapters, без выдуманных моделей.

## Зависимости

FORK-004 (документация в коммите `caa7ae8f` — UPSTREAM.md и gap-analysis готовлены; формальное закрытие карточки остаётся в очереди).

## Приёмка

Каталог повторно использует detectEnvironment, profiles и discovery. Mock подтверждает Codex/Cursor/OpenCode и явно показывает недоступные сигналы.

## Результат

Каталог `packages/cezar/src/routing/capability-registry.ts` (`buildCapabilityRegistry`): по одному `BackendCapabilities` на каждый runner из `RUNNER_IDS`, без новых фактов о вендорах:

- доступность, версия и hint — из `detectEnvironment()` (`core/backend-detect.ts`, mock `CEZ_DRY_RUN=1` подтверждает codex/cursor/opencode);
- reasoning effort — из `REASONING_EFFORT_RUNNERS` контракта;
- профили (второй аккаунт) — из `PROFILE_ENV_VAR`/`supportsProfiles` (`core/agent-profiles.ts`);
- read-only — из `canEnforceReadOnly`/`readOnlyUnsupportedMessage` (`core/runner-factory.ts`);
- оговорка `allowedTools` (#430) — из AGENT_PROTOCOL.md (codex/opencode/cursor не учитывают; для остальных факт не подтверждён — сигнала нет).

Недоступные сигналы выводятся явно, с причиной (например, у opencode/cursor нет проверенной переменной переноса home → `profiles: false`). Реестр чистый: принимает уже снятые `BackendCheck[]`, сам ничего не вызывает. Тесты — `capability-registry.test.ts` (10 шт., прошли).

## Проверки

- `npm run typecheck` — пройден.
- `npm test -- packages/cezar/src/routing/capability-registry.test.ts` — 10/10 прошли.
- Полные suites, build и test:package не запускались (ограничение чата: только новые тесты); новых механизмов, влияющих на существующие пути, нет — модуль только читает существующие ответы.
