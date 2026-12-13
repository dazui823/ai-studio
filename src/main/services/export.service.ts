import { ipcMain, dialog, BrowserWindow } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promises as fs } from 'node:fs'
import { resolveMediaDir } from './paths'
import { resolveFfmpeg, runFfmpeg } from './video.service'
import { findRecord } from './record.service'
import { archiveFile } from './asset.service'
import { logInfo } from './logger.service'

function tail(stderr: string): string {
  const lines = stderr.split('\n').filter((l) => l.trim())
  return lines.slice(-2).join(' | ')
}

/** blur：原画面居中、上下用同一帧放大模糊填满（短视频常用）；pad：纯黑边；crop：裁掉两侧铺满。 */
export type VerticalMode = 'blur' | 'pad' | 'crop'

const FILTERS: Record<VerticalMode, string> = {
  blur:
    '[0:v]split=2[b0][f0];' +
    '[b0]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:3[bg];' +
    '[f0]scale=1080:1920:force_original_aspect_ratio=decrease[fg];' +
    '[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1[v]',
  pad: '[0:v]scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,setsar=1[v]',
  crop: '[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1[v]'
}

/** 抖音上传规格：H.264 / 1080x1920 / 30fps / AAC，faststart 便于边下边播。 */
export async function exportVertical(recordId: string, mode: VerticalMode): Promise<string> {
  const rec = await findRecord(recordId)
  if (!rec) throw new Error('EXPORT_NO_RECORD:找不到这条素材')

  const input = join(resolveMediaDir(), rec.file)
  if (!existsSync(input)) throw new Error('EXPORT_NO_RECORD:素材文件已不在磁盘上')

  const bin = resolveFfmpeg()
  if (!bin) throw new Error('FFMPEG_MISSING:没找到 ffmpeg，无法导出')

  // 先问存哪，用户取消就不白转码
  const win = BrowserWindow.getFocusedWindow() ?? undefined
  const base = rec.file.replace(/^record\//, '').replace(/\.[^.]+$/, '')
  const pick = await dialog.showSaveDialog(win!, {
    title: '导出竖屏视频',
    defaultPath: `${base}-竖屏.mp4`,
    filters: [{ name: 'MP4 视频', extensions: ['mp4'] }]
  })
  if (pick.canceled || !pick.filePath) return ''

  const probe = await runFfmpeg(bin, ['-i', input])
  const hasAudio = /Stream #\d+:\d+[^\n]*: Audio:/.test(probe.stderr)

  const filter = FILTERS[mode] ?? FILTERS.blur
  const argv = [
    '-y',
    '-i',
    input,
    '-filter_complex',
    filter,
    '-map',
    '[v]',
    '-map',
    '0:a?',
    '-r',
    '30',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '21',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart'
  ]
  if (hasAudio) argv.push('-c:a', 'aac', '-b:a', '128k')
  else argv.push('-an')
  argv.push(pick.filePath)

  const r = await runFfmpeg(bin, argv)
  if (r.code !== 0 || !existsSync(pick.filePath)) {
    await fs.rm(pick.filePath, { force: true }).catch(() => undefined)
    throw new Error(`FFMPEG_FAIL:竖屏导出失败 ${tail(r.stderr)}`)
  }

  // 顺手在素材库里留一份归档副本；归档失败不影响用户已经拿到的成片
  try {
    await archiveFile({
      srcAbs: pick.filePath,
      kind: 'video',
      origin: '竖屏导出',
      title: `${base}-竖屏`,
      durationMs: rec.durationMs,
      recordId: rec.id
    })
  } catch (e) {
    void logInfo('asset', `export archive failed: ${(e as Error).message}`)
  }

  return pick.filePath
}

export function registerExportIpc(): void {
  ipcMain.handle('export:vertical', (_e, recordId: string, mode: VerticalMode) =>
    exportVertical(recordId, mode)
  )
}