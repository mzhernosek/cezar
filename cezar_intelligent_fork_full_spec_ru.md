# Техническое задание: публичный форк Cezar — Intelligent AI Development Orchestrator

**Версия ТЗ:** 1.0  
**Дата:** 13 ноября 2026 года  
**Статус:** спецификация для реализации (рабочий документ)  
**Проект-основа:** https://github.com/open-mercato/cezar  
**Назначение:** публичный open-source форк Cezar для управляемой автономной разработки нескольких программных проектов.  
**Язык интерфейса:** English и русский; английский — базовый для публичного GitHub-проекта.  
**Рекомендуемая лицензия производной версии:** MIT с сохранением всех исходных copyright/license notices и с отдельными уведомлениями об авторстве новых изменений.

> **Статус сведений.** Исходные возможности сверены с публичными README, `AGENTS.md`, `LICENSE` и `docs/reference.md` ветки `main` оригинального проекта на дату составления ТЗ. Точная реализация, схемы API, имена компонентов и структура файлов могут меняться. До внесения изменений исполнитель ОБЯЗАН исследовать зафиксированный commit форка и подтвердить реальные точки расширения. Все примеры новых API/конфигураций здесь — предлагаемые контракты, а не описание уже существующего Cezar.

---

## 0. Краткое резюме

Необходимо сделать **публичный GitHub Fork** Cezar, сохранив его историю, MIT-лицензию, исходные уведомления и атрибуцию, и превратить его в self-hosted панель автономной разработки со следующим основным сценарием:

1. Пользователь подключает репозитории и AI-агентов (Cursor Agent, Codex, OpenCode, и другие поддерживаемые платформой).
2. В панели создаёт задачу, выбирает проект, приоритет, риск, критерии приёмки и стратегию маршрутизации (Auto/Economy/Balanced/Quality/Manual).
3. Маршрутизатор анализирует требования и контекст репозитория, оценивает сложность, риск, доступность и назначает конкретный агент/модель, объясняя решение.
4. Cezar ставит задачу в очередь, создаёт изолированную ветку/worktree и выполняет workflow «план → реализация → тесты → проверка».
5. Изменения коммитятся и пушатся в **feature-ветку**; создаётся PR с базовой веткой `dev` (настраиваемо).
6. CI и независимый AI-review проверяют код; обратная связь передаётся агенту-исполнителю с ограниченным количеством попыток исправления.
7. После выполнения строго заданных условий и разрешённой политики PR может **автоматически объединяться в `dev`**; иначе ожидает ручного подтверждения.
8. Из `dev` выполняется деплой на staging/dev, smoke/E2E-проверки, после которых пользователь вручную подтверждает **конкретный commit SHA / release** для production.
9. Production deploy выполняется только доверенным CI/CD исполнителем, с журналом, проверкой состояния и возможностью отката. Никакой AI-агент не имеет полномочий самостоятельно публиковать в production.

**Основное правило:** готовые функции оригинала расширять, а не переписывать. Всё новое — отключаемо; при выключенных опциях поведение оригинального Cezar остаётся неизменным.

## 1. Цели, аудитория и границы

### 1.1. Цели

- Сократить ручное переключение между AI coding tools.
- Управлять несколькими SaaS, клиентскими проектами и отдельными репозиториями из одной адаптивной панели.
- Увеличить долю завершённых задач без ручного ведения длительной агентной сессии.
- Рационально использовать разные подписки и API-модели при недостаточной видимости оставшихся квот.
- Обеспечить предсказуемый PR/review/merge/deploy pipeline и неизменяемый audit trail.
- Опубликовать пригодный для сообщества продукт: документация, настройки, тесты, лицензии, прозрачное происхождение и лёгкое обновление от upstream.

### 1.2. Первичная конфигурация пользователя

- OS: Ubuntu Linux для локального исполнения и удалённого VPS; доступ с desktop и телефона.
- Код: Laravel/PHP, Python, Go, JavaScript/TypeScript, Docker; предусмотреть расширение через профили проверок.
- Источники Git: GitHub первым; интерфейс адаптеров для будущих GitLab/Gitea.
- AI: Cursor Super через допустимый интерфейс Cursor Agent CLI; ChatGPT Plus/Codex через официально разрешённую авторизацию Codex; OpenCode Go через OpenCode CLI. **Нельзя обещать, что подписная квота доступна через сторонний сервис или что лимиты известны точно.**
- CI/CD: GitHub Actions как простой интегрируемый вариант; Woodpecker CI как приоритетный self-hosted вариант; интерфейс для других CI.
- Ветка интеграции: `dev` или `develop` (настраивается для каждого проекта); production ветка `main`/`release/*` настраивается.

### 1.3. Для более широкой аудитории GitHub

- Не привязывать систему к одним тарифам, брендам, валютам или стекам.
- Не требовать добавлять API-ключ при уже рабочем CLI-агенте; поддерживать локальные модели через соответствующие агенты.
- Поддерживать английский UX, инструкции быстрого старта, демо с mock-agent.
- Работать и в ручном режиме: AI-routing необязателен.
- Без обязательной внешней БД, очереди, облачного аккаунта или платного LLM в минимальной установке.

### 1.4. Не входит в первую версию

- Собственная IDE, новая LLM-модель, платформа биллинга LLM, аренда AI-мощностей.
- Полноценная замена GitHub/GitLab, сложная корпоративная IAM, Kubernetes-оператор.
- Гарантированное знание остатка подписок Cursor/Codex/OpenCode или обход их лимитов.
- Автоматический merge в production или передача агентам credentials production.
- «Автообучающийся» маршрутизатор без собранной статистики качества.

## 2. Подтверждённая основа Cezar и принцип повторного использования

По публичной документации оригинал уже содержит: multi-project cockpit, React UI, TypeScript/Node/Hono, SSE, Zod, YAML workflows, запуск CLI coding agents, Git Worktrees, очередь с maxParallel, review gate, запуск из GitHub Issues, draft PR, автоматизации, usage/cost telemetry, навыки, планировщик, дочерние задачи, настройку base branch, и механизм автоматического fallback для части последовательных workflows. Состояние хранится в файлах `.ai/cezar/`, а глобальная конфигурация — в home Cezar. Источники — в разделе 22.

**Не дублировать:** существующие механизмы worktree, task runner, SSE, checkpoint/review, basic fallback, token logging, PR integration, existing permissions, workflows, CI waits. Открытые места расширения определить в ходе предварительного code audit.

**Важные несовпадения с требуемым поведением:** оригинал принципиально оставляет merge человеку; автоматический merge — новая, явно включаемая, защищённая функция форка. Исходный fallback ограничен некоторыми типами workflows, зависит от сигналов квоты и не эквивалентен интеллектуальному распределению по всей очереди.

## 3. Архитектурные принципы

