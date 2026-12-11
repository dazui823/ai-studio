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
  send: (projectId: string, text: string, images?: string[]) => Promise<void>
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
    const messages: ChatMessage[] = []
    for (const r of records) {
      const msg: ChatMessage = {
        id: r.id,
        role: r.role,
        content: r.content,
        createdAt: r.createdAt,
        status: r.status
      }
      if (r.images && r.images.length > 0) {
        // 历史里存的是 media 相对路径，渲染前转成 data URL。
        const urls = await Promise.all(r.images.map((f) => window.imageApi.dataUrl(f)))
        const usable = urls.filter((u) => Boolean(u))
        if (usable.length > 0) msg.images = usable
      }
      messages.push(msg)
    }
    set({ projectId, messages })
  },
  send: async (projectId, text, images) => {
    const imageList = images ?? []
    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: Date.now(),
      status: 'done',
      ...(imageList.length > 0 ? { images: imageList } : {})
    }
    set((s) => ({ messages: [...s.messages, userMsg], sending: true, projectId }))
    await window.chatApi.start(projectId, text, imageList)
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
