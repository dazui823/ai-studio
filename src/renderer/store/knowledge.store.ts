import { create } from 'zustand'
import type { KbChunk, KbDoc } from '../../main/services/knowledge.service'

/** 单个文本文件大小上限，超过直接拒绝（10MB 纯文本已经很大）。 */
const MAX_FILE_BYTES = 10 * 1024 * 1024
/** pdf / docx 上限：解析后文本量远小于文件体积，20MB 足够。 */
const MAX_BINARY_BYTES = 20 * 1024 * 1024
/** 这一版直接在前端读文本，只收纯文本类文件。 */
const TEXT_EXTS = ['txt', 'md', 'markdown', 'log', 'csv', 'json']
/** 交给主进程解析的二进制格式。 */
const BINARY_EXTS = ['pdf', 'docx']

interface KnowledgeState {
  docs: KbDoc[]
  loading: boolean
  /** 正在看的文档切片。 */
  activeDocId: string | null
  chunks: KbChunk[]
  load: () => Promise<void>
  /** 读本地文本文件并入知识库，返回落库后的文档。 */
  importFile: (file: File) => Promise<KbDoc>
  remove: (docId: string) => Promise<void>
  openDoc: (docId: string) => Promise<void>
  closeDoc: () => void
}

function readText(file: File, ext: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : ''
      // md/json 里可能有 BOM，去掉以免首片带着怪字符
      resolve(ext === 'md' || ext === 'markdown' || ext === 'json' ? text.replace(/^\uFEFF/, '') : text)
    }
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.readAsText(file, 'utf-8')
  })
}

export function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function isTextFile(name: string): boolean {
  return TEXT_EXTS.includes(extOf(name))
}

export function isBinaryFile(name: string): boolean {
  return BINARY_EXTS.includes(extOf(name))
}

export const useKnowledgeStore = create<KnowledgeState>((set, get) => ({
  docs: [],
  loading: false,
  activeDocId: null,
  chunks: [],
  load: async () => {
    set({ loading: true })
    try {
      const docs = await window.kbApi.list()
      set({ docs })
    } finally {
      set({ loading: false })
    }
  },
  importFile: async (file) => {
    const ext = extOf(file.name)
    if (isBinaryFile(file.name)) {
      if (file.size > MAX_BINARY_BYTES) {
        throw new Error('文件太大（超过 20MB），先拆小再导入')
      }
      const data = new Uint8Array(await file.arrayBuffer())
      const doc = await window.kbApi.addFile({ fileName: file.name, data })
      await get().load()
      return doc
    }
    if (!isTextFile(file.name)) {
      throw new Error(`暂不支持 .${ext || '无扩展名'}：只吃 txt / md / pdf / docx`)
    }
    if (file.size > MAX_FILE_BYTES) {
      throw new Error('文件太大（超过 10MB），先拆小再导入')
    }
    const text = await readText(file, ext)
    const doc = await window.kbApi.add({ fileName: file.name, text })
    await get().load()
    return doc
  },
  remove: async (docId) => {
    const docs = await window.kbApi.remove(docId)
    const activeDocId = get().activeDocId
    set({ docs })
    if (activeDocId === docId) set({ activeDocId: null, chunks: [] })
  },
  openDoc: async (docId) => {
    const chunks = await window.kbApi.chunks(docId)
    set({ activeDocId: docId, chunks })
  },
  closeDoc: () => set({ activeDocId: null, chunks: [] })
}))