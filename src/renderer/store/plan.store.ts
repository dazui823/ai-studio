import { create } from 'zustand'
import type { PlanRecord } from '../../main/services/plan.service'

interface PlanState {
  plans: PlanRecord[]
  generating: boolean
  error: string
  loadByProject: (projectId: string) => Promise<void>
  generate: (projectId: string, sourceText: string) => Promise<void>
  clearError: () => void
}

export const usePlanStore = create<PlanState>((set) => ({
  plans: [],
  generating: false,
  error: '',
  loadByProject: async (projectId) => {
    const list = await window.planApi.list(projectId)
    set({ plans: list })
  },
  generate: async (projectId, sourceText) => {
    set({ generating: true, error: '' })
    try {
      const plan = await window.planApi.create(projectId, sourceText)
      set((s) => ({ plans: [...s.plans, plan], generating: false }))
    } catch (e) {
      set({ generating: false, error: e instanceof Error ? e.message : '生成失败' })
    }
  },
  clearError: () => set({ error: '' })
}))
