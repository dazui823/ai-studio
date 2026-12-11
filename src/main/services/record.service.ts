import { desktopCapturer, ipcMain, protocol, session, shell } from 'electron'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { resolveDbDir, resolveMediaDir } from './paths'
import { logInfo } from './logger.service'

/** 可录制的屏幕 / 窗口。 */
export interface RecordSource {
  id: string
  name: string
  thumbnail: string
}

/** 一条录制记录。 */
export interface RecordItem {
  id: string
  /** 相对 media 目录的路径，例如 record/20261212-153000.webm */
  file: string
  size: number
  durationMs: number
  mime: string
  createdAt: number
}

/** 渲染层当前选中的采集源，getDisplayMedia 时按它给流。 */
let selectedSourceId = ''

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function stamp(d = new Date()): string {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(
    d.getHours()
  )}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
}

async function readRecords(): Promise<RecordItem[]> {
  const file = join(resolveDbDir(), 'records.json')
  if (!existsSync(file)) return []
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8')) as RecordItem[]
  } catch {
    return []
  }
}

async function writeRecords(items: RecordItem[]): Promise<void> {
  const dbDir = resolveDbDir()
  await fs.mkdir(dbDir, { recursive: true })
  await fs.writeFile(join(dbDir, 'records.json'), JSON.stringify(items, null, 2), 'utf-8')
}

/**
 * 必须在 app ready 之前调用：把 media:// 注册成特权协议，
 * 渲染层才能用 <video src="media:///record/xxx.webm"> 播放本地录像。
 */
export function registerMediaSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'media',
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
    }
  ])
}

function mimeOf(file: string): string {
  const ext = file.slice(file.lastIndexOf('.') + 1).toLowerCase()
  switch (ext) {
    case 'webm':
      return 'video/webm'
    case 'mp4':
      return 'video/mp4'
    case 'png':
      return 'image/png'
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    default:
      return 'application/octet-stream'
  }
}

export function registerRecordIpc(): void {
  // media:///record/xxx.webm -> <media 目录>/record/xxx.webm
  // 自己读文件并实现 Range，视频才能正常加载和拖动进度条。
  protocol.handle('media', async (request) => {
    try {
      const url = new URL(request.url)
      // 兼容历史记录里带反斜杠的 Windows 路径
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '').replace(/\\/g, '/')
      const base = resolve(resolveMediaDir())
      const full = resolve(base, rel)
      // 防目录穿越：解析后必须还在 media 目录内
      if (full !== base && !full.startsWith(base + sep)) {
        return new Response('forbidden', { status: 403 })
      }
      if (!existsSync(full)) return new Response('not found', { status: 404 })

      const stat = await fs.stat(full)
      const type = mimeOf(full)
      const range = request.headers.get('range')

      if (!range) {
        const buf = await fs.readFile(full)
        return new Response(new Uint8Array(buf), {
          headers: {
            'Content-Type': type,
            'Content-Length': String(stat.size),
            'Accept-Ranges': 'bytes'
          }
        })
      }

      const m = /bytes=(\d*)-(\d*)/.exec(range)
      let start = m && m[1] ? Number(m[1]) : 0
      let end = m && m[2] ? Number(m[2]) : stat.size - 1
      if (!Number.isFinite(start) || start < 0) start = 0
      if (!Number.isFinite(end) || end >= stat.size) end = stat.size - 1
      if (start > end) {
        return new Response('range not satisfiable', {
          status: 416,
          headers: { 'Content-Range': `bytes */${stat.size}` }
        })
      }

      const len = end - start + 1
      const fh = await fs.open(full, 'r')
      const buf = Buffer.alloc(len)
      try {
        await fh.read(buf, 0, len, start)
      } finally {
        await fh.close()
      }

      return new Response(new Uint8Array(buf), {
        status: 206,
        headers: {
          'Content-Type': type,
          'Content-Length': String(len),
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes'
        }
      })
    } catch {
      return new Response('bad request', { status: 400 })
    }
  })

  // getDisplayMedia 由主进程按用户选中的源给流
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 0, height: 0 }
    })
    const picked =
      sources.find((s) => s.id === selectedSourceId) ??
      sources.find((s) => s.id.startsWith('screen:')) ??
      sources[0]
    if (!picked) {
      callback({})
      return
    }
    callback({ video: picked })
  })

  ipcMain.handle('record:sources', async () => {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 160, height: 90 }
    })
    return sources.map<RecordSource>((s) => ({
      id: s.id,
      name: s.name,
      thumbnail: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL()
    }))
  })

  ipcMain.handle('record:select', (_e, sourceId: string) => {
    selectedSourceId = typeof sourceId === 'string' ? sourceId : ''
    return true
  })

  ipcMain.handle(
    'record:save',
    async (
      _e,
      input: { data: Uint8Array; durationMs: number; mime: string }
    ): Promise<RecordItem> => {
      const data = input?.data
      if (!data || data.byteLength === 0) throw new Error('REC_EMPTY:没有录到内容')
      const dir = join(resolveMediaDir(), 'record')
      await fs.mkdir(dir, { recursive: true })

      const base = stamp()
      let fileName = `${base}.webm`
      let n = 1
      while (existsSync(join(dir, fileName))) {
        fileName = `${base}-${n++}.webm`
      }
      const full = join(dir, fileName)
      await fs.writeFile(full, Buffer.from(data))

      const item: RecordItem = {
        id: `rec-${Date.now()}`,
        file: `record/${fileName}`,
        size: data.byteLength,
        durationMs: Math.max(0, Math.round(input.durationMs || 0)),
        mime: input.mime || 'video/webm',
        createdAt: Date.now()
      }
      const items = await readRecords()
      items.push(item)
      await writeRecords(items)
      void logInfo('record', `save ${item.file} ${item.size}B ${item.durationMs}ms`)
      return item
    }
  )

  ipcMain.handle('record:list', async () => {
    const items = await readRecords()
    return items.slice().sort((a, b) => b.createdAt - a.createdAt)
  })

  ipcMain.handle('record:open', async (_e, file: string) => {
    const full = join(resolveMediaDir(), file)
    if (!existsSync(full)) throw new Error('REC_MISSING:文件不存在')
    const err = await shell.openPath(full)
    if (err) throw new Error(`REC_OPEN:${err}`)
    return true
  })

  ipcMain.handle('record:remove', async (_e, id: string) => {
    const items = await readRecords()
    const target = items.find((i) => i.id === id)
    if (!target) return items
    const full = join(resolveMediaDir(), target.file)
    try {
      await fs.unlink(full)
    } catch {
      // 文件已不在就继续删记录
    }
    const rest = items.filter((i) => i.id !== id)
    await writeRecords(rest)
    void logInfo('record', `remove ${target.file}`)
    return rest.slice().sort((a, b) => b.createdAt - a.createdAt)
  })
}