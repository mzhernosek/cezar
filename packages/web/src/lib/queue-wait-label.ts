import type { QueueWaitReason } from '@open-mercato/cezar-api-client'
/** The zone is always named (spec 2026-10-07 § times): the server's when known, else the browser's. */
export function queueWaitLabel(reason: QueueWaitReason | undefined, timeZone?: string): string | undefined {
  if (!reason) return undefined
  if (reason.kind === 'account-resume') return "Waiting for this account's automatic resume"
  if (reason.kind === 'account-cap') return 'Waiting for a free slot on this account'
  if (reason.kind === 'budget-cap') {
    return reason.scope === 'account'
      ? 'Waiting — account spend ceiling reached'
      : 'Waiting — project spend ceiling reached'
  }
  timeZone ??= reason.timeZone
  const until = new Date(reason.until)
  const time = timeZone
    ? `${until.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone })} · ${timeZone}`
    : until.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })
  return `Waiting for usage limit reset · ${time}`
}
