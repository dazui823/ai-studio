import { ipcMain, safeStorage } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { resolveDbDir } from './paths'
import { writeJsonAtomic } from './fs-safe'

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
  await writeJsonAtomic(join(dbDir, 'config.json'), stored)
  return next
}

/** 拉取上游可用模型列表，供设置页选择，避免手输写错名字。 */
export async function listRemoteModels(): Promise<string[]> {
  const cfg = await readConfig()
  if (!cfg.apiKey.trim()) throw new Error('CONFIG_NO_KEY:先保存密钥，才能拉取模型列表')

  let res: Response
  try {
    res = await fetch(`${cfg.baseUrl.replace(/\/+$/, '')}/v1/models`, {
      headers: { Authorization: `Bearer ${cfg.apiKey}` }
    })
  } catch {
    throw new Error('CONFIG_NETWORK:连不上接口，检查网络或接口地址')
  }
  if (res.status === 401) throw new Error('CONFIG_AUTH:密钥无效（HTTP 401）')
  if (!res.ok) throw new Error(`CONFIG_UPSTREAM:拉取模型列表失败（HTTP ${res.status}）`)

  const body = (await res.json()) as { data?: Array<{ id?: string }> }
  return (body.data ?? [])
    .map((m) => String(m.id ?? ''))
    .filter((id) => id.length > 0)
    .sort()
}

export function registerConfigIpc(): void {
  ipcMain.handle('config:get', () => readConfig())
  ipcMain.handle('config:set', (_e, patch: Partial<AppConfig>) => writeConfig(patch))
  ipcMain.handle('config:models', () => listRemoteModels())
}
