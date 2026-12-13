import { ipcMain, dialog, BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { resolveMediaDir } from './paths'
import { resolveFfmpeg, runFfmpeg } from './video.service'
import { findRecord } from './record.service'
import { archiveFile } from './asset.service'
import { logInfo } from './logger.service'

function tail(stderr: string): string {
  const lines = stderr.split('\n').filter((l) => l.trim())
  return lines.slice(-2).join(' | ')
}

/**
 * 取指定时间点的一帧，返回 data URL。
 * 走 base64 而不是媒体路径，是为了渲染层 canvas 绘制时不跨域污染，能直接导出。
 */
export async function grabFrame(recordId: string, timeSec: number): Promise<string> {
  const rec = await findRecord(recordId)
  if (!rec) throw new Error('COVER_NO_RECORD:找不到这条素材')

  const video = join(resolveMediaDir(), rec.file)
  if (!existsSync(video)) throw new Error('COVER_NO_RECORD:素材文件已不在磁盘上')

  const bin = resolveFfmpeg()
  if (!bin) throw new Error('FFMPEG_MISSING:没找到 ffmpeg，无法截帧')

  const out = join(tmpdir(), `cover-${randomUUID()}.jpg`)
  try {
    const r = await runFfmpeg(bin, [
      '-y',
      '-ss',
      String(Math.max(0, Math.round(timeSec * 100) / 100)),
      '-i',
      video,
      '-frames:v',
      '1',
      '-q:v',
      '2',
      out
    ])
    if (r.code !== 0 || !existsSync(out)) {
      throw new Error(`FFMPEG_FAIL:截帧失败 ${tail(r.stderr)}`)
    }
    const buf = await fs.readFile(out)
    return `data:image/jpeg;base64,${buf.toString('base64')}`
  } finally {
    await fs.rm(out, { force: true }).catch(() => undefined)
  }
}

/** 把渲染层画好的 PNG 存到用户选的位置，同时在素材库留一份归档。 */
export async function saveCover(dataUrl: string, suggested: string): Promise<string> {
  if (!dataUrl.startsWith('data:image/')) throw new Error('COVER_BAD:封面数据为空')
  const win = BrowserWindow.getFocusedWindow() ?? undefined
  const pick = await dialog.showSaveDialog(win!, {
    title: '保存封面',
    defaultPath: suggested || 'cover.png',
    filters: [{ name: 'PNG 图片', extensions: ['png'] }]
  })
  if (pick.canceled || !pick.filePath) return ''
  const raw = dataUrl.replace(/^data:image\/\w+;base64,/, '')
  await fs.writeFile(pick.filePath, Buffer.from(raw, 'base64'))

  // 归档失败不影响用户已经保存好的那份
  try {
    await archiveFile({
      srcAbs: pick.filePath,
      kind: 'image',
      origin: '截帧封面',
      title: suggested || '封面'
    })
  } catch (e) {
    void logInfo('asset', `cover archive failed: ${(e as Error).message}`)
  }

  return pick.filePath
}

export function registerCoverIpc(): void {
  ipcMain.handle('cover:grab', (_e, recordId: string, timeSec: number) =>
    grabFrame(recordId, timeSec)
  )
  ipcMain.handle('cover:save', (_e, dataUrl: string, suggested: string) =>
    saveCover(dataUrl, suggested)
  )
}