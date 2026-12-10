import type { Document } from 'codemirror'
import { createRepoEditorFile, getRepoEditorFile, saveRepoEditorFile } from '@/api/client'
import { createDocument } from './code-editor'

export type EditorTab = {
  path: string
  document?: Document
  saved?: string
  revision?: string
  dirty?: boolean
  busy?: 'loading' | 'saving'
  error?: string
}

type Workspace = { active: string | null; tabs: EditorTab[] }
const workspaces = new Map<string, ReturnType<typeof createWorkspace>>()

function confirmUnload(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = true
}

function createWorkspace(projectId: string) {
  let snapshot: Workspace = { active: null, tabs: [] }
  const listeners = new Set<() => void>()

  function update(next: Workspace) {
    snapshot = next
    const dirty = [...workspaces.values()].some((workspace) =>
      workspace.snapshot().tabs.some((tab) => tab.dirty || tab.busy === 'saving'),
    )
    if (dirty) window.addEventListener('beforeunload', confirmUnload)
    else window.removeEventListener('beforeunload', confirmUnload)
    listeners.forEach((listener) => listener())
  }

  function patch(path: string, values: Partial<EditorTab>) {
    update({ ...snapshot, tabs: snapshot.tabs.map((tab) => tab.path === path ? { ...tab, ...values } : tab) })
  }

  async function reload(path: string) {
    patch(path, { busy: 'loading', error: undefined })
    try {
      const file = await getRepoEditorFile(projectId, path)
      patch(path, {
        document: createDocument(path, file.content),
        saved: file.content,
        revision: file.revision,
        dirty: false,
        busy: undefined,
      })
    } catch (error) {
      patch(path, { busy: undefined, error: error instanceof Error ? error.message : String(error) })
    }
  }

  return {
    snapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    open(path: string) {
      if (snapshot.tabs.some((tab) => tab.path === path)) {
        update({ ...snapshot, active: path })
      } else {
        update({ active: path, tabs: [...snapshot.tabs, { path }] })
        void reload(path)
      }
    },
    async create(path: string) {
      if (snapshot.tabs.some((item) => item.path === path)) throw new Error('This path is already open')
      const file = await createRepoEditorFile(projectId, path)
      const tab = { path, document: createDocument(path, file.content), saved: file.content, revision: file.revision }
      update({ active: path, tabs: [...snapshot.tabs.filter((item) => item.path !== path), tab] })
    },
    close(path: string) {
      const index = snapshot.tabs.findIndex((tab) => tab.path === path)
      const tabs = snapshot.tabs.filter((tab) => tab.path !== path)
      update({ tabs, active: snapshot.active === path ? (tabs[index] ?? tabs[index - 1])?.path ?? null : snapshot.active })
    },
    changed(path: string) {
      const tab = snapshot.tabs.find((item) => item.path === path)
      if (!tab?.document) return
      const dirty = tab.document.getValue() !== tab.saved
      if (dirty !== !!tab.dirty) patch(path, { dirty })
    },
    reload,
    async save(path: string) {
      const tab = snapshot.tabs.find((item) => item.path === path)
      if (!tab?.document || !tab.revision || !tab.dirty || tab.busy) return
      const content = tab.document.getValue()
      patch(path, { busy: 'saving', error: undefined })
      try {
        const { revision } = await saveRepoEditorFile(projectId, { path, content, revision: tab.revision })
        patch(path, { revision, saved: content, dirty: tab.document.getValue() !== content, busy: undefined })
      } catch (error) {
        patch(path, { busy: undefined, error: error instanceof Error ? error.message : String(error) })
      }
    },
  }
}

export function projectEditor(projectId: string) {
  let workspace = workspaces.get(projectId)
  if (!workspace) {
    workspace = createWorkspace(projectId)
    workspaces.set(projectId, workspace)
  }
  return workspace
}
