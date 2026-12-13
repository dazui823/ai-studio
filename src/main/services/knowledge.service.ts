import { ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { PDFParse } from 'pdf-parse'
import mammoth from 'mammoth'
import { resolveDbDir } from './paths'
import { logInfo } from './logger.service'

/** 知识库文档：一份导入的文件对应一条。 */
export interface KbDoc {
  id: string
  title: string
  fileName: string
  ext: string
  /** 原文总字数。 */
  charCount: number
  chunkCount: number
  createdAt: number
}

/** 知识库切片：检索的最小单位。 */
export interface KbChunk {
  id: string
  docId: string
  docTitle: string
  index: number
  text: string
}

/** 检索命中结果，score 越大越相关。 */
export interface KbHit {
  docId: string
  docTitle: string
  chunkId: string
  index: number
  text: string
  score: number
}

interface KbStore {
  docs: KbDoc[]
  chunks: KbChunk[]
}

/** 单片目标字数。 */
const CHUNK_SIZE = 600
/** 相邻切片重叠字数，避免一句话被切断后检索不到。 */
const CHUNK_OVERLAP = 80
/** 检索默认返回条数。 */
const DEFAULT_TOP_K = 5

/** 中文高频虚词双字组合，参与打分会变成噪声，直接丢掉。 */
const STOP_WORDS = new Set([
  '我们',
  '你们',
  '他们',
  '这个',
  '那个',
  '什么',
  '怎么',
  '可以',
  '就是',
  '一个',
  '没有',
  '因为',
  '所以',
  '如果',
  '但是',
  '而且',
  '然后',
  '已经',
  '现在',
  '这些',
  '那些',
  '自己',
  '时候',
  '问题',
  '这样',
  '那样',
  '还有',
  '不是',
  '这种',
  '那种',
  '一下',
  '一些',
  '知道',
  '觉得',
  '应该',
  '需要',
  '进行',
  '通过',
  '对于',
  '关于',
  '以及',
  '或者',
  '不过'
])

let docCounter = 0

function newId(prefix: string): string {
  docCounter += 1
  return `${prefix}-${Date.now()}-${docCounter}`
}

async function ensureKbDir(): Promise<string> {
  const dir = join(resolveDbDir(), 'knowledge')
  await fs.mkdir(dir, { recursive: true })
  return dir
}

async function readStore(): Promise<KbStore> {
  const dir = await ensureKbDir()
  const file = join(dir, 'store.json')
  if (!existsSync(file)) return { docs: [], chunks: [] }
  try {
    const raw = await fs.readFile(file, 'utf-8')
    const parsed = JSON.parse(raw) as Partial<KbStore>
    return { docs: parsed.docs ?? [], chunks: parsed.chunks ?? [] }
  } catch {
    return { docs: [], chunks: [] }
  }
}

async function writeStore(store: KbStore): Promise<void> {
  const dir = await ensureKbDir()
  await fs.writeFile(join(dir, 'store.json'), JSON.stringify(store, null, 2), 'utf-8')
}

/** 统一换行、收敛多余空行。 */
function normalize(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 按句末标点和换行切句，保留标点。 */
function splitSentences(text: string): string[] {
  const marks = '。！？；!?;\n'
  const out: string[] = []
  let buf = ''
  for (const ch of text) {
    buf += ch
    if (marks.includes(ch)) {
      const t = buf.trim()
      if (t) out.push(t)
      buf = ''
    }
  }
  const tail = buf.trim()
  if (tail) out.push(tail)
  return out
}

/** 没有标点的超长段落按固定字数硬切，避免单片过大。 */
function hardSplit(text: string): string[] {
  if (text.length <= CHUNK_SIZE) return [text]
  const out: string[] = []
  for (let i = 0; i < text.length; i += CHUNK_SIZE) {
    out.push(text.slice(i, i + CHUNK_SIZE))
  }
  return out
}

/** 把整篇文本切成带重叠的片段。 */
export function buildChunks(text: string): string[] {
  const norm = normalize(text)
  if (!norm) return []
  const sentences = splitSentences(norm).flatMap(hardSplit)

  const chunks: string[] = []
  let cur = ''
  for (const s of sentences) {
    if (cur.length + s.length <= CHUNK_SIZE) {
      cur += s
      continue
    }
    if (cur.trim()) chunks.push(cur.trim())
    const tail = cur.slice(-CHUNK_OVERLAP)
    cur = tail + s
  }
  if (cur.trim()) chunks.push(cur.trim())
  return chunks.filter((c) => c.length > 0)
}

/** 分词：英文/数字按词，中文切成 2-gram。 */
function tokenize(text: string): string[] {
  const lower = text.toLowerCase()
  const tokens: string[] = []
  for (const m of lower.matchAll(/[a-z0-9_]+/g)) {
    if (m[0].length >= 2) tokens.push(m[0])
  }
  const cjk = lower.replace(/[^\u4e00-\u9fa5]+/g, ' ')
  for (const seg of cjk.split(/\s+/)) {
    if (!seg) continue
    if (seg.length === 1) {
      tokens.push(seg)
      continue
    }
    for (let i = 0; i + 2 <= seg.length; i++) {
      tokens.push(seg.slice(i, i + 2))
    }
  }
  return tokens
}

function queryTokens(query: string): string[] {
  const set = new Set<string>()
  for (const t of tokenize(query)) {
    if (STOP_WORDS.has(t)) continue
    // 中文单字命中率过高、噪声大，查询侧丢掉
    if (t.length === 1 && /[\u4e00-\u9fa5]/.test(t)) continue
    set.add(t)
  }
  return [...set]
}

/** 对切片做关键词打分：命中词加权 + 覆盖率加成。 */
export function scoreChunks(chunks: KbChunk[], query: string, topK = DEFAULT_TOP_K): KbHit[] {
  const qs = queryTokens(query)
  if (qs.length === 0 || chunks.length === 0) return []

  const scored: KbHit[] = []
  for (const chunk of chunks) {
    const freq = new Map<string, number>()
    for (const t of tokenize(chunk.text)) {
      freq.set(t, (freq.get(t) ?? 0) + 1)
    }
    let sum = 0
    let hit = 0
    for (const q of qs) {
      const f = freq.get(q) ?? 0
      if (f > 0) {
        sum += 1 + Math.log(f)
        hit += 1
      }
    }
    if (hit === 0) continue
    scored.push({
      docId: chunk.docId,
      docTitle: chunk.docTitle,
      chunkId: chunk.id,
      index: chunk.index,
      text: chunk.text,
      score: sum * (hit / qs.length)
    })
  }

  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, topK)
}

export async function listDocs(): Promise<KbDoc[]> {
  const store = await readStore()
  return store.docs.slice().sort((a, b) => b.createdAt - a.createdAt)
}

export async function listChunks(docId: string): Promise<KbChunk[]> {
  const store = await readStore()
  return store.chunks.filter((c) => c.docId === docId).sort((a, b) => a.index - b.index)
}

/**
 * 导入一份文本：切片段后整份入库。
 * 同名文件重复导入会生成新文档，不覆盖旧文档。
 */
export async function addDocument(input: {
  title?: string
  fileName: string
  text: string
}): Promise<KbDoc> {
  const text = normalize(input.text ?? '')
  if (!text) throw new Error('KB_EMPTY:文件里没有可读文字')

  const chunks = buildChunks(text)
  if (chunks.length === 0) throw new Error('KB_EMPTY:文件里没有可读文字')

  const docId = newId('doc')
  const fileName = input.fileName || '未命名'
  const dot = fileName.lastIndexOf('.')
  const ext = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : ''
  const title = (input.title || (dot > 0 ? fileName.slice(0, dot) : fileName)).trim() || fileName

  const doc: KbDoc = {
    id: docId,
    title,
    fileName,
    ext,
    charCount: text.length,
    chunkCount: chunks.length,
    createdAt: Date.now()
  }

  const records: KbChunk[] = chunks.map((chunk, i) => ({
    id: `${docId}-c${i}`,
    docId,
    docTitle: title,
    index: i,
    text: chunk
  }))

  const store = await readStore()
  store.docs.push(doc)
  store.chunks.push(...records)
  await writeStore(store)
  void logInfo('knowledge', `import ${fileName} chunks=${records.length}`)
  return doc
}

/** 按明确 id 删除单个文档及其切片。 */
export async function removeDocument(docId: string): Promise<KbDoc[]> {
  const store = await readStore()
  const doc = store.docs.find((d) => d.id === docId)
  if (!doc) return store.docs
  store.docs = store.docs.filter((d) => d.id !== docId)
  store.chunks = store.chunks.filter((c) => c.docId !== docId)
  await writeStore(store)
  void logInfo('knowledge', `remove ${doc.fileName} (${docId})`)
  return store.docs.slice().sort((a, b) => b.createdAt - a.createdAt)
}

/** 全库检索，供对话注入使用。 */
export async function searchKnowledge(query: string, topK = DEFAULT_TOP_K): Promise<KbHit[]> {
  const store = await readStore()
  return scoreChunks(store.chunks, query, topK)
}

/** 二进制文档（pdf / docx）抽取正文。 */
async function extractText(data: Buffer, ext: string): Promise<string> {
  if (ext === 'pdf') {
    const parser = new PDFParse({ data })
    try {
      const result = await parser.getText()
      // 去掉 pdf-parse 自己加的 "-- 1 of 3 --" 页标记，别混进切片
      return (result.text || '').replace(/^--\s*\d+\s+of\s+\d+\s*--\s*$/gm, '')
    } finally {
      await parser.destroy().catch(() => undefined)
    }
  }
  if (ext === 'docx') {
    const result = await mammoth.extractRawText({ buffer: data })
    return result.value || ''
  }
  throw new Error(`KB_TYPE:不支持 .${ext} 文件`)
}

/**
 * 导入 pdf / docx：主进程解析出正文后，走和纯文本一样的切片入库流程。
 * 扫描版 PDF 没有文字层，抽不出内容，会明确报错而不是静默失败。
 */
export async function addDocumentFromFile(input: {
  fileName: string
  data: Uint8Array
}): Promise<KbDoc> {
  const fileName = (input.fileName || '').trim()
  const dot = fileName.lastIndexOf('.')
  const ext = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : ''
  if (ext !== 'pdf' && ext !== 'docx') {
    throw new Error(`KB_TYPE:暂不支持 .${ext || '无扩展名'}，只收 pdf / docx / txt / md`)
  }
  if (!input.data || input.data.byteLength === 0) throw new Error('KB_EMPTY:文件是空的')

  const text = await extractText(Buffer.from(input.data), ext)
  if (!text.trim()) {
    throw new Error('KB_EMPTY:这份文件里抽不到文字（扫描版 PDF 需要 OCR，暂不支持）')
  }
  return addDocument({ fileName, text })
}

/** 对话挂附件时接受的纯文本类扩展名。 */
const TEXT_EXTS = new Set([
  'txt',
  'md',
  'markdown',
  'log',
  'csv',
  'json',
  'jsonl',
  'yml',
  'yaml',
  'xml',
  'html',
  'htm'
])

/**
 * 对话附件抽取：只出正文，不入知识库。
 * 纯文本按 UTF-8 解码，pdf / docx 复用上面的 extractText。
 */
export async function extractFileText(input: {
  fileName: string
  data: Uint8Array
}): Promise<{ fileName: string; text: string }> {
  const fileName = (input.fileName || '').trim()
  const dot = fileName.lastIndexOf('.')
  const ext = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : ''
  if (!input.data || input.data.byteLength === 0) throw new Error('KB_EMPTY:文件是空的')

  let text = ''
  if (ext === 'pdf' || ext === 'docx') {
    text = await extractText(Buffer.from(input.data), ext)
  } else if (ext === '' || TEXT_EXTS.has(ext)) {
    text = Buffer.from(input.data).toString('utf8')
  } else {
    throw new Error(`KB_TYPE:对话里能挂 txt / md / csv / json / log / pdf / docx，.${ext} 不行`)
  }
  if (!text.trim()) throw new Error('KB_EMPTY:这份文件里抽不到文字（扫描版 PDF 需要 OCR，暂不支持）')
  return { fileName, text }
}

export function registerKnowledgeIpc(): void {
  ipcMain.handle('kb:list', () => listDocs())
  ipcMain.handle('kb:chunks', (_e, docId: string) => listChunks(docId))
  ipcMain.handle(
    'kb:add',
    (_e, input: { title?: string; fileName: string; text: string }) => addDocument(input)
  )
  ipcMain.handle('kb:remove', (_e, docId: string) => removeDocument(docId))
  ipcMain.handle('kb:addFile', (_e, input: { fileName: string; data: Uint8Array }) =>
    addDocumentFromFile(input)
  )
  ipcMain.handle('kb:extractFile', (_e, input: { fileName: string; data: Uint8Array }) =>
    extractFileText(input)
  )
  ipcMain.handle('kb:search', (_e, query: string, topK?: number) =>
    searchKnowledge(query, typeof topK === 'number' ? topK : DEFAULT_TOP_K)
  )
}