# TASK-101

Приоритет P0.

## Объём по ТЗ

Расширить existing task metadata и schema с версиями.

## Зависимости

FORK-004

## Приёмка

Старые run читаются. Новые сохраняют metadata и phase через restart, контракт проходит parity. Per-run base отделён от имени рабочей ветки.
