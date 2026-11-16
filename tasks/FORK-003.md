# FORK-003

Приоритет P0.

**Статус: выполнена.**

## Объём по ТЗ

Добавить раздел README «Based on Cezar», ссылку на upstream, список отличий, авторство форка; не изображать форк официальным изданием.

## Зависимости

FORK-001

## Приёмка

README называет Patryk Lewczuk, upstream и фактические изменения. Отдельный коммит сохраняет оригинальные notices.

## Результат

Сверено с коммитом `caa7ae8f` (и последующим уточнением в `69cbf53d`): [README](../README.md) содержит раздел «Based on Cezar», имя Patryk Lewczuk, ссылку на `open-mercato/cezar`, disclaimer «not an official release», краткий список отличий и запуск форка из исходников (Contributing). [NOTICE](../NOTICE.md) сохраняет copyright Patryk Lewczuk и отдельную строку Modifications для mzhernosek. [CHANGELOG.fork.md](../CHANGELOG.fork.md) фиксирует отличия; исходные [LICENSE](../LICENSE) / `packages/cezar/LICENSE` и [CHANGELOG.md](../CHANGELOG.md) совпадают с baseline `05adf75a`. Регрессия: `packages/cezar/src/release/fork-attribution.test.ts`.
