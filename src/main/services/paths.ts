import { app } from 'electron'
import { join } from 'node:path'

/**
 * 应用数据根目录。
 * 打包后写死 %APPDATA%\ai-studio（app.getPath('appData') 拼 'ai-studio'），
 * 不依赖默认 appName 推断目录名；开发期落在工程根目录。
 */
export function resolveAppDataDir(): string {
  return app.isPackaged
    ? join(app.getPath('appData'), 'ai-studio')
    : join(process.cwd())
}

export function resolveDbDir(): string {
  return join(resolveAppDataDir(), 'db')
}

export function resolveMediaDir(): string {
  return join(resolveAppDataDir(), 'media')
}

export function resolveLogDir(): string {
  return join(resolveAppDataDir(), 'logs')
}
