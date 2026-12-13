import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { readConfig } from './config.service'
import { resolveDbDir, resolveMediaDir } from './paths'
import { searchKnowledge } from './knowledge.service'

/** 本轮回答引用的知识库出处，编号与提示词里的【n】一一对应。 */
export interface KbRef {
  docId: string
  docTitle: string
  /** 切片序号，从 0 开始。 */
  index: number
  /** 命中片段原文，前端展开时直接显示。 */
  text: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  status?: 'streaming' | 'done' | 'cancelled' | 'error'
  /** 图片 data URL，仅用于渲染层即时显示，不落盘。 */
  images?: string[]
  /** 是否被用户收藏。 */
  starred?: boolean
  /** 本轮回答用到的知识库出处。 */
  refs?: KbRef[]
  /** 程序核验出的、资料里找不到的数字，提示可能是模型编的。 */
  unverified?: string[]
}

export interface ChatRecord {
  id: string
  projectId: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  status?: ChatMessage['status']
  /** 图片相对 media 目录的路径，用于历史回显。 */
  images?: string[]
  /** 是否被用户收藏。 */
  starred?: boolean
  /** 本轮回答用到的知识库出处。 */
  refs?: KbRef[]
  /** 程序核验出的、资料里找不到的数字，提示可能是模型编的。 */
  unverified?: string[]
}

export interface ChatEvent {
  projectId: string
  message: ChatMessage
}

/** OpenAI 兼容多模态 content 分片。 */
type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } }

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
/** 单条消息最多带图数量。 */
const MAX_IMAGES = 4
/** 单张图片 data URL 长度上限（约 6MB 原图，再大体验会卡）。 */
const MAX_IMAGE_DATA_URL = 8 * 1024 * 1024
/** 知识库注入：最多带几段。 */
const KB_TOP_K = 3
/** 知识库注入：拼进上下文的总字数上限。 */
const KB_MAX_CHARS = 1800

/**
 * 按用户问题检索知识库，拼成一段带编号的参考资料，同时把出处一起返回。
 * 没命中返回空 system + 空 refs，对话就完全不受影响。
 */
async function buildKbContext(query: string): Promise<{ system: string; refs: KbRef[] }> {
  const empty = { system: '', refs: [] as KbRef[] }
  try {
    const hits = await searchKnowledge(query, KB_TOP_K)
    if (hits.length === 0) return empty
    let body = ''
    const refs: KbRef[] = []
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i]
      const block = `【${i + 1}】《${h.docTitle}》第${h.index + 1}段\n${h.text}\n\n`
      if (body.length + block.length > KB_MAX_CHARS) break
      body += block
      refs.push({ docId: h.docId, docTitle: h.docTitle, index: h.index, text: h.text })
    }
    if (!body.trim()) return empty
    return {
      refs,
      system:
        '下面是用户知识库里检索到的资料，编号【1】【2】…就是出处编号。\n' +
        '必须遵守：\n' +
        '1. 只复述资料里明确写了的内容。价格、数量、规格、人名、日期必须和原文一字不差，' +
        '不许推算、合并、换算，也不许把几段拼起来得出原文没有的数字。\n' +
        '2. 【编号】只能标在这句话确实出自的那一段后面。资料里没写的句子，一个编号都不许标。\n' +
        '3. 资料里没写的内容，先明确说「资料里没提到」，再给建议时必须说明那是你的建议、不是资料里的内容。\n' +
        '4. 资料和问题无关就直接忽略。\n' +
        '5. 不要沿用前面几轮对话里出现的数字和说法，每一轮只按本轮资料回答。\n\n' +
        body.trim()
    }
  } catch {
    return empty
  }
}

/**
 * 程序核验：挑出回答里「资料和本轮问题里都找不到」的数字。
 * 模型编价格是这套系统最容易出的事故，不能只靠提示词自觉。
 */
function findUnverifiedNumbers(answer: string, refs: KbRef[], question: string): string[] {
  if (refs.length === 0) return []
  const source = refs.map((r) => r.text).join('\n') + '\n' + question
  const clean = answer
    .replace(/【\d+】/g, ' ') // 出处编号不算数字内容
    .replace(/^\s*\d+[.、)]/gm, ' ') // 行首列表序号
  const out: string[] = []
  for (const m of clean.matchAll(/\d+(?:\.\d+)?/g)) {
    const num = m[0]
    // 一位数多半是段号、条数、人数，噪声太大，放过
    if (Number(num) < 10) continue
    if (/^(19|20)\d{2}$/.test(num)) continue
    if (source.includes(num)) continue
    if (!out.includes(num)) out.push(num)
  }
  return out
}

let msgCounter = 0
const nextMsgId = () => `msg-${Date.now()}-${msgCounter++}`

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/**
 * 把 data URL 图片落盘到 media/chat/<projectId>/，返回相对 media 的路径。
 * 只接受 png / jpeg / webp；其它格式抛错，由调用方按“跳过该图”处理。
 */