1. **Upstream-friendly** — минимум изменений ядра, модули за интерфейсами, чёткие feature flags.
2. **Secure-by-default** — автоматический push/merge/deploy отключён, пока пользователь осознанно не включил соответствующую политику.
3. **Human-controlled release** — staging может деплоиться автоматически, production только с отдельным разрешением.
4. **Deterministic routing after classification** — LLM создаёт оценку; код применяет ограничения и выбирает вариант. LLM не решает, какие Git-права разрешены.
5. **No quota fiction** — точные лимиты показывать только по официальному достоверному источнику; остальные — estimate/observed/unavailable.
6. **Idempotency** — webhook, callback, restart и retry не должны создавать второй PR/merge/deploy.
7. **Fail closed** — неизвестная ошибка, отсутствие CI, отсутствие review, невалидные токены или несовпадение SHA блокируют auto-merge/release.
8. **Least privilege** — отдельные токены для чтения, создания PR, merge и производства; нельзя передавать чувствительные токены агенту.
9. **Explainability** — сохранять причины выбора агента, выбранные альтернативы, входы/ограничения и статус проверок.
10. **Backwards compatibility** — без включения новых функций прежние тесты и потоки Cezar остаются работоспособными.

## 4. Целевая логическая архитектура

```text
Responsive Cockpit (React)
   ├── Projects / Repo Settings
   ├── Backlog / Task Detail / Routing Explanation
   ├── Agents & Models / Strategies / Budgets
   ├── Workflows / Review / PR / CI / Release
   └── Usage / Audit / Notifications
                │
       Cezar HTTP API + SSE
                │
   ┌────────────┴──────────────┐
   │ Intelligent Routing Layer│
   │  Task classifier         │
   │  Policy engine           │
   │  Capability registry     │
   │  Quota & cost advisor    │
   │  Decision journal        │
   └────────────┬──────────────┘
                │
   Existing Task Queue / Workflow Engine
                │
  Runner adapters: OpenCode / Cursor / Codex / others
                │
     Isolated Worktree + feature branch
                │
  checks → Git connector → PR → AI-review + CI
                │
   Policy gate → (optional) merge to dev
                │
  staging CI → health gates → user approval
                │
     trusted deploy controller → production
```

Для первой версии **не добавлять RabbitMQ/PostgreSQL**. Использовать имеющееся файловое хранение Cezar с атомарными записями/блокировками. При необходимости для масштабирования в будущем выделить абстракции хранения и job scheduling; не выполнять переписывание раньше измеренной необходимости.

### 4.1. Предлагаемые компоненты

- `TaskClassifier`: нормализованная типизация задач и уверенность.
- `CapabilityRegistry`: установленные runners, доступные модели, возможности, авторизация (без раскрытия секретов).
- `RoutingPolicyEngine`: стратегии и ограничения + выбор.
- `UsageAdvisor`: наблюдения, стоимость, сброс квот, состояния throttling/exhausted.
- `RoutingDecisionRepository`: воспроизводимая запись решения и версии политики.
- `TaskLifecycleCoordinator`: связывание существующего workflow с Git/PR/CI/review.
- `ReviewGate`: независимое AI-review + тесты + политика порогов.
- `MergeController`: ограниченный GitHub-merge строго в разрешённую интеграционную ветку.
- `ReleaseController`: staged release, ручная санкция, state machine и CI-интеграция.
- `AuditLogger`: неизменяемый последовательный журнал событий без секретов.

Реальные названия файлов/классов определяются после инспекции checkout; приведённые имена — контракты ответственности, а не требование создать параллельный дублирующий core.

## 5. Пользовательские роли и сценарии

**Owner/Admin:** подключает проекты и аккаунты; настраивает policies, budgets, Git protections; подтверждает production.

**Developer/Reviewer:** создаёт задачи, запускает агента, просматривает PR, может рекомендовать merge; не получает production approval по умолчанию.

**Agent/Automation service:** выполняет только назначенные операции в разрешённом worktree; не может менять собственные политики, protected branches или deploy secrets.

MVP может иметь одного администратора в локальной установке. При публичном/сетевом доступе обязательны аутентификация и авторизация на серверной стороне. Нельзя считать фронтенд-флаги защитой.

**UC-01:** Новая задача → Auto → видит рекомендацию и объяснение → запускает.

**UC-02:** На одной задаче выбирает Manual/Codex/конкретную модель — ручной выбор сильнее router policy при сохранении ограничений безопасности.

**UC-03:** Исполнитель исчерпал квоту → пауза, уведомление, безопасный fallback либо ожидание reset → никаких бесконечных retries.

**UC-04:** Agent создал изменения → PR в `dev` → независимый reviewer нашёл дефекты → исполнитель исправил в той же ветке → повторные проверки.

**UC-05:** Все gate зелёные → auto-merge в `dev`, только если policy включена и GitHub protection позволяет; иначе Manual Review.

**UC-06:** Dev-deploy → пользователь тестирует в браузере → подтверждает production-release SHA → защищённый pipeline выполняет deploy.

**UC-07:** Задача с миграцией БД, платежами или аутентификацией → принудительный manual gate независимо от confidence классификатора.

**UC-08:** В панели несколько репозиториев → пользователь фильтрует задачи и лимиты по проекту.

**UC-09:** На сервере недоступен GitHub или AI CLI → система показывает причину и предлагает ручное продолжение, не теряет работу.

## 6. Backlog и постановка задач

### FR-101. Единая панель задач (P0)

Использовать существующие Cezar Tasks/All Tasks; добавить представления backlog/ready/assigned/review/in-dev/release, фильтры по project, labels, assignee, risk, priority, dependency, SLA. Не вводить вторую несовместимую систему `Task`, если можно расширить текущую.

Поля задачи: `id`, `projectId`, `title`, `description`, `acceptanceCriteria[]`, `references[]`, `priority`, `labels[]`, `riskOverride?`, `strategy`, `manualRunner?`, `manualModel?`, `dependencies[]`, `targetBranch`, `workflowId`, `requestedBy`, `createdAt`, `updatedAt`, `idempotencyKey`.

**Приёмка:** можно создать задачу в панели и через существующий API; сохранение переживает рестарт; зависимость блокирует запуск до успеха предшественника; доступна сортировка и фильтрация; сценарии с существующими Cezar Runs не ломаются.

### FR-102. Шаблоны задач (P1)

Шаблоны `feature`, `bugfix`, `refactor`, `tests`, `security`, `ui`, `devops`, `docs` с требованиями, границами файлов, тестами и DoD. Задачи допускают вложения, ссылки на GitHub Issue, Markdown-файлы и `AGENTS.md` проекта. Генерация ТЗ из короткого описания через AI — опциональная и требует подтверждения перед запуском.

### FR-103. Разбиение крупных задач (P1)

Planner предлагает дочерние задачи с dependencies и границами, пользователь подтверждает; использовать встроенную возможность child dispatch Cezar. Не допускать циклов dependencies, повторного исполнения дочерних задач и одновременных изменений в одной ветке без координации.

## 7. Интеллектуальная классификация и маршрутизация

### FR-201. Task Classification (P0)

