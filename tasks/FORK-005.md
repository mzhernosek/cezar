# FORK-005

Приоритет P0.

## Объём по ТЗ

CI самого форка: lint, typecheck, unit, integration, build, licenses/security audit.

## Зависимости

FORK-004

## Приёмка

На feature push и PR действуют существующие тесты, lint и dependency audit. Snapshot job пропускается во всех форках.

## Результат

Добавлены проверка feature/ai-routing, workflow lint, TSV-инвентарь лицензий и npm audit. Publish и cleanup npm preview выполняются только в upstream. Локальный actionlint 1.7.12 прошёл. Hosted CI следует проверить после публикации коммитов. Dependency audit зафиксировал проблемы baseline, см. [FORK-008](FORK-008.md).
