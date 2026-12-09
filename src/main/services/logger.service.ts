import { ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { resolveLogDir } from './paths'

type Level = 'info' | 'warn' | 'error'

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function stamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
}

function errToParts(err: unknown): { message: string; stack?: string } {
  if (err instanceof Error) return { message: err.message, stack: err.stack }
  return { message: typeof err === 'string' ? err : JSON.stringify(err) }
}

async function write(level: Level, scope: string, message: string, stack?: string): Promise<void> {
  try {
    const dir = resolveLogDir()
    await fs.mkdir(dir, { recursive: true })
    const file = join(dir, `app-${dayKey(new Date())}.log`)
    const line = `[${stamp(new Date())}] [${level}] [${scope}] ${message}${stack ? `\n  ${stack}` : ''}\n`
    await fs.appendFile(file, line, 'utf-8')
  } catch {
    // 日志写入失败不阻断主流程
  }
}

export function logInfo(scope: string, message: string): Promise<void> {
  return write('info', scope, message)
}

export function reportError(scope: string, err: unknown): Promise<void> {
  const { message, stack } = errToParts(err)
  return write('error', scope, message, stack)
}

/** 挂载主进程未捕获异常与未处理 Promise 拒绝，落盘留痕。 */
export function attachProcessHandlers(): void {
  process.on('uncaughtException', (err) => {
    void reportError('uncaughtException', err)
  })
  process.on('unhandledRejection', (reason) => {
    void reportError('unhandledRejection', reason)
  })
}

export function registerLoggerIpc(): void {
  ipcMain.handle('app:reportError', (_e, scope: string, err: unknown) =>
    reportError(scope, err)
  )
}
