# TASK-105

Приоритет P1.

Статус: **Выполнена**.

## Объём по ТЗ

Шаблоны Laravel/Python/Go/Frontend/Docs/DevOps.

## Зависимости

TASK-102

## Приёмка

Шаблон поверх YAML/Skills запускается в mock; отсутствие инструмента даёт понятную ошибку.

## Результат

Добавлены шесть стековых профилей поверх существующего каталога YAML/Skills (без отдельной schema `projectProfile`):

- bundled skills `stack-{laravel,python,go,frontend,docs,devops}` в `packages/cezar/skills/`;
- built-in workflows с тем же именем: agent step (`skill` + `{{task}}`) → verify check;
- verify сначала делает `need <tool>` и печатает `Missing tool: … — install it to run the <stack> stack template.` (exit 127); `onFail.retryOn: [1]` не ретраит инфраструктуру;
- под `CEZ_DRY_RUN=1` после успешных probes тяжёлые gates пропускаются, чтобы mock-запуск доходил до конца.

Появляются в SourcePill через обычный `GET /workflows` / `GET /skills`; `quick-task` не затронут.

## Проверки

19 ноября 2026, ветка `feature/ai-routing`:

- `npm test -- packages/cezar/src/workflows/stack-templates.test.ts` — 6/6.
- `npm run typecheck -w @open-mercato/cezar` — успешно.
- Полный `npm run typecheck` падает в `packages/web` (`routes.tsx` label, `releases-route.tsx` ToastTone) — не из diff TASK-105.
- Полные `npm test`, `npm run test:unit`, `npm run build`, `npm run test:package` не запускались по прямому ограничению задачи запускать только новые тесты.
