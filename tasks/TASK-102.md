# TASK-102

Приоритет P0.

Статус: **Выполнена**.

## Объём по ТЗ

Task create UI: mode Auto/Manual, risk, strategy, acceptance criteria, base branch.

## Зависимости

TASK-101, ROUTE-205, OPS-802 (языковые примитивы)

## Приёмка

Mock desktop/mobile создают Auto и Manual задачи через опубликованный контракт. Ошибка допуска видна в composer.

## Результат

В Options композера `/new` добавлены поля маршрутизации поверх уже опубликованного `POST /runs` контракта (TASK-101):

- **Auto / Manual** — `taskMetadata.strategy` (`economy`/`balanced`/`quality`/`custom` vs `manual` + `manualRunner`/`manualModel`);
- **риск**, **критерии приёмки**, **per-run `baseBranch`** (отдельно от project Base branch pill);
- нетронутый draft не шлёт `taskMetadata` — legacy create остаётся byte-identical;
- симулятор ROUTE-205 получает те же Auto/Manual поля; Auto-submit делает preflight `routing/simulate`, blocked/error показывается inline в composer (`data-slot="routing-admission-error"`) и не создаёт run;
- en/ru ключи OPS-802 расширены для labels и admission copy.

## Проверки

16 ноября 2026, ветка `feature/ai-routing`:

- `npm run typecheck` — успешно.
- `npm test -- packages/web/src/routes/new-task-routing.test.ts packages/web/src/routes/new-task-routing-ui.test.tsx packages/web/src/routes/routing-simulator.test.tsx packages/web/src/lib/i18n/translate.test.ts` — 31/31.
- Полные `npm test`, `npm run test:unit`, `npm run build`, `npm run test:package` не запускались по прямому ограничению задачи запускать только новые тесты.
