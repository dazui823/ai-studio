import { contextBridge, ipcRenderer } from 'electron'
import type { ProjectRecord } from '../main/services/db.service'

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
