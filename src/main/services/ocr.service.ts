import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * 这两个包都是纯 ESM，而主进程产物是 CJS。
 * 用 new Function 包一层，避免打包器把 import() 改写成 require()。
 */
const dynamicImport = new Function('s', 'return import(s)') as (s: string) => Promise<any>

/** OCR 模型加载要 0.6 秒左右，做成单例复用。 */
let ocrPromise: Promise<any> | null = null

async function getOcr(): Promise<any> {
  if (!ocrPromise) {
    ocrPromise = (async () => {
      const mod = await dynamicImport('@gutenye/ocr-node')
      return mod.default.create()
    })()
  }
  return ocrPromise
}

async function loadMupdf(): Promise<any> {
  const mod = await dynamicImport('mupdf')
  return mod.default ?? mod
}

/** 识别一张图片，按行拼成纯文本。 */
export async function ocrImage(imagePath: string): Promise<string> {
  const ocr = await getOcr()
  const result = await ocr.detect(imagePath)
  const texts: Array<{ text?: string }> = result?.texts ?? []
  return texts
    .map((t) => (t.text ?? '').trim())
    .filter(Boolean)
    .join('\n')
}

/** 读 PDF 自带的文字层（有字体嵌入的电子版才有）。 */
export async function pdfTextLayer(data: Uint8Array): Promise<string> {
  const mupdf = await loadMupdf()
  const doc = mupdf.Document.openDocument(data, 'application/pdf')
  try {
    const parts: string[] = []
    const total = doc.countPages()
    for (let i = 0; i < total; i++) {
      const page = doc.loadPage(i)
      try {
        const st = page.toStructuredText()
        const text = st.asText().trim()
        st.destroy()
        if (text) parts.push(text)
      } finally {
        page.destroy()
      }
    }
    return parts.join('\n')
  } finally {
    doc.destroy()
  }
}

/** PDF 每页渲染成 PNG（2 倍尺寸，小字更清楚）。 */
export async function pdfToImages(data: Uint8Array, maxPages = 50): Promise<string[]> {
  const mupdf = await loadMupdf()
  const doc = mupdf.Document.openDocument(data, 'application/pdf')
  const files: string[] = []
  try {
    const total = Math.min(doc.countPages(), maxPages)
    for (let i = 0; i < total; i++) {
      const page = doc.loadPage(i)
      try {
        const pix = page.toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceRGB, false)
        try {
          const file = join(tmpdir(), `ocr-page-${randomUUID()}.png`)
          await fs.writeFile(file, pix.asPNG())
          files.push(file)
        } finally {
          pix.destroy()
        }
      } finally {
        page.destroy()
      }
    }
  } finally {
    doc.destroy()
  }
  return files
}

/**
 * PDF → 正文：文字层够用就直接取，几乎瞬完；
 * 扫描件文字层是空的，才逐页渲染 + OCR（每页 3 秒上下）。
 */
export async function extractPdfText(data: Uint8Array): Promise<string> {
  const text = await pdfTextLayer(data)
  if (text.replace(/\s/g, '').length > 20) return text
  return ocrPdf(data)
}

/** 扫描版 PDF：逐页转图再 OCR，页之间空一行。 */
export async function ocrPdf(data: Uint8Array): Promise<string> {
  const images = await pdfToImages(data)
  try {
    const parts: string[] = []
    for (const img of images) {
      const text = await ocrImage(img)
      if (text.trim()) parts.push(text)
    }
    return parts.join('\n\n')
  } finally {
    for (const img of images) {
      await fs.rm(img, { force: true }).catch(() => undefined)
    }
  }
}