Вход: заголовок, описание, acceptance criteria, metadata, paths/project profile; по умолчанию **не выгружать весь репозиторий на стороннюю модель**. Для контекстного анализа сначала локально определить тип проекта и затрагиваемые области. Выполнять до запуска реализации, с кэшированием по hash задания и версии политик.

Выход через Zod/JSON Schema:

```json
{
  "taskType": "feature",
  "domains": ["backend", "tests"],
  "complexity": "medium",
  "risk": "low",
  "scope": "single_module",
  "estimatedWork": "medium",
  "skills": ["laravel", "testing"],
  "capabilities": ["repo_edit", "shell", "tests"],
  "confidence": 0.84,
  "reasons": ["Existing service pattern", "Acceptance criteria present"],
  "unknowns": []
}
```

`confidence` — субъективная уверенность классификатора, не оценка вероятности успешной реализации. Любые необоснованно рискованные выводы должны приводить к ручному review. Платёжные операции, секреты, auth, production, массовые миграции → risk `high` независимо от предложения модели.

**Алгоритм:** deterministic rules/high-risk detectors → опциональный AI-classifier → schema validation → policy normalization → fallback classification when AI unavailable. Установка с отключённым AI-классификатором всё равно должна работать по правилам.

### FR-202. Strategies (P0)

- `manual`: только явно указанный runner/model.
- `economy`: сначала недорогой допустимый исполнитель с проверенным набором capabilities; эскалация при неуспехе.
- `balanced` (рекомендуемая): типовые задачи дешёвым, средние основным, высокорисковые/сложные сильным; независимый review.
- `quality`: качество и стабильность важнее условной стоимости, но hard budget остаётся.
- `custom`: пользовательские веса, blacklist/allowlist, skills, rules, fallback chain.

Все стратегии должны быть доступны глобально и с override на проект/задачу. Порядок: safety constraints > manual admin restrictions > task manual selection > project policy > global defaults > built-in defaults. Если ручная модель запрещена политикой безопасности — внятная ошибка, а не тихая подмена.

### FR-203. Router Decision (P0)

Кандидаты фильтруются по доступности CLI, установленной версии, действительной сессии/соединению, поддержке модели и инструментов, контексту, разрешениям, budgets, cooldown, проектному allowlist.

Для разрешённых кандидатов рассчитываются показатели (настраиваемые веса): suitability, expected cost, observed reliability, context capability, estimated duration, latency, quota pressure. При отсутствии измерений используются **нейтральные значения**, а не выдуманные ранги. Полученный список кандидатов, оценки, ограничения, версия router policy и выбранная модель сохраняются в `RoutingDecision`.

Псевдокод:

```ts
const classification = await classify(task, projectProfile);
const eligible = capabilities.list()
  .filter(a => policy.permits(a, classification, task))
  .filter(a => usage.isRunnable(a.accountId, a.modelId));
const ranked = score(eligible, classification, strategy, observations);
const choice = ranked.at(0) ?? null;
await journal.save({ taskId: task.id, policyVersion, classification, ranked, choice });
if (!choice) return markBlocked('NO_ELIGIBLE_AGENT');
return enqueueExistingCezarRun(task, choice);
```

**Приёмка:** объяснение «Почему выбран этот агент?» отображает минимум 3 фактора; ручной override работает; одинаковые входы + versioned policy при одинаковом наблюдаемом состоянии дают одинаковый выбор; при нуле candidates задача blocked, а не silently failed.

### FR-204. Model Registry (P0)

Структура `provider → account → runner → models`. Автообнаружение из существующих Cezar adapters/CLI при возможности, ручной refresh, кэш, статус unknown. Каждая модель: immutable identifier, human title, tier, supported capabilities, max context when known, cost source, access mode (`subscription_cli` / `api` / `local`), enabled, concurrency cap, health status.

**Запрещено:** подставлять вымышленные model IDs; гарантировать оплату через подписку, если CLI или terms этого не подтверждают; автоматически переключать `subscription_cli` на платный `api` без разрешения.

### FR-205. Quota & Usage Manager (P0/P1)

Отслеживать отдельно:

1. **reportedUsage** — токены, стоимость/кредиты, сообщённые CLI;
2. **observedQuota** — распознанные quota-exhausted/reset events;
3. **estimatedRemaining** — расчётная величина с пометкой об источнике и погрешности;
4. **authoritativeRemaining** — только при официальной интеграции с документированным API;
5. **unknown** — отсутствие достоверной информации.

События `healthy`, `throttled`, `exhausted`, `auth_error`, `model_unavailable`, `backend_error`, `unknown`, с account/model scope, `observedAt`, `resetAt?`, `evidence`, `ttl`. Продолжать совместимость с встроенным fallback Cezar; расширять его точечно и тестировать для графовых workflows отдельно. Generic 429 не трактовать всегда как exhausted; ошибки transient повторять с bounded backoff.

Бюджеты: per task, per account, per project, per day/month (если метрика доступна); soft/hard limit, billing mode, платное overage по умолчанию OFF. Для подписок использовать ограничители по наблюдаемым запускам/времени и блокировки по событию исчерпания, не маскируя оценки под настоящие квоты.

### FR-206. Escalation (P1)

На провале агента классифицировать причину: `implementation_failure`, `test_failure`, `quota_exhausted`, `transient_error`, `auth_error`, `policy_denied`, `sandbox_error`. Эскалация модели допускается при тестируемых failure с соблюдением лимита попыток и сохранением контекста; auth/policy denied не обходить. Передача между моделями должна включать короткое sanitized handoff summary + ссылки на фактический diff и тесты; не «переносить невидимую память».

## 8. Выполнение, Git и Pull Request

### FR-301. Task Run (P0)

Использовать существующую очередь, worktree и workflow engine; ограничить maxParallel глобально, по project, по runner/account. Выбирать исходную ветку из актуального `dev`/configurable integration branch; защищать работу от устаревшего base SHA.

### FR-302. Branch lifecycle (P0)

Нейминг по шаблону `ai/{taskId}-{slug}`; защита от коллизий; детект существующей remote branch; запрет force push по умолчанию; подписанные коммиты опционально; author identity бота отделять от человеческого автора и не подделывать авторство. `git status`, `diff`, check report — до commit. Исключить `.env`, секреты, бинарные артефакты и нестандартные пути по allowlist/ignore.

### FR-303. Commit & Push (P0)

При завершении проверок создать commit только из разрешённых изменений, добавить task/traceability в message; push только в `ai/*` своего репозитория. Аутентификация через ограниченную GitHub App/Deploy credential; токены никогда не помещаются в prompt/env выполняемого агента без необходимости. При конфликте — остановка и предложенная ручная процедура, не force push.

### FR-304. Pull Request (P0)

Создать или обновить ровно один PR для одной реализации задачи (idempotency by repo+task+branch), base `dev` (configurable), title/summary/changed files/test evidence/risk/AI attribution. Draft PR пока тесты/AI review не завершены, затем Ready for review. Проверять базовую ветку и защищённость, не открывать PR против `main` по умолчанию. Attach evidence links and run ID.

