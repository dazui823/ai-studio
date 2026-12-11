import { ipcMain, safeStorage } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { resolveDbDir } from './paths'

export interface FloatBallPos {
  x: number | null
  y: number | null
}

export interface AppConfig {
  apiKey: string
  baseUrl: string
  model: string
  chatModel: string
  /** 带图对话用的视觉模型，纯文本模型看不懂图。 */
  visionModel: string
  floatBall: FloatBallPos
}

const DEFAULT_CONFIG: AppConfig = {
  apiKey: '',
  baseUrl: 'https://api.siliconflow.cn',
  model: 'Kwai-Kolors/Kolors',
  chatModel: 'Qwen/Qwen2.5-7B-Instruct',
  visionModel: 'Qwen/Qwen3-VL-8B-Instruct',
  floatBall: { x: null, y: null }
}

async function ensureDbDir(): Promise<string> {
  const dbDir = resolveDbDir()
  await fs.mkdir(dbDir, { recursive: true })
  return dbDir
}

/** 密钥落盘加密：不可用 DPAPI 时退化为明文。 */
async function encryptKey(plain: string): Promise<string> {
  if (!plain) return ''
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return plain
  return (await safeStorage.encryptStringAsync(plain)).toString('base64')
}

/** 密钥读回解密；老版本明文或损坏时按明文返回。 */
async function decryptKey(stored: string): Promise<string> {
  if (!stored) return ''
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return stored
  try {
    const out = await safeStorage.decryptStringAsync(Buffer.from(stored, 'base64'))
    return out.result
  } catch {
    return stored
  }
}

export async function readConfig(): Promise<AppConfig> {
  const dbDir = await ensureDbDir()
  const file = join(dbDir, 'config.json')
  if (!existsSync(file)) return { ...DEFAULT_CONFIG }
  const raw = await fs.readFile(file, 'utf-8')
  const merged = { ...DEFAULT_CONFIG, ...(JSON.parse(raw) as Partial<AppConfig>) }
  return { ...merged, apiKey: await decryptKey(merged.apiKey) }
}

export async function writeConfig(patch: Partial<AppConfig>): Promise<AppConfig> {
  const current = await readConfig()
  const next = { ...current, ...patch }
  const dbDir = await ensureDbDir()
  const stored = { ...next, apiKey: await encryptKey(next.apiKey) }
  await fs.writeFile(join(dbDir, 'config.json'), JSON.stringify(stored, null, 2), 'utf-8')
  return next
}

export function registerConfigIpc(): void {
  ipcMain.handle('config:get', () => readConfig())
  ipcMain.handle('config:set', (_e, patch: Partial<AppConfig>) => writeConfig(patch))
}
