# TASK-103

Приоритет P0.

Статус: **Выполнена**.

## Объём по ТЗ

Backlog Ready/Running/Review/Dev/Release views и фильтры.

## Зависимости

TASK-101

## Приёмка

Обычные run, очередь и delivery phases попадают в правильные фильтры существующего Tasks/Now.

## Результат

Представления backlog — это вывод над существующим индексом run, а не вторая система задач:
run и есть задача (TASK-101 положил task-поля на запись run), поэтому представление — чистая
производная, а единственный орган управления — фильтры существующей таблицы Tasks.

- Новый чистый модуль `packages/web/src/lib/backlog-views.ts`: одна функция `backlogViewOf(run)`
  отвечает на вопрос «в каком представлении задача». Сначала читается delivery phase записи
  (`RunRecord.phase`, TASK-101) — он важнее статуса агента: задача с открытым PR имеет
  `status: done`, но ждёт человека. Для обычного run (без phase) представление выводится из
  статуса: очередь → Ready, работа → Running, review → Review, пауза/сбой → Backlog.
  Завершённая или отменённая задача не принадлежит ни одному представлению (история, а не
  работа в очереди) и остаётся видна, пока представление не выбрано. Неизвестная фаза (сервер
  новее кокпита) не роняет задачу, а откатывается к статусу.
- Таблица Tasks (`routes/tasks-overview.tsx`) получила фасет View (Backlog, Ready, Running,
  Review, Dev, Release — в порядке конвейера) и фасеты по полям самой задачи из TASK-101:
  Label, Priority, Risk, Assignee. Фасеты показываются, только когда в текущем виде есть
  такие значения, а их счётчики считаются против остальных фасетов — как у Status/Workflow.
  `lib/task-filters.ts` расширен: `TaskFacetId`, `TaskTableFilters`, `filterTaskTable` и
  `taskFacetCounts` (последний теперь умеет считать многозначный фасет — метки задачи).
- Доска Now (`routes/now/now-model.ts`) стала фазовой: задача в точке доставки, где ждут
  человека (review, changes requested, открытый PR, готовый к merge), попадает в «Needs you» с
  названием гейта («Pull request open, waiting for review»), а merge, заблокированный или
  ждущий решения, — с действием «Open». Задача, которая ещё движется по конвейеру, больше не
  попадает в «Finished today»: у неё `done` run, но незакрытый вопрос.
- Сервер и контракт не менялись: `phase` и `taskMetadata` пришли с TASK-101, старые записи без
  них читаются ровно как раньше — обычный run попадает в представление по статусу, очередь — в
  Ready.

Границы (осознанные, не пропуски): глобальная страница «All tasks» сохраняет свои фильтры —
её строка индекса намеренно тонкая и не несёт фазу; фильтрация по зависимостям и допуск в
очередь — TASK-104; общие en/ru строки, документация и скриншоты новых экранов — OPS-802.

Проверки 15 ноября 2026:

- `npm run typecheck` — успешно (contract, client, server, web, release).
- `npm test -- packages/web/src/lib/backlog-views.test.ts packages/web/src/routes/now/now-model.phases.test.ts packages/web/src/routes/tasks-overview-backlog-views.test.tsx` — 25/25 успешно (добавленные тесты).
- Затронутые существующие файлы (`task-filters.test.ts`, `now-model.test.ts`, `now.test.tsx`, `tasks-overview*.test.tsx`) — 147/147 успешно.
- `npm run test:unit` — 51/51 успешно.
- `npm run build` — успешно, включая `check:pack` (1473 файла, 309 под web/dist).
- `npm run test:package` — 15 прошло, 19 упало. Все падения — в `release-line`, `release` и
  `release-snapshot` (git/npm-операции release-скриптов в песочнице) и воспроизводятся на
  чистом дереве: на проверенном `git stash` те же файлы дают 14 + 5 падений без моих
  изменений. К изменениям TASK-103 отношения не имеют.
- Полный `npm test` не запускался по прямому ограничению задачи запускать только добавленные
  новые тесты.
- Окружение: `npm` на этом машине работает только с `PATH=/home/max/.nvm/versions/node/v22.15.0/bin:$PATH`
  (системный `node` — v12, npm на нём падает с `Cannot find module 'node:path'`).
