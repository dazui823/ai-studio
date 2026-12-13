import { create } from 'zustand'
import type { AppConfig, FloatBallPos } from '../../main/services/config.service'

interface ConfigState {
  config: AppConfig | null
  load: () => Promise<void>
  setKey: (apiKey: string) => Promise<void>
  saveChatModel: (chatModel: string) => Promise<void>
  saveVisionModel: (visionModel: string) => Promise<void>
  saveImageModel: (model: string) => Promise<void>
  saveBallPos: (pos: FloatBallPos) => Promise<void>
}

export const useConfigStore = create<ConfigState>((set) => ({
  config: null,
  load: async () => {
    const config = await window.configApi.get()
    set({ config })
  },
  setKey: async (apiKey) => {
    const config = await window.configApi.set({ apiKey })
    set({ config })
  },
  saveChatModel: async (chatModel) => {
    const config = await window.configApi.set({ chatModel })
    set({ config })
  },
  saveVisionModel: async (visionModel) => {
    const config = await window.configApi.set({ visionModel })
    set({ config })
  },
  saveImageModel: async (model) => {
    const config = await window.configApi.set({ model })
    set({ config })
  },
  saveBallPos: async (pos) => {
    const config = await window.configApi.set({ floatBall: pos })
    set({ config })
  }
}))
