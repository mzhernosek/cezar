import {
  BracesIcon, FilePlus2Icon, FolderTreeIcon, RefreshCwIcon, ReplaceIcon, SaveIcon, SearchIcon, XIcon,
} from 'lucide-react'
import { useCallback, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import type { Editor } from 'codemirror'

import { useHealth, useRepoTree } from '@/api/queries'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { useActiveProjectId } from '@/lib/project-router'
import { cn } from '@/lib/utils'
import { RepoFileBrowser } from '../repo-git/repo-files'
import { CodeEditor } from './code-editor'
import { projectEditor } from './editor-state'

export function EditorRoute() {
  const projectId = useActiveProjectId() ?? 'default'
  const health = useHealth()
  if (health.data?.capabilities.localHandoff === false) {
    return <p className="p-6 text-sm text-muted-foreground">Editor is available on the local cockpit.</p>
  }
  return <ProjectEditor key={projectId} projectId={projectId} />
}

function ProjectEditor({ projectId }: { projectId: string }) {
  const workspace = projectEditor(projectId)
  const { active, tabs } = useSyncExternalStore(workspace.subscribe, workspace.snapshot)
  const tree = useRepoTree()
  const editor = useRef<Editor>(null)
  const [explorer, setExplorer] = useState(true)
  const [cursor, setCursor] = useState('')
  const [newPath, setNewPath] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')
  const [discarding, setDiscarding] = useState<{ path: string; action: 'close' | 'reload' } | null>(null)
  const tab = tabs.find((item) => item.path === active)

  const save = useCallback(() => {
    if (active) void workspace.save(active)
  }, [workspace, active])
  const change = useCallback(() => {
    if (active) workspace.changed(active)
  }, [workspace, active])

  function select(path: string) {
    workspace.open(path)
    setExplorer(false)
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!newPath?.trim() || creating) return
    setCreating(true)
    setCreateError('')
    try {
      await workspace.create(newPath.trim())
      setNewPath(null)
      setExplorer(false)
      void tree.refetch()
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : String(error))
    } finally {
      setCreating(false)
    }
  }

  function reload() {
    if (!tab) return
    if (tab.dirty) setDiscarding({ path: tab.path, action: 'reload' })
    else void workspace.reload(tab.path)
  }

  function runCommand(command: string) {
    editor.current?.focus()
    editor.current?.execCommand(command)
  }

  return (
    <section aria-label="Editor" className="flex h-full min-h-0 flex-col overflow-hidden"
      onKeyDown={(event) => {
        if (!event.defaultPrevented && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          event.preventDefault()
          save()
        }
      }}>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
        <Button size="icon-sm" variant="ghost" className="md:hidden" aria-label="Toggle explorer"
          aria-expanded={explorer} onClick={() => setExplorer(!explorer)}>
          <FolderTreeIcon />
        </Button>
        <BracesIcon aria-hidden="true" className="size-4 text-muted-foreground" />
        <h1 className="text-sm font-semibold">Editor</h1>
        <div className="ml-auto flex items-center gap-1">
          <Button size="icon-sm" variant="ghost" aria-label="Find in file" title="Find in file (Ctrl/⌘+F)"
            disabled={!tab?.document || tab.busy === 'loading'} onClick={() => runCommand('findPersistent')}><SearchIcon /></Button>
          <Button size="icon-sm" variant="ghost" aria-label="Replace in file" title="Replace in file"
            disabled={!tab?.document || tab.busy === 'loading'} onClick={() => runCommand('replace')}><ReplaceIcon /></Button>
          <Button size="icon-sm" variant="ghost" aria-label="Reload file" title="Reload from disk"
            disabled={!tab || !!tab.busy} onClick={reload}><RefreshCwIcon /></Button>
          <Button size="sm" variant="outline" aria-keyshortcuts="Control+s Meta+s"
            title="Save (Ctrl/⌘+S)" disabled={!tab?.dirty || !!tab.busy} onClick={save}>
            <SaveIcon /> Save
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside aria-label="Project files" className={cn(
          'min-h-0 w-full shrink-0 overflow-auto bg-muted/20 p-3 md:block md:w-64 md:border-r xl:w-72',
          !explorer && 'hidden',
        )}>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-xs font-semibold text-muted-foreground">Project files</h2>
            <div className="flex items-center gap-1">
              <Button size="icon-sm" variant="ghost" aria-label="New file" title="New file"
                disabled={!tree.data || creating} onClick={() => { setCreateError(''); setNewPath('') }}><FilePlus2Icon /></Button>
              <Button size="icon-sm" variant="ghost" aria-label="Refresh project files" title="Refresh project files"
                disabled={tree.isFetching} onClick={() => void tree.refetch()}><RefreshCwIcon /></Button>
            </div>
          </div>
          {newPath !== null && (
            <form className="mb-3 grid gap-2" onSubmit={(event) => void create(event)}>
              <label htmlFor="editor-new-path" className="text-xs font-medium">Path relative to the project</label>
              <input id="editor-new-path" autoFocus value={newPath} placeholder="src/example.ts"
                maxLength={4096} disabled={creating} onChange={(event) => setNewPath(event.target.value)}
                className="min-w-0 rounded-md border bg-background px-2 py-1.5 text-sm focus-visible:outline-ring" />
              {createError && <p role="alert" className="break-words text-xs text-danger">{createError}</p>}
              <div className="flex gap-2">
                <Button type="submit" size="sm" disabled={creating || !newPath.trim()}>Create</Button>
                <Button type="button" size="sm" variant="ghost" disabled={creating}
                  onClick={() => setNewPath(null)}>Cancel</Button>
              </div>
            </form>
          )}
          {tree.isPending && <p className="text-sm text-muted-foreground">Loading files…</p>}
          {tree.isError && <p role="alert" className="text-sm text-danger">{tree.error.message}</p>}
          {tree.data?.truncated && <p role="status" className="mb-2 text-xs text-muted-foreground">Showing a partial file index.</p>}
          {tree.data && <RepoFileBrowser paths={tree.data.paths} selected={active} onSelect={select} />}
        </aside>

        <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', explorer && 'hidden md:flex')}>
          <div role="group" aria-label="Open files" className="flex h-10 shrink-0 overflow-x-auto border-b bg-muted/25">
            {tabs.map((item) => (
              <div key={item.path} className={cn('flex h-full shrink-0 items-center gap-1 border-r border-b-2 border-b-transparent px-2',
                active === item.path && 'border-b-primary bg-background')}>
                <button type="button" aria-pressed={active === item.path} title={item.path}
                  className="max-w-40 truncate px-1 text-xs" onClick={() => select(item.path)}>
                  {item.path.split('/').at(-1)}
                </button>
                {item.dirty && <span aria-label="Unsaved changes" className="size-1.5 rounded-full bg-primary" />}
                <Button size="icon-xs" variant="ghost" aria-label={`Close ${item.path}`}
                  disabled={!!item.busy} onClick={() => {
                    if (item.dirty) setDiscarding({ path: item.path, action: 'close' })
                    else workspace.close(item.path)
                  }}><XIcon /></Button>
              </div>
            ))}
          </div>
          {tab?.error && <p role="alert" className="border-b bg-danger/5 px-3 py-2 text-sm text-danger">{tab.error}</p>}
          {tab?.document && tab.busy !== 'loading' ? (
            <CodeEditor path={tab.path} document={tab.document} editor={editor} onChange={change}
              onCursor={setCursor} onSave={save} />
          ) : (
            <div className="grid flex-1 place-content-center px-6 text-center text-sm text-muted-foreground">
              {tab?.busy === 'loading' ? 'Opening file…' : tab ? 'Reload or select another file.' : 'Select a file from the explorer.'}
            </div>
          )}
          <footer className="flex h-7 shrink-0 items-center gap-4 border-t bg-muted/25 px-3 font-mono text-xs text-muted-foreground">
            <span className="flex-1 truncate" title={tab?.path}>{tab?.path}</span>
            {tab?.document && <><span>{tab.busy === 'saving' ? 'Saving…' : tab.dirty ? 'Unsaved' : 'Saved'}</span><span>{cursor}</span></>}
          </footer>
        </div>
      </div>
      <AlertDialog open={discarding !== null} onOpenChange={(open) => { if (!open) setDiscarding(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Unsaved changes in {discarding?.path} will be lost{discarding?.action === 'reload' ? ' when reloading from disk' : ''}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => {
              if (discarding?.action === 'reload') void workspace.reload(discarding.path)
              else if (discarding) workspace.close(discarding.path)
              setDiscarding(null)
            }}>Discard changes</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
