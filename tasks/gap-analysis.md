# Аудит Cezar

Upstream-срез 05adf75ac9400ce7a3a032217f1aadb030c8eb4f, пакет Cezar 0.20.0. Node 22.23.4, npm 10.9.2, TypeScript 7.0.2, React 19.2.7, Hono 4.12.29, Zod 4.6.1. Поддерживаемый минимум Node 20+. GitHub API подтвердил публичный fork mzhernosek/cezar с parent open-mercato/cezar. SHA присутствует в upstream, локального тега на нём нет.

| Область | Уже есть | Расширить или добавить |
| --- | --- | --- |
| FR-101–103, задачи | Workspace registry, общая таблица и Now, New Task composer, planChain, YAML templates, dispatch с бюджетом | Опциональные критерии приёмки, риск, приоритет и зависимости. Расширять существующие формы и виды задач. Профили стеков поверх YAML/Skills. |
| FR-201–204, выбор агента | AgentRunner/AgentSession, createRunner, detectEnvironment, RunnerModelCatalog (Codex/Cursor/OpenCode), workspace profiles, project defaults, provider gate и agentModelsLocked | Проекция зарегистрированных capabilities с источником и свежестью, классификация, версии политик, стабильное ранжирование и объяснение. Соблюдать шаговые overrides. |
| FR-205–206, квоты | Tokens/cost, reported usage windows, runAccountKey, account admission, cooldown/auto-resume и fallback последовательных запусков | Унифицировать observed/reported/estimated/unknown, проверить повторный допуск при dequeue и restart. Отдельно проверить графы и бюджеты. |
| FR-301–305, Git/PR | RunStore, RunManager, очередь, Git worktrees, base проекта, checkpoints/landing, GitHub Forge и draft PR | Опциональный push и идемпотентное сопоставление run, repo, branch, base, PR и head SHA. Поле branch задаёт имя рабочей ветки; per-run base потребует отдельного поля. |
| FR-401–404, review | YAML command steps, onFail с лимитом, review gate, GitHub checks/reviews, PR watch, ручной merge и approval менеджера | Структурированные findings и независимость reviewer, связь evidence с SHA, bounded re-review, отдельный opt-in gate для integration merge. Сигналы UI и мониторинга не выдают полномочия. |
| FR-501–505, выпуск | GitHub Actions самого Cezar, GitHub integration, lifecycle webhooks, CLI установки Cezar | Проектный CI adapter, staging evidence, release records, actor-bound approval на SHA, доверенный CI controller и rollback. Self-deploy CLI решает другую задачу. |
| UX и события | React/Vite cockpit, мобильный layout, Hono/Zod API, SSE replay, WS subscriptions, webhooks | Новые настройки и экраны поверх текущих, en/ru и scoped endpoints. Маршруты в ТЗ §12 — эскиз; в коде использовать /api/v1/p/:projectId, contract schema и middleware. |
| Хранение и безопасность | JSON/NDJSON, атомарные записи, run leases, recovery, loopback/CSRF guard, tracker vault и части credential isolation | Версионные extensions без миграции старых run, журнал actor/action/SHA, reconcile/lock вокруг side effects. Привилегированные credentials изолировать на уровне процессов. |
| Юридические сведения и CI | Идентичные MIT LICENSE с copyright Patryk Lewczuk, история, CI, CodeQL, changelog, security policy | Атрибуция и upstream baseline, инвентарь лицензий и lint/audit внутри существующего CI. Проверки отделить от upstream публикации. |

## Точки расширения

- Создание run проходит через createRunInputSchema в contract, middleware POST /runs в server/server.ts и RunManager.startRun в workflows/run.ts. При изменении общих типов проверить CLI, automations, dispatch, Continue и recovery.
- runs/store.ts хранит записи; workspace config использует merge-write. Сохранить core status и добавлять delivery phase отдельно. Для SSE использовать существующий replay.
- core/runner-model-catalog.ts и vendor catalog adapters, agent-config/model-settings и workspace/agent-accounts.ts обеспечивают выбор моделей и профиля. Записывать в решение публичные ID и источник, никогда точные числа без подтверждения.
- Автоматический fallback Cezar работает на финальном agent step последовательного workflow и в его продолжениях. Для графов и ранних шагов остаётся обычный auto-resume, когда он доступен. Общий HTTP 429 сам по себе не считается исчерпанием квоты. Политика и её отзыв описаны в [спецификации fallback](../.ai/specs/2026-10-20-agent-usage-limit-fallback.md).
- workflows/load.ts, types.ts, templates.ts, graph.ts, resume-fallback.ts и .ai/cezar/workflows/implement-and-e2e.yaml показывают текущий способ загрузки, retry и проверки. Базовый сценарий совместимости — quick-task.
- git-worktree.ts и workflows/landing.ts обеспечивают рабочие ветки и landing. server/pr.ts и server/forge/github.ts обеспечивают draft PR и GitHub operations; server/publish-github.ts публикует новый репозиторий при onboarding. Контроллеры будущего этапа должны проверять реальные права и точный SHA непосредственно перед записью.
- Существующий GitHub merge уже сверяет expectedHeadSha через свежий preflight и передаёт sha в официальный API, а запущенную операцию защищает in-process lock. Кандидат на переиспользование в M2 после проверки границ credentials, запрета override и добавления долговечной идемпотентности.
- routes/new-task.tsx, new-task-form.ts, workspace Tasks/Dashboard и Settings — точки подключения UI. Новый интерфейс использует текущие компоненты и проектный scope.
