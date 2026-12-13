import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'

/** 找 ffmpeg：打包后随应用放在 resources/ffmpeg，开发期放工程根 resources/ffmpeg。 */
export function resolveFfmpeg(): string {
  const name = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'ffmpeg', name)]
    : [join(process.cwd(), 'resources', 'ffmpeg', name)]
  return candidates.find((p) => existsSync(p)) ?? ''
}

function runFfmpeg(bin: string, argv: string[]): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(bin, argv, { windowsHide: true })
    let stderr = ''
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString()
    })
    child.on('error', (e) => reject(new Error(`FFMPEG_RUN:${e.message}`)))
    child.on('close', (code) => {
      if (code === 0) {
        resolve()
        return
      }
      const lines = stderr.split('\n').filter((l) => l.trim())
      const tail = lines.slice(-3).join(' | ')
      reject(new Error(`FFMPEG_FAIL:${tail || `退出码 ${code}`}`))
    })
  })
}

export interface TrimArgs {
  input: string
  output: string
  startSec: number
  durationSec: number
}

/**
 * 无损裁剪：-ss 前置快速定位 + -c copy 直接复制流，不重编码。
 * 代价是起点会对齐到最近关键帧，可能偏几十毫秒。
 */
export async function trimVideo(args: TrimArgs): Promise<void> {
  const bin = resolveFfmpeg()
  if (!bin) throw new Error('FFMPEG_MISSING:没找到 ffmpeg，剪辑功能不可用')

  const start = Math.max(0, args.startSec)
  const duration = Math.max(0.1, args.durationSec)
  await runFfmpeg(bin, [
    '-y',
    '-ss',
    start.toFixed(3),
    '-i',
    args.input,
    '-t',
    duration.toFixed(3),
    '-c',
    'copy',
    args.output
  ])
}

/**
 * 重写容器，把时长元数据写进去。
 * MediaRecorder 直接产出的 webm 是 Duration: N/A，浏览器进度条拖不动；
 * 过一遍 ffmpeg -c copy 不重编码，几百毫秒就补齐。
 */
export async function remuxWebm(file: string): Promise<void> {
  const bin = resolveFfmpeg()
  if (!bin) throw new Error('FFMPEG_MISSING:没找到 ffmpeg，无法修复时长')

  const tmp = `${file}.remux.webm`
  try {
    await runFfmpeg(bin, ['-y', '-i', file, '-c', 'copy', tmp])
    await fs.copyFile(tmp, file)
  } finally {
    await fs.unlink(tmp).catch(() => undefined)
  }
}