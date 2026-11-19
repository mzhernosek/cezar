# FORK-007

Приоритет P1.

## Объём по ТЗ

Оформить CONTRIBUTING, SECURITY, CODE_OF_CONDUCT, ISSUE templates, CHANGELOG, release process.

## Зависимости

FORK-002, FORK-005

## Приёмка

Проверены правила вкладов, канал disclosure и шаблоны. Тег содержит upstream SHA, changelog и notices.

## Статус: Выполнена

### Результат

Добавлены [CONTRIBUTING.md](../CONTRIBUTING.md), Contributor Covenant [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md), fork-aware [SECURITY.md](../SECURITY.md) (private advisory + upstream email), шаблоны `.github/ISSUE_TEMPLATE/`, [docs/fork-release.md](../docs/fork-release.md) и хелперы `fork-release.ts` / `scripts/fork-release-notes.mts` — тело тега обязано содержать upstream SHA, changelog и notices. Закрыты пробелы FORK-002: npm pack несёт NOTICE / THIRD_PARTY_NOTICES / CHANGELOG.fork + OFL в `web/dist/licenses/fonts/`, desktop BOM в `packages/desktop/THIRD_PARTY_LICENSES.md`, текст MIT для khroma. Регрессии: `packages/cezar/src/release/fork-release.test.ts` (+ обновления pack-check / third-party-notices).

### Проверки

| Проверка | Результат |
| --- | --- |
| Приёмка: CONTRIBUTING / disclosure / templates | pinned in `fork-release.test.ts` |
| Приёмка: tag body = SHA + changelog + notices | `buildForkReleaseNotes` + `validateForkReleaseNotesBody`; sample via `fork-release-notes.mts` |
| `npm test --` fork-release, third-party-notices, fork-attribution, pack-check | 29/29 passed |
| `npm run typecheck` | ok |
| `npm run check:pack` | ok (notices + font OFL in tarball list) |
| Полный `npm test` / `test:unit` / `build` / `test:package` | не запускались (по указанию: только новые тесты) |
