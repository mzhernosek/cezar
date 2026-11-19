# FORK-006

Приоритет P1.

**Статус: Выполнена.**

## Объём по ТЗ

Автоматизировать безопасный upstream sync с тестами и ручным merge конфликтов.

## Зависимости

FORK-005

## Приёмка

Пробная sync-ветка сохраняет историю. Конфликт требует ручного разрешения; тесты до merge.

## Результат

Добавлены `packages/cezar/src/release/upstream-sync.ts` и CLI `scripts/upstream-sync.mts` (`npm run upstream:sync`): `prepare` создаёт `sync/upstream-<sha>-<date>` от `develop`, мержит upstream через `git merge --no-ff` (история сохраняется), при конфликте оставляет merge in progress без auto-resolve; `promote --tests-passed` только печатает рецепт merge в `develop` и отказывает без verification / при конфликте / на `main`. Процедура зафиксирована в [UPSTREAM.md](../UPSTREAM.md). Регрессии: `packages/cezar/src/release/upstream-sync.test.ts`.

## Проверки

| Проверка | Результат |
| --- | --- |
| Приёмка: history / conflict / tests-before-merge | покрыто `upstream-sync.test.ts` (clean merge, conflict+MERGE_HEAD, promote gate) |
| `npm test -- packages/cezar/src/release/upstream-sync.test.ts packages/cezar/src/release/upstream-baseline.test.ts` | 12/12 passed |
| `npm run typecheck:release` | ok |
| Полный `npm test` / `test:unit` / `build` / `test:package` | не запускались (по указанию: только новые тесты) |
