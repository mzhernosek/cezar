import { useMutation, useQueryClient } from '@tanstack/react-query'
import { PackageIcon, TriangleAlertIcon } from 'lucide-react'
import { useId, useState } from 'react'

import { approveRelease, deployRelease, rollbackRelease } from '@/api/client'
import { queryKeys, useReleases } from '@/api/queries'
import { useT } from '@/components/locale-provider'
import { CenteredState } from '@/components/centered-state'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { toast } from '@/components/ui/toaster'
import { PHONE_QUERY, useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import type {
  DeployProfile,
  ReleaseCandidate,
  ReleasesListResponse,
} from '@open-mercato/cezar-api-client'

/**
 * UX-602 / REL-505 — Release dashboard: responsive RC list, SHA-bound
 * approval, fast/rebuild deploy profiles, release notes, rollback result.
 */

function shortSha(sha: string): string {
  return sha.length > 12 ? `${sha.slice(0, 12)}…` : sha
}

function profileLabel(
  t: (key: string, vars?: Record<string, string | number | null | undefined>) => string,
  profile: DeployProfile,
): string {
  return profile === 'fast_deploy' ? t('release.deploy.fast') : t('release.deploy.rebuild')
}

function IntegrationsPanel({ data }: { data: ReleasesListResponse['integrations'] }) {
  const t = useT()
  const available = data.available.join(', ') || '—'
  const unavailable =
    data.unavailable.length === 0
      ? t('release.integrations.noneUnavailable')
      : data.unavailable.map((u) => `${u.capability} (${u.reason})`).join('; ')

  return (
    <section
      data-slot="release-integrations"
      aria-label={t('release.integrations.aria')}
      className="rounded-lg border border-border bg-muted/30 p-3 text-ui"
    >
      <h2 className="text-label font-medium text-foreground">{t('release.integrations')}</h2>
      <p className="mt-1 text-muted-foreground">
        <span className="font-medium text-foreground">{data.provider}</span>
      </p>
      <p className="mt-1 text-muted-foreground">{t('release.integrations.available', { list: available })}</p>
      <p className="mt-0.5 text-muted-foreground">{t('release.integrations.unavailable', { list: unavailable })}</p>
    </section>
  )
}

function CandidateCard({
  candidate,
  onApprove,
  onDeploy,
  onRollback,
  deployPending,
}: {
  candidate: ReleaseCandidate
  onApprove: (c: ReleaseCandidate) => void
  onDeploy: (c: ReleaseCandidate, profile: DeployProfile) => void
  onRollback: (c: ReleaseCandidate) => void
  deployPending: boolean
}) {
  const t = useT()
  const canApprove = candidate.status === 'awaiting_approval'
  const canDeploy = candidate.status === 'approved'
  const canRollback =
    candidate.status === 'deployed' ||
    candidate.status === 'failed' ||
    candidate.status === 'verifying'

  return (
    <article
      data-slot="release-candidate"
      data-release-id={candidate.id}
      className="flex flex-col gap-3 rounded-lg border border-border p-3 md:p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate font-mono text-ui font-semibold">{candidate.id}</h2>
          <p className="mt-0.5 text-label text-muted-foreground">
            {t('release.status')}: <span className="text-foreground">{candidate.status}</span>
            {' · '}
            {t('release.risk')}: <span className="text-foreground">{candidate.risk.level}</span>
            {candidate.productionDeploy?.profile ? (
              <>
                {' · '}
                {t('release.profile')}:{' '}
                <span className="text-foreground" data-slot="release-deploy-profile">
                  {candidate.productionDeploy.profile}
                </span>
              </>
            ) : null}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canApprove ? (
            <Button
              type="button"
              data-slot="release-approve"
              onClick={() => onApprove(candidate)}
            >
              {t('release.approve')}
            </Button>
          ) : null}
          {canDeploy ? (
            <>
              <Button
                type="button"
                variant="outline"
                data-slot="release-deploy-fast"
                disabled={deployPending}
                onClick={() => onDeploy(candidate, 'fast_deploy')}
              >
                {t('release.deploy.fast')}
              </Button>
              <Button
                type="button"
                data-slot="release-deploy-rebuild"
                disabled={deployPending}
                onClick={() => onDeploy(candidate, 'rebuild_deploy')}
              >
                {t('release.deploy.rebuild')}
              </Button>
            </>
          ) : null}
          {canRollback ? (
            <Button
              type="button"
              variant="destructive"
              data-slot="release-rollback"
              onClick={() => onRollback(candidate)}
            >
              {t('release.rollback')}
            </Button>
          ) : null}
        </div>
      </div>

      <dl className="grid gap-2 text-ui sm:grid-cols-2">
        <div>
          <dt className="text-label text-muted-foreground">{t('release.sha')}</dt>
          <dd className="break-all font-mono text-foreground" data-slot="release-sha">
            {candidate.commitSha}
          </dd>
        </div>
        <div>
          <dt className="text-label text-muted-foreground">{t('release.branch')}</dt>
          <dd className="text-foreground">{candidate.refs.sourceBranch}</dd>
        </div>
        <div>
          <dt className="text-label text-muted-foreground">{t('release.staging')}</dt>
          <dd className="text-foreground">
            {candidate.stagingEvidence.deployState}
            {candidate.stagingEvidence.environmentUrl ? (
              <>
                {' · '}
                <a
                  className="underline underline-offset-2"
                  href={candidate.stagingEvidence.environmentUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  {candidate.stagingEvidence.environment}
                </a>
              </>
            ) : (
              <> · {candidate.stagingEvidence.environment}</>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-label text-muted-foreground">{t('release.prs')}</dt>
          <dd className="text-foreground">
            {candidate.pullRequests.length === 0
              ? '—'
              : candidate.pullRequests.map((pr) => `#${pr.number}`).join(', ')}
          </dd>
        </div>
      </dl>

      <section data-slot="release-notes" aria-label={t('release.notes')}>
        <h3 className="text-label font-medium text-foreground">{t('release.notes')}</h3>
        <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-muted/40 p-2 font-mono text-label text-foreground">
          {candidate.releaseNotes?.trim() || t('release.notes.empty')}
        </pre>
      </section>

      {candidate.deploymentStatus ? (
        <p className="text-label text-muted-foreground" data-slot="release-deployment-status">
          {candidate.deploymentStatus.available
            ? `production · ${candidate.deploymentStatus.state} · ${shortSha(candidate.deploymentStatus.commitSha)}`
            : `production · unavailable · ${candidate.deploymentStatus.reason}`}
        </p>
      ) : null}

      {candidate.rollback ? (
        <p className="text-label text-muted-foreground" data-slot="release-rollback-result">
          {t('release.rollback.success', {
            sha: shortSha(candidate.rollback.deployedSha),
            outcome: 'rolled_back',
          })}
        </p>
      ) : null}
    </article>
  )
}

export function ReleasesRoute() {
  const t = useT()
  const phone = useMediaQuery(PHONE_QUERY)
  const releases = useReleases()
  const queryClient = useQueryClient()
  const shaInputId = useId()

  const [approving, setApproving] = useState<ReleaseCandidate | null>(null)
  const [confirmedSha, setConfirmedSha] = useState('')
  const [rollingBack, setRollingBack] = useState<ReleaseCandidate | null>(null)

  const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.releases.list() })

  const approve = useMutation({
    mutationFn: (input: { id: string; confirmedSha: string }) =>
      approveRelease(input.id, { confirmedSha: input.confirmedSha }),
    onSuccess: (body) => {
      toast(t('release.approve.success', { sha: shortSha(body.candidate.commitSha) }))
      setApproving(null)
      setConfirmedSha('')
      void invalidate()
    },
    onError: (error: Error) => {
      const raw = error.message
      const detail = /does not match|sha_mismatch/i.test(raw)
        ? t('release.approve.shaMismatch')
        : raw
      toast(t('release.approve.rejected', { detail }), { tone: 'danger' })
      // Keep the dialog open on refusal so the user can correct the SHA.
    },
  })

  const deploy = useMutation({
    mutationFn: (input: { id: string; profile: DeployProfile }) =>
      deployRelease(input.id, { profile: input.profile }),
    onSuccess: (body) => {
      const profile = body.profile ?? body.candidate.productionDeploy?.profile ?? 'rebuild_deploy'
      toast(
        t('release.deploy.success', {
          profile: profileLabel(t, profile),
          sha: shortSha(body.candidate.commitSha),
          outcome: body.outcome,
        }),
      )
      void invalidate()
    },
    onError: (error: Error) => {
      toast(t('release.deploy.rejected', { detail: error.message }), { tone: 'danger' })
    },
  })

  const rollback = useMutation({
    mutationFn: (id: string) => rollbackRelease(id, {}),
    onSuccess: (body) => {
      const sha =
        body.candidate.rollback?.deployedSha ??
        body.candidate.refs.previousReleaseSha ??
        body.candidate.commitSha
      toast(
        t('release.rollback.success', {
          sha: shortSha(sha),
          outcome: body.outcome,
        }),
      )
      setRollingBack(null)
      void invalidate()
    },
    onError: (error: Error) => {
      toast(t('release.rollback.rejected', { detail: error.message }), { tone: 'danger' })
    },
  })

  const openApprove = (candidate: ReleaseCandidate) => {
    setConfirmedSha('')
    setApproving(candidate)
  }

  return (
    <div data-route="releases" className="flex min-h-full flex-col">
      <header className="sticky top-0 z-10 hidden h-14 shrink-0 items-center gap-3 border-b border-border bg-background px-5 md:flex">
        <h1 className="text-base font-semibold">{t('release.title')}</h1>
        <p className="text-ui text-muted-foreground">{t('release.subtitle')}</p>
      </header>

      <div
        className={cn(
          'flex flex-1 flex-col gap-3 p-3 pb-[calc(90px+env(safe-area-inset-bottom))] md:p-5 md:pb-5',
          phone && 'data-[phone=true]:gap-3',
        )}
        data-phone={phone ? 'true' : 'false'}
      >
        {releases.isPending ? (
          <p data-slot="release-loading" className="py-6 text-center text-label text-muted-foreground">
            {t('release.loading')}
          </p>
        ) : releases.isError ? (
          <CenteredState
            icon={<TriangleAlertIcon />}
            tone="danger"
            heading="h2"
            title={t('release.error')}
            subtitle={releases.error instanceof Error ? releases.error.message : String(releases.error)}
            actions={
              <Button type="button" variant="outline" data-slot="release-retry" onClick={() => void releases.refetch()}>
                {t('release.retry')}
              </Button>
            }
          />
        ) : (
          <>
            <IntegrationsPanel data={releases.data!.integrations} />

            {releases.data!.candidates.length === 0 ? (
              <CenteredState
                icon={<PackageIcon />}
                title={t('release.empty')}
                subtitle={t('release.emptyHint')}
              />
            ) : (
              <div data-slot="release-list" className="flex flex-col gap-3">
                {releases.data!.candidates.map((candidate) => (
                  <CandidateCard
                    key={candidate.id}
                    candidate={candidate}
                    onApprove={openApprove}
                    onDeploy={(c, profile) => deploy.mutate({ id: c.id, profile })}
                    onRollback={setRollingBack}
                    deployPending={deploy.isPending}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      <AlertDialog
        open={approving !== null}
        onOpenChange={(open) => {
          if (!open) {
            setApproving(null)
            setConfirmedSha('')
          }
        }}
      >
        <AlertDialogContent data-slot="release-approve-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('release.approve.title')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('release.approve.description')}
              {phone ? (
                <span className="mt-2 block font-medium text-foreground">
                  {t('release.approve.mobileExtra')}
                </span>
              ) : null}
              {approving ? (
                <span className="mt-2 block break-all font-mono text-foreground" data-slot="release-dialog-sha">
                  {approving.commitSha}
                </span>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="grid gap-2 px-1">
            <label htmlFor={shaInputId} className="text-label text-muted-foreground">
              {t('release.approve.confirmLabel')}
            </label>
            <Input
              id={shaInputId}
              data-slot="release-sha-input"
              autoComplete="off"
              spellCheck={false}
              value={confirmedSha}
              onChange={(e) => setConfirmedSha(e.target.value.trim())}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && approving && confirmedSha.length >= 7 && !approve.isPending) {
                  e.preventDefault()
                  approve.mutate({ id: approving.id, confirmedSha })
                }
              }}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel data-slot="release-approve-cancel">
              {t('release.approve.cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              data-slot="release-approve-confirm"
              disabled={!approving || confirmedSha.length < 7 || approve.isPending}
              onClick={(e) => {
                e.preventDefault()
                if (!approving) return
                approve.mutate({ id: approving.id, confirmedSha })
              }}
            >
              {t('release.approve.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={rollingBack !== null}
        onOpenChange={(open) => {
          if (!open) setRollingBack(null)
        }}
      >
        <AlertDialogContent data-slot="release-rollback-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('release.rollback.title')}</AlertDialogTitle>
            <AlertDialogDescription>{t('release.rollback.description')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('release.rollback.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              data-slot="release-rollback-confirm"
              disabled={!rollingBack || rollback.isPending}
              onClick={(e) => {
                e.preventDefault()
                if (rollingBack) rollback.mutate(rollingBack.id)
              }}
            >
              {t('release.rollback.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
