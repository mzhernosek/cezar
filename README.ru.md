<p align="center">
  <img src="docs/brand/cezar-icon-black.svg" alt="" width="104" />
</p>

<div align="center">
  <h1>Cezar — оркестрация сотен AI coding-агентов, 24/7.</h1>
</div>

Этот проект — независимый модифицированный форк Cezar авторства Patryk Lewczuk. Это не официальный выпуск upstream-проекта. См. [Основано на Cezar](#основано-на-cezar).

<p align="center">
  <a href="https://www.youtube.com/watch?v=nNLJm9gArnE">Демо</a>&nbsp;·
  <a href="#быстрый-старт">Быстрый старт</a>&nbsp;·
  <a href="docs/reference.md">Документация</a>&nbsp;·
  <a href="https://github.com/mzhernosek/cezar/issues">Issues форка</a>
</p>

<p align="center">
  <a href="README.md">English</a> | Русский | <a href="README.zh-CN.md">简体中文</a> | <a href="README.zh-TW.md">繁體中文</a>
</p>

> Перевод README.md; при расхождениях приоритет у английской версии.

> Compatibility note: в ближайшем минорном релизе строки списка GitHub могут не включать `body`. Клиентам уже сейчас стоит
> подтягивать полный текст из `/api/v1/github/comments/:kind/:number` (`detail.body`).

<div align="center">
  <h2>
    Один центр управления для Claude Code, Codex, OpenCode и других coding-агентов.<br />
    Направляйте каждую задачу нужному агенту, автоматизируйте review в <code>dev</code>,<br />
    а production-релизы оставляйте под контролем человека.
  </h2>
</div>

<p align="center">
  <a href="https://cezar.run/">
    <img alt="Website: cezar.run" src="https://img.shields.io/badge/website-cezar.run-9655FD" /></a>
  <a href="LICENSE">
    <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue.svg" /></a>
  <a href="https://www.npmjs.com/package/@open-mercato/cezar">
    <img alt="npm version" src="https://img.shields.io/npm/v/@open-mercato/cezar" /></a>
  <img alt="Node 20+" src="https://img.shields.io/badge/node-20%2B-339933" />
  <a href="https://github.com/open-mercato/cezar/pulls">
    <img alt="PRs welcome!" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" /></a>
</p>

<p align="center">
  <a href="https://openmercatocloud.com/247agentic-cear" target="_blank" rel="noopener">
    <img src="docs/screenshots/cloud-banner.svg" alt="Запускайте cezar в облачном sandbox круглосуточно. Начните бесплатно." width="720" /></a>
</p>

<div align="center">
  <a href="https://www.youtube.com/watch?v=nNLJm9gArnE" target="_blank" rel="noopener">
    <img src="docs/screenshots/video-thumbnail.jpg" alt="Знакомство с Cezar — инструментом параллельной разработки с AI (видео)" width="720" />
  </a>
  <p align="center"><em>▶ Смотреть видео: Meet cezar, your new parallel coding tool.</em></p>
</div>

## Возможности

- 💯&nbsp;Бесплатный и open source.
- 🖥️&nbsp;Использует ваш логин в `claude`, `codex`, `copilot`, `cursor`, `agy` (Antigravity), `gemini`, `junie`, `kimi` (Kimi Code), `omp`, `opencode` или `pi`. API-ключ не обязателен.
- ☁️&nbsp;Легко поднять на VPS, чтобы агенты продолжали работать, когда ноутбук закрыт.
- 📱&nbsp;Полностью адаптивный интерфейс. Запускайте и проверяйте задачи с телефона.
- 🔀&nbsp;У каждой задачи свой git worktree, поэтому несколько агентов могут работать одновременно. Остальные ждут в очереди.
- 🤖&nbsp;Включите **Autonomous** — run не останавливается с вопросами, а доводит задачу до конца.
- 📡&nbsp;Смотрите работу вживую: текст агента, вызовы инструментов, токены и стоимость.
- 🏁&nbsp;Запустите одну задачу ×2 или ×3, сравните diff и оставьте лучший вариант.
- 🧩&nbsp;Skills — это Markdown-файлы, workflows — короткие YAML. Агентов можно смешивать по шагам.
- 🐙&nbsp;Запускайте агента прямо по GitHub issue. Ничего не мержится само.
- 📂&nbsp;Один cockpit для всех ваших проектов.
- 📊&nbsp;Дашборд workspace показывает, что ждёт вас, что сейчас выполняется и что уже завершено.
- 💸&nbsp;Отслеживайте заявленную стоимость и расход токенов по проектам в **Usage & cost**.
- ⏰&nbsp;Планируйте повторяющуюся работу или запускайте задачи по событиям GitHub и поддерживаемых трекеров через **Automations**.
- 🌳&nbsp;Агенты могут делегировать независимую работу дочерним задачам — каждая в своём worktree — и получать отчёты в родительской сессии.
- 🎫&nbsp;Подключите **Jira или Linear**, чтобы просматривать issues и запускать задачи из трекера проекта.
- 💾&nbsp;Без базы данных. Всё хранится обычными файлами в `.ai/cezar/`.

### Что добавляет этот форк

Интеллектуальная AI-разработка поверх upstream Cezar. Новые возможности **opt-in**: при выключенных опциях поведение upstream не меняется. Ход внедрения — в [routing roadmap](tasks/README.md).

- 🧭&nbsp;**Intelligent routing** — стратегии `Auto` / `Economy` / `Balanced` / `Quality` / `Manual` классифицируют задачу и выбирают допустимый runner и модель из реально установленных, с сохранённым объяснением выбора.
- 📋&nbsp;**Расширенная постановка задач** — приоритет, риск, критерии приёмки, зависимости и настраиваемая integration-ветка (`dev` / `develop` или своя) до старта run.
- 🔀&nbsp;**PR pipeline** — feature-ветка → draft PR в integration-ветку → CI-проверки + независимое AI-review → ограниченный цикл автоисправлений на той же ветке.
- 🛡️&nbsp;**Opt-in auto-merge в `dev`** — fail-closed гейты по точному head SHA, обязательным checks и review; в production по умолчанию не мержит и не обходит branch protection.
- 🚀&nbsp;**Релизы под контролем человека** — staging может деплоиться из `dev`; для production нужно явное подтверждение конкретного commit SHA доверенным CI/CD. У агентов нет production deploy credentials.
- 📉&nbsp;**Честные квоты** — reported usage, observed exhaustion и оценки помечены; unknown остаётся unknown. Платный overage только если вы его включите.

## Скриншоты

**Параллельные задачи** — запускайте и ставьте в очередь много задач, у каждой свой git worktree.

[![Параллельные задачи: запуск и очередь задач, каждая в своём git worktree.](docs/screenshots/task-view.png)](docs/screenshots/task-view.png)

**Live run** — каждый шаг, вызов инструмента и токен — по мере выполнения.

[![Live run: каждый шаг, вызов инструмента и токен по мере выполнения.](docs/screenshots/live-run.png)](docs/screenshots/live-run.png)

**Варианты** — запустите задачу ×2 или ×3 и оставьте лучший diff.

[![Варианты: запуск задачи ×2 или ×3 и выбор лучшего diff.](docs/screenshots/variants-compare.png)](docs/screenshots/variants-compare.png)

**Workflows** — собирайте pipeline задачи как граф узлов: агенты, checks, циклы, гейты, PR и CI, сохраняется в YAML.

[![Workflows: навыки и проверки в цепочку, сохраняется как YAML.](docs/screenshots/workflow-builder.png)](docs/screenshots/workflow-builder.png)

**GitHub** — передайте открытый issue агенту в один клик.

[![GitHub: передача открытого issue агенту в один клик.](docs/screenshots/github-issues.png)](docs/screenshots/github-issues.png)

**Skills + Autonomous** — выберите playbook, включите Autonomous и уходите.

[![Skills + Autonomous: playbook, переключатель Autonomous.](docs/screenshots/skills-autonomous.png)](docs/screenshots/skills-autonomous.png)

**Dashboard** — что ждёт вашего ввода или review, что выполняется и что завершено по всему workspace.

[![Dashboard: счётчики задач workspace, запросы на review и недавние результаты.](docs/screenshots/dashboard.png)](docs/screenshots/dashboard.png)

**Usage & cost** — сравнивайте заявленные траты и расход токенов по проектам.

[![Usage and cost: заявленные траты, входные и выходные токены, разбивка по проектам.](docs/screenshots/usage-costs.png)](docs/screenshots/usage-costs.png)

**Automations** — планируйте обслуживание и review, смотрите неделю вперёд рядом с триггерами GitHub.

[![Automations: недельный календарь запланированных задач и триггер review pull request.](docs/screenshots/automation-calendar.png)](docs/screenshots/automation-calendar.png)

**На телефоне** — тот же cockpit: от списка задач до diff.

<table>
  <tr>
    <td width="33%"><img src="docs/screenshots/mobile-tasks.png" alt="Список задач на мобильном" /></td>
    <td width="33%"><img src="docs/screenshots/mobile-session.png" alt="Сессия на мобильном" /></td>
    <td width="33%"><img src="docs/screenshots/mobile-review.png" alt="Просмотр diff на мобильном" /></td>
  </tr>
</table>

## Быстрый старт

Команды npm ниже ставят upstream Cezar. Чтобы запустить этот форк из исходников, см. [Участие](#участие).

Нужны **Node 20+** и хотя бы один agent CLI, в который вы залогинены:
[Claude Code](https://github.com/anthropics/claude-code), [Codex](https://github.com/openai/codex),
[GitHub Copilot CLI](https://github.com/github/copilot-cli), [OpenCode](https://opencode.ai),
[Cursor Agent](https://cursor.com/docs/cli/overview), [Google Antigravity CLI](https://antigravity.google/docs/cli), [Junie](https://junie.jetbrains.com/cli), [Kimi Code](https://moonshotai.github.io/kimi-code/), [OMP](https://omp.sh), [pi](https://github.com/badlogic/pi-mono) или
[Gemini CLI](https://github.com/google-gemini/gemini-cli) (нужен API-ключ, Vertex AI или лицензия Workspace — личный Google sign-in для него больше не работает).
`git` и `gh` опциональны.

```bash
cd your-repo
npx cezar-run
```

Откроется cockpit на `http://localhost:4321`. Если совместимый cockpit уже запущен,
команда переиспользует его, при необходимости добавит текущий проект и откроет страницу этого проекта
вместо второго сервера. Введите задачу, выберите workflow и нажмите **Start**. `npx cezar-cli`
тоже работает — это тот же пакет под старым именем.

```bash
npx cezar-run run "add a --json flag to the export command"   # headless, без браузера
npx cezar-run init                                            # каркас .ai/cezar/
npx cezar-run@nightly                                         # ночная сборка
```

> Хотите просто посмотреть? Запустите `CEZ_DRY_RUN=1 npx cezar-run`. Используется встроенный mock-агент — логин не нужен.

### Запуск на сервере

```bash
npx cezar-run server-install --platform ubuntu-vps
```

Настраиваются HTTPS, логин и системный сервис, чтобы открывать cockpit откуда угодно, в том числе с телефона.
Есть гайды для [Ubuntu VPS](docs/server-install/ubuntu-vps.md) и [macOS + ngrok](docs/server-install/macosx-ngrok.md).

## Как это работает

1. **Вы описываете задачу.** Вводите текст, прикрепляете файлы или стартуете с GitHub issue.
2. **cezar запускает workflow** (шаги агента плюс shell-проверки) в новом git worktree через ваш agent CLI.
3. **Cockpit стримит каждый шаг вживую.** Если проверка падает, агент пробует снова и видит ошибку.
4. **Вы смотрите результат.** Читаете diff, отправляете замечания или открываете draft PR.

Workflow — небольшой YAML-файл в `.ai/cezar/workflows/`:

```yaml
name: fix-and-verify
steps:
  - id: implement
    prompt: "{{task}}"
    skill: project-conventions   # optional: a Markdown skill from .ai/skills
    runner: codex                # optional: which agent runs this step
  - id: verify
    command: "npm test"          # exit 0 = pass
    onFail: { retry: implement, max: 2 }
```

Встроенный workflow `quick-task` работает без настройки. Проверкой может быть и
браузер: [browser and mobile e2e as a verification step](docs/e2e-verification.md)
превращает agentic e2e-прогон — или независимый QA-обход — в гейт, который задача должна пройти.

## Автоматизации

Превращайте повторяющуюся работу в automation: проверка зависимостей каждое утро, черновик
release notes по пятницам или review каждого нового pull request. Каждое совпадение или
запланированный запуск создаёт обычную задачу cezar с выбранными workflow и агентом.

Создайте automation в **Automations** или попросите агента настроить её по промпту.
Превью фильтров событий доступно до включения. В списке — триггеры, ближайшие
запуски и недавние результаты; automation можно поставить на паузу в любой момент.

[![Список автоматизаций: триггеры, следующие запуски и недавние исходы задач.](docs/screenshots/automations.png)](docs/screenshots/automations.png)

## Диспетчеризация задач

Для независимых кусков работы агент может запускать дочерние задачи — например,
изменения в отдельных модулях или свежий review готовой ветки. Каждый child
получает свой worktree, отображается под родителем в списке задач и отчитывается
в родительскую сессию.
У родителя не больше четырёх children одновременно; если у родителя есть бюджет,
дети делят его. Ничего не мержится автоматически.

## Документация

На [сайте документации](docs/site/README.md) — searchable страницы возможностей, пошаговые гайды и архитектурные схемы. Локально: `npm run docs:dev`.

Уведомления о жизненном цикле проекта — opt-in: запустите cezar с `CEZ_WEBHOOKS=1`, затем откройте **Settings → Webhooks** проекта. См. [гайд по приёмникам](packages/cezar/docs/webhooks.md): подписанный JSON, нативные уведомления Slack/Discord, внешние automation receivers и лимиты доставки.

В [reference](docs/reference.md) — всё остальное:
[конфигурация](docs/reference.md#configuration-optional),
[переменные окружения](docs/reference.md#how-it-runs-agents),
[бэкенды агентов](docs/reference.md#coding-agent-backends),
[несколько проектов](docs/reference.md#multiple-projects-one-cockpit),
[CLI и HTTP API](docs/reference.md#talking-to-a-running-cockpit),
[удалённый доступ](docs/reference.md#remote-access-host-cezar-on-a-server) и
[локальная разработка](docs/reference.md#local-development).

## Участие

Правила вкладов — в [CONTRIBUTING.md](CONTRIBUTING.md), нормы сообщества — в
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Уязвимости сообщайте только через
[SECURITY.md](SECURITY.md), не через публичные issues.

- Нашли баг или чего-то не хватает в этом форке? [Откройте issue форка](https://github.com/mzhernosek/cezar/issues) (шаблоны).
- Хотите внести вклад? PR приветствуются. Старт — в [local development](docs/reference.md#local-development):

```bash
git clone --branch feature/ai-routing https://github.com/mzhernosek/cezar.git && cd cezar
npm ci
npm run dev
```

Тегированные релизы форка должны содержать upstream SHA, changelog и notices —
[docs/fork-release.md](docs/fork-release.md).

## Основано на Cezar

Этот проект — независимый модифицированный форк [Cezar](https://github.com/open-mercato/cezar) авторства Patryk Lewczuk. Это не официальный выпуск upstream-проекта.

Upstream остаётся под MIT. Исходное copyright-уведомление и полный текст лицензии сохранены в [LICENSE](LICENSE). Атрибуция и объём изменений форка — в [NOTICE.md](NOTICE.md). Текущие отличия перечислены в [CHANGELOG.fork.md](CHANGELOG.fork.md); кратко:

- Расширяет upstream в сторону intelligent routing, защищённого PR/review/merge в `dev` и human-gated production-релизов (см. [Что добавляет этот форк](#что-добавляет-этот-форк) и [routing roadmap](tasks/README.md)).
- Зафиксированы происхождение, upstream baseline, inventory лицензий и поэтапный план реализации.
- CI форка покрывает feature-ветку: lint workflow, inventory лицензий зависимостей и vulnerability audit.
- Публикация npm-снимка upstream ограничена upstream-репозиторием.

Форк поддерживается в [mzhernosek/cezar](https://github.com/mzhernosek/cezar). Запуск из исходников — в разделе [Участие](#участие). Baseline и sync с upstream — в [UPSTREAM.md](UPSTREAM.md).

## Лицензия

**MIT** © Patryk Lewczuk. Полный текст в [LICENSE](LICENSE).
См. [NOTICE.md](NOTICE.md) об атрибуции и [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) об inventory сторонних лицензий.

Установщики Windows покрыты [политикой code signing](docs/code-signing-policy.md).

## Jira и Linear

Подключите issue tracker проекта в Settings, чтобы просматривать issues, запускать workflows и настраивать event-автоматизации. См. [setup, permissions and recovery](docs/issue-trackers.md).
