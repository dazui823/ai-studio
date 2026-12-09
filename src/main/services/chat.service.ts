import { ipcMain, type IpcMainInvokeEvent } from 'electron'

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  status?: 'streaming' | 'done' | 'cancelled' | 'error'
}

export interface ChatEvent {
  sessionId: string
  message: ChatMessage
}

const sessions = new Map<string, { cancelled: boolean }>()

let msgCounter = 0
const nextMsgId = () => `msg-${Date.now()}-${msgCounter++}`

function ensureSession(sessionId: string) {
  if (!sessions.has(sessionId)) sessions.set(sessionId, { cancelled: false })
  return sessions.get(sessionId)!
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function handleStart(event: IpcMainInvokeEvent, sessionId: string, text: string) {
  const session = ensureSession(sessionId)
  session.cancelled = false

  // P4 通道骨架：先回模拟回声；真实上游模型在模型设置 / P5-A 接入，通道不变。
  const replyId = nextMsgId()
  const chunks = [`收到：${text}`, '（对话通道已打通，真实模型后续接入）']
  let acc = ''

  for (const chunk of chunks) {
    if (session.cancelled) {
      const cancelled: ChatEvent = {
        sessionId,
        message: { id: replyId, role: 'assistant', content: acc, createdAt: Date.now(), status: 'cancelled' }
      }
      event.sender.send('chat:event', cancelled)
      return { status: 'cancelled' }
    }
    acc += chunk
    const streaming: ChatEvent = {
      sessionId,
      message: { id: replyId, role: 'assistant', content: acc, createdAt: Date.now(), status: 'streaming' }
    }
    event.sender.send('chat:event', streaming)
    await delay(300)
  }

  const done: ChatEvent = {
    sessionId,
    message: { id: replyId, role: 'assistant', content: acc, createdAt: Date.now(), status: 'done' }
  }
  event.sender.send('chat:event', done)
  return { status: 'done' }
}

function handleCancel(_e: IpcMainInvokeEvent, sessionId: string) {
  const session = ensureSession(sessionId)
  session.cancelled = true
  return { status: 'cancelled' }
}

export function registerChatIpc() {
  ipcMain.handle('chat:start', (e, sessionId: string, text: string) =>
    handleStart(e, sessionId, text)
  )
  ipcMain.handle('chat:cancel', (_e, sessionId: string) => handleCancel(_e, sessionId))
}