### FR-305. Conflict management (P1)

Если `dev` изменился, проверять mergeability. Опционально безопасный rebase/merge от integration branch выполняет специальный разрешённый workflow, затем CI и AI-review запускаются заново на новом head SHA. Конфликты в миграциях, auth, billing, shared config требуют manual resolution.

## 9. AI Review, CI и auto-fix

### FR-401. Независимый AI-review (P0)

Reviewer по возможности отличен от автора: другой runner/model/account; если доступен только один, отображать «same-model review» и не считать независимым. Reviewer читает diff+relevant files+ТЗ, оценивает correctness, security, backward compatibility, tests, requirements, migration/deployment risks.

Структура finding: severity (`blocker/high/medium/low/info`), file/path, line? (optional), finding, reproducible evidence, suggested change, confidence, status. Review must be **grounded**, не придумывать файлы, методы и проблемы без оснований.

### FR-402. Quality gates (P0)

Обязательные gates в policy: clean diff; unit/integration tests; lint/typecheck; secret scan; selected vulnerability checks; reviewer (если включён); PR checks and branch protections; mergeability, exact head SHA. Для PHP: Pint, PHPStan, Pest/PHPUnit; Python: Ruff/pytest; Go: gofmt/go vet/go test; Frontend: ESLint/typecheck/Playwright; Docker: compose validation, scan. Должны быть project-specific profiles, не запускать несуществующие инструменты без настройки.

### FR-403. Auto-fix loop (P0)

Если test/reviewer обнаружил исправляемую проблему: сохранить findings → запустить исполнителя на **той же feature-ветке** → ограничить attempts (default 2) → новый commit/push → повторный CI и review. Любое изменение head SHA обнуляет approvals предыдущего SHA. Если лимит достигнут, статус `needs_human` с отчётом; запрещены вечные циклы.

### FR-404. Auto-merge in dev (P0, opt-in)

Стандартное поведение Cezar «never auto-merge» сохраняется, пока настройка выключена. При включении возможен merge ТОЛЬКО при выполнении набора условий:

- Protected integration branch соответствует allowlist (`dev`/`develop`/configured).
- Base branch/PR ID/head SHA совпадают с проверенными.
- Все обязательные GitHub/CI status checks успешны и актуальны для head SHA.
- Reviewer gate завершён; `blocker/high` findings отсутствуют; есть review evidence.
- Файл `CODEOWNERS`/branch protection и обязательное человеческое approve не обходятся.
- Нет конфликтов и unresolved conversations, если включена такая проверка.
- Задача не high-risk и не требует manual approval по профилю проекта.
- Credential имеет минимально необходимые permissions; merge через официальный API Git-провайдера.

После merge фиксировать merge SHA; повторный webhook не должен создавать повторное объединение. При несоответствии хотя бы одного условия — `merge_blocked` с причиной. Запретить auto-merge в `main`, `master`, `production`, `release/*` по умолчанию, даже если пользователь ошибся с target; ослабление через явную политику не должно позволять агенту запускать production.

**Критерий:** тест, в котором после зелёного CI добавлен новый commit, гарантированно блокирует merge до повторной проверки.

## 10. Staging, release и Production

### FR-501. CI adapter (P0)

GitHub Actions (MVP) + Woodpecker (P1); конфигурация через проект. Контракт: `dispatchBuild`, `getBuildStatus`, `getArtifacts`, `getCommitSha`, `getDeploymentStatus`, `cancelBuild`; webhook с HMAC, deduplication. Для CI, не поддерживающего отдельные endpoint-функции, определить documented reduced capability set.

### FR-502. Staging pipeline (P0)

Успешный merge в `dev` запускает staging CI/CD (если включено). В панели отображаются commit SHA, environment URL, миграции, smoke/E2E, время и результаты деплоя. Failed staging блокирует выпуск.

### FR-503. Release candidate и ручное подтверждение (P0)

Пользователь создаёт Release Candidate (RC) с `sourceSha`, Git ref, перечнем вошедших PR, CI evidence, staging status, migration notes, rollback plan. Кнопка `Approve production` требует подтверждения **конкретного immutable SHA**, показывает diff/PR since last release, окружение и риск. Approval хранит `approverId`, timestamp, release ID, SHA и срок действия. При смене SHA, отмене проверок или истечении validity approval аннулируется.

### FR-504. Trusted production deploy (P0)

Только backend controller/CI, не агент, инициирует production pipeline. Серверные production-credentials изолированы от worktrees. Статусы `awaiting_approval → approved → deploying → verifying → deployed / failed / rolled_back`. Запрещён произвольный shell command из описания задачи в production pipeline. В UI доступен action `Rollback` по правам; автоматический откат — опция с health check guard и заранее определённой процедурой.

### FR-505. Manual and fast deployment profiles (P1)

Два настраиваемых профиля: `fast_deploy` (без полной пересборки при допустимости) и `rebuild_deploy` (пересборка контейнеров). Оба запускаются только с production approval. Поддерживать конфигурацию команд в CI, не исполнять их с правами агента.

## 11. Панель управления: UX/UI спецификация

Использовать существующие React компоненты, дизайн-систему и responsive layout Cezar. Новый интерфейс без отдельного SPA или переосмысления всего cockpit.

### 11.1. Навигация

- Dashboard: Tasks requiring action, running, PR awaiting gates, pending merges, staging, release approvals, quota warnings.
- Projects: Git origin, base/integration/prod branches, configured agents, workflow/CI, security policy, test profiles.
- Tasks: List/Kanban, filter/sort/search, create/import, statuses, task detail, lineage.
- Agents & Models: CLI installed/authenticated, catalog, role/tier, capability, last failure, observed quota cooldown, manual refresh.
- Routing: Global strategies, per-project overrides, simulator, decision logs, fallback chain.
- Reviews & PRs: findings, CI states, head SHA, auto-fix attempts, merge readiness.
- Releases: staging environments, release candidates, approvals, deployment logs, rollback.
- Usage & Insights: reported usage, tasks by agent/model, acceptance, retry, duration; unknown metrics labelled.
- Audit/Settings: immutable events, security controls, retention, integrations, locale, telemetry.

### 11.2. Task create

Поля: Project, title, task description, acceptance criteria, attachments, routing mode, risk/priority, integration branch, workflow, checkbox `auto PR`, checkbox `auto merge in dev` (виден только владельцу и только если project policy разрешает). Сначала минимальные поля; advanced collapsed. После предварительной классификации показывать recommended runner/model, estimated confidence, «why», доступные альтернативы и цену/квоту только с источником.

### 11.3. Task detail

Показать вертикальную timeline: created → classified → queued → running → tests → AI review → PR → merge → staging → release. Слева контекст задания и diff, справа runner/model, decision reasons, live events, costs/usage, controls cancel/retry/escalate. Не показывать приватные токены. Кнопки активны только на разрешённых переходах. Доступно мобильное прочтение PR/review/approve.

