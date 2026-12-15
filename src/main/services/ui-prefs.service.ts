import { ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveDbDir } from './paths'
import { writeJsonAtomic } from './fs-safe'

/**
 * 界面偏好（3.1-M5 主题）
 *
 * 只存两样：主题 key。
 * 文件：<db>/ui.json，和 writeback.json 一个目录，坏了解析不了就回落默认值，不抛错。
 */

export type ThemeKey = 'default' | 'moyu' | 'xuanzhi' | 'baici' | 'zhuying' | 'yexun'

export const THEME_KEYS: ThemeKey[] = ['default', 'moyu', 'xuanzhi', 'baici', 'zhuying', 'yexun']

export interface UiPrefs {
  theme: ThemeKey
}

const DEFAULT_PREFS: UiPrefs = { theme: 'default' }

async function prefsPath(): Promise<string> {
  const dir = resolveDbDir()
  await fs.mkdir(dir, { recursive: true })
  return join(dir, 'ui.json')
}

export async function readPrefs(): Promise<UiPrefs> {
  const file = await prefsPath()
  if (!existsSync(file)) return { ...DEFAULT_PREFS }
  try {
    const raw = await fs.readFile(file, 'utf-8')
    const c = JSON.parse(raw) as Partial<UiPrefs>
    const theme = THEME_KEYS.includes(c.theme as ThemeKey) ? (c.theme as ThemeKey) : 'default'
    return { theme }
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

export async function saveTheme(theme: ThemeKey): Promise<UiPrefs> {
  const next: UiPrefs = { theme: THEME_KEYS.includes(theme) ? theme : 'default' }
  await writeJsonAtomic(await prefsPath(), next)
  return next
}

export function registerUiPrefsIpc(): void {
  ipcMain.handle('ui:prefs:get', async () => {
    try {
      return await readPrefs()
    } catch {
      return { ...DEFAULT_PREFS }
    }
  })

  ipcMain.handle('ui:prefs:setTheme', async (_e, theme: ThemeKey) => {
    try {
      return await saveTheme(theme)
    } catch {
      return { ...DEFAULT_PREFS }
    }
  })
}