async function saveChatImage(projectId: string, dataUrl: string, index: number): Promise<string> {
  const m = /^data:image\/(png|jpeg|jpg|webp);base64,([\s\S]+)$/i.exec(dataUrl)
  if (!m) throw new Error('IMAGE:图片格式不支持，仅支持 PNG / JPG / WebP')
  const raw = m[1].toLowerCase()
  const ext = raw === 'jpeg' || raw === 'jpg' ? 'jpg' : raw
  const dir = join(resolveMediaDir(), 'chat', projectId)
  await fs.mkdir(dir, { recursive: true })
  const d = new Date()
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(
    d.getHours()
  )}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
  const fileName = `${stamp}-${index}.${ext}`
  await fs.writeFile(join(dir, fileName), Buffer.from(m[2], 'base64'))
  return join('chat', projectId, fileName)
}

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

async function handleStart(
  event: IpcMainInvokeEvent,
  projectId: string,
  text: string,
  imageList: string[] = [],
  scope = ''
) {
  await restoreHistory(projectId)
  const session = ensureSession(projectId)
  session.controller?.abort()
  const controller = new AbortController()
  session.controller = controller
  session.manualCancel = false

  const cfg = await readConfig()

  // 图片校验 + 落盘：单条最多 MAX_IMAGES 张，超量 / 超体积 / 格式不对的直接跳过。
  const incoming = Array.isArray(imageList) ? imageList.slice(0, MAX_IMAGES) : []
  const payloadImages: string[] = []
  const savedPaths: string[] = []
  for (let i = 0; i < incoming.length; i++) {
    const url = incoming[i]
    if (typeof url !== 'string' || !url.startsWith('data:image/')) continue
    if (url.length > MAX_IMAGE_DATA_URL) continue
    payloadImages.push(url)
    try {
      savedPaths.push(await saveChatImage(projectId, url, i))
    } catch {
      // 落盘失败不影响本轮对话，只是历史回显里没这张图
    }
  }

  const userText = typeof text === 'string' ? text.trim() : ''
  const hasImages = payloadImages.length > 0
  const promptText = userText || (hasImages ? '请描述这些图片的内容' : '')
  if (!promptText) return { status: 'empty' }

  session.history.push({ role: 'user', content: promptText })
  void appendChatRecord({
    id: nextMsgId(),
    projectId,
    role: 'user',
    content: userText || `（发送了 ${payloadImages.length} 张图片）`,
    createdAt: Date.now(),
    status: 'done',
    ...(savedPaths.length > 0 ? { images: savedPaths } : {})
  })

  // 上下文：历史轮次只带文字（图片不重发，省 token）；当前轮带图时走多模态数组。
  const historyItems = session.history.slice(-MAX_CONTEXT_MESSAGES)
  const context = historyItems.map((item, idx) => {
    const isLast = idx === historyItems.length - 1
    if (isLast && item.role === 'user' && hasImages) {
      const parts: ChatContentPart[] = payloadImages.map((url) => ({
        type: 'image_url',
        image_url: { url, detail: 'auto' }
      }))
      parts.push({ type: 'text', text: item.content })
      return { role: item.role, content: parts }
    }
    return { role: item.role, content: item.content || '（图片）' }
  })
  const model = hasImages ? cfg.visionModel : cfg.chatModel

  // 知识库检索：只对文字问题做，命中了才注入，同时把出处挂到本轮回答上
  const kb = userText ? await buildKbContext(userText) : { system: '', refs: [] as KbRef[] }
  const refs = kb.refs
  const refPatch = refs.length > 0 ? { refs } : {}
  /** 页面上下文（模块说明 + 当前数据摘要）放最前面，知识库命中接在后面。 */
  const sysParts: string[] = []
  if (typeof scope === 'string' && scope.trim()) sysParts.push(scope.trim())
  if (kb.system) sysParts.push(kb.system)
  const messages: Array<{ role: string; content: string | ChatContentPart[] }> =
    sysParts.length > 0 ? [{ role: 'system', content: sysParts.join('\n\n') }, ...context] : context

  // 无 key：本地回声兜底，不连上游。
  if (!cfg.apiKey.trim()) {
    const replyId = nextMsgId()
    const imgNote = hasImages ? `${payloadImages.length} 张图片，` : ''
    const acc = `收到：${imgNote}${userText || '（图片）'}（未配置密钥，本地回声；保存密钥后走真实模型）`
    const unverified = findUnverifiedNumbers(acc, refs, userText)
    const warnPatch = unverified.length > 0 ? { unverified } : {}
    session.history.push({ role: 'assistant', content: acc })
    emit(event, projectId, {
      id: replyId,
      role: 'assistant',
      content: acc,
      createdAt: Date.now(),
      status: 'done',
      ...refPatch,
      ...warnPatch
    })
    void appendChatRecord({
      id: replyId,
      projectId,
      role: 'assistant',
      content: acc,
      createdAt: Date.now(),
      status: 'done',
      ...refPatch,
      ...warnPatch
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
      body: JSON.stringify({ model, messages, stream: true }),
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
    const unverified = findUnverifiedNumbers(acc, refs, userText)
    const warnPatch = unverified.length > 0 ? { unverified } : {}
    session.history.push({ role: 'assistant', content: acc })
    emit(event, projectId, {
      id: replyId,
      role: 'assistant',
      content: acc,
      createdAt: Date.now(),
      status: 'done',
      ...refPatch,
      ...warnPatch
    })
    void appendChatRecord({
      id: replyId,
      projectId,
      role: 'assistant',
      content: acc,
      createdAt: Date.now(),
      status: 'done',
      ...refPatch,
      ...warnPatch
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
        status: 'cancelled',
        ...refPatch
      })
      void appendChatRecord({
        id: replyId,
        projectId,
        role: 'assistant',
        content,
        createdAt: Date.now(),
        status: 'cancelled',
        ...refPatch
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
        status: 'error',
        ...refPatch
      })
      void appendChatRecord({
        id: replyId,
        projectId,
        role: 'assistant',
        content,
        createdAt: Date.now(),
        status: 'error',
        ...refPatch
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
      status: 'error',
      ...refPatch
    })
    void appendChatRecord({
      id: replyId,
      projectId,
      role: 'assistant',
      content,
      createdAt: Date.now(),
      status: 'error',
      ...refPatch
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

async function writeAllChatRecords(all: ChatRecord[]): Promise<void> {
  const dbDir = await resolveDbDir()
  await fs.mkdir(dbDir, { recursive: true })
  await fs.writeFile(join(dbDir, 'chat.json'), JSON.stringify(all, null, 2), 'utf-8')
}

/** 删除一条消息记录。删完清空该项目的内存上下文，下次从磁盘重建。 */
export async function removeChatRecord(recordId: string): Promise<{ status: string }> {
  const all = await readAllChatRecords()
  const target = all.find((r) => r.id === recordId)
  if (!target) return { status: 'missing' }
  await writeAllChatRecords(all.filter((r) => r.id !== recordId))
  const session = sessions.get(target.projectId)
  if (session) session.history = []
  return { status: 'ok' }
}

/** 收藏 / 取消收藏一条回答。 */
export async function starChatRecord(
  recordId: string,
  starred: boolean
): Promise<{ status: string }> {
  const all = await readAllChatRecords()
  const target = all.find((r) => r.id === recordId)
  if (!target) return { status: 'missing' }
  target.starred = Boolean(starred)
  await writeAllChatRecords(all)
  return { status: 'ok' }
}

/**
 * 重答最后一轮：删掉最后一个用户提问及其后的回答，用同一段文字重新请求。
 * 带图的轮次暂不支持（原问题文本会退化成「发送了 N 张图片」占位，重答没有意义）。
 */
async function handleRegenerate(event: IpcMainInvokeEvent, projectId: string, scope = '') {
  const all = await readAllChatRecords()
  const mine = all.filter((r) => r.projectId === projectId)
  let lastUserIdx = -1
  for (let i = mine.length - 1; i >= 0; i--) {
    if (mine[i].role === 'user') {
      lastUserIdx = i
      break
    }
  }
  if (lastUserIdx < 0) return { status: 'empty' }
  const lastUser = mine[lastUserIdx]
  if (lastUser.images && lastUser.images.length > 0) return { status: 'unsupported' }

  const keepIds = new Set(mine.slice(0, lastUserIdx).map((r) => r.id))
  await writeAllChatRecords(all.filter((r) => r.projectId !== projectId || keepIds.has(r.id)))
  const session = ensureSession(projectId)
  session.history = []

  return handleStart(event, projectId, lastUser.content, [], scope)
}

/** 把一条回答存成 .md，走系统保存对话框让用户自己选位置。 */
async function handleExportMessage(
  event: IpcMainInvokeEvent,
  payload: { name: string; content: string }
) {
  const win = BrowserWindow.fromWebContents(event.sender)
  const rawName = (payload?.name || '回答').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 60)
  const opts = {
    title: '导出为 Markdown',
    defaultPath: `${rawName || '回答'}.md`,
    filters: [{ name: 'Markdown', extensions: ['md'] }]
  }
  const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  if (res.canceled || !res.filePath) return { status: 'canceled' }
  await fs.writeFile(res.filePath, payload.content ?? '', 'utf-8')
  return { status: 'ok', path: res.filePath }
}

export function registerChatIpc() {
  ipcMain.handle(
    'chat:start',
    (e, projectId: string, text: string, images?: string[], scope?: string) =>
      handleStart(e, projectId, text, images, scope)
  )
  ipcMain.handle('chat:cancel', (_e, projectId: string) => handleCancel(_e, projectId))
  ipcMain.handle('chat:history', (_e, projectId: string) =>
    readAllChatRecords().then((all) => all.filter((r) => r.projectId === projectId))
  )
  ipcMain.handle('chat:remove', (_e, recordId: string) => removeChatRecord(recordId))
  ipcMain.handle('chat:regen', (e, projectId: string, scope?: string) =>
    handleRegenerate(e, projectId, scope)
  )
  ipcMain.handle('chat:export', (e, payload: { name: string; content: string }) =>
    handleExportMessage(e, payload)
  )
  ipcMain.handle('chat:star', (_e, recordId: string, starred: boolean) =>
    starChatRecord(recordId, starred)
  )
}
