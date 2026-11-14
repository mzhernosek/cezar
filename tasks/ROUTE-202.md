# ROUTE-202

Приоритет P0.

## Объём по ТЗ

Task classifier schema, rule-based fallback, рисковые классы.

## Зависимости

TASK-101

## Приёмка

Одинаковые входы дают одинаковую rule-based оценку. Timeout и malformed response опционального классификатора возвращают deterministic fallback.
