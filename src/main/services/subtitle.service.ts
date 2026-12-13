import { ipcMain, dialog, BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { resolveMediaDir } from './paths'
import { readConfig } from './config.service'
import { resolveFfmpeg, runFfmpeg } from './video.service'
import { findRecord } from './record.service'

/** 硅基流动当前只提供这两个转写模型，SenseVoice 对中文口播更稳。 */
const ASR_MODEL = 'FunAudioLLM/SenseVoiceSmall'
/** 官方限制：音频不超过 1 小时、50MB。留点余量。 */
const MAX_UPLOAD_BYTES = 45 * 1024 * 1024
const MAX_SECONDS = 3600
/** 单条字幕最短停留时间，太短会闪。 */
const MIN_CUE_SEC = 1.0

export interface SubtitleResult {
  srt: string
  text: string
  cueCount: number
  charCount: number
  durationSec: number
  audioBytes: number
}

function tail(stderr: string): string {
  const lines = stderr.split('\n').filter((l) => l.trim())
  return lines.slice(-2).join(' | ')
}

/** 一次 ffmpeg -i 同时读时长和有没有音轨。 */
async function probeMedia(
  bin: string,
  file: string
): Promise<{ durationSec: number; hasAudio: boolean }> {
  const r = await runFfmpeg(bin, ['-i', file])
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.stderr)
  const durationSec = m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0
  const hasAudio = /Stream #\d+:\d+[^\n]*: Audio:/.test(r.stderr)
  return { durationSec, hasAudio }
}

/** 抽 16k 单声道 mp3：口播识别够用，体积约 21MB/小时。 */
async function extractAudio(input: string, output: string): Promise<void> {
  const bin = resolveFfmpeg()
  if (!bin) throw new Error('FFMPEG_MISSING:没找到 ffmpeg，无法抽取音频')
  const r = await runFfmpeg(bin, [
    '-y',
    '-i',
    input,
    '-vn',
    '-ac',
    '1',
    '-ar',
    '16000',
    '-b:a',
    '48k',
    output
  ])
  if (r.code !== 0) throw new Error(`FFMPEG_FAIL:抽音频失败 ${tail(r.stderr)}`)
}

/** 调硅基流动转写，只拿纯文本（该接口不返回时间戳）。 */
async function transcribe(audioPath: string): Promise<string> {
  const cfg = await readConfig()
  if (!cfg.apiKey.trim()) throw new Error('ASR_NO_KEY:先去设置页保存密钥')

  const buf = await fs.readFile(audioPath)
  if (buf.byteLength > MAX_UPLOAD_BYTES) {
    throw new Error('ASR_TOO_BIG:音频超过 45MB，请先剪到 1 小时以内')
  }

  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(buf)], { type: 'audio/mpeg' }), 'audio.mp3')
  form.append('model', ASR_MODEL)

  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/v1/audio/transcriptions`
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
      body: form
    })
  } catch (e) {
    throw new Error(`ASR_NETWORK:连不上转写服务 ${(e as Error).message}`)
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`ASR_FAIL:${res.status} ${detail.slice(0, 200)}`)
  }
  const json = (await res.json()) as { text?: string }
  return (json.text ?? '').trim()
}

/** 按中文标点切句，过短的句子并入上一句。 */
export function splitCues(text: string): string[] {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat) return []
  const parts = flat.split(/(?<=[。！？!?；;，,])|\n/)
  const cues: string[] = []
  for (const raw of parts) {
    const s = raw.trim()
    if (!s) continue
    const prev = cues[cues.length - 1]
    if (prev !== undefined && prev.replace(/[\s\p{P}]/gu, '').length < 6) {
      cues[cues.length - 1] = prev + s
    } else {
      cues.push(s)
    }
  }
  return cues
}

function fmtStamp(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000))
  const h = Math.floor(ms / 3600000)
  const m = Math.floor((ms % 3600000) / 60000)
  const s = Math.floor((ms % 60000) / 1000)
  const r = ms % 1000
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(
    2,
    '0'
  )},${String(r).padStart(3, '0')}`
}

/**
 * 时间轴按每句的字数占比分配。接口没有逐句时间，这是最接近的近似：
 * 中文口播语速稳定，3 分钟内误差通常在半秒级。
 */
export function buildSrt(cues: string[], totalSec: number): string {
  if (!cues.length || totalSec <= 0) return ''
  const weights = cues.map((c) => Math.max(4, c.replace(/[\s\p{P}]/gu, '').length))
  const sum = weights.reduce((a, b) => a + b, 0)
  let cursor = 0
  const blocks: string[] = []
  cues.forEach((cue, i) => {
    const share = (weights[i] / sum) * totalSec
    const start = Math.min(cursor, totalSec)
    const end = Math.min(totalSec, start + Math.max(share, MIN_CUE_SEC))
    cursor = end
    blocks.push(`${i + 1}\n${fmtStamp(start)} --> ${fmtStamp(end)}\n${cue}\n`)
  })
  return blocks.join('\n')
}

/** 一条录制记录 → 字幕。 */
export async function generateSubtitle(recordId: string): Promise<SubtitleResult> {
  const rec = await findRecord(recordId)
  if (!rec) throw new Error('ASR_NO_RECORD:找不到这条素材')

  const videoPath = join(resolveMediaDir(), rec.file)
  if (!existsSync(videoPath)) throw new Error('ASR_NO_RECORD:素材文件已不在磁盘上')

  const bin = resolveFfmpeg()
  if (!bin) throw new Error('FFMPEG_MISSING:没找到 ffmpeg，无法抽取音频')
  const media = await probeMedia(bin, videoPath)
  if (!media.hasAudio) {
    throw new Error('ASR_NO_AUDIO:这条录像没有声音。录屏时麦克风要选具体设备，不能是「不录麦克风」')
  }
  const durationSec = rec.durationMs > 0 ? rec.durationMs / 1000 : media.durationSec
  if (durationSec > MAX_SECONDS) {
    throw new Error('ASR_TOO_LONG:单段素材超过 1 小时，请先剪短')
  }

  const tmpAudio = join(tmpdir(), `asr-${randomUUID()}.mp3`)
  try {
    await extractAudio(videoPath, tmpAudio)
    const text = await transcribe(tmpAudio)
    if (!text) throw new Error('ASR_EMPTY:没识别出文字，检查麦克风音量或换一段素材')
    const cues = splitCues(text)
    const srt = buildSrt(cues, durationSec || media.durationSec)
    return {
      srt,
      text,
      cueCount: cues.length,
      charCount: text.replace(/\s/g, '').length,
      durationSec: durationSec || media.durationSec,
      audioBytes: (await fs.stat(tmpAudio)).size
    }
  } finally {
    await fs.rm(tmpAudio, { force: true }).catch(() => undefined)
  }
}

export function registerSubtitleIpc(): void {
  ipcMain.handle('subtitle:generate', (_e, recordId: string) => generateSubtitle(recordId))

  ipcMain.handle('subtitle:save', async (_e, suggested: string, srt: string) => {
    if (!srt.trim()) throw new Error('ASR_EMPTY:没有字幕内容可保存')
    const win = BrowserWindow.getFocusedWindow() ?? undefined
    const pick = await dialog.showSaveDialog(win!, {
      title: '保存字幕',
      defaultPath: suggested || 'subtitle.srt',
      filters: [{ name: 'SRT 字幕', extensions: ['srt'] }]
    })
    if (pick.canceled || !pick.filePath) return ''
    await fs.writeFile(pick.filePath, srt, 'utf-8')
    return pick.filePath
  })
}