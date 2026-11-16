/**
 * English catalog — the base locale for every UI string that goes through `t()` (OPS-802).
 * Keys are stable identifiers; values are the English copy. Keep in lockstep with `ru.ts`.
 */

export const en = {
  'common.loading': 'Loading…',
  'common.error': 'Something went wrong.',

  'task.mode.auto': 'Auto',
  'task.mode.manual': 'Manual',
  'task.mode.label': 'Routing',
  'task.strategy.label': 'Strategy',
  'task.strategy.economy': 'Economy',
  'task.strategy.balanced': 'Balanced',
  'task.strategy.quality': 'Quality',
  'task.strategy.custom': 'Custom',
  'task.risk.label': 'Risk',
  'task.risk.none': 'Classifier decides',
  'task.risk.low': 'Low',
  'task.risk.medium': 'Medium',
  'task.risk.high': 'High',
  'task.acceptance.label': 'Acceptance criteria',
  'task.acceptance.placeholder': 'One criterion per line',
  'task.acceptance.hint': 'Optional — what “done” means for this task.',
  'task.baseBranch.label': 'Task base branch',
  'task.baseBranch.placeholder': 'Follow project base',
  'task.baseBranch.hint': 'Per-task integration branch. Empty keeps the project base.',
  'routing.admission.blocked': 'Routing cannot admit this task: {detail}',
  'routing.admission.blockedFallback': 'no eligible agent is available.',
  'routing.admission.error': 'Routing policy error: {detail}',
  'routing.admission.errorFallback': 'routing is misconfigured for this project.',

  'backlog.view.backlog': 'Backlog',
  'backlog.view.ready': 'Ready',
  'backlog.view.running': 'Running',
  'backlog.view.review': 'Review',
  'backlog.view.dev': 'Dev',
  'backlog.view.release': 'Release',

  'routing.preview.title': 'Routing preview',
  'routing.preview.ariaLabel': 'Routing preview',
  'routing.preview.hint': 'A dry run — it starts nothing: no task, no agent, no git operation.',
  'routing.preview.simulate': 'Simulate',
  'routing.preview.simulating': 'Simulating…',
  'routing.preview.strategy': 'Strategy',
  'routing.preview.error': 'The routing preview could not be produced: {detail}',
  'routing.preview.errorFallback': 'the server did not answer.',
  'routing.preview.blocked.title': 'No agent can take this task.',
  'routing.preview.blocked.fallback': 'Routing found no runnable candidate.',
  'routing.preview.passthrough.title': 'Routing is off here.',
  'routing.preview.passthrough.fallback': 'The task keeps the backend choice it has today.',
  'routing.preview.choice':
    'Routing would pick {backend}{model} under the {strategy} strategy, at risk {risk}.',
  'routing.preview.choice.agentFallback': 'an agent',
  'routing.preview.candidates.summary':
    '{count} backend(s) considered{excluded}',
  'routing.preview.candidates.excluded': ', {count} ruled out',
  'routing.preview.candidates.available': ' — available{version}',
  'routing.preview.candidates.unavailable': ' — {hint}',
  'routing.preview.candidates.hintFallback': 'not detected on this host',
  'routing.preview.candidates.quota': ' · quota {state} ({source})',
} as const

export type MessageKey = keyof typeof en
export type MessageCatalog = Record<MessageKey, string>
