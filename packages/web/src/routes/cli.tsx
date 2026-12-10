import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PlusIcon, TerminalIcon, XIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { TerminalSession, TerminalState } from '@open-mercato/cezar-api-client'

import { ApiError, projectTerminalClient } from '@/api/client'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { useActiveProjectRoot } from '@/routes/settings/project-location'
import { useActiveProjectId } from '@/lib/project-router'
import { cn } from '@/lib/utils'
import { TerminalPane } from './task-workspace/terminal-pane'

export function CliRoute() {
  const projectId = useActiveProjectId() ?? 'default'
  return <ProjectCli key={projectId} projectId={projectId} />
}

function ProjectCli({ projectId }: { projectId: string }) {
  const root = useActiveProjectRoot()
  const client = useMemo(() => projectTerminalClient(projectId), [projectId])
  const cache = useQueryClient()
  const queryKey = ['project-terminal', projectId] as const
  const terminal = useQuery({
    queryKey,
    queryFn: ({ signal }) => client.list(signal),
    staleTime: 0,
    retry: false,
  })
  const [selectedId, setSelectedId] = useState<string>()
  const [shell, setShell] = useState('')
  const [closing, setClosing] = useState<TerminalSession | null>(null)
  const [ioError, setIoError] = useState<string>()
  const sessions = terminal.data?.sessions ?? []
  const selected = sessions.find(({ id }) => id === selectedId) ?? sessions[0]
  const shells = terminal.data?.shells ?? []

  const open = useMutation({
    mutationFn: () => client.open(shell ? { shell } : {}),
    onSuccess: async (created) => {
      await cache.cancelQueries({ queryKey })
      cache.setQueryData<TerminalState>(queryKey, (state) => state && {
        ...state, sessions: [...state.sessions.filter(({ id }) => id !== created.id), created],
      })
      setIoError(undefined)
      setSelectedId(created.id)
    },
  })
  const close = useMutation({
    mutationFn: async (session: TerminalSession) => {
      try {
        await client.close(session.id)
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error
      }
    },
    onSuccess: async (_, { id }) => {
      await cache.cancelQueries({ queryKey })
      cache.setQueryData<TerminalState>(queryKey, (state) => state && {
        ...state, sessions: state.sessions.filter((session) => session.id !== id),
      })
      setIoError(undefined)
    },
  })

  function stop(session: TerminalSession) {
    if (session.exitCode === null) setClosing(session)
    else close.mutate(session)
  }

  return (
    <section aria-label="Cli" className="flex h-full min-h-0 flex-col overflow-hidden">
      <header className="flex min-h-12 shrink-0 items-center gap-2 border-b px-3 py-1.5">
        <TerminalIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <h1 className="text-sm font-semibold">Cli</h1>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={selected?.cwd ?? root ?? undefined}>
          {selected?.cwd ?? root}
        </span>
        {shells.length > 1 && (
          <Select value={shells.includes(shell) ? shell : 'default'} onValueChange={(value) => setShell(value === 'default' ? '' : value)}>
            <SelectTrigger aria-label="Shell" size="sm" className="max-w-28"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="default">Default shell</SelectItem>
              {shells.map((option) => <SelectItem key={option} value={option}>{option.split(/[\\/]/).at(-1)}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <Button size="sm" variant="outline" disabled={!terminal.data?.available || open.isPending}
          onClick={() => open.mutate()}><PlusIcon /> New terminal</Button>
      </header>

      {sessions.length > 0 && (
        <div role="group" aria-label="Terminal sessions" className="flex h-10 shrink-0 overflow-x-auto border-b bg-muted/25">
          {sessions.map((session) => (
            <div key={session.id} className={cn('flex shrink-0 items-center gap-1 border-r border-b-2 border-b-transparent px-2',
              selected?.id === session.id && 'border-b-primary bg-background')}>
              <button type="button" aria-pressed={selected?.id === session.id} title={session.label}
                onClick={() => { setSelectedId(session.id); setIoError(undefined) }} className="max-w-40 truncate px-1 text-xs">
                {session.label}{session.exitCode !== null && ` · exit ${session.exitCode}`}
              </button>
              <Button size="icon-xs" variant="ghost" aria-label={`Close ${session.label}`} disabled={close.isPending}
                onClick={() => stop(session)}><XIcon /></Button>
            </div>
          ))}
        </div>
      )}

      {(terminal.error || open.error || close.error || ioError) && (
        <p role="alert" className="border-b bg-danger/5 px-3 py-2 text-sm text-danger">
          {(terminal.error ?? open.error ?? close.error)?.message ?? ioError}
        </p>
      )}

      <div className="relative min-h-0 flex-1 bg-card-2">
        {terminal.data?.available && sessions.map((session) => (
          <TerminalPane key={session.id} runId={projectId} active={selected?.id === session.id}
            session={{ ...session, topic: session.exitCode === null ? session.topic : null }}
            io={{
              read: async (cursor) => {
                try {
                  const output = await client.read(session.id, cursor)
                  if (output.exitCode !== null && session.exitCode === null) {
                    cache.setQueryData<TerminalState>(queryKey, (state) => state && {
                      ...state,
                      sessions: state.sessions.map((entry) => entry.id === session.id
                        ? { ...entry, exitCode: output.exitCode } : entry),
                    })
                  }
                  return output
                } catch (error) {
                  if (error instanceof ApiError && error.status === 404 && session.exitCode === null) {
                    void cache.invalidateQueries({ queryKey })
                  }
                  throw error
                }
              },
              write: async (data) => {
                if (session.exitCode !== null) return
                try {
                  await client.write(session.id, data)
                } catch (error) {
                  setIoError(error instanceof Error ? error.message : String(error))
                }
              },
              resize: (cols, rows) => client.resize(session.id, cols, rows),
            }} />
        ))}
        {(!selected || !terminal.data?.available) && (
          <div className="grid h-full place-content-center px-6 text-center text-sm text-muted-foreground">
            {terminal.isPending ? 'Loading terminals…'
              : terminal.error ? <Button variant="outline" onClick={() => void terminal.refetch()}>Retry</Button>
              : terminal.data?.reason ?? 'Open a terminal to run commands in this project.'}
          </div>
        )}
      </div>
      <AlertDialog open={closing !== null} onOpenChange={(open) => { if (!open) setClosing(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close this terminal?</AlertDialogTitle>
            <AlertDialogDescription>This stops its running commands.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep terminal</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => { if (closing) close.mutate(closing); setClosing(null) }}>Close terminal</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
