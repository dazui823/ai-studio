import { ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { readConfig } from './config.service'
import { resolveDbDir, resolveMediaDir } from './paths'
import { writeJsonAtomic } from './fs-safe'

export interface ImageRecord {
  id: string
  planId: string
  projectId: string
  file: string
  prompt: string
  model: string
  createdAt: number
}

export class ImageError extends Error {
  kind: 'auth' | 'upstream' | 'network' | 'timeout' | 'cancelled'
  constructor(message: string, kind: ImageError['kind']) {
    super(message)
    this.kind = kind
  }
}

// 9:16 竖版封面（Kwai-Kolors/Kolors 推荐尺寸）
const IMAGE_SIZE = '720x1280'
const INFERENCE_STEPS = 20
const GUIDANCE_SCALE = 7.5
const FETCH_TIMEOUT_MS = 120000

// 1x1 透明 PNG，仅假服务器模拟落盘用，不代表真实出图结果。
const MOCK_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const cancellations = new Set<string>()
let imgCounter = 0
const nextImgId = () => `img-${Date.now()}-${imgCounter++}`

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function stamp(d: Date): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(
    d.getHours()
  )}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function listImagesByPlan(planId: string): Promise<ImageRecord[]> {
  const dbDir = await resolveDbDir()
  const file = join(dbDir, 'images.json')
  if (!existsSync(file)) return []
  const raw = await fs.readFile(file, 'utf-8')
  const all = JSON.parse(raw) as ImageRecord[]
  return all.filter((i) => i.planId === planId)
}

/** 素材库：返回全部已生成封面图（不按项目/方案过滤）。 */
export async function listAllImages(): Promise<ImageRecord[]> {
  return readAllRecords()
}

async function writeRecords(records: ImageRecord[]): Promise<void> {
  const dbDir = await resolveDbDir()
  await fs.mkdir(dbDir, { recursive: true })
  await writeJsonAtomic(join(dbDir, 'images.json'), records)
}

interface UpstreamBody {
  message?: string
  error?: { message?: string }
  code?: number
  data?: string
}

async function safeJson(res: Response): Promise<UpstreamBody> {
  try {
    return (await res.json()) as UpstreamBody
  } catch {
    return {}
  }
}

function upstreamMessage(body: UpstreamBody, fallback: string): string {
  return body.message ?? body.error?.message ?? body.data ?? fallback
}

