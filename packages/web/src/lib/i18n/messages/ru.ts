import type { MessageCatalog } from './en'

/**
 * Russian catalog — every key from `en.ts` must be present. A missing key falls back to
 * English at runtime (`translate.ts`); the parity test fails the suite when the catalogs drift.
 */

export const ru: MessageCatalog = {
  'common.loading': 'Загрузка…',
  'common.error': 'Что-то пошло не так.',

  'task.mode.auto': 'Авто',
  'task.mode.manual': 'Вручную',
  'task.mode.label': 'Маршрутизация',
  'task.strategy.label': 'Стратегия',
  'task.strategy.economy': 'Экономия',
  'task.strategy.balanced': 'Сбалансированно',
  'task.strategy.quality': 'Качество',
  'task.strategy.custom': 'Своя',
  'task.risk.label': 'Риск',
  'task.risk.none': 'Решает классификатор',
  'task.risk.low': 'Низкий',
  'task.risk.medium': 'Средний',
  'task.risk.high': 'Высокий',
  'task.acceptance.label': 'Критерии приёмки',
  'task.acceptance.placeholder': 'По одному критерию на строку',
  'task.acceptance.hint': 'Необязательно — что значит «готово» для этой задачи.',
  'task.baseBranch.label': 'Базовая ветка задачи',
  'task.baseBranch.placeholder': 'Как у проекта',
  'task.baseBranch.hint': 'База интеграции для этой задачи. Пусто — база проекта.',
  'routing.admission.blocked': 'Маршрутизация не допускает эту задачу: {detail}',
  'routing.admission.blockedFallback': 'нет подходящего агента.',
  'routing.admission.error': 'Ошибка политики маршрутизации: {detail}',
  'routing.admission.errorFallback': 'маршрутизация настроена неверно для этого проекта.',

  'backlog.view.backlog': 'Бэклог',
  'backlog.view.ready': 'Готово',
  'backlog.view.running': 'В работе',
  'backlog.view.review': 'Ревью',
  'backlog.view.dev': 'Dev',
  'backlog.view.release': 'Релиз',

  'routing.preview.title': 'Предпросмотр маршрутизации',
  'routing.preview.ariaLabel': 'Предпросмотр маршрутизации',
  'routing.preview.hint':
    'Холостой прогон — ничего не запускает: ни задачу, ни агента, ни git-операцию.',
  'routing.preview.simulate': 'Симулировать',
  'routing.preview.simulating': 'Симуляция…',
  'routing.preview.strategy': 'Стратегия',
  'routing.preview.error': 'Не удалось получить предпросмотр маршрутизации: {detail}',
  'routing.preview.errorFallback': 'сервер не ответил.',
  'routing.preview.blocked.title': 'Ни один агент не может взять эту задачу.',
  'routing.preview.blocked.fallback': 'Маршрутизация не нашла подходящего кандидата.',
  'routing.preview.passthrough.title': 'Маршрутизация здесь выключена.',
  'routing.preview.passthrough.fallback': 'Задача сохранит выбранный сейчас бэкенд.',
  'routing.preview.choice':
    'Маршрутизация выбрала бы {backend}{model} по стратегии {strategy}, риск {risk}.',
  'routing.preview.choice.agentFallback': 'агента',
  'routing.preview.candidates.summary':
    'Рассмотрено бэкендов: {count}{excluded}',
  'routing.preview.candidates.excluded': ', отклонено: {count}',
  'routing.preview.candidates.available': ' — доступен{version}',
  'routing.preview.candidates.unavailable': ' — {hint}',
  'routing.preview.candidates.hintFallback': 'не обнаружен на этой машине',
  'routing.preview.candidates.quota': ' · квота {state} ({source})',

  'routing.settings.project.title': 'Маршрутизация проекта',
  'routing.settings.project.description':
    'Включите Auto для этого репозитория, выберите стратегию по умолчанию и лимиты параллельности по аккаунтам.',
  'routing.settings.project.enabledHint':
    'Включает Auto-маршрутизацию для задач этого проекта. Явный off здесь нельзя ослабить глобальным значением.',
  'routing.settings.global.title': 'Глобальные значения по умолчанию',
  'routing.settings.global.description':
    'Их наследует каждый проект, пока не задаст свои. Хранятся в ~/.cezar/config.json.',
  'routing.settings.global.enabledHint':
    'Включение на всю рабочую область. Проект всё равно может выключить маршрутизацию у себя.',
  'routing.settings.enabled': 'Включить маршрутизацию',
  'routing.settings.strategy': 'Стратегия по умолчанию',
  'routing.settings.strategyHint': 'Используется, если задача не выбрала свою Auto-стратегию.',
  'routing.settings.concurrency': 'Лимиты параллельности',
  'routing.settings.concurrencyHint':
    'По одной строке: backend=N или backend:accountId=N. Пусто — без лимита.',
  'routing.settings.effective': 'Сейчас действует',
  'routing.settings.effective.auto': 'Auto · {strategy}',
  'routing.settings.effective.off': 'Выкл.',
  'routing.settings.effective.autoHint': 'Новые Auto-задачи идут по стратегии {strategy}.',
  'routing.settings.effective.offHint': 'Маршрутизация выключена, пока какой-то слой её не включит.',
  'routing.settings.env.off':
    'Задано CEZ_ROUTING=0 — маршрутизация жёстко выключена для этого процесса. Снимите переменную, чтобы править настройки.',
  'routing.settings.env.on': 'Задано CEZ_ROUTING=1 — маршрутизация включена из окружения.',
  'routing.settings.simulator.title': 'Попробовать симуляцию',
  'routing.settings.notificationsHint':
    'Когда маршрутизированной задаче нужно внимание, браузерные уведомления по-прежнему из Настройки → Уведомления — маршрутизация не показывает ложный успех.',

  'routing.decision.ariaLabel': 'Решение маршрутизации',
  'routing.decision.title': 'Почему этот агент',
  'routing.decision.empty': 'Для этой задачи ещё нет записанного решения маршрутизации.',
  'routing.decision.error': 'Не удалось загрузить историю решений маршрутизации.',
  'routing.decision.choice': 'Выбран {backend}{model} по стратегии {strategy}, риск {risk}.',
  'routing.decision.blocked': 'Заблокировано: {reason}',
  'routing.decision.blockedFallback': 'нет подходящего агента',
  'routing.decision.historyCount': 'Решений в истории: {count}',
  'routing.decision.version': 'Версия политики {version}',

  'routing.timeline.ariaLabel': 'Таймлайн задачи',
  'routing.timeline.created': 'Создана',
  'routing.timeline.classified': 'Классифицирована',
  'routing.timeline.queued': 'В очереди',
  'routing.timeline.running': 'Выполняется',
  'routing.timeline.review': 'Ревью',
  'routing.timeline.done': 'Готово',
}
