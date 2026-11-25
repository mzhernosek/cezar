/**
 * OPS-801 — audit journal, structured diagnostics and side-effect recovery.
 * OPS-803 — task/reviewer/cost analytics and scoped export.
 * ROUTE-210 — accepted-cost reports (source + skips) and outcome-metric helpers.
 * OPS-804 — VPS hardening / backup / restore / upgrade / vulnerability response.
 *
 * Pure helpers GIT-301+ / REL-503 and the VPS ops guide share. No HTTP surface
 * for lifecycle helpers: clean-env tests reproduce Ubuntu 22.04/24.04 offline.
 */

export {
  AUDIT_ACTIONS,
  SIDE_EFFECT_KINDS,
  SIDE_EFFECT_STATUSES,
  DIAGNOSTIC_CODES,
  auditEventSchema,
  sideEffectRecordSchema,
  type AuditAction,
  type AuditEvent,
  type SideEffectKind,
  type SideEffectStatus,
  type SideEffectRecord,
  type DiagnosticCode,
  type StructuredDiagnostic,
} from './types.ts';

export { isDiagnosticCode, diagnostic } from './diagnostics.ts';

export {
  auditJournalPath,
  readAuditEvents,
  auditEventIds,
  appendAuditEvent,
  type AppendAuditEventOptions,
  type AppendAuditResult,
} from './audit-journal.ts';

export {
  sideEffectLedgerPath,
  readSideEffectRecords,
  latestSideEffects,
  lookupSideEffect,
  beginSideEffect,
  completeSideEffect,
  failSideEffect,
  type SideEffectContext,
  type BeginSideEffectOutcome,
  type CompleteSideEffectInput,
  type FailSideEffectInput,
} from './side-effect-ledger.ts';

export {
  exportAuditJournal,
  type AuditExportFormat,
  type ExportAuditOptions,
  type ExportAuditResult,
} from './export.ts';

export {
  analyticsMetric,
  buildAnalyticsReport,
  projectAnalyticsTaskRow,
  resolveAnalyticsScope,
  type AnalyticsReviewRow,
  type AnalyticsTaskRow,
  type AnalyticsVisibility,
  type BuildAnalyticsReportInput,
  type ResolveAnalyticsScopeInput,
  type ResolveAnalyticsScopeResult,
} from './analytics.ts';

export {
  acceptedCostEventId,
  acceptedCostRunKey,
  buildAcceptedCostReport,
  foldAcceptedCostEvents,
  type AcceptedCostEvent,
  type BuildAcceptedCostReportInput,
  type FoldAcceptedCostEventsResult,
} from './accepted-cost.ts';

export {
  analyticsReportToCsvRows,
  exportAnalyticsReport,
  type ExportAnalyticsOptions,
  type ExportAnalyticsResult,
} from './analytics-export.ts';

export {
  REVIEW_ANALYTICS_FILE,
  appendReviewAnalyticsSummary,
  readReviewAnalyticsSummaries,
  reviewAnalyticsPath,
  reviewSummariesToAnalyticsRows,
  reviewAnalyticsSummarySchema,
  summarizeAiReviewForAnalytics,
  type ReadReviewAnalyticsOptions,
  type ReviewAnalyticsSummary,
} from './review-analytics-journal.ts';

export {
  SUPPORTED_UBUNTU_VERSIONS,
  UBUNTU_CODENAMES,
  VPS_NODE_FLOOR_MAJOR,
  HARDENING_CHECKS,
  VULN_RESPONSE_STEPS,
  UPGRADE_STEPS,
  CEZ_HOME_BACKUP_NAMES,
  UBUNTU_VPS_APT_PACKAGES,
  parseUbuntuOsRelease,
  ubuntuOsReleaseFixture,
  ubuntuInstallRecipe,
  createVpsBackup,
  restoreVpsBackup,
  verifyRestoredLayout,
  runCleanEnvLifecycle,
  type SupportedUbuntuVersion,
  type HardeningCheck,
  type VulnResponseStep,
  type UpgradeStep,
  type InstallRecipe,
  type VpsBackupManifest,
  type CleanEnvLifecycleResult,
} from './vps-lifecycle.ts';
