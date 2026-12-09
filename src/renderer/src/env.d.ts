/// <reference types="vite/client" />
import type { ProjectRecord } from '../../main/services/db.service'

declare global {
  interface Window {
    dbApi: {
      list: () => Promise<ProjectRecord[]>
      create: (project: ProjectRecord) => Promise<ProjectRecord>
      remove: (ids: string[]) => Promise<ProjectRecord[]>
      backup: () => Promise<string>
    }
  }
}

export {}
