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
  'task.strategy.economy': 'Экономия',
  'task.strategy.balanced': 'Сбалансированно',
  'task.strategy.quality': 'Качество',
  'task.strategy.custom': 'Своя',
  'task.risk.low': 'Низкий',
  'task.risk.medium': 'Средний',
  'task.risk.high': 'Высокий',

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
}