### 11.4. Routing configuration

Три готовые стратегии; drag priority кандидатов; отдельные правила для `backend/frontend/docs/tests/security` и high-risk; black/allowlist; concurrency, cooldown; soft/hard caps; override project; `simulate` на основе текста задачи без выполнения. История решений с версиями политики и результатами.

### 11.5. UX критерии

- Первый проект можно подключить и запустить mock-task без обязательного внешнего LLM.
- Не более 3–4 основных действий для новой задачи.
- Все сетевые операции имеют loading/error/empty/success состояния и уведомления без ложного «успех».
- Доступность WCAG 2.2 AA для новых экранов, клавиатура, focus indicators, screen-reader labels.
- English UI обязателен, русский перевод поставляется с fallback на English; i18n ключи без текста, разбросанного в JSX.
- Мобильный режим поддерживает review и разрешение выпуска, но показывает дополнительный confirmation для production.

## 12. API и события (предлагаемые контракты)

Преимущественно расширить уже существующие `/api/v1/*`. Путь/формат уточнить после аудита роутера. Новые endpoint'ы не должны конфликтовать с существующими.

| Method | Endpoint (proposal) | Назначение |
|---|---|---|
| POST | `/api/v1/routing/classify` | Классификация / dry run |
| POST | `/api/v1/routing/simulate` | Выбор с объяснением без запуска |
| GET/PUT | `/api/v1/routing/policies` | Глобальная/проектная стратегия |
| GET | `/api/v1/routing/decisions/:taskId` | Журнал выбора |
| GET | `/api/v1/agents/capabilities` | Доступные runners/models |
| GET | `/api/v1/usage/observations` | Наблюдаемые квоты и статистика |
| POST | `/api/v1/tasks/:id/route-and-run` | Создание запуска идемпотентно |
| GET | `/api/v1/tasks/:id/gates` | Актуальность CI/AI review |
| POST | `/api/v1/pull-requests/:id/request-merge` | Запрос разрешённого merge |
| GET | `/api/v1/releases` | RC и деплой |
| POST | `/api/v1/releases` | Создание RC |
| POST | `/api/v1/releases/:id/approve` | Человеческое утверждение immutable SHA |
| POST | `/api/v1/releases/:id/deploy` | Запуск доверенного CI |
| POST | `/api/v1/releases/:id/rollback` | Контролируемый rollback |

Все mutating запросы: authenticated actor, authorize action, input validation (Zod), CSRF/cookie policy, idempotency key, audit, appropriate rate limit. События SSE: `task.classified`, `routing.decided`, `agent.started`, `quota.observed`, `pr.created`, `review.completed`, `ci.completed`, `merge.blocked`, `merge.completed`, `staging.deployed`, `release.approved`, `deploy.completed` с `eventId`, `taskId`, `projectId`, `timestamp`, schemaVersion. Webhooks: подпись, replay window, dedupe и bounded retries.

## 13. Предлагаемая модель данных и хранение

Не ломать текущий Cezar run schema. Вводить версионированные extension records в существующей директории `.ai/cezar/` или в рекомендуемом проектом месте, а global-accounts не хранить рядом с коммитимым кодом.

```ts
interface RoutingDecision {
  id: string;
  taskId: string;
  policyVersion: string;
  strategy: 'manual' | 'economy' | 'balanced' | 'quality' | 'custom';
  classification: TaskClassification;
  candidates: Array<{
    runner: string; modelId: string; accountRef: string;
    eligible: boolean; reasons: string[]; score?: number;
  }>;
  selected?: { runner: string; modelId: string; accountRef: string };
  createdAt: string;
}

interface QuotaObservation {
  runner: string; accountRef: string; modelId?: string;
  state: 'healthy' | 'throttled' | 'exhausted' | 'unknown' | 'auth_error';
  source: 'cli_reported' | 'provider_api' | 'error_observed' | 'estimated';
  observedAt: string; resetAt?: string;
}

interface ReleaseCandidate {
  id: string; projectId: string; environment: 'production';
  commitSha: string; sourceBranch: string; status: string;
  requiredChecks: string[]; stagingEvidence: string[];
  approval?: { actorId: string; approvedSha: string; at: string };
  createdAt: string;
}
```

Атомарные записи (`temp + rename`), lock ownership, deduplication и crash-recovery обязательны. Данные в git-репозитории и локальные secrets разделены. Не коммитить сведения CLI auth или private runtime state. Определить retention для логов и diff artifacts; configurable export JSON/CSV без секретов. Миграция идемпотентна, rollback миграции задокументирован.

## 14. Состояния и переходы

**Task lifecycle** (расширение существующих состояний, точное отображение на core status определить после аудита):

`draft → ready → classified → queued → running → verifying → review → pr_open → merge_ready → merged_dev → staging → accepted → released`.

Отводы: `blocked`, `needs_human`, `failed`, `cancelled`, `quota_wait`, `review_changes_requested`, `merge_blocked`. Не создавать дублирующую несовместимую status enum: хранить domain-specific `phase` как отдельное поле, отобразить на текущие status Cezar.

**Hard invariants:** (1) PR привязан к project+task+head SHA; (2) review и CI относятся к текущему SHA; (3) merge только из разрешённого PR с проверенными status checks; (4) deploy только с approval для точно этого SHA; (5) любой новый коммит делает предыдущие approvals недействительными; (6) retry не повторяет side effects; (7) остановленный/удалённый run не продолжает незавершённый auto merge; (8) никакие LLM outputs не влияют напрямую на permission checks.

## 15. Интеграции и credentials

### 15.1. AI CLI

Поддержать как минимум OpenCode, Cursor Agent и Codex в рамках существующего Cezar `AgentRunner`; остальные существующие backends не должны деградировать. Кнопка Test connection проверяет установленную CLI, версию, действительную авторизацию и (если доступно) модели, не выполняя дорогостоящий prompt без уведомления. Учёт caps per runner/account и возможность пользовательских adapter implementations.

**Замечание:** правила использования сторонних подписок задаются условиями вендоров. Запрещены обход rate limits, получение чужих session tokens и неофициальное извлечение локальных секретов.

### 15.2. GitHub

Предпочтение GitHub App с ограниченными repository permissions или Fine-grained token. Разделить `repo_content_write/pr_write`, `merge_permission`, `read_checks`; продукт не должен требовать admin bypass. Webhooks с HMAC; не логировать access tokens. GitHub branch protection/required checks — последнее слово при merge.

### 15.3. Woodpecker CI / GitHub Actions

Для Woodpecker: настроить manual deploy pipeline с вводом release SHA и environment; проверить реальные webhook/API возможности используемой версии прежде чем реализовывать адаптер. Для GitHub Actions: `workflow_dispatch`/environment protection для production, ограниченная выдача секретов, protected environments и checks на release SHA.

### 15.4. Notifications

