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
  projectId: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  status?: ChatMessage['status']
}

export interface ChatEvent {
  projectId: string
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

function ensureSession(projectId: string): Session {
  if (!sessions.has(projectId)) {
    sessions.set(projectId, { history: [], controller: null, manualCancel: false })
  }
  return sessions.get(projectId)!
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

/** 从 chat.json 恢复该项目的多轮上下文。 */
async function restoreHistory(projectId: string): Promise<void> {
  const session = ensureSession(projectId)
  if (session.history.length > 0) return
  const all = await readAllChatRecords()
  session.history = all
    .filter((r) => r.projectId === projectId)
    .map((r) => ({ role: r.role, content: r.content }))
}

function emit(event: IpcMainInvokeEvent, projectId: string, message: ChatMessage): void {
  event.sender.send('chat:event', { projectId, message })
}

async function handleStart(event: IpcMainInvokeEvent, projectId: string, text: string) {
  await restoreHistory(projectId)
  const session = ensureSession(projectId)
  session.controller?.abort()
  const controller = new AbortController()
  session.controller = controller
  session.manualCancel = false

  const cfg = await readConfig()
  session.history.push({ role: 'user', content: text })
  void appendChatRecord({
    id: nextMsgId(),
    projectId,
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
    emit(event, projectId, {
      id: replyId,
      role: 'assistant',
      content: acc,
      createdAt: Date.now(),
      status: 'done'
    })
    void appendChatRecord({
      id: replyId,
      projectId,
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
    if (res.status === 402) {
      let msg = '账户余额不足'
      try {
        const body = await res.json()
        msg = body.message ?? body.error?.message ?? msg
      } catch {
        // 忽略解析失败，保留默认文案
      }
      throw new Error(`UPSTREAM:对话账户余额不足（HTTP 402）：${msg}`)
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
          emit(event, projectId, {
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
    emit(event, projectId, {
      id: replyId,
      role: 'assistant',
      content: acc,
      createdAt: Date.now(),
      status: 'done'
    })
    void appendChatRecord({
      id: replyId,
      projectId,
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
      emit(event, projectId, {
        id: replyId,
        role: 'assistant',
        content,
        createdAt: Date.now(),
        status: 'cancelled'
      })
      void appendChatRecord({
        id: replyId,
        projectId,
        role: 'assistant',
        content,
        createdAt: Date.now(),
        status: 'cancelled'
      })
      return { status: 'cancelled' }
    }
    if (timeoutFired) {
      const content = '对话超时（120 秒）'
      emit(event, projectId, {
        id: replyId,
        role: 'assistant',
        content,
        createdAt: Date.now(),
        status: 'error'
      })
      void appendChatRecord({
        id: replyId,
        projectId,
        role: 'assistant',
        content,
        createdAt: Date.now(),
        status: 'error'
      })
      return { status: 'timeout' }
    }

    const err = e as Error
    const isNetwork =
      err.name === 'TypeError' || /fetch failed|Failed to fetch|NetworkError/i.test(err.message)
    let content = isNetwork ? '网络连接失败，请检查网络后重试' : err.message || '请求失败'
    if (err.message.startsWith('AUTH:')) {
      content = err.message.slice(5)
    } else if (err.message.startsWith('UPSTREAM:')) {
      content = err.message.slice(9)
    } else if (err.message.startsWith('NETWORK:')) {
      content = err.message.slice(9)
    }
    emit(event, projectId, {
      id: replyId,
      role: 'assistant',
      content,
      createdAt: Date.now(),
      status: 'error'
    })
    void appendChatRecord({
      id: replyId,
      projectId,
      role: 'assistant',
      content,
      createdAt: Date.now(),
      status: 'error'
    })
    return { status: 'error' }
  }
}

function handleCancel(_e: IpcMainInvokeEvent, projectId: string) {
  const session = ensureSession(projectId)
  session.manualCancel = true
  session.controller?.abort()
  return { status: 'cancelled' }
}

export function registerChatIpc() {
  ipcMain.handle('chat:start', (e, projectId: string, text: string) =>
    handleStart(e, projectId, text)
  )
  ipcMain.handle('chat:cancel', (_e, projectId: string) => handleCancel(_e, projectId))
  ipcMain.handle('chat:history', (_e, projectId: string) =>
    readAllChatRecords().then((all) => all.filter((r) => r.projectId === projectId))
  )
}
