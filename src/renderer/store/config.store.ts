import { create } from 'zustand'
import type { AppConfig } from '../../main/services/config.service'

interface ConfigState {
  config: AppConfig | null
  load: () => Promise<void>
  setKey: (apiKey: string) => Promise<void>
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
  }
}))