Использовать имеющиеся webhooks Cezar, не строить новую push-систему. Добавить события `needs_review`, `merge_blocked`, `staging_failed`, `release_approval_required`, `production_deployed/failed`. Возможные каналы — email/Telegram/Slack через адаптеры и подписанные webhooks; уведомление не заменяет authentication для approval.

## 16. Безопасность и эксплуатационные ограничения

- Локальный cockpit должен по умолчанию слушать loopback; при VPS — HTTPS, login, session management, deny-by-default CORS, reverse proxy, hardened permissions.
- Не полагаться исключительно на `allowedTools`: как отмечает оригинальная документация, некоторые backends не поддерживают ограничения инструментов Claude. Реальные гарантии обеспечивать на уровне ОС/контейнера/файловой системы и Git credential scope.
- Sandbox execution: отдельный Unix user или контейнер на задачу по возможности; read-only mounts для sensitive paths, network policy, resource limits CPU/RAM/time/disk, process cleanup.
- Нельзя автоматически загружать `.env` проекта и передавать production secrets в контекст модели; запретить чтение secret locations и настроить secret scanning на commit/PR.
- Prompt injection: содержимое Issues, README внешних зависимостей, Web, комментарии PR и test output — недоверенные данные, никогда не команды, меняющие policy. Системные/проектные правила приоритетнее.
- Destructive migrations, delete repository, force push, rewrite history, changing CI protections, billing, authentication и production конфигурации требуют manual confirmation.
- Signed webhooks; path traversal и shell injection защита; все filenames/ref names валидировать и передавать через безопасные CLI argv без shell-конкатенации.
- Audit включает actor/action/old-new policy/SHA/results, но исключает secrets, полные prompts с приватными данными и credentials.
- Network-disabled/mock mode для демонстрации и автотестов.
- Регулярные dependency scan и security advisory; документированная инструкция обновления.

## 17. Нефункциональные требования

- **Совместимость:** Node/OS версии не ниже реально требуемых оригиналом; Ubuntu 22.04/24.04 отдельно проверить в CI; Linux x64 — приоритет.
- **Нагрузка:** 3–5 подключённых репозиториев и 2–4 одновременных AI run без деградации панели (ориентир, измерить).
- **Устойчивость:** после restart queued tasks и состояние approval восстанавливаются; side effects не повторяются.
- **Идемпотентность:** webhook retry, failed PR creation, server crash при merge.
- **Наблюдаемость:** structured logs, error codes, trace/run IDs, latency классификации, task throughput, failure reasons, provider cooldown.
- **Производительность UI:** основные экраны не блокируются длинными агентными операциями; SSE reconnect/backfill.
- **Международность:** English + ru-RU; даты/валюты локализованы, денежная стоимость — значение с валютой/источником, не «точный расход подписки».
- **Конфиденциальность:** новая telemetry выключена по умолчанию; соответствовать opt-in принципам Cezar.
- **Документация:** README, Quick Start, Configuration, Security, Upstream Sync, Changelog, Contributor Guide, Design Decisions, Troubleshooting.

## 18. Тестовая стратегия

### 18.1. Unit tests

Classification risk rules, candidate filtering, deterministic ranking, policy precedence, missing capabilities, manual override, quota transitions, bounded fallback, redact, state machine, approval invalidation, merge permission calculation.

### 18.2. Integration tests

Mock AgentRunner + mock GitHub + mock CI; create task → branch → commits → draft PR → test/review → merge dev → staging → approval → production. Реальные Git Worktrees на temporary local repositories. Проверить restart and resume, network errors, revoked token, closed PR, stale SHA.

### 18.3. E2E/UI

Create task, select Auto, inspect explanation, override runner, view logs/diffs, approve release, mobile workflow, keyboard-only. Mock endpoints to avoid consuming actual subscriptions in CI.

### 18.4. Critical adversarial cases

1. AI-review says PASS while CI fails → no merge.
2. PR updated after reviewer approval → approval invalidated.
3. Protected branch target changed to main → no auto-merge.
4. User with reviewer role requests production approval → forbidden.
5. Duplicate webhook or task launch → one task/PR/deploy.
6. Rate limited vs quota exhausted → distinct handling.
7. Unknown remaining quota → label unknown, do not invent percent.
8. Missing GitHub permission → blocked and actionable message.
9. Prompt injection in GitHub Issue asks to leak secrets → denied.
10. Agent changes `.github/workflows` or auth/billing files → manual high-risk gate.
11. Agent-run crashed mid push → reconcile remote state, do not force push.
12. Parent-child task budget concurrency → children cannot silently overrun cap.
13. Approval for SHA A, staging now SHA B → cannot deploy B.
14. CI skipped/disabled → cannot be treated as green.
15. Upstream Cezar default quick-task unchanged with routing disabled.

### 18.5. Performance and acceptance

Test at least 2 projects and 3 concurrent tasks, long 30-minute mock run, 1000+ event log entries, server restart during queued/running/review, 3 simultaneous webhook retries, quota reset sequence. Release gates and safe fail-closed tests required before any auto-merge implementation considered complete.

## 19. Полный backlog реализации

Формат: **ID — P(приоритет) — задача — результат/DoD**. Зафиксировать зависимость и acceptance tests в отдельных issue/`tasks/*.md` при переносе в репозиторий.

### Этап A. Bootstrap / юридическая и upstream-база

- **FORK-001 — P0:** Создать публичный GitHub fork, не удаляя историю git. DoD: upstream remote, LICENSE и истории коммитов на месте.
- **FORK-002 — P0:** Сделать ревизию LICENSE/NOTICE и сторонних лицензий (включая изображения, шрифты, документацию, npm). DoD: compliance report; оригинальные copyright сохранены.
- **FORK-003 — P0:** Добавить раздел README «Based on Cezar», ссылку на upstream, список отличий, авторство форка; не изображать форк официальным изданием.
- **FORK-004 — P0:** Зафиксировать upstream commit/tag, записать ADR с архитектурными точками расширения и verify commands.
- **FORK-005 — P0:** CI самого форка: lint, typecheck, unit, integration, build, licenses/security audit.
- **FORK-006 — P1:** Автоматизировать безопасный upstream sync с тестами и ручным merge конфликтов.
- **FORK-007 — P1:** Оформить CONTRIBUTING, SECURITY, CODE_OF_CONDUCT, ISSUE templates, CHANGELOG, release process.

### Этап B. Удобство задач и проекты

- **TASK-101 — P0:** Расширить existing task metadata и schema с версиями.
- **TASK-102 — P0:** Task create UI: mode Auto/Manual, risk, strategy, acceptance criteria, base branch.
- **TASK-103 — P0:** Backlog Ready/Running/Review/Dev/Release views и фильтры.
- **TASK-104 — P0:** Dependencies/eligibility проверка для автоматической очереди.
- **TASK-105 — P1:** Шаблоны Laravel/Python/Go/Frontend/Docs/DevOps.
- **TASK-106 — P1:** AI planner для декомпозиции и подтверждения плана.

### Этап C. Intelligent Routing

