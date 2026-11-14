# FORK-008 · Разобрать результаты dependency audit

Приоритет P0 для зелёного CI и выпуска.

## Зависимости

FORK-005.

## Объём

Запуск npm audit на исходном package-lock.json 14 ноября 2026 года показал 17 записей. Уровни: 1 critical (dompurify), 8 high, 5 moderate, 3 low. Начать с обновлений, совместимых с действующими манифестами. Отдельно проверить e2e и связанную цепочку Zod, для которых npm предложил обновление e2e с выходом за текущий semver-range. Сохранить Node floor, backward compatibility, build и browser harness.

## Приёмка

Проверить lockfile и актуальный аудит в CI, прогнать полный validation gate и browser E2E, записать результат и любые оставшиеся решения с отдельной мотивацией.
