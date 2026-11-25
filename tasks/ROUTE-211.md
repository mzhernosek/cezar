# ROUTE-211

Статус: **Выполнена** (2026-11-25, ветка `feature/ai-routing`).

Приоритет P2.

## Объём по ТЗ

Optional learned recommender on collected outcomes; opt-in, explainable.

## Зависимости

ROUTE-210

## Приёмка

Рекомендация воспроизводима и объяснима, deny rules применяются независимо от прогноза.

## Результат

Добавлен opt-in Laplace-recommender по исходам (ROUTE-211) поверх ROUTE-210:

- **Learned preferences** (`routing/learned-recommender.ts`): `(riskClass, backend)` → Laplace `(accepted+1)/(accepted+failed+2)`; `LEARNED_RECOMMENDER_VERSION = 1`; skips (`insufficient_samples`, `duplicate_run`, `risk_mismatch`, …). По умолчанию выкл.
- **Opt-in**: `routing.recommender.enabled` (project/global) или `CEZ_ROUTING_LEARNED=1`; `=0` — hard off. Settings → Routing переключатель; очередь и simulate делят `readLearnedPreferences`.
- **Router**: soft-blend (`LEARNED_SCORE_BLEND = 0.3`) после strategy score; reasons называют learned preference. **Deny/allow фильтруют до скоринга** — тест pin: denylist исключает backend с `learned=1.0`.

## Проверки

- `npm test -- packages/cezar/src/routing/learned-recommender.test.ts packages/cezar/src/routing/outcome-observations.test.ts packages/cezar/src/routing/simulator.test.ts packages/cezar/src/routing/router.test.ts packages/cezar/src/routing/policy.test.ts packages/cezar/src/server/routing-ux-api.test.ts packages/cezar/src/server/contract-parity.routing.test.ts packages/web/src/lib/i18n/translate.test.ts` — 90/90.
- `npm run typecheck` — пройден.
- Полный `npm test` / `test:unit` / `build` / `test:package` — не запускались (ограничение чата: только новые/затронутые тесты).