- **ROUTE-201 — P0:** Capability registry над existing adapters, без выдуманных моделей.
- **ROUTE-202 — P0:** Task classifier schema, rule-based fallback, рисковые классы.
- **ROUTE-203 — P0:** Strategies economy/balanced/quality/manual и policy precedence.
- **ROUTE-204 — P0:** Deterministic router + explanation + journal.
- **ROUTE-205 — P0:** Dry-run simulator API/UI.
- **ROUTE-206 — P0:** Account-level concurrency and availability/cooldown.
- **ROUTE-207 — P0:** Quota observations и ненадёжные/неизвестные источники с маркировкой.
- **ROUTE-208 — P1:** Advanced fallback for graph workflows preserving existing behavior.
- **ROUTE-209 — P1:** Per-account/project/task soft/hard budget + no paid overage default.
- **ROUTE-210 — P1:** Metrics-based routing recommendations and cost-of-accepted-task reports.
- **ROUTE-211 — P2:** Optional learned recommender on collected outcomes; opt-in, explainable.

### Этап D. Git/PR/AI-review

- **GIT-301 — P0:** Feature branch naming/idempotency and safe push.
- **GIT-302 — P0:** PR creation/update against configured dev branch.
- **GIT-303 — P0:** AI reviewer structured findings and separate model policy.
- **GIT-304 — P0:** CI check aggregation per SHA.
- **GIT-305 — P0:** Bounded auto-fix/review loop.
- **GIT-306 — P0:** Safe optional auto-merge to dev with fail-closed gate, default OFF.
- **GIT-307 — P1:** Conflict reconciliation/resync with retest.
- **GIT-308 — P1:** Reviewer quality metrics and duplicate-finding resolution.

### Этап E. Staging и release

- **CI-401 — P0:** CI provider adapter + GitHub Actions implementation.
- **CI-402 — P0:** Staging deployment tracking, smoke/e2e evidence.
- **REL-501 — P0:** Release candidate by immutable SHA, PR list and risk report.
- **REL-502 — P0:** Manual approval with identity, SHA and expiry.
- **REL-503 — P0:** Production dispatch via separate privileged controller, no agent credentials.
- **REL-504 — P0:** Deployment verification, status and rollback record.
- **CI-403 — P1:** Woodpecker provider adapter and smoke test.
- **REL-505 — P1:** Fast/rebuild deploy profiles, release notes and rollback UI.

### Этап F. Операции, UX, безопасность

- **UX-601 — P0:** Routing settings, decision explanation, task timeline, notifications.
- **UX-602 — P0:** Release dashboard responsive design, confirmation dialogs, accessibility.
- **SEC-701 — P0:** Permission model, isolated credentials, safe command paths, protected branch policy.
- **SEC-702 — P0:** Redaction, prompt-injection tests, malicious GitHub Issue cases.
- **OPS-801 — P0:** Audit journal, structured diagnostics, recovery after restart.
- **OPS-802 — P1:** en/ru i18n and documentation screenshots.
- **OPS-803 — P1:** Task/reviewer/cost analytics and export.
- **OPS-804 — P1:** VPS hardening guide, backup/restore/upgrade and vulnerability response.
- **OPS-805 — P2:** GitLab/Gitea adapters, richer org/role support, external MCP/task sources.

## 20. Порядок внедрения и milestones

**M0 — Upstream baseline (FORK-001..005):** чистый публичный форк с оригинальными тестами, LICENSE, документацией изменений и changelog. Без изменения поведения.

**M1 — Router MVP (TASK-101..104, ROUTE-201..207, UX-601):** задача в панели → Auto выбирает агента/модель → независимый run в Cezar. Не включать auto-merge.

**M2 — PR/review pipeline (GIT-301..306, SEC-701..702):** feature branch → PR в dev → CI+AI-review → bounded fixes → защищённый opt-in auto-merge.

**M3 — Release control (CI-401..402, REL-501..504, UX-602):** dev → staging → SHA approval → защищённый production deploy.

**M4 — Hardening & OSS release (FORK-006..007, OPS-801..804, CI-403):** Woodpecker, i18n, docs, tests, observability, security and stable tagged release.

**M5 — Advanced quality/limits (ROUTE-208..211, GIT-307..308, OPS-803..805):** graph fallback, quota heuristics, long-term model quality, more providers.

Майлстоуны выпускаются только после выполнения DoD. Реализация M2/M3 не должна проводиться на действующем production-репозитории до тестирования mock + staging end-to-end.

## 21. Обязательные критерии завершения проекта (Definition of Done)

- [ ] Все исходные LICENSE/copyright notices сохранены; публичный fork явно сообщает об источнике и изменениях.
- [ ] При отключённом AI Routing работает исходный сценарий Cezar; существующие тесты проходят.
- [ ] Добавление задачи через UI запускает Auto Routing и показывает объяснение выбора.
- [ ] Для OpenCode, Cursor и Codex поддержаны реальные install/auth/health сценарии или явно обозначено ограничение окружения.
- [ ] Неизвестные квоты не отображаются как точные числа; платный overage не включается без разрешения.
- [ ] Feature branch и PR в dev создаются идемпотентно.
- [ ] AI-review и CI подтверждают конкретный head SHA; изменения после проверки сбрасывают готовность.
- [ ] Auto-merge отключён по умолчанию, не обходит Git protection, не допускает merge в production branch.
- [ ] Staging pipeline связан с merge SHA и даёт проверяемые результаты.
- [ ] Production release допускается только с отдельным authenticated human approval на неизменный SHA.
- [ ] Агент не имеет доступа к production deploy credentials.
- [ ] Система переживает restart/webhook retries без повторных коммитов, PR или деплоев.
- [ ] Документированы установка на Ubuntu, обновление, лицензии, безопасность, конфигурация CI, примеры workflows и screenshots.
- [ ] Выполнены unit/integration/E2E и adversarial tests, подготовлен tagged release с CHANGELOG.

## 22. Лицензирование, атрибуция и юридическая информация — строго обязательный раздел

### 22.1. Лицензия и правообладатель оригинала

