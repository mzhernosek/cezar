# FORK-001

Приоритет P0.

**Статус: выполнена.**

## Объём по ТЗ

Создать публичный GitHub fork, не удаляя историю git. DoD: upstream remote, LICENSE и истории коммитов на месте.

## Зависимости

—

## Приёмка

GitHub API подтверждает public, fork и parent. История совпадает с начальным SHA и два LICENSE неизменны.

## Результат

GitHub API подтвердил public, fork=true и parent=open-mercato/cezar. Локальные origin и upstream указывают на нужные репозитории. HEAD на старте 05adf75a совпадал с origin/feature/ai-routing, история присутствует, root и package LICENSE имеют исходный blob e5db241ddbfc259d70ae819a3c197ed5d00c8fbf.
