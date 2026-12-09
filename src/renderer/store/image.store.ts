import { create } from 'zustand'
import type { ImageRecord } from '../../main/services/image.service'

interface ImageState {
  records: ImageRecord[]
  generating: boolean
  seconds: number
  error: string
  requestId: string | null
  dataUrlByRecord: Record<string, string>
  loadByPlan: (planId: string) => Promise<void>
  generate: (args: { planId: string; projectId: string; prompt: string }) => Promise<void>
  cancel: () => void
}

let timer: ReturnType<typeof setInterval> | null = null

export const useImageStore = create<ImageState>((set, get) => ({
  records: [],
  generating: false,
  seconds: 0,
  error: '',
  requestId: null,
  dataUrlByRecord: {},
  loadByPlan: async (planId) => {
    const list = await window.imageApi.list(planId)
    const dataUrlByRecord: Record<string, string> = {}
    for (const r of list) {
      dataUrlByRecord[r.id] = await window.imageApi.dataUrl(r.file)
    }
    set({ records: list, dataUrlByRecord })
  },
  generate: async ({ planId, projectId, prompt }) => {
    const requestId = `req-${Date.now()}`
    set({ generating: true, seconds: 0, error: '', requestId })
    timer = setInterval(() => set((s) => ({ seconds: s.seconds + 1 })), 1000)
    try {
      const { record, dataUrl } = await window.imageApi.generate({
        requestId,
        planId,
        projectId,
        prompt
      })
      if (timer) {
        clearInterval(timer)
        timer = null
      }
      set((s) => ({
        records: [...s.records, record],
        dataUrlByRecord: { ...s.dataUrlByRecord, [record.id]: dataUrl },
        generating: false,
        seconds: 0,
        requestId: null
      }))
    } catch (e) {
      if (timer) {
        clearInterval(timer)
        timer = null
      }
      set({
        generating: false,
        seconds: 0,
        requestId: null,
        error: e instanceof Error ? e.message : '出图失败'
      })
    }
  },
  cancel: () => {
    const { requestId } = get()
    if (requestId) void window.imageApi.cancel(requestId)
    if (timer) {
      clearInterval(timer)
      timer = null
    }
    set({ generating: false, seconds: 0, requestId: null })
  }
}))