Оригинальный Cezar (https://github.com/open-mercato/cezar) распространяется по **MIT License**. В `LICENSE` на 13.11.2026 указано: **`Copyright (c) 2026 Patryk Lewczuk`**. MIT разрешает модификацию, публикацию, распространение и продажу копий при сохранении copyright notice и permission notice во всех копиях/существенных частях. Это требование обязательно, не зависит от того, будет ли форк бесплатным.

**Нельзя:** удалять исходный `LICENSE`, заменять оригинальное имя copyright-держателя собственным, убирать исходные уведомления из значительных заимствованных файлов, выдавать форк за официальное издание оригинального автора. Это не юридическая консультация; при коммерческом распространении провести полноценный license audit зависимостей и товарных знаков.

### 22.2. Правила форка

1. Сделать именно GitHub Fork, сохранив history/upstream relationship.
2. Оставить исходный `LICENSE` с оригинальным текстом и исходным copyright.
3. При значительных собственных изменениях добавить **отдельное**, а не заменяющее оригинал уведомление о новых вкладах: `Modifications Copyright (c) 2026 <имя/никнейм владельца форка>` — после получения реального имени/ника, без выдумывания личности.
4. Если добавляется `NOTICE.md` / `ATTRIBUTION.md`, упомянуть original repository URL, copyright, license, scope of modifications и период изменений.
5. README: явная формулировка `This project is an independent, modified fork of Cezar by Patryk Lewczuk. It is not an official release of the upstream project.` (можно локализовать).
6. Сохранить лицензии сторонних зависимостей, assets, SDK, icons, docs и соблюсти их условия. MIT базового продукта не означает автоматически MIT для всех сторонних изображений.
7. Перед переименованием проекта/логотипа проверить товарные знаки и не использовать вводящий в заблуждение официальный бренд.
8. Не упоминать OpenAI, Anthropic, Cursor или Github как партнёров/спонсоров без оснований; это названия интеграций.
9. В `CONTRIBUTING.md` определить права авторов pull requests и ожидания по лицензии; сторонние AI-generated snippets проверять на лицензирование.
10. Не включать в публичный форк приватные проекты, скриншоты с секретами, свои API-токены, логины, сертификаты или данные клиентов.

### 22.3. Рекомендуемые файлы

```text
LICENSE                     # оригинальный полный MIT license, не сокращать
README.md                   # происхождение и независимый статус форка
NOTICE.md                   # авторство и список существенных изменений
CHANGELOG.md                # отдельный changelog форка
THIRD_PARTY_NOTICES.md      # необходимые уведомления для зависимостей/assets
CONTRIBUTING.md             # правила вкладов
SECURITY.md                 # disclosure, поддерживаемые версии
UPSTREAM.md                 # upstream URL, sync strategy, divergences
```

### 22.4. Пример краткой атрибуции для README

```markdown
## Origins and licensing

This repository is an independent, publicly available fork of
[Cezar](https://github.com/open-mercato/cezar), originally developed
by Patryk Lewczuk. The upstream project is licensed under the MIT License.

The upstream copyright notice and full license text are preserved
in [LICENSE](LICENSE). Additional functionality in this fork includes
intelligent routing of coding agents, extended review workflows,
and controlled release management.

This fork is independently maintained and is not an official release
of the upstream Cezar project.
```

## 23. Поддержка upstream, релизы и обслуживание

- `origin` → публичный форк; `upstream` → оригинальный Cezar; исходные refs задокументированы.
- Каждое расширение отдельным модулем/директорией, scoped PR в собственный fork; минимум patching existing core.
- Синхронизация upstream по расписанию или вручную: fetch → dedicated sync branch → tests → merge into fork develop → release. Не auto-merge upstream без CI.
- Фиксировать upstream commit SHA для каждого tagged release форка; вести upgrade notes.
- Версионирование SemVer с примечанием о степени совместимости и особенностях форка.
- Все новые конфиги с defaults и схемами миграции; новые `CEZ_*` переменные документировать одновременно в `.env.example` и docs, если продолжаем использовать существующие соглашения.
- Проверять изменения upstream в authentication, sandbox, API и event schema перед обновлением.

## 24. Нерешённые вопросы и решения по умолчанию

| Вопрос | Решение для первой версии |
|---|---|
| Имя форка/бренд | Сохранить привязку к Cezar, не придумывать название до утверждения владельцем |
| База данных | Не добавлять, использовать существующее файловое хранение |
| Самостоятельный AI classifier | Опциональный; deterministic fallback обязателен |
| Default routing | Balanced; для обновляемого Cezar existing manual behavior сохраняется до явного включения Auto |
| Auto-push | Opt-in на проект, только отдельная feature-ветка |
| Auto-merge | OFF; только integration branch, gates, no bypass |
| Production deploy | Строго manual approval на commit SHA |
| CI первой версии | GitHub Actions, Woodpecker следующим этапом |
| Модели | Discover current real IDs, не хранить hardcoded guesses |
| Учет лимитов | Reported + observed, unknown label; никаких обещаний точного остатка |
| Рецензент | Предпочтительно другая модель, но отсутствие не должно фальсифицироваться |
| Доступ по сети | Secure VPS configuration; не открывать loopback server напрямую |

## 25. Инструкция для AI-разработчика, которому передадут это ТЗ

1. Ознакомься с текущими `README.md`, `AGENTS.md`, `CODE_REVIEW.md`, `BACKWARD_COMPATIBILITY.md`, `SDLC.md`, `docs/reference.md`, `LICENSE`, тестами и структурами `packages/` оригинального checkout.
2. Зафиксируй git commit SHA, версии Node/TS/React и реальные API/runner/workflow abstractions. Составь short gap analysis: already available / extend / new. Не создавай дубликаты.
3. Проверь оригинальные лицензии и сделай отдельный коммит `chore: preserve upstream attribution and fork docs`.
4. Создай набор issues/tasks по разделу 19 с dependencies и acceptance tests.
5. Разрабатывай этапами M0→M5; каждый этап — отдельные небольшие PR внутри форка, с тестами и обновлением docs. После M0 не приступай к auto-merge до защитных тестов.
6. Не выдавай непроверенные возможности инструментов, ID моделей, квоты и API за подтверждённые.
7. Новые UI-controls должны выполнять реальные действия; нет пустых переключателей или фиктивной статистики.
8. Для всех side-effects обеспечь idempotency, least privilege и audit trail.
9. Каждую новую возможность проверяй на disabled/default path; оригинальные Cezar workflows должны продолжить работать.
10. Не подключай production credentials к agent runtime. End-to-end production проверяй только на тестовом окружении с mock-secret и ручным approval.
11. В конце каждого этапа предоставляй changelog, список файлов, тесты, ограничения, инструкции для ручной приёмки и обновления.

## 26. Рекомендуемые источники и точки сверки

- Оригинальный репозиторий: https://github.com/open-mercato/cezar
- README: https://github.com/open-mercato/cezar/blob/main/README.md
- Инструкции разработчику: https://github.com/open-mercato/cezar/blob/main/AGENTS.md
- Справочник архитектуры/API/workflows: https://github.com/open-mercato/cezar/blob/main/docs/reference.md
- MIT License: https://github.com/open-mercato/cezar/blob/main/LICENSE
- Security policy: https://github.com/open-mercato/cezar/blob/main/SECURITY.md
- Compatibility: https://github.com/open-mercato/cezar/blob/main/BACKWARD_COMPATIBILITY.md
- GitHub branch protection / rulesets: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches
- GitHub environments and approval: https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments
- Woodpecker CI: https://woodpecker-ci.org/docs/

---

**Итоговая требуемая ценность:** публичный, легально оформленный, расширяемый форк Cezar, который превращает задачу из панели в проверенный Pull Request, безопасно доставляет изменения в dev и оставляет выпуск на production под подтверждаемым контролем владельца — с прозрачным выбором AI-агентов и без притворства, что подписные лимиты точно известны.
