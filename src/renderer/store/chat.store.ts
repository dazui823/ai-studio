import { create } from 'zustand'
import type { ChatMessage } from '../../main/services/chat.service'

const SESSION_ID = 'default-session'

interface ChatState {
  messages: ChatMessage[]
  sending: boolean
  subscribed: boolean
  subscribe: () => void
  send: (text: string) => Promise<void>
  cancel: () => void
}

export const useChatStore = create<ChatState>((set, get) => ({
  messages: [],
  sending: false,
  subscribed: false,
  subscribe: () => {
    if (get().subscribed) return
    window.chatApi.onEvent(({ message }) => {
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
  send: async (text) => {
    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: Date.now(),
      status: 'done'
    }
    set((s) => ({ messages: [...s.messages, userMsg], sending: true }))
    await window.chatApi.start(SESSION_ID, text)
  },
  cancel: () => {
    void window.chatApi.cancel(SESSION_ID)
    set({ sending: false })
  }
}))
