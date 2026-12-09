import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { readConfig } from './config.service'
import { resolveDbDir } from './paths'

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  status?: 'streaming' | 'done' | 'cancelled' | 'error'
}

export interface ChatRecord {
  id: string
  sessionId: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  status?: ChatMessage['status']
}

export interface ChatEvent {
  sessionId: string
  message: ChatMessage
}

interface HistoryItem {
  role: 'user' | 'assistant'
  content: string
}

interface Session {
  history: HistoryItem[]
  controller: AbortController | null
  manualCancel: boolean
}

const sessions = new Map<string, Session>()

/** 对话整体超时：120 秒。 */
const CHAT_TIMEOUT = 120_000
/** 多轮上下文只带最近 N 条，避免上下文超长。 */
const MAX_CONTEXT_MESSAGES = 20

let msgCounter = 0
const nextMsgId = () => `msg-${Date.now()}-${msgCounter++}`

function ensureSession(sessionId: string): Session {
  if (!sessions.has(sessionId)) {
    sessions.set(sessionId, { history: [], controller: null, manualCancel: false })
  }
  return sessions.get(sessionId)!
}

async function readAllChatRecords(): Promise<ChatRecord[]> {
  const dbDir = await resolveDbDir()
  const file = join(dbDir, 'chat.json')
  if (!existsSync(file)) return []
  const raw = await fs.readFile(file, 'utf-8')
  return JSON.parse(raw) as ChatRecord[]
}

async function appendChatRecord(record: ChatRecord): Promise<void> {
  try {
    const all = await readAllChatRecords()
    all.push(record)
    const dbDir = await resolveDbDir()
    await fs.mkdir(dbDir, { recursive: true })
    await fs.writeFile(join(dbDir, 'chat.json'), JSON.stringify(all, null, 2), 'utf-8')
  } catch {
    // 落盘失败不阻断对话
  }
}

/** 从 chat.json 恢复该会话的多轮上下文。 */
async function restoreHistory(sessionId: string): Promise<void> {
  const session = ensureSession(sessionId)
  if (session.history.length > 0) return
  const all = await readAllChatRecords()
  session.history = all
    .filter((r) => r.sessionId === sessionId)
    .map((r) => ({ role: r.role, content: r.content }))
}

function emit(event: IpcMainInvokeEvent, sessionId: string, message: ChatMessage): void {
  event.sender.send('chat:event', { sessionId, message })
}

