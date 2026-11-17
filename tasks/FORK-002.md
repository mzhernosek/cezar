# FORK-002

Приоритет P0.

## Объём по ТЗ

Сделать ревизию LICENSE/NOTICE и сторонних лицензий (включая изображения, шрифты, документацию, npm). DoD: compliance report; оригинальные copyright сохранены.

## Зависимости

FORK-001

## Приёмка

Отчёт перечисляет исходные LICENSE, шрифты, assets и npm metadata; у каждого пробела указан артефакт и условие закрытия.

## Статус: Выполнена

### Результат

Compliance report в [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) сверен с фактической поставкой после FORK-008: оба MIT LICENSE совпадают с baseline и сохраняют `Copyright (c) 2026 Patryk Lewczuk`; шрифты OFL 1.1; brand/mascots; root lock 612/0 unknown; runtime CLI — MIT/BSD/ISC; docs-site `khroma@2.1.0` без SPDX; desktop 470 crates. Пробелы (OFL в `web/dist`, NOTICE в npm pack, khroma, desktop BOM, provenance assets) закрываются в FORK-007. Регрессия: `packages/cezar/src/release/third-party-notices.test.ts`.

### Проверки

| Проверка | Результат |
| --- | --- |
| `npm test -- packages/cezar/src/release/third-party-notices.test.ts` | 5/5 passed |
| `cmp LICENSE` / `packages/cezar/LICENSE` vs baseline `05adf75a` | identical |
| Root lock unknown SPDX | 0 |
| Полный validation gate | не перезапускался (только новые тесты) |
