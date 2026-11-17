# План Intelligent Cezar

ТЗ v1.0 от 13 ноября 2026 года, локальный файл cezar_intelligent_fork_full_spec_ru.md, Git blob e9f841a5b7a1a38d7244bcf7c75b7948122ce4fc. Рабочая ветка feature/ai-routing.

[Gap-анализ](gap-analysis.md) описывает исходные механизмы и точки подключения. Отдельные карточки ниже содержат зависимости и критерии приёмки.

| Этап | Порядок | Условие выхода |
| --- | --- | --- |
| M0 · База | FORK-001 → FORK-002..005 | Подтверждены происхождение, лицензии, baseline и CI |
| M1 · Routing MVP | TASK-101 → TASK-103/104, ROUTE-201..203/207 → ROUTE-204..206 → TASK-102 → UX-601 | Mock-задача проходит Auto до обычного review, объяснение сохранено, Manual работает прежним путём |
| M2 · PR и review | SEC-701/702, OPS-801 → GIT-301..306 | Mock GitHub и временный репозиторий подтверждают привязку к SHA, лимит исправлений и отказ при нарушении gate |
| M3 · Staging и выпуск | CI-401/402 → REL-501..504 → UX-602 | Интеграционный прогон с тестовыми credentials проверяет staging, approval, deploy и rollback для конкретного SHA |
| M4 · Эксплуатация и OSS | FORK-006/007, TASK-105/106, CI-403, REL-505, OPS-801/802/804 | Воспроизводимы установка, бэкап, обновление и эксплуатация, готов тегированный релиз |
| M5 · Качество и лимиты | ROUTE-208/209, OPS-803 → ROUTE-210/211, GIT-307/308, OPS-805 | Тесты подтверждают бюджет, восстановление графов и маркировку отчётных данных |

Согласовать read-контракт CI-401 до GIT-304. Вводить авторизацию и audit до соответствующих операций M2/M3. Общие en/ru примитивы OPS-802 нужны до TASK-102. В M1 после контрактов подключить симулятор и затем фактическую постановку в очередь. Перед изменениями в реальном окружении выполнить mock и staging E2E.

После каждого этапа выполнить по порядку npm run typecheck, npm test, npm run test:unit, npm run build, npm run test:package. Новые API проверять на parity и typed bodies, UI — через существующий e2e harness в CEZ_DRY_RUN=1 (keyboard, desktop и мобильный viewport), side effects — с временными репозиториями и mock-провайдерами. Проверять прежний quick-task и чтение старых записей. Перед релизом выполнить сценарии §18.4–18.5 и замеры. В журнале этапа указывать команды, артефакты, ограничения и шаги ручной приёмки.

## Карточки

- [FORK-001](FORK-001.md) ✓ выполнена, [FORK-002](FORK-002.md) ✓ выполнена, [FORK-003](FORK-003.md) ✓ выполнена, [FORK-004](FORK-004.md) ✓ выполнена, [FORK-005](FORK-005.md) ✓ выполнена, [FORK-006](FORK-006.md), [FORK-007](FORK-007.md), [FORK-008](FORK-008.md) ✓ выполнена
- [TASK-101](TASK-101.md) ✓ выполнена, [ROUTE-201](ROUTE-201.md) ✓ выполнена, [TASK-102](TASK-102.md) ✓ выполнена, [TASK-103](TASK-103.md) ✓ выполнена, [TASK-104](TASK-104.md) ✓ выполнена, [TASK-105](TASK-105.md), [TASK-106](TASK-106.md)
- [ROUTE-201](ROUTE-201.md) ✓ выполнена, [ROUTE-202](ROUTE-202.md) ✓ выполнена, [ROUTE-203](ROUTE-203.md) ✓ выполнена, [ROUTE-204](ROUTE-204.md) ✓ выполнена, [ROUTE-205](ROUTE-205.md) ✓ выполнена, [ROUTE-206](ROUTE-206.md) ✓ выполнена, [ROUTE-207](ROUTE-207.md) ✓ выполнена, [ROUTE-208](ROUTE-208.md), [ROUTE-209](ROUTE-209.md), [ROUTE-210](ROUTE-210.md), [ROUTE-211](ROUTE-211.md)
- [GIT-301](GIT-301.md), [GIT-302](GIT-302.md), [GIT-303](GIT-303.md), [GIT-304](GIT-304.md), [GIT-305](GIT-305.md), [GIT-306](GIT-306.md), [GIT-307](GIT-307.md), [GIT-308](GIT-308.md)
- [CI-401](CI-401.md), [CI-402](CI-402.md), [CI-403](CI-403.md)
- [REL-501](REL-501.md), [REL-502](REL-502.md), [REL-503](REL-503.md), [REL-504](REL-504.md), [REL-505](REL-505.md)
- [UX-601](UX-601.md) ✓ выполнена, [UX-602](UX-602.md)
- [SEC-701](SEC-701.md) ✓ выполнена, [SEC-702](SEC-702.md) ✓ выполнена
- [OPS-801](OPS-801.md) ✓ выполнена (M2 foundation; M3/M4 — release/ops check), [OPS-802](OPS-802.md) ✓ выполнена (M1; скриншоты — M4), [OPS-803](OPS-803.md), [OPS-804](OPS-804.md), [OPS-805](OPS-805.md)

[FORK-008](FORK-008.md) закрыта: high/critical сняты, moderate `@hono/node-server` отложена с мотивацией. Ход M0 фиксируется в [журнале этапа](m0-results.md).