/** 调硅基流动同步绘图接口，返回图片 URL（URL 仅有效 1 小时，需及时下载）。 */
async function postImage(
  apiKey: string,
  baseUrl: string,
  model: string,
  prompt: string
): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(`${baseUrl}/v1/images/generations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        prompt,
        image_size: IMAGE_SIZE,
        num_inference_steps: INFERENCE_STEPS,
        guidance_scale: GUIDANCE_SCALE
      }),
      signal: controller.signal
    })
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') {
      throw new ImageError('出图超时（120 秒）', 'timeout')
    }
    throw new ImageError('网络连接失败，请检查网络后重试', 'network')
  } finally {
    clearTimeout(timer)
  }

  if (res.status === 401) {
    const body = await safeJson(res)
    throw new ImageError(`出图密钥无效（HTTP 401）：${upstreamMessage(body, 'Invalid token')}`, 'auth')
  }
  if (!res.ok) {
    const body = await safeJson(res)
    const msg = upstreamMessage(body, `HTTP ${res.status}`)
    if (res.status === 402) {
      throw new ImageError(`出图账户余额不足（HTTP 402）：${msg}`, 'upstream')
    }
    throw new ImageError(msg, 'upstream')
  }

  const data = (await res.json()) as { images?: Array<{ url?: string }> }
  const url = data.images?.[0]?.url
  if (!url) throw new ImageError('上游未返回图片地址', 'upstream')
  return url
}

function extFromUrl(url: string): 'png' | 'jpeg' {
  const file = url.split('/').pop() ?? ''
  const m = /\.([a-z0-9]+)(?:\?|$)/i.exec(file)
  if (!m) return 'png'
  const ext = m[1].toLowerCase()
  if (ext === 'jpg' || ext === 'jpeg') return 'jpeg'
  return 'png'
}

async function downloadToLocal(url: string, projectId: string): Promise<string> {
  const dir = join(resolveMediaDir(), 'projects', projectId, 'images')
  await fs.mkdir(dir, { recursive: true })
  let res: Response
  try {
    res = await fetch(url)
  } catch {
    throw new ImageError('网络连接失败，请检查网络后重试', 'network')
  }
  if (!res.ok) throw new ImageError(`下载图片失败 HTTP ${res.status}`, 'network')
  const buf = Buffer.from(await res.arrayBuffer())
  const ext = extFromUrl(url)
  const suffix = ext === 'jpeg' ? 'jpg' : 'png'
  const fileName = `${stamp(new Date())}.${suffix}`
  await fs.writeFile(join(dir, fileName), buf)
  return join('projects', projectId, 'images', fileName)
}

/** 假服务器模拟：无 key 时本地落盘一张占位图。 */
async function mockGenerate(
  requestId: string,
  projectId: string,
  prompt: string
): Promise<{ file: string; dataUrl: string }> {
  const dir = join(resolveMediaDir(), 'projects', projectId, 'images')
  await fs.mkdir(dir, { recursive: true })
  // 用“失败”关键词模拟 failed 分支，便于验收。
  if (prompt.includes('失败')) {
    throw new ImageError('任务失败：failed 模拟上游返回的错误信息', 'upstream')
  }
  await delay(400)
  if (cancellations.has(requestId)) throw new ImageError('已取消', 'cancelled')
  const fileName = `${stamp(new Date())}.jpg`
  const abs = join(dir, fileName)
  await fs.writeFile(abs, Buffer.from(MOCK_PNG_BASE64, 'base64'))
  const dataUrl = `data:image/png;base64,${MOCK_PNG_BASE64}`
  return { file: join('projects', projectId, 'images', fileName), dataUrl }
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof ImageError && (e.kind === 'network' || e.kind === 'timeout')) {
      await delay(500)
      try {
        return await fn()
      } catch (e2) {
        const msg = e2 instanceof Error ? e2.message : String(e2)
        throw new ImageError(`${msg}（已重试 1 次）`, e2 instanceof ImageError ? e2.kind : 'network')
      }
    }
    throw e
  }
}

export async function generateImage(args: {
  requestId: string
  planId: string
  projectId: string
  prompt: string
}): Promise<{ record: ImageRecord; dataUrl: string }> {
  const { requestId, planId, projectId, prompt } = args
  const cfg = await readConfig()
  const useMock = !cfg.apiKey.trim()

  let file: string
  let dataUrl: string

  if (useMock) {
    const mock = await mockGenerate(requestId, projectId, prompt)
    file = mock.file
    dataUrl = mock.dataUrl
  } else {
    if (cancellations.has(requestId)) throw new ImageError('已取消', 'cancelled')
    const url = await withRetry(() => postImage(cfg.apiKey, cfg.baseUrl, cfg.model, prompt))
    file = await downloadToLocal(url, projectId)
    const abs = join(resolveMediaDir(), file)
    const buf = await fs.readFile(abs)
    const mime = file.endsWith('.png') ? 'png' : 'jpeg'
    dataUrl = `data:image/${mime};base64,${buf.toString('base64')}`
  }

  const record: ImageRecord = {
    id: nextImgId(),
    planId,
    projectId,
    file,
    prompt,
    model: cfg.model,
    createdAt: Date.now()
  }
  const all = await readAllRecords()
  await writeRecords([...all, record])
  return { record, dataUrl }
}

async function readAllRecords(): Promise<ImageRecord[]> {
  const dbDir = await resolveDbDir()
  const file = join(dbDir, 'images.json')
  if (!existsSync(file)) return []
  return JSON.parse(await fs.readFile(file, 'utf-8')) as ImageRecord[]
}

export async function resolveImageDataUrl(file: string): Promise<string> {
  const abs = join(resolveMediaDir(), file)
  if (!existsSync(abs)) return ''
  const buf = await fs.readFile(abs)
  const ext = file.endsWith('.png') ? 'png' : file.endsWith('.webp') ? 'webp' : 'jpeg'
  return `data:image/${ext};base64,${buf.toString('base64')}`
}

export function cancelImage(requestId: string): void {
  cancellations.add(requestId)
}

export function registerImageIpc(): void {
  ipcMain.handle('image:list', (_e, planId: string) => listImagesByPlan(planId))
  ipcMain.handle('image:listAll', () => listAllImages())
  ipcMain.handle('image:generate', (_e, args: Parameters<typeof generateImage>[0]) =>
    generateImage(args)
  )
  ipcMain.handle('image:cancel', (_e, requestId: string) => cancelImage(requestId))
  ipcMain.handle('image:dataUrl', (_e, file: string) => resolveImageDataUrl(file))
}
