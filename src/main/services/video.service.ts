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

interface FfmpegResult {
  code: number
  stderr: string
}

export function runFfmpeg(bin: string, argv: string[]): Promise<FfmpegResult> {
  return new Promise<FfmpegResult>((resolve, reject) => {
    const child = spawn(bin, argv, { windowsHide: true })
    let stderr = ''
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString()
    })
    child.on('error', (e) => reject(new Error(`FFMPEG_RUN:${e.message}`)))
    child.on('close', (code) => resolve({ code: code ?? -1, stderr }))
  })
}

function tail(stderr: string): string {
  const lines = stderr.split('\n').filter((l) => l.trim())
  return lines.slice(-2).join(' | ')
}

async function mustRun(bin: string, argv: string[], what: string): Promise<FfmpegResult> {
  const r = await runFfmpeg(bin, argv)
  if (r.code !== 0) throw new Error(`FFMPEG_FAIL:${what} ${tail(r.stderr)}`)
  return r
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
  await mustRun(
    bin,
    ['-y', '-ss', start.toFixed(3), '-i', args.input, '-t', duration.toFixed(3), '-c', 'copy', args.output],
    'trim'
  )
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
    await mustRun(bin, ['-y', '-i', file, '-c', 'copy', tmp], 'remux')
    await fs.copyFile(tmp, file)
  } finally {
    await fs.unlink(tmp).catch(() => undefined)
  }
}

interface ProbeInfo {
  size: string
  hasAudio: boolean
}

/** 读分辨率与是否有音轨：ffmpeg -i 不给输出文件，信息全在 stderr。 */
async function probe(bin: string, file: string): Promise<ProbeInfo> {
  const r = await runFfmpeg(bin, ['-i', file])
  const m = /Video:[^\n]*?(\d{2,5})x(\d{2,5})/.exec(r.stderr)
  return {
    size: m ? `${m[1]}x${m[2]}` : '',
    hasAudio: /Stream #\d+:\d+[^\n]*: Audio:/.test(r.stderr)
  }
}

/** 统一成 1080p / 30fps / vp9 + opus，没音轨的补一段静音。 */
async function normalize(bin: string, input: string, output: string, hasAudio: boolean): Promise<void> {
  const vf =
    'scale=1920:1080:force_original_aspect_ratio=decrease,' +
    'pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30'
  const argv = ['-y', '-i', input]
  if (!hasAudio) argv.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000')
  argv.push('-vf', vf, '-c:v', 'libvpx-vp9', '-b:v', '4M', '-deadline', 'realtime', '-cpu-used', '8')
  argv.push('-c:a', 'libopus', '-b:a', '128k')
  if (!hasAudio) argv.push('-shortest')
  argv.push(output)
  await mustRun(bin, argv, 'normalize')
}

/**
 * 多段拼接，按传入顺序。
 * 参数一致走 -c copy（秒级、无损）；参数或音轨情况不一致就先统一转码再拼。
 */
export async function concatVideos(inputs: string[], output: string): Promise<void> {
  const bin = resolveFfmpeg()
  if (!bin) throw new Error('FFMPEG_MISSING:没找到 ffmpeg，拼接功能不可用')
  if (inputs.length < 2) throw new Error('FFMPEG_FAIL:至少要选两段')

  const infos: ProbeInfo[] = []
  for (const f of inputs) infos.push(await probe(bin, f))

  const sameVideo = infos.every((i) => i.size !== '' && i.size === infos[0].size)
  const audioCount = infos.filter((i) => i.hasAudio).length
  // 有音轨又有没音轨的，copy 拼会错位，必须统一
  const needNormalize = !sameVideo || (audioCount > 0 && audioCount < infos.length)

  const leftovers: string[] = []
  try {
    let parts = inputs
    if (needNormalize) {
      parts = []
      for (let i = 0; i < inputs.length; i++) {
        const tmp = `${output}.part${i}.webm`
        leftovers.push(tmp)
        await normalize(bin, inputs[i], tmp, infos[i].hasAudio)
        parts.push(tmp)
      }
    }

    const listPath = `${output}.concat.txt`
    leftovers.push(listPath)
    const body = parts
      .map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
      .join('\n')
    await fs.writeFile(listPath, body, 'utf8')
    await mustRun(
      bin,
      ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', output],
      'concat'
    )
  } finally {
    for (const f of leftovers) await fs.unlink(f).catch(() => undefined)
  }
}