import { create } from 'zustand'
import type { ChatMessage } from '../../main/services/chat.service'

const MAX_MESSAGES = 20

interface ChatState {
  messages: ChatMessage[]
  sending: boolean
  subscribed: boolean
  projectId: string | null
  subscribe: () => void
  loadHistory: (projectId: string) => Promise<void>
  send: (projectId: string, text: string) => Promise<void>
  cancel: (projectId: string) => void
  appendNotice: (text: string) => void
}

let noticeCounter = 0

export const useChatStore = create<ChatState>((set, get) => ({
  messages: [],
  sending: false,
  subscribed: false,
  projectId: null,
  subscribe: () => {
    if (get().subscribed) return
    window.chatApi.onEvent(({ projectId: pid, message }) => {
      if (get().projectId !== pid) return
      set((s) => {
        const idx = s.messages.findIndex((m) => m.id === message.id)
        if (idx === -1) return { messages: [...s.messages, message] }
        const next = [...s.messages]
        next[idx] = message
        return { messages: next }
      })
      if (
        message.status === 'done' ||
        message.status === 'cancelled' ||
        message.status === 'error'
      ) {
        set({ sending: false })
      }
    })
    set({ subscribed: true })
  },
  loadHistory: async (projectId) => {
    const records = await window.chatApi.history(projectId)
    set({ projectId, messages: records as ChatMessage[] })
  },
  send: async (projectId, text) => {
    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: Date.now(),
      status: 'done'
    }
    set((s) => ({ messages: [...s.messages, userMsg], sending: true, projectId }))
    await window.chatApi.start(projectId, text)
  },
  cancel: (projectId) => {
    void window.chatApi.cancel(projectId)
    set({ sending: false })
  },
  appendNotice: (text) => {
    const notice: ChatMessage = {
      id: `notice-${Date.now()}-${noticeCounter++}`,
      role: 'assistant',
      content: text,
      createdAt: Date.now(),
      status: 'done'
    }
    set((s) => ({ messages: [...s.messages, notice] }))
  }
}))

export { MAX_MESSAGES }
