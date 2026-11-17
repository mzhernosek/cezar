/**
 * CI-401 — capability reporting for reduced CI providers (FR-501).
 *
 * A provider that cannot cancel builds (or fetch artifacts) still answers
 * `capabilities()` with an explicit unavailable entry so the UI never
 * pretends the endpoint exists.
 */

import {
  CI_CAPABILITIES,
  type CiCapability,
  type CiCapabilityReport,
  type CiUnavailableCapability,
} from './types.ts';

const CAP_SET = new Set<string>(CI_CAPABILITIES);

export function isCiCapability(value: string): value is CiCapability {
  return CAP_SET.has(value);
}

/**
 * Build a capability report from the supported set. Every FR-501 method that
 * is missing becomes an `unavailable` row with a stable reason.
 */
export function reportCapabilities(
  provider: string,
  available: readonly CiCapability[],
  reasons: Partial<Record<CiCapability, string>> = {},
): CiCapabilityReport {
  const avail = new Set<CiCapability>();
  for (const cap of available) {
    if (isCiCapability(cap)) avail.add(cap);
  }
  const unavailable: CiUnavailableCapability[] = [];
  for (const cap of CI_CAPABILITIES) {
    if (avail.has(cap)) continue;
    unavailable.push({
      capability: cap,
      reason: reasons[cap] ?? `${provider} does not support ${cap}`,
    });
  }
  return {
    provider,
    available: CI_CAPABILITIES.filter((c) => avail.has(c)),
    unavailable,
  };
}

/** Human-facing lines for settings / diagnostics — available first, then gaps. */
export function formatCapabilityDisplay(report: CiCapabilityReport): string[] {
  const lines: string[] = [];
  for (const cap of report.available) {
    lines.push(`${cap}: available`);
  }
  for (const row of report.unavailable) {
    lines.push(`${row.capability}: unavailable — ${row.reason}`);
  }
  return lines;
}

/** True when every listed capability is in the available set. */
export function hasCapabilities(
  report: CiCapabilityReport,
  required: readonly CiCapability[],
): boolean {
  const avail = new Set(report.available);
  return required.every((c) => avail.has(c));
}
