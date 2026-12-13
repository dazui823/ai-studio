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
  send: (projectId: string, text: string, images?: string[], scope?: string) => Promise<void>
  cancel: (projectId: string) => void
  appendNotice: (text: string) => void
  removeMessage: (id: string) => Promise<void>
  regenerate: (projectId: string, scope?: string) => Promise<void>
  starMessage: (id: string, starred: boolean) => Promise<void>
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
        status: r.status,
        ...(r.starred ? { starred: true } : {}),
        ...(r.refs && r.refs.length > 0 ? { refs: r.refs } : {}),
        ...(r.unverified && r.unverified.length > 0 ? { unverified: r.unverified } : {})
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
  send: async (projectId, text, images, scope) => {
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
    await window.chatApi.start(projectId, text, imageList, scope)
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
  },
  removeMessage: async (id) => {
    const res = await window.chatApi.remove(id)
    if (res?.status !== 'ok') return
    set((s) => ({ messages: s.messages.filter((m) => m.id !== id) }))
  },
  regenerate: async (projectId, scope) => {
    if (get().sending) return
    const msgs = get().messages
    let lastUserIdx = -1
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'user') {
        lastUserIdx = i
        break
      }
    }
    if (lastUserIdx < 0) return
    if (msgs[lastUserIdx].images && msgs[lastUserIdx].images!.length > 0) {
      get().appendNotice('带图片的那一轮暂不支持重答，请重新发一条')
      return
    }
    // 本地先砍掉这轮的回答，界面立刻回到「等待回答」的状态
    set({ messages: msgs.slice(0, lastUserIdx + 1), sending: true })
    const res = await window.chatApi.regen(projectId, scope)
    if (res?.status !== 'done' && res?.status !== 'cancelled') {
      set({ sending: false })
      if (res?.status === 'unsupported') get().appendNotice('带图片的那一轮暂不支持重答')
    }
  },
  starMessage: async (id, starred) => {
    const res = await window.chatApi.star(id, starred)
    if (res?.status !== 'ok') return
    set((s) => ({
      messages: s.messages.map((m) => (m.id === id ? { ...m, starred } : m))
    }))
  }
}))

export { MAX_MESSAGES }
