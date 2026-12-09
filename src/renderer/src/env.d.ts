/// <reference types="vite/client" />
import type { ProjectRecord } from '../../main/services/db.service'
import type { ChatEvent } from '../../main/services/chat.service'
import type { PlanRecord } from '../../main/services/plan.service'

declare global {
  interface Window {
    dbApi: {
      list: () => Promise<ProjectRecord[]>
      create: (project: ProjectRecord) => Promise<ProjectRecord>
      remove: (ids: string[]) => Promise<ProjectRecord[]>
      backup: () => Promise<string>
    }
    chatApi: {
      start: (sessionId: string, text: string) => Promise<unknown>
      cancel: (sessionId: string) => Promise<unknown>
      onEvent: (cb: (payload: ChatEvent) => void) => () => void
    }
    planApi: {
      list: (projectId: string) => Promise<PlanRecord[]>
      create: (projectId: string, sourceText: string) => Promise<PlanRecord>
    }
  }
}

export {}
