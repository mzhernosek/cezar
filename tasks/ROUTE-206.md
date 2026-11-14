# ROUTE-206

Приоритет P0.

## Объём по ТЗ

Account-level concurrency and availability/cooldown.

## Зависимости

ROUTE-201/204/207, TASK-104

## Приёмка

Слот резервируется в существующей очереди. Конкурентный старт и restart не превышают cap, cooldown истекает и очередь продвигается.
