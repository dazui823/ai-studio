import { app, ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { readConfig } from './config.service'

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

const POLL_INTERVAL = 3000
const POLL_TIMEOUT = 180000
const ASPECT_RATIO = '9:16'
const RESOLUTION = '1K'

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

function resolveMediaDir(): string {
  return app.isPackaged ? join(app.getPath('userData'), 'media') : join(process.cwd(), 'media')
}

function resolveDbDir(): string {
  return app.isPackaged ? join(app.getPath('userData'), 'db') : join(process.cwd(), 'db')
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

async function writeRecords(records: ImageRecord[]): Promise<void> {
  const dbDir = await resolveDbDir()
  await fs.mkdir(dbDir, { recursive: true })
  await fs.writeFile(join(dbDir, 'images.json'), JSON.stringify(records, null, 2), 'utf-8')
}

async function safeJson(res: Response): Promise<{ message?: string; error?: { message?: string } }> {
  try {
    return await res.json()
  } catch {
    return {}
  }
}

async function postTask(
  apiKey: string,
  baseUrl: string,
  model: string,
  prompt: string
): Promise<string> {
  let res: Response
  try {
    res = await fetch(`${baseUrl}/zxq/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        prompt,
        aspect_ratio: ASPECT_RATIO,
        resolution: RESOLUTION,
        watermark: false
      })
    })
  } catch {
    throw new ImageError('fetch failed', 'network')
  }

  if (res.status === 401) {
    throw new ImageError('出图密钥无效（HTTP 401）：Invalid token', 'auth')
  }
  if (!res.ok) {
    const body = await safeJson(res)
    const msg = body.message ?? body.error?.message ?? `HTTP ${res.status}`
    throw new ImageError(msg, 'upstream')
  }
  const data = (await res.json()) as { id: string }
  return data.id
}

async function pollTask(
  baseUrl: string,
  taskId: string,
  requestId: string
): Promise<string> {
  const start = Date.now()
  while (true) {
    if (cancellations.has(requestId)) {
      throw new ImageError('已取消', 'cancelled')
    }
    let res: Response
    try {
      res = await fetch(`${baseUrl}/zxq/tasks/${taskId}`)
    } catch {
      throw new ImageError('fetch failed', 'network')
    }
    if (!res.ok) throw new ImageError(`查询失败 HTTP ${res.status}`, 'network')

    const data = (await res.json()) as {
      status: 'queued' | 'processing' | 'completed' | 'failed'
      image_url?: string
      result_url?: string
      message?: string
    }

    if (data.status === 'completed') {
      return data.image_url ?? data.result_url ?? ''
    }
    if (data.status === 'failed') {
      throw new ImageError(`任务失败：${data.status} ${data.message ?? ''}`.trim(), 'upstream')
    }
    if (Date.now() - start > POLL_TIMEOUT) {
      throw new ImageError('出图超时（180 秒）', 'timeout')
    }
    await delay(POLL_INTERVAL)
  }
}

async function downloadToLocal(url: string, projectId: string): Promise<string> {
  const dir = join(resolveMediaDir(), 'projects', projectId, 'images')
  await fs.mkdir(dir, { recursive: true })
  let res: Response
  try {
    res = await fetch(url)
  } catch {
    throw new ImageError('fetch failed', 'network')
  }
  if (!res.ok) throw new ImageError(`下载图片失败 HTTP ${res.status}`, 'network')
  const buf = Buffer.from(await res.arrayBuffer())
  const file = join(dir, `${stamp(new Date())}.jpg`)
  await fs.writeFile(file, buf)
  return join('projects', projectId, 'images', `${stamp(new Date())}.jpg`)
}

/** 假服务器模拟：无 key 时本地流转 queued → processing → completed / failed。 */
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

async function withRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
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
    const taskId = await withRetry(
      () => postTask(cfg.apiKey, cfg.baseUrl, cfg.model, prompt),
      '提交任务'
    )
    const url = await withRetry(() => pollTask(cfg.baseUrl, taskId, requestId), '轮询任务')
    if (!url) throw new ImageError('上游未返回图片地址', 'upstream')
    file = await downloadToLocal(url, projectId)
    const abs = join(resolveMediaDir(), file)
    const buf = await fs.readFile(abs)
    dataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`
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
  const ext = file.endsWith('.png') ? 'png' : 'jpeg'
  return `data:image/${ext};base64,${buf.toString('base64')}`
}

export function cancelImage(requestId: string): void {
  cancellations.add(requestId)
}

export function registerImageIpc(): void {
  ipcMain.handle('image:list', (_e, planId: string) => listImagesByPlan(planId))
  ipcMain.handle('image:generate', (_e, args: Parameters<typeof generateImage>[0]) =>
    generateImage(args)
  )
  ipcMain.handle('image:cancel', (_e, requestId: string) => cancelImage(requestId))
  ipcMain.handle('image:dataUrl', (_e, file: string) => resolveImageDataUrl(file))
}
