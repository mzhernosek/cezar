/**
 * SEC-702 — strip secrets from audit / decision journal records before they
 * hit disk. Reuses `#427` `redactDeep` / `collectSecretValues` so transcript
 * scrubbing and journal scrubbing cannot drift.
 *
 * OPS-801's audit journal and ROUTE-204's decision log both call this before
 * append. `CEZ_REDACT_SECRETS=0` opts out the same way the run store does.
 */

import { collectSecretValues, redactDeep, redactSecrets } from '../core/secret-redaction.ts';

export interface RedactJournalOptions {
  /** Extra concrete values (test fixtures, run-scoped secrets). */
  secretValues?: readonly string[];
  /** Host env to harvest; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /**
   * When true, skip scrubbing. Defaults to `CEZ_REDACT_SECRETS === '0'`.
   * Controllers should not pass this from untrusted text (ADR 0002 escape
   * hatches are never commanded inline).
   */
  disabled?: boolean;
}

function redactionDisabled(options: RedactJournalOptions): boolean {
  if (options.disabled !== undefined) return options.disabled;
  return options.env?.CEZ_REDACT_SECRETS === '0' || process.env.CEZ_REDACT_SECRETS === '0';
}

/** Merge host secrets with any caller-supplied values (longest first). */
export function journalSecretValues(options: RedactJournalOptions = {}): string[] {
  const fromEnv = collectSecretValues(options.env ?? process.env);
  const extra = options.secretValues ?? [];
  return [...new Set([...fromEnv, ...extra])].sort((a, b) => b.length - a.length);
}

/**
 * Deep-redact string leaves of a journal record. Structure and keys stay;
 * known token shapes and concrete secret values become `[REDACTED]`.
 */
export function redactJournalRecord<T>(record: T, options: RedactJournalOptions = {}): T {
  if (redactionDisabled(options)) return record;
  return redactDeep(record, journalSecretValues(options));
}

/**
 * Redact a free-text journal line (NDJSON payload or log message) the same way.
 */
export function redactJournalText(text: string, options: RedactJournalOptions = {}): string {
  if (redactionDisabled(options)) return text;
  return redactSecrets(text, journalSecretValues(options));
}
