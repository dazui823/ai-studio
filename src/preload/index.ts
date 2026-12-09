import { contextBridge, ipcRenderer } from 'electron'
import type { ProjectRecord } from '../main/services/db.service'
import type { ChatEvent } from '../main/services/chat.service'
import type { PlanRecord } from '../main/services/plan.service'

contextBridge.exposeInMainWorld('appInfo', {
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  }
})

contextBridge.exposeInMainWorld('dbApi', {
  list: () => ipcRenderer.invoke('db:list') as Promise<ProjectRecord[]>,
  create: (project: ProjectRecord) => ipcRenderer.invoke('db:create', project),
  remove: (ids: string[]) => ipcRenderer.invoke('db:delete', ids) as Promise<ProjectRecord[]>,
  backup: () => ipcRenderer.invoke('db:backup') as Promise<string>
})

contextBridge.exposeInMainWorld('chatApi', {
  start: (sessionId: string, text: string) =>
    ipcRenderer.invoke('chat:start', sessionId, text),
  cancel: (sessionId: string) => ipcRenderer.invoke('chat:cancel', sessionId),
  onEvent: (cb: (payload: ChatEvent) => void) => {
    const handler = (_e: unknown, payload: ChatEvent) => cb(payload)
    ipcRenderer.on('chat:event', handler)
    return () => ipcRenderer.removeListener('chat:event', handler)
  }
})

contextBridge.exposeInMainWorld('planApi', {
  list: (projectId: string) => ipcRenderer.invoke('plan:list', projectId) as Promise<PlanRecord[]>,
  create: (projectId: string, sourceText: string) =>
    ipcRenderer.invoke('plan:create', projectId, sourceText) as Promise<PlanRecord>
})
