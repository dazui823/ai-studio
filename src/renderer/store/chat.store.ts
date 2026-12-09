import { create } from 'zustand'
import type { ChatMessage } from '../../main/services/chat.service'

const SESSION_ID = 'default-session'
const MAX_MESSAGES = 20

interface ChatState {
  messages: ChatMessage[]
  sending: boolean
  subscribed: boolean
  subscribe: () => void
  loadHistory: () => Promise<void>
  send: (text: string) => Promise<void>
  cancel: () => void
  appendNotice: (text: string) => void
}

let noticeCounter = 0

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
  loadHistory: async () => {
    const records = await window.chatApi.history(SESSION_ID)
    set({ messages: records as ChatMessage[] })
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
