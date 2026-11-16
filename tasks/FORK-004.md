# FORK-004

Приоритет P0.

**Статус: выполнена.**

## Объём по ТЗ

Зафиксировать upstream commit/tag, записать ADR с архитектурными точками расширения и verify commands.

## Зависимости

FORK-001

## Приёмка

ADR содержит SHA, версии, точки расширения, проверку и процедуру синхронизации.

## Результат

Сверено и закрыто: [UPSTREAM.md](../UPSTREAM.md) фиксирует baseline SHA `05adf75ac9400ce7a3a032217f1aadb030c8eb4f` (пакет `0.20.0`, без тега на срезе), ближайший последующий upstream-тег `v0.20.0` @ `2e6b2fd5`, ADR с seams, Verification и процедуру Updating from upstream. [Gap-анализ](gap-analysis.md) держит версии toolchain/deps и таблицу точек расширения. Регрессия: `packages/cezar/src/release/upstream-baseline.test.ts`.

## Проверки

| Проверка | Результат |
| --- | --- |
| Remotes / GitHub parent | origin=`mzhernosek/cezar`, upstream=`open-mercato/cezar`; API: fork=true, parent=open-mercato/cezar |
| Baseline ancestry | `05adf75a` — ancestor of `HEAD` и `upstream/main`; `git tag --points-at` пуст |
| Nearest tag | `v0.20.0` → `2e6b2fd5` (потомок baseline) |
| Gap versions vs lockfile@baseline | 0.20.0 / Hono 4.12.29 / Zod 4.6.1 / React 19.2.7 / TS 7.0.2 |
| `npm test -- packages/cezar/src/release/upstream-baseline.test.ts` | 3/3 passed |
