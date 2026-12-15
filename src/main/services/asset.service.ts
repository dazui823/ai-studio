import { ipcMain, shell } from 'electron'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join, extname } from 'node:path'
import { resolveDbDir, resolveMediaDir } from './paths'
import { writeJsonAtomic } from './fs-safe'
import { logInfo } from './logger.service'
import { removeRecordById } from './record.service'

/** 素材类型：视频 / 图片。方案、对话这类文字内容不进素材库。 */
export type AssetKind = 'video' | 'image'

/** 素材库里的一条素材。 */
export interface AssetItem {
  id: string
  kind: AssetKind
  /** 相对 media 目录的路径，前端用 media:/// 播放/显示。 */
  file: string
  title: string
  /** 视频时长（毫秒），图片为 0。 */
  durationMs: number
  size: number
  createdAt: number
  /** 来源说明：原片 / 裁剪 / 拼接 / 竖屏导出 / 截帧封面 / AI 生成封面。 */
  origin: string
}

/** 归档记录：导出、封面这类「本来就存到用户自选位置」的产物，系统内再留一份。 */
interface ArchiveRecord {
  id: string
  kind: AssetKind
  /** 相对 media 目录，固定在 archive/ 下。 */
  file: string
  title: string
  origin: string
  size: number
  durationMs: number
  createdAt: number
  /** 用户自己选的那个保存位置，只作说明用。 */
  userPath?: string
  /** 由哪条录像转出来的。 */
  recordId?: string
}

interface RecordRow {
  id: string
  file: string
  size: number
  durationMs: number
  createdAt: number
}

interface ImageRow {
  id: string
  file: string
  prompt: string
  createdAt: number
}

async function readJson<T>(name: string, fallback: T): Promise<T> {
  const file = join(resolveDbDir(), name)
  if (!existsSync(file)) return fallback
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8')) as T
  } catch {
    return fallback
  }
}

async function writeJson(name: string, data: unknown): Promise<void> {
  const dir = resolveDbDir()
  await fs.mkdir(dir, { recursive: true })
  await writeJsonAtomic(join(dir, name), data)
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function stamp(d = new Date()): string {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(
    d.getHours()
  )}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
}

/** 从录像文件名推断来源，和 record.service 的命名规则对应。 */
function recordOrigin(file: string): string {
  const base = file.slice(0, file.lastIndexOf('.') || undefined)
  if (base.includes('-clip')) return '裁剪片'
  if (base.includes('-join')) return '拼接片'
  return '录屏原片'
}

/** 生成图的标题：提示词太长就截断。 */
function imageTitle(prompt: string): string {
  const t = (prompt || '').replace(/\s+/g, ' ').trim()
  if (!t) return 'AI 生成封面'
  return t.length > 24 ? `${t.slice(0, 24)}…` : t
}

async function readArchive(): Promise<ArchiveRecord[]> {
  return readJson<ArchiveRecord[]>('assets.json', [])
}

/**
 * 把一份文件复制进 archive/ 并登记。
 * 不移动原文件——用户自己选的位置那份要留着，这是两条独立的路。
 */
export async function archiveFile(input: {
  srcAbs: string
  kind: AssetKind
  origin: string
  title?: string
  durationMs?: number
  recordId?: string
}): Promise<ArchiveRecord> {
  const { srcAbs, kind, origin } = input
  if (!existsSync(srcAbs)) throw new Error('ASSET_MISSING:要归档的文件不存在')

  const dir = join(resolveMediaDir(), 'archive')
  await fs.mkdir(dir, { recursive: true })

  const ext = extname(srcAbs).toLowerCase() || (kind === 'video' ? '.mp4' : '.png')
  const base = `${stamp()}-${kind}`
  let fileName = `${base}${ext}`
  let n = 1
  while (existsSync(join(dir, fileName))) {
    fileName = `${base}-${n++}${ext}`
  }
  const dest = join(dir, fileName)
  await fs.copyFile(srcAbs, dest)
  const stat = await fs.stat(dest)

  const record: ArchiveRecord = {
    id: `arc-${Date.now()}-${n}`,
    kind,
    file: `archive/${fileName}`,
    title: input.title || fileName,
    origin,
    size: stat.size,
    durationMs: Math.max(0, Math.round(input.durationMs || 0)),
    createdAt: Date.now(),
    ...(input.recordId ? { recordId: input.recordId } : {})
  }
  const all = await readArchive()
  all.push(record)
  await writeJson('assets.json', all)
  void logInfo('asset', `archive ${record.file} <- ${srcAbs}`)
  return record
}

/** 素材库全量列表：录屏 + 归档产物 + AI 生成图，按时间倒序。 */
export async function listAssets(): Promise<AssetItem[]> {
  const [records, images, archive] = await Promise.all([
    readJson<RecordRow[]>('records.json', []),
    readJson<ImageRow[]>('images.json', []),
    readArchive()
  ])

  const items: AssetItem[] = []
  for (const r of records) {
    items.push({
      id: r.id,
      kind: 'video',
      file: r.file,
      title: recordOrigin(r.file),
      durationMs: r.durationMs,
      size: r.size,
      createdAt: r.createdAt,
      origin: recordOrigin(r.file)
    })
  }
  for (const a of archive) {
    // 归档文件被手动删掉的不再展示
    if (!existsSync(join(resolveMediaDir(), a.file))) continue
    items.push({
      id: a.id,
      kind: a.kind,
      file: a.file,
      title: a.title,
      durationMs: a.durationMs,
      size: a.size,
      createdAt: a.createdAt,
      origin: a.origin
    })
  }
  for (const img of images) {
    items.push({
      id: img.id,
      kind: 'image',
      file: img.file,
      title: imageTitle(img.prompt),
      durationMs: 0,
      size: 0,
      createdAt: img.createdAt,
      origin: 'AI 生成封面'
    })
  }
  return items.sort((a, b) => b.createdAt - a.createdAt)
}

/** 删除素材：录屏和归档产物可删（连带文件），AI 生成图只从素材库剔除不动原图。 */
export async function removeAsset(id: string): Promise<AssetItem[]> {
  if (id.startsWith('rec-')) {
    await removeRecordById(id)
  } else if (id.startsWith('arc-')) {
    const all = await readArchive()
    const target = all.find((a) => a.id === id)
    if (target) {
      await fs.rm(join(resolveMediaDir(), target.file), { force: true }).catch(() => undefined)
      await writeJson(
        'assets.json',
        all.filter((a) => a.id !== id)
      )
      void logInfo('asset', `remove ${target.file}`)
    }
  } else if (id.startsWith('img-')) {
    const images = await readJson<ImageRow[]>('images.json', [])
    await writeJson(
      'images.json',
      images.filter((i) => i.id !== id)
    )
    void logInfo('asset', `unlink image ${id}`)
  }
  return listAssets()
}

/** 用系统默认程序打开素材文件。 */
export async function openAsset(id: string): Promise<boolean> {
  const items = await listAssets()
  const target = items.find((i) => i.id === id)
  if (!target) throw new Error('ASSET_MISSING:素材不存在')
  const full = join(resolveMediaDir(), target.file)
  if (!existsSync(full)) throw new Error('ASSET_MISSING:文件不在磁盘上')
  const err = await shell.openPath(full)
  if (err) throw new Error(`ASSET_OPEN:${err}`)
  return true
}

export function registerAssetIpc(): void {
  ipcMain.handle('asset:list', () => listAssets())
  ipcMain.handle('asset:remove', (_e, id: string) => removeAsset(id))
  ipcMain.handle('asset:open', (_e, id: string) => openAsset(id))
}