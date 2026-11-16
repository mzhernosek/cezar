# FORK-005

Приоритет P0.

**Статус: Выполнена.**

## Объём по ТЗ

CI самого форка: lint, typecheck, unit, integration, build, licenses/security audit.

## Зависимости

FORK-004

## Приёмка

На feature push и PR действуют существующие тесты, lint и dependency audit. Snapshot job пропускается во всех форках.

## Результат

В `.github/workflows/ci.yml` на push `feature/ai-routing` и PR в `main`/`develop` остаются `vitest` и `verify` (typecheck, test:unit, build, test:package). Job `fork-checks` (только `mzhernosek/cezar`) делает actionlint 1.7.12, TSV-инвентарь лицензий и `npm audit --audit-level=high`. `publish-snapshot` и npm-preview cleanup ограничены `open-mercato/cezar`. Регрессии: `packages/cezar/src/release/release-workflows.test.ts` (`fork CI`). Baseline high/critical findings разобраны в [FORK-008](FORK-008.md); остаётся moderate `@hono/node-server` вне `--audit-level=high`. Hosted GitHub Actions — после push ветки (в этой задаче push запрещён).

## Проверки

| Проверка | Результат |
| --- | --- |
| `npm test -- packages/cezar/src/release/release-workflows.test.ts -t "fork CI"` | 3/3 passed |
| actionlint 1.7.12 (`ci.yml`, `npm-preview-cleanup.yml`) | ok, sha256 архива совпала |
| `npm audit --audit-level=high` | exit 0 (1 moderate вне порога) |
| TSV licenses из lockfile | 612 записей + заголовок |
| Hosted CI run | не запускался (no push) |
