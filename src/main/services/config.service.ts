import { app, ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

export interface FloatBallPos {
  x: number | null
  y: number | null
}

export interface AppConfig {
  apiKey: string
  baseUrl: string
  model: string
  floatBall: FloatBallPos
}

const DEFAULT_CONFIG: AppConfig = {
  apiKey: '',
  baseUrl: 'https://api.zhiaixiaoqi.com',
  model: 'seedream_5.0pro',
  floatBall: { x: null, y: null }
}

function resolveDbDir(): string {
  return app.isPackaged ? join(app.getPath('userData'), 'db') : join(process.cwd(), 'db')
}

async function ensureDbDir(): Promise<string> {
  const dbDir = resolveDbDir()
  await fs.mkdir(dbDir, { recursive: true })
  return dbDir
}

export async function readConfig(): Promise<AppConfig> {
  const dbDir = await ensureDbDir()
  const file = join(dbDir, 'config.json')
  if (!existsSync(file)) return { ...DEFAULT_CONFIG }
  const raw = await fs.readFile(file, 'utf-8')
  return { ...DEFAULT_CONFIG, ...(JSON.parse(raw) as Partial<AppConfig>) }
}

export async function writeConfig(patch: Partial<AppConfig>): Promise<AppConfig> {
  const current = await readConfig()
  const next = { ...current, ...patch }
  const dbDir = await ensureDbDir()
  await fs.writeFile(join(dbDir, 'config.json'), JSON.stringify(next, null, 2), 'utf-8')
  return next
}

export function registerConfigIpc(): void {
  ipcMain.handle('config:get', () => readConfig())
  ipcMain.handle('config:set', (_e, patch: Partial<AppConfig>) => writeConfig(patch))
}
