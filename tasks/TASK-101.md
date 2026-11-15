# TASK-101

Приоритет P0.

Статус: **Выполнена**.

## Объём по ТЗ

Расширить existing task metadata и schema с версиями.

## Зависимости

FORK-004

## Приёмка

Старые run читаются. Новые сохраняют metadata и phase через restart, контракт проходит parity. Per-run base отделён от имени рабочей ветки.

## Результат

В существующий `RunRecord` добавлены опциональные версионированные `taskMetadata` (`schemaVersion: 1`) и отдельный domain `phase`, не расширяющий core `status`. `POST /api/v1/runs` принимает metadata и per-run `baseBranch`; base сохраняется и используется отдельно от имени `branch` как для изолированного worktree, так и для in-place `newBranch`. Старые записи без расширений продолжают читаться.

Зависимость FORK-004 проверена: карточка и артефакты `UPSTREAM.md`/`tasks/gap-analysis.md` содержат требуемый baseline, хотя её checkbox в очереди M0 формально ещё не закрыт.

Проверки 15 ноября 2026:

- `npm run typecheck` — успешно; compile-time contract parity пройден.
- `TMPDIR=/dev/shm TMP=/dev/shm TEMP=/dev/shm npm test -- packages/cezar/src/server/task-metadata-api.test.ts` — 3/3 успешно. Первый запуск без `TMPDIR` не начал тесты из-за защиты общего setup: `/tmp` находится внутри git worktree.
- Регрессионное доказательство: тот же новый тест без четырёх исходных изменений — 2 падения из 3; после восстановления — 3/3.
- `npm run build` — успешно, включая `check:pack`; первый sandbox-запуск дошёл до `check:pack` и получил `spawnSync ... EPERM`, повтор вне sandbox прошёл.
- Полные `npm test`, `npm run test:unit` и `npm run test:package` не запускались по прямому ограничению задачи запускать только добавленные новые тесты.
