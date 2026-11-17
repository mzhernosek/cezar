# M0 · Журнал базового этапа

Дата 14 ноября 2026 года. Ветка feature/ai-routing. База 05adf75ac9400ce7a3a032217f1aadb030c8eb4f.

## Изменения

- Проверены публичность, parent и история форка. Оба MIT LICENSE совпадают с upstream; исходные copyright, credits и release history сохранены.
- Добавлены gap-анализ, 49 карточек ТЗ, задача dependency audit и документация происхождения, лицензий и обновлений.
- Текущий CI проверяет feature/ai-routing. Дополнительный read-only job форка проверяет workflow, публикует TSV-инвентарь лицензий как CI-артефакт и выполняет npm audit. Проверки существующих тестов, сборки и пакета используются повторно.
- Для preview publication и cleanup проверяется upstream repository. Два regression tests проверяют защиту и запуск CI на рабочей ветке.

## Проверка

| Проверка | Результат |
| --- | --- |
| Git diff оригинальных LICENSE | Совпадают с baseline |
| Покрытие ТЗ карточками | 49 из 49 ID §19 |
| actionlint 1.7.12 | Пройдены ci.yml и npm-preview-cleanup.yml, контрольная сумма бинарного архива совпала |
| release-workflows.test.ts | 10 тестов прошли |
| TSV-инвентарь | 697 записей из текущего lockfile, khroma 2.1.0 отмечен как unknown |
| npm run typecheck | Пройден |
| npm test -- --maxWorkers=4 | 15 820 прошли, 8 пропущены, 6 упали в 5 существующих наборах |
| npm run test:unit | 51 из 51 прошли |
| npm run build | Пройдена, check:pack подтвердил 1521 файл |
| npm run test:package | 34 из 34 прошли |
| npm audit --audit-level=high | exit 0 после FORK-008; остаётся 1 moderate `@hono/node-server` (GHSA-rmxm-3fg6-px4f), major 2.x отложен |
| Hosted GitHub Actions | Ожидает push ветки; локально actionlint + fork CI tests + `npm audit --audit-level=high` зелёные (FORK-005/FORK-008) |

Первый запуск Vitest остановлен. Upstream setup увидел /tmp/.git и отказался запускать серверные fixtures. Повторный запуск использует изолированный каталог под /var/tmp и четыре воркера.

В полном прогоне ошибки в worktree-lifecycle, agents-fallback, agents-section, automations-list и markdown-streaming. Изолированный повтор worktree-lifecycle воспроизвёл ошибку первой страницы вывода: вернулось fixture-outpu, тест ожидает fixture-output. Эти поверхности и их тесты совпадают с исходным SHA. Браузерный E2E не запускался: M0 меняет документацию и CI, без изменений пользовательских сценариев.

## Ручная приёмка

Сверить [README](../README.md), [NOTICE](../NOTICE.md) и [UPSTREAM](../UPSTREAM.md). Проверить исходные LICENSE через git diff от baseline. После публикации ветки открыть CI run, проверить actionlint и скачать dependency-licenses. FORK-008 закрыта (high/critical сняты). FORK-002 закрыта: [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) перечисляет LICENSE/шрифты/assets/npm/desktop и пробелы с условиями закрытия; вложение notices в релизный артефакт — [FORK-007](FORK-007.md).
