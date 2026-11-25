/**
 * OPS-803 — JSON/CSV export of analytics reports without secrets.
 *
 * Always works from an already-scoped `AnalyticsReport` (see
 * `resolveAnalyticsScope` + `buildAnalyticsReport`). Cost and token columns
 * follow the report's visibility — hiding a metric never invents a zero.
 */

import type {
  AnalyticsExportFormat,
  AnalyticsExportResponse,
  AnalyticsReport,
} from '@open-mercato/cezar-contract';
import { diagnostic } from './diagnostics.ts';
import type { StructuredDiagnostic } from './types.ts';

export interface ExportAnalyticsOptions {
  format?: AnalyticsExportFormat;
}

export interface ExportAnalyticsResult extends AnalyticsExportResponse {
  diagnostic: StructuredDiagnostic;
}

const CSV_COLUMNS = [
  'section',
  'projectId',
  'backend',
  'model',
  'metric',
  'value',
  'reported',
  'total',
  'completeness',
] as const;

type CsvRow = Record<(typeof CSV_COLUMNS)[number], string | number | null>;

function csvEscape(value: unknown): string {
  if (value === undefined || value === null) return '';
  const text = String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function toCsv(rows: CsvRow[]): string {
  const header = CSV_COLUMNS.join(',');
  const body = rows.map((row) => CSV_COLUMNS.map((col) => csvEscape(row[col])).join(','));
  return `${[header, ...body].join('\n')}\n`;
}

function pushMetric(
  rows: CsvRow[],
  section: string,
  metric: string,
  value: number | null | undefined,
  reported?: number,
  total?: number,
  completeness?: string,
  extra: Partial<CsvRow> = {},
): void {
  rows.push({
    section,
    projectId: extra.projectId ?? '',
    backend: extra.backend ?? '',
    model: extra.model ?? '',
    metric,
    value: value ?? null,
    reported: reported ?? '',
    total: total ?? '',
    completeness: completeness ?? '',
  });
}

/** Flatten a scoped report into allowlisted CSV rows. */
export function analyticsReportToCsvRows(report: AnalyticsReport): CsvRow[] {
  const rows: CsvRow[] = [];
  pushMetric(rows, 'meta', 'asOf', null, undefined, undefined, undefined, {
    projectId: report.asOf,
  });
  pushMetric(rows, 'meta', 'period', null, undefined, undefined, undefined, {
    projectId: report.period,
  });
  pushMetric(
    rows,
    'scope',
    'allowedProjects',
    report.scope.allowedProjectIds.length,
  );
  for (const id of report.scope.deniedProjectIds) {
    pushMetric(rows, 'scope', 'deniedProject', null, undefined, undefined, undefined, {
      projectId: id,
    });
  }

  const tasks = report.tasks;
  pushMetric(rows, 'tasks', 'tasks', tasks.tasks);
  pushMetric(rows, 'tasks', 'done', tasks.done);
  pushMetric(rows, 'tasks', 'failed', tasks.failed);
  pushMetric(rows, 'tasks', 'accepted', tasks.accepted);
  pushMetric(rows, 'tasks', 'retries', tasks.retries);
  pushMetric(rows, 'tasks', 'medianCycleHours', tasks.medianCycleHours, tasks.timedTasks, tasks.accepted);

  for (const backend of tasks.byBackend) {
    pushMetric(rows, 'backend', 'tasks', backend.tasks, undefined, undefined, undefined, {
      backend: backend.backend,
      model: backend.model ?? '',
    });
    pushMetric(rows, 'backend', 'accepted', backend.accepted, undefined, undefined, undefined, {
      backend: backend.backend,
      model: backend.model ?? '',
    });
    if (backend.costUsd) {
      pushMetric(
        rows,
        'backend',
        'costUsd',
        backend.costUsd.value,
        backend.costUsd.reported,
        backend.costUsd.total,
        backend.costUsd.completeness,
        { backend: backend.backend, model: backend.model ?? '' },
      );
    }
  }

  const reviewers = report.reviewers;
  pushMetric(rows, 'reviewers', 'reviews', reviewers.reviews);
  pushMetric(rows, 'reviewers', 'independent', reviewers.independent);
  pushMetric(rows, 'reviewers', 'sameModel', reviewers.sameModel);
  pushMetric(rows, 'reviewers', 'openBlockers', reviewers.openBlockers);
  pushMetric(rows, 'reviewers', 'untimedReviews', reviewers.untimedReviews);
  pushMetric(rows, 'reviewers', 'duplicatesCollapsed', reviewers.duplicatesCollapsed);
  pushMetric(rows, 'reviewers', 'matchedPrevious', reviewers.matchedPrevious);
  pushMetric(rows, 'reviewers', 'newlyOpenedBlockers', reviewers.newlyOpenedBlockers);
  pushMetric(rows, 'reviewers', 'resolvedFindings', reviewers.resolvedFindings);
  for (const [severity, count] of Object.entries(reviewers.findingsBySeverity)) {
    pushMetric(rows, 'reviewers', `findings.${severity}`, count);
  }

  if (report.costs.costUsd) {
    pushMetric(
      rows,
      'costs',
      'costUsd',
      report.costs.costUsd.value,
      report.costs.costUsd.reported,
      report.costs.costUsd.total,
      report.costs.costUsd.completeness,
    );
  }
  if (report.costs.inputTokens) {
    pushMetric(
      rows,
      'costs',
      'inputTokens',
      report.costs.inputTokens.value,
      report.costs.inputTokens.reported,
      report.costs.inputTokens.total,
      report.costs.inputTokens.completeness,
    );
  }
  if (report.costs.outputTokens) {
    pushMetric(
      rows,
      'costs',
      'outputTokens',
      report.costs.outputTokens.value,
      report.costs.outputTokens.reported,
      report.costs.outputTokens.total,
      report.costs.outputTokens.completeness,
    );
  }

  for (const project of report.projects) {
    pushMetric(rows, 'project', 'tasks', project.tasks, undefined, undefined, undefined, {
      projectId: project.projectId,
    });
    pushMetric(rows, 'project', 'accepted', project.accepted, undefined, undefined, undefined, {
      projectId: project.projectId,
    });
    pushMetric(rows, 'project', 'reviews', project.reviews, undefined, undefined, undefined, {
      projectId: project.projectId,
    });
    if (project.costUsd) {
      pushMetric(
        rows,
        'project',
        'costUsd',
        project.costUsd.value,
        project.costUsd.reported,
        project.costUsd.total,
        project.costUsd.completeness,
        { projectId: project.projectId },
      );
    }
  }

  // ROUTE-210 — accepted-cost source, skips and dollars (same allowlist discipline).
  const accepted = report.acceptedCosts;
  if (accepted) {
    pushMetric(rows, 'acceptedCosts', 'accepted', accepted.accepted);
    pushMetric(rows, 'acceptedCosts', 'source', null, undefined, undefined, undefined, {
      projectId: accepted.source.kind,
      backend: accepted.source.fields.join('|'),
      model: accepted.source.note,
    });
    if (accepted.costUsd) {
      pushMetric(
        rows,
        'acceptedCosts',
        'costUsd',
        accepted.costUsd.value,
        accepted.costUsd.reported,
        accepted.costUsd.total,
        accepted.costUsd.completeness,
      );
    }
    for (const skip of accepted.skips) {
      pushMetric(rows, 'acceptedCosts', `skip.${skip.reason}`, skip.count);
    }
    for (const backend of accepted.byBackend) {
      pushMetric(rows, 'acceptedCosts.backend', 'accepted', backend.accepted, undefined, undefined, undefined, {
        backend: backend.backend,
        model: backend.model ?? '',
      });
      if (backend.costUsd) {
        pushMetric(
          rows,
          'acceptedCosts.backend',
          'costUsd',
          backend.costUsd.value,
          backend.costUsd.reported,
          backend.costUsd.total,
          backend.costUsd.completeness,
          { backend: backend.backend, model: backend.model ?? '' },
        );
      }
    }
  }
  return rows;
}

/**
 * Export a scoped analytics report as JSON (the report object) or CSV.
 * Empty cohorts still emit a valid body; cost columns stay absent when hidden.
 */
export function exportAnalyticsReport(
  report: AnalyticsReport,
  options: ExportAnalyticsOptions = {},
): ExportAnalyticsResult {
  const format = options.format ?? 'json';
  if (format === 'csv') {
    const rows = analyticsReportToCsvRows(report);
    return {
      format,
      body: toCsv(rows),
      count: rows.length,
      report,
      diagnostic: rows.length ? diagnostic('ok') : diagnostic('export_empty'),
    };
  }
  return {
    format: 'json',
    body: `${JSON.stringify(report, null, 2)}\n`,
    count: report.projects.length + report.tasks.byBackend.length + report.reviewers.reviews,
    report,
    diagnostic:
      report.tasks.tasks === 0 && report.reviewers.reviews === 0
        ? diagnostic('export_empty')
        : diagnostic('ok'),
  };
}