async function handleStart(event: IpcMainInvokeEvent, sessionId: string, text: string) {
  await restoreHistory(sessionId)
  const session = ensureSession(sessionId)
  session.controller?.abort()
  const controller = new AbortController()
  session.controller = controller
  session.manualCancel = false

  const cfg = await readConfig()
  session.history.push({ role: 'user', content: text })
  void appendChatRecord({
    id: nextMsgId(),
    sessionId,
    role: 'user',
    content: text,
    createdAt: Date.now(),
    status: 'done'
  })
  const context = session.history.slice(-MAX_CONTEXT_MESSAGES)

  // 无 key：本地回声兜底，不连上游。
  if (!cfg.apiKey.trim()) {
    const replyId = nextMsgId()
    const acc = `收到：${text}（未配置密钥，本地回声；保存密钥后走真实模型）`
    session.history.push({ role: 'assistant', content: acc })
    emit(event, sessionId, {
      id: replyId,
      role: 'assistant',
      content: acc,
      createdAt: Date.now(),
      status: 'done'
    })
    void appendChatRecord({
      id: replyId,
      sessionId,
      role: 'assistant',
      content: acc,
      createdAt: Date.now(),
      status: 'done'
    })
    return { status: 'done' }
  }

  const replyId = nextMsgId()
  let acc = ''
  let timeoutFired = false
  const timer = setTimeout(() => {
    timeoutFired = true
    controller.abort()
  }, CHAT_TIMEOUT)

  try {
    const res = await fetch(`${cfg.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify({ model: cfg.chatModel, messages: context, stream: true }),
      signal: controller.signal
    })

    if (res.status === 401) {
      throw new Error('AUTH:对话密钥无效（HTTP 401）：Invalid token')
    }
    if (!res.ok) {
      let msg = `HTTP ${res.status}`
      try {
        const body = await res.json()
        msg = body.message ?? body.error?.message ?? msg
      } catch {
        // 忽略解析失败，保留默认 HTTP 文案
      }
      throw new Error(`UPSTREAM:${msg}`)
    }

    const reader = res.body?.getReader()
    if (!reader) throw new Error('NETWORK:响应流为空')
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      if (controller.signal.aborted) throw new Error('ABORTED')
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const payload = trimmed.slice(5).trim()
        if (payload === '[DONE]') continue
        let json: { choices?: Array<{ delta?: { content?: string } }> }
        try {
          json = JSON.parse(payload)
        } catch {
          continue
        }
        const delta = json.choices?.[0]?.delta?.content ?? ''
        if (delta) {
          acc += delta
          emit(event, sessionId, {
            id: replyId,
            role: 'assistant',
            content: acc,
            createdAt: Date.now(),
            status: 'streaming'
          })
        }
      }
    }

    clearTimeout(timer)
    if (!acc.trim()) acc = '（模型未返回内容）'
    session.history.push({ role: 'assistant', content: acc })
    emit(event, sessionId, {
      id: replyId,
      role: 'assistant',
      content: acc,
      createdAt: Date.now(),
      status: 'done'
    })
    void appendChatRecord({
      id: replyId,
      sessionId,
      role: 'assistant',
      content: acc,
      createdAt: Date.now(),
      status: 'done'
    })
    return { status: 'done' }
  } catch (e) {
    clearTimeout(timer)

    if (session.manualCancel) {
      const content = acc || '已取消'
      emit(event, sessionId, {
        id: replyId,
        role: 'assistant',
        content,
        createdAt: Date.now(),
        status: 'cancelled'
      })
      void appendChatRecord({
        id: replyId,
        sessionId,
        role: 'assistant',
        content,
        createdAt: Date.now(),
        status: 'cancelled'
      })
      return { status: 'cancelled' }
    }
    if (timeoutFired) {
      const content = '对话超时（120 秒）'
      emit(event, sessionId, {
        id: replyId,
        role: 'assistant',
        content,
        createdAt: Date.now(),
        status: 'error'
      })
      void appendChatRecord({
        id: replyId,
        sessionId,
        role: 'assistant',
        content,
        createdAt: Date.now(),
        status: 'error'
      })
      return { status: 'timeout' }
    }

    const err = e as Error
    let content = 'fetch failed'
    if (err.message.startsWith('AUTH:')) {
      content = err.message.slice(5)
    } else if (err.message.startsWith('UPSTREAM:')) {
      content = err.message.slice(9)
    } else if (err.message.startsWith('NETWORK:')) {
      content = err.message.slice(9)
    }
    emit(event, sessionId, {
      id: replyId,
      role: 'assistant',
      content,
      createdAt: Date.now(),
      status: 'error'
    })
    void appendChatRecord({
      id: replyId,
      sessionId,
      role: 'assistant',
      content,
      createdAt: Date.now(),
      status: 'error'
    })
    return { status: 'error' }
  }
}

function handleCancel(_e: IpcMainInvokeEvent, sessionId: string) {
  const session = ensureSession(sessionId)
  session.manualCancel = true
  session.controller?.abort()
  return { status: 'cancelled' }
}

export function registerChatIpc() {
  ipcMain.handle('chat:start', (e, sessionId: string, text: string) =>
    handleStart(e, sessionId, text)
  )
  ipcMain.handle('chat:cancel', (_e, sessionId: string) => handleCancel(_e, sessionId))
  ipcMain.handle('chat:history', (_e, sessionId: string) =>
    readAllChatRecords().then((all) => all.filter((r) => r.sessionId === sessionId))
  )
